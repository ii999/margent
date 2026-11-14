// The startup handshake between the native shell and the service.
//
// The shell writes one JSON line to the service's standard input and keeps the
// pipe open for the life of the process. Standard input is the one channel that
// other programs on the computer cannot read, which is why the launch secret
// travels there instead of in arguments or the environment. When the shell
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

/** The first line the service writes to standard output once it accepts connections. */
export interface ListeningEvent {
  readonly event: "listening";
  readonly port: number;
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
 * Reads the launch configuration line from `input`. The stream stays open
 * afterwards so that the caller can treat its end as the request to shut down.
 */
export function readLaunchConfig(input: Readable): Promise<LaunchConfig> {
  return new Promise((resolve, reject) => {
    let buffered = "";

    const finish = (outcome: () => LaunchConfig): void => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("error", onError);
      try {
        resolve(outcome());
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const onData = (chunk: string): void => {
      buffered += chunk;
      const newline = buffered.indexOf("\n");
      if (newline !== -1) {
        const line = buffered.slice(0, newline);
        finish(() => parseLaunchConfig(line));
      } else if (buffered.length > MAX_CONFIG_LINE_LENGTH) {
        finish(() => {
          throw new LaunchConfigError("The launch configuration line is too long.");
        });
      }
    };
    const onEnd = (): void => {
      finish(() => {
        throw new LaunchConfigError(
          "Standard input closed before the launch configuration arrived.",
        );
      });
    };
    const onError = (error: Error): void => {
      finish(() => {
        throw error;
      });
    };

    input.setEncoding("utf8");
    input.on("data", onData);
    input.on("end", onEnd);
    input.on("error", onError);
  });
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
