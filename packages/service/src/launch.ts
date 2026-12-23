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

import { randomUUID } from "node:crypto";
import type { MobileIdentity } from "./mobile-host.js";
import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { Endpoint, EndpointModel } from "./agent/providers.js";
import { DiagnosticError } from "./diagnostics.js";
import { subscriptionCommand, type SubscriptionCommand } from "./agent/subscription-login.js";
import { MAX_SUBSCRIPTION_LENGTH } from "./agent/subscriptions.js";

export interface LaunchConfig {
  readonly subscriptionDevice?: string;
  readonly mobileKeychain?: boolean;
  readonly mobileIdentity?: { key: string; cert: string };
  readonly stableIPv6?: string[];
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
  /** The version of the application, which the shell passes; absent when the service runs without it. */
  readonly version?: string;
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
/** Room for the largest valid credentials line: 50 endpoints of 50 models and their keys. */
const MAX_CONFIG_LINE_LENGTH = 4 * 1024 * 1024;

export class LaunchConfigError extends DiagnosticError {
  override readonly name = "LaunchConfigError";
}

/**
 * A message the shell writes on standard input after the launch configuration.
 *
 * The shell replaces the service's API keys and subscription accounts together with
 * the providers whose notices the reader accepted and the endpoints the reader added.
 */
export interface CredentialsMessage {
  readonly type: "credentials";
  readonly credentials: Readonly<Record<string, string>>;
  readonly agreed: readonly string[];
  readonly endpoints: readonly Endpoint[];
  /** The endpoints of the line that break a rule, which the service leaves out. */
  readonly refused: readonly RefusedEndpoint[];
}
interface IdentityMessage {
  type: "mobileIdentity";
  id: string;
  identity: MobileIdentity | undefined;
}
export type ShellMessage =
  | CredentialsMessage
  | SubscriptionCommand
  | IdentityMessage
  | { type: "networkAddresses"; stableIPv6: string[]; privateAddresses?: string[] };

const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,49}$/u;
const MAX_KEY_LENGTH = 4096;
const ENDPOINT_PATTERN = /^endpoint-[0-9a-f]{12}$/u;
const MAX_ENDPOINTS = 50;
const MAX_ENDPOINT_MODELS = 50;
const MAX_BASE_URL_LENGTH = 2048;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/u;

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

  #identityReply: { id: string; finish: (identity?: MobileIdentity) => void } | undefined;
  requestIdentity(output: Writable): Promise<MobileIdentity | undefined> {
    const id = randomUUID();
    return new Promise((resolve) => {
      const finish = (identity?: MobileIdentity) => {
        clearTimeout(timer);
        this.#identityReply = undefined;
        resolve(identity);
      };
      const timer = setTimeout(() => {
        finish();
      }, 30000);
      this.#identityReply = { id, finish };
      output.write(JSON.stringify({ event: "mobileIdentityRequested", id }) + "\n");
    });
  }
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
    if (message.type === "mobileIdentity") {
      if (this.#identityReply?.id === message.id) this.#identityReply.finish(message.identity);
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
  const { type, credentials, agreed, endpoints } = value as Record<string, unknown>;
  if (type === "subscription") {
    const command = subscriptionCommand(value as Record<string, unknown>);
    if (command) return command;
    throw new LaunchConfigError("Invalid sign-in message.");
  }
  if (type === "mobileIdentity" && "id" in value && typeof value.id === "string") {
    const identity = "identity" in value ? value.identity : null;
    if (identity == null) return { type, id: value.id, identity: undefined };
    if (
      typeof identity === "object" &&
      "key" in identity &&
      typeof identity.key === "string" &&
      "cert" in identity &&
      typeof identity.cert === "string"
    )
      return { type, id: value.id, identity: { key: identity.key, cert: identity.cert } };
    throw new LaunchConfigError("Invalid TLS identity message.");
  }
  if (
    type === "networkAddresses" &&
    "stableIPv6" in value &&
    Array.isArray(value.stableIPv6) &&
    value.stableIPv6.every((a: unknown) => typeof a === "string")
  ) {
    const privateAddresses = "privateAddresses" in value ? value.privateAddresses : undefined;
    if (
      privateAddresses !== undefined &&
      (!Array.isArray(privateAddresses) ||
        !privateAddresses.every((address: unknown) => typeof address === "string"))
    ) {
      throw new LaunchConfigError("Invalid private network addresses.");
    }
    return {
      type,
      stableIPv6: value.stableIPv6,
      ...(privateAddresses ? { privateAddresses } : {}),
    };
  }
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
    const limit = provider.startsWith("plan-") ? MAX_SUBSCRIPTION_LENGTH : MAX_KEY_LENGTH;
    if (typeof key !== "string" || key === "" || key.length > limit) {
      throw new LaunchConfigError(
        `The credential for ${provider} must be a string of 1 to ${String(limit)} characters.`,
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
  if (!Array.isArray(endpoints) || endpoints.length > MAX_ENDPOINTS) {
    throw new LaunchConfigError(
      `The credentials message needs \`endpoints\`: a list of at most ${String(MAX_ENDPOINTS)} endpoints.`,
    );
  }
  const accepted: Endpoint[] = [];
  const refused: RefusedEndpoint[] = [];
  // The first endpoint that carries an ID owns it, even when it breaks another rule, so a later
  // one cannot take the key and the agreement that belong to that ID.
  const seen = new Set<string>();
  for (const [index, value] of endpoints.entries()) {
    const identity = identify(value);
    try {
      if (identity.id !== null) {
        if (seen.has(identity.id)) {
          throw new EndpointRefusal(
            "id",
            `Endpoint ${String(index + 1)} of the credentials message repeats the ID of an earlier one.`,
          );
        }
        seen.add(identity.id);
      }
      accepted.push(parseEndpoint(value, index));
    } catch (error) {
      if (!(error instanceof EndpointRefusal)) throw error;
      refused.push({ ...identity, problem: error.problem, reason: error.message });
    }
  }
  return { type, credentials: keys, agreed, endpoints: accepted, refused };
}

/** Why the service refused an endpoint: the field that breaks a rule. */
export type EndpointProblem = "endpoint" | "id" | "name" | "baseUrl" | "models";

/**
 * An endpoint of the credentials line that breaks a rule. The service leaves it out and keeps the
 * rest of the line, so that one endpoint cannot take every provider out of use, and reports it to
 * clients by its ID and name where those are valid, so the reader can find it and correct it.
 */
export interface RefusedEndpoint {
  readonly id: string | null;
  readonly name: string | null;
  readonly problem: EndpointProblem;
  /** The rule that failed and the endpoint's position, for the log; never a value. */
  readonly reason: string;
}

class EndpointRefusal extends Error {
  constructor(
    readonly problem: EndpointProblem,
    message: string,
  ) {
    super(message);
  }
}

/** The ID and name of a refused endpoint, where each is valid. */
function identify(value: unknown): { id: string | null; name: string | null } {
  if (typeof value !== "object" || value === null) return { id: null, name: null };
  const { id, name } = value as Record<string, unknown>;
  return {
    id: typeof id === "string" && ENDPOINT_PATTERN.test(id) ? id : null,
    name:
      typeof name === "string" && name.trim() !== "" && name.length <= 100 && !CONTROL.test(name)
        ? name.trim()
        : null,
  };
}

/**
 * Validates one endpoint of the credentials message. A refusal names the rule that failed and the
 * endpoint's position, never a value.
 */
function parseEndpoint(value: unknown, index: number): Endpoint {
  const at = `Endpoint ${String(index + 1)} of the credentials message`;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new EndpointRefusal("endpoint", `${at} is not a JSON object.`);
  }
  const { id, name, baseUrl, models } = value as Record<string, unknown>;
  if (typeof id !== "string" || !ENDPOINT_PATTERN.test(id)) {
    throw new EndpointRefusal("id", `${at} needs \`id\`: endpoint- and 12 hexadecimal digits.`);
  }
  if (typeof name !== "string" || name.trim() === "" || name.length > 100 || CONTROL.test(name)) {
    throw new EndpointRefusal("name", `${at} needs \`name\`: 1 to 100 characters.`);
  }
  if (
    typeof baseUrl !== "string" ||
    baseUrl.length > MAX_BASE_URL_LENGTH ||
    /[?#@]/u.test(baseUrl)
  ) {
    throw new EndpointRefusal(
      "baseUrl",
      `${at} needs \`baseUrl\`: an address of at most ${String(MAX_BASE_URL_LENGTH)} characters without ?, #, or @.`,
    );
  }
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new EndpointRefusal(
      "baseUrl",
      `${at} has a \`baseUrl\` that is not an absolute address.`,
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new EndpointRefusal(
      "baseUrl",
      `${at} has a \`baseUrl\` that is not an http or https address.`,
    );
  }
  // An IPv4 host in another form than four decimal numbers, such as `010.0.0.1`, is read as a
  // different address than the reader agreed to.
  const authority = baseUrl.slice(baseUrl.indexOf("//") + 2).split("/")[0] ?? "";
  const writtenHost = authority.startsWith("[") ? authority : (authority.split(":")[0] ?? "");
  if (/^\d+(\.\d+){3}$/u.test(url.hostname) && writtenHost.toLowerCase() !== url.hostname) {
    throw new EndpointRefusal(
      "baseUrl",
      `${at} has a \`baseUrl\` whose IPv4 host is not written as four decimal numbers.`,
    );
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new EndpointRefusal(
      "baseUrl",
      `${at} has a \`baseUrl\` with user information, a query, or a fragment.`,
    );
  }
  if (!Array.isArray(models) || models.length === 0 || models.length > MAX_ENDPOINT_MODELS) {
    throw new EndpointRefusal(
      "models",
      `${at} needs \`models\`: a list of 1 to ${String(MAX_ENDPOINT_MODELS)} models.`,
    );
  }
  const parsedModels = models.map((model, position) =>
    parseEndpointModel(model, `${at}, model ${String(position + 1)},`),
  );
  if (new Set(parsedModels.map((model) => model.id)).size !== parsedModels.length) {
    throw new EndpointRefusal("models", `${at} lists a model ID twice.`);
  }
  return {
    id,
    name: name.trim(),
    baseUrl: url.href.replace(/\/+$/u, ""),
    models: parsedModels,
  };
}

function parseEndpointModel(value: unknown, at: string): EndpointModel {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new EndpointRefusal("models", `${at} is not a JSON object.`);
  }
  const { id, contextWindow, maxTokens } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "" || id.length > 200 || CONTROL.test(id)) {
    throw new EndpointRefusal("models", `${at} needs \`id\`: 1 to 200 characters.`);
  }
  if (!isIntegerIn(contextWindow, 1024, 10_000_000)) {
    throw new EndpointRefusal(
      "models",
      `${at} needs \`contextWindow\`: an integer from 1024 to 10000000.`,
    );
  }
  if (!isIntegerIn(maxTokens, 1, contextWindow)) {
    throw new EndpointRefusal(
      "models",
      `${at} needs \`maxTokens\`: an integer from 1 to the context window.`,
    );
  }
  return { id, contextWindow, maxTokens };
}

function isIntegerIn(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum
  );
}

/** Validates one launch configuration line. Error messages never contain the secret. */
/** A version of the application: three numbers. */
const VERSION_PATTERN = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/u;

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
  const {
    secret,
    webRoot,
    dataFolder,
    port,
    version,
    mobileIdentity,
    stableIPv6,
    subscriptionDevice,
  } = value as Record<string, unknown>;
  if (
    subscriptionDevice !== undefined &&
    (typeof subscriptionDevice !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(subscriptionDevice))
  )
    throw new LaunchConfigError("Invalid desktop sign-in identifier.");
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
  if (version !== undefined && (typeof version !== "string" || !VERSION_PATTERN.test(version))) {
    throw new LaunchConfigError(
      "The launch configuration's `version`, when given, must be a version such as 1.2.3.",
    );
  }
  return {
    secret,
    webRoot,
    dataFolder,
    ...(subscriptionDevice ? { subscriptionDevice } : {}),
    ...("mobileKeychain" in value && value.mobileKeychain === true ? { mobileKeychain: true } : {}),
    ...(typeof mobileIdentity === "object" &&
    mobileIdentity !== null &&
    "key" in mobileIdentity &&
    typeof mobileIdentity.key === "string" &&
    "cert" in mobileIdentity &&
    typeof mobileIdentity.cert === "string"
      ? { mobileIdentity: { key: mobileIdentity.key, cert: mobileIdentity.cert } }
      : {}),
    ...(Array.isArray(stableIPv6) && stableIPv6.every((a) => typeof a === "string")
      ? { stableIPv6: stableIPv6 }
      : {}),
    ...(port === undefined ? {} : { port }),
    ...(version === undefined ? {} : { version }),
  };
}

export function announce(output: Writable, event: ListeningEvent | RefusedEvent): void {
  output.write(`${JSON.stringify(event)}\n`);
}
