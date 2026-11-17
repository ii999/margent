// The channel between the native shell and the service.
//
// The shell writes the launch configuration as one JSON line to the service's
// standard input, follows it with one JSON line per message, such as the model
// credentials whenever they change, and keeps the pipe open for the life of the
// process. Standard input is the one channel that
// other programs on the computer cannot read, which is why the launch secret and
// the credentials travel there instead of in arguments or the environment. When the shell
// closes the pipe, or exits, the service receives end-of-file and shuts down.
//
// The service answers on standard output with one JSON line per event. Standard
// output carries nothing else; log lines go to standard error.

import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";
import { DiagnosticError } from "./diagnostics.js";

export interface LaunchConfig {
  /** The secret for this launch: 32 random bytes as 64 lowercase hex digits. */
  readonly secret: string;
  /** Absolute path of the directory that holds the built web core. */
  readonly webRoot: string;
  /**
   * Absolute path of the installation's data folder, outside the library, which holds the writer
   * ID and the settings, and by default the library.
   */
  readonly dataFolder: string;
  /** A fixed port, for development. The shell leaves it out, and the system assigns a free one. */
  readonly port?: number;
}

/**
 * The first line the service writes to standard output once it accepts connections. `providers`
 * lists the model providers the service offers, for the shell's credentials window.
 */
export interface ListeningEvent {
  readonly event: "listening";
  readonly port: number;
  readonly providers: readonly { readonly id: string; readonly name: string }[];
}

/**
 * The line the service writes instead when it refuses to run, before it exits with status 3.
 * `libraryInUse`: another service of this installation, with process ID `pid`, holds the library.
 */
export interface RefusedEvent {
  readonly event: "refused";
  readonly reason: "libraryInUse";
  readonly pid: number;
  readonly library: string;
}

/** The exit status of a service that refused to run. */
export const REFUSED_EXIT_STATUS = 3;

const SECRET_PATTERN = /^[0-9a-f]{64}$/;
const MAX_CONFIG_LINE_LENGTH = 64 * 1024;

export class LaunchConfigError extends DiagnosticError {
  override readonly name = "LaunchConfigError";
}

/**
 * A message the shell writes on standard input after the launch configuration.
 *
 * `credentials` replaces the model credentials the service holds: an API key for each provider
 * that has one, and the providers whose notice the reader agreed to.
 */
export interface CredentialsMessage {
  readonly type: "credentials";
  readonly credentials: Readonly<Record<string, string>>;
  readonly agreed: readonly string[];
}
export type ShellMessage = CredentialsMessage;

const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,49}$/u;
const MAX_KEY_LENGTH = 4096;

/**
 * The service's end of standard input: the launch configuration on the first line, and the
 * shell's messages on every later line. The stream stays open after the configuration, so the
 * caller can treat its end as the request to shut down.
 */
export class ShellChannel {
  readonly config: Promise<LaunchConfig>;
  readonly #queued: ShellMessage[] = [];
  #receiver: ((message: ShellMessage) => void) | undefined;
  #invalid: ((error: LaunchConfigError) => void) | undefined;

  constructor(input: Readable) {
    let buffered = "";
    let configured = false;
    let settle: { resolve: (config: LaunchConfig) => void; reject: (error: Error) => void };
    this.config = new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
    const fail = (error: Error): void => {
      if (!configured) {
        configured = true;
        settle.reject(error);
      }
    };
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      buffered += chunk;
      for (let newline = buffered.indexOf("\n"); newline !== -1; newline = buffered.indexOf("\n")) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        if (!configured) {
          configured = true;
          try {
            settle.resolve(parseLaunchConfig(line));
          } catch (error) {
            settle.reject(error instanceof Error ? error : new Error(String(error)));
          }
        } else if (line.trim() !== "") {
          this.#receive(line);
        }
      }
      if (buffered.length > MAX_CONFIG_LINE_LENGTH) {
        buffered = "";
        const error = new LaunchConfigError("A line from the shell is too long.");
        if (configured) this.#invalid?.(error);
        else fail(error);
      }
    });
    input.on("end", () => {
      fail(new LaunchConfigError("Standard input closed before the launch configuration arrived."));
    });
    input.on("error", fail);
  }

  /**
   * Delivers the shell's messages, including those that arrived before this call, to `receive`,
   * and reports a line that is not a valid message to `invalid`.
   */
  listen(
    receive: (message: ShellMessage) => void,
    invalid: (error: LaunchConfigError) => void,
  ): void {
    this.#receiver = receive;
    this.#invalid = invalid;
    for (const message of this.#queued.splice(0)) receive(message);
  }

  #receive(line: string): void {
    let message: ShellMessage;
    try {
      message = parseShellMessage(line);
    } catch (error) {
      if (error instanceof LaunchConfigError) this.#invalid?.(error);
      return;
    }
    if (this.#receiver === undefined) this.#queued.push(message);
    else this.#receiver(message);
  }
}

/** Validates one message line from the shell. Error messages never contain a credential. */
export function parseShellMessage(line: string): ShellMessage {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new LaunchConfigError("A message from the shell is not valid JSON.");
  }
  if (typeof value !== "object" || value === null) {
    throw new LaunchConfigError("A message from the shell is not a JSON object.");
  }
  const { type, credentials, agreed } = value as Record<string, unknown>;
  if (type !== "credentials") {
    throw new LaunchConfigError("A message from the shell has an unknown `type`.");
  }
  if (typeof credentials !== "object" || credentials === null || Array.isArray(credentials)) {
    throw new LaunchConfigError("The credentials message needs `credentials`: an object.");
  }
  const keys: Record<string, string> = {};
  for (const [provider, key] of Object.entries(credentials)) {
    if (!PROVIDER_PATTERN.test(provider)) {
      throw new LaunchConfigError("The credentials message names a provider with an invalid ID.");
    }
    if (typeof key !== "string" || key === "" || key.length > MAX_KEY_LENGTH) {
      throw new LaunchConfigError(
        `The credential for ${provider} must be a string of 1 to ${String(MAX_KEY_LENGTH)} characters.`,
      );
    }
    keys[provider] = key;
  }
  if (
    !Array.isArray(agreed) ||
    !agreed.every((item): item is string => typeof item === "string" && PROVIDER_PATTERN.test(item))
  ) {
    throw new LaunchConfigError("The credentials message needs `agreed`: a list of provider IDs.");
  }
  return { type, credentials: keys, agreed };
}

/** Validates one launch configuration line. Error messages never contain the secret. */
export function parseLaunchConfig(line: string): LaunchConfig {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new LaunchConfigError("The launch configuration is not valid JSON.");
  }
  if (typeof value !== "object" || value === null) {
    throw new LaunchConfigError("The launch configuration is not a JSON object.");
  }
  const { secret, webRoot, dataFolder, port } = value as Record<string, unknown>;
  if (typeof secret !== "string" || !SECRET_PATTERN.test(secret)) {
    throw new LaunchConfigError(
      "The launch configuration needs `secret`: 64 lowercase hexadecimal digits.",
    );
  }
  if (typeof webRoot !== "string" || !isAbsolute(webRoot)) {
    throw new LaunchConfigError("The launch configuration needs `webRoot`: an absolute path.");
  }
  if (typeof dataFolder !== "string" || !isAbsolute(dataFolder)) {
    throw new LaunchConfigError("The launch configuration needs `dataFolder`: an absolute path.");
  }
  if (
    port !== undefined &&
    (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535)
  ) {
    throw new LaunchConfigError(
      "The launch configuration's `port`, when given, must be from 1024 to 65535.",
    );
  }
  return { secret, webRoot, dataFolder, ...(port === undefined ? {} : { port }) };
}

export function announce(output: Writable, event: ListeningEvent | RefusedEvent): void {
  output.write(`${JSON.stringify(event)}\n`);
}
