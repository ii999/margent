// The model credentials and endpoints the shell handed over, held in memory only.
//
// The shell keeps the credentials in the platform's secure store and sends the complete set over
// standard input at start and after every change, together with the endpoints the reader added.
// Nothing here writes a credential to disk, to the log, or to a client: the rest of the service
// learns only which providers have one.

import type { RefusedEndpoint } from "../launch.js";
import { offeredEndpoint, type Endpoint, type OfferedProvider } from "./providers.js";
import { decodeAccount, type StoredAccount, type SubscriptionStore } from "./subscriptions.js";

export class Credentials {
  readonly #builtIn: readonly OfferedProvider[];
  #endpoints: readonly Endpoint[] = [];
  #refused: readonly RefusedEndpoint[] = [];
  #keys = new Map<string, string>();
  /**
   * Keys that were replaced or removed. A call that started with such a key can still end with a
   * message that repeats it, so `redact` covers them for the life of the process.
   */
  readonly #retired = new Set<string>();
  #agreed = new Set<string>();
  readonly #listeners = new Set<() => void>();

  readonly subscriptions: SubscriptionStore | undefined;
  constructor(builtIn: readonly OfferedProvider[], subscriptions?: SubscriptionStore) {
    this.#builtIn = builtIn;
    this.subscriptions = subscriptions;
  }

  subscription(id: string) {
    return this.#builtIn.find((provider) => provider.id === id)?.subscription;
  }

  /** The providers the service offers: the built-in ones, then the endpoints the reader added. */
  offered(): OfferedProvider[] {
    return [...this.#builtIn, ...this.#endpoints.map(offeredEndpoint)];
  }

  /** The endpoints of the shell's last line that the service left out. */
  refused(): readonly RefusedEndpoint[] {
    return this.#refused;
  }

  /** The endpoints the reader added, in the shell's order. */
  endpoints(): readonly Endpoint[] {
    return this.#endpoints;
  }

  /**
   * Replaces the endpoints, the credentials, and the providers the reader agreed to. A credential
   * for a provider the service does not offer, or whose notice the reader has not agreed to, is
   * ignored: the shell stores a credential only after agreement, so such a pair comes from a
   * defect, and no model call may use it.
   */
  replace(handover: {
    readonly keys: Readonly<Record<string, string>>;
    readonly agreed: readonly string[];
    readonly endpoints: readonly Endpoint[];
    /** Endpoints of the shell's line that the service left out, which the status reports. */
    readonly refused: readonly RefusedEndpoint[];
  }): string[] {
    const { keys, agreed, endpoints } = handover;
    for (const key of this.#keys.values()) this.#retired.add(key);
    this.#endpoints = endpoints;
    this.#refused = handover.refused;
    const offered = new Set(this.offered().map((provider) => provider.id));
    this.#agreed = new Set(agreed.filter((provider) => offered.has(provider)));
    this.#keys.clear();
    const accounts = new Map<string, StoredAccount>();
    const invalid: string[] = [];
    for (const [id, key] of Object.entries(keys)) {
      if (!this.#agreed.has(id)) continue;
      const plan = this.subscription(id);
      if (!plan) this.#keys.set(id, key);
      else {
        const account = decodeAccount(key);
        if (!account || !this.subscriptions) invalid.push(id);
        else accounts.set(plan.id, account);
      }
    }
    this.subscriptions?.replace(accounts);
    for (const listener of this.#listeners) listener();
    return invalid;
  }

  key(providerId: string): string | undefined {
    return this.#keys.get(providerId);
  }

  has(providerId: string): boolean {
    const plan = this.subscription(providerId);
    return plan ? this.subscriptions?.account(plan.id) !== undefined : this.#keys.has(providerId);
  }

  agreed(providerId: string): boolean {
    return this.#agreed.has(providerId);
  }

  /** The providers that have a credential. */
  providers(): string[] {
    return this.offered()
      .map(({ id }) => id)
      .filter((id) => this.has(id));
  }

  /**
   * `text` with every credential, and every token that looks like part of one, replaced. A
   * provider's error message can repeat the key it received, in full or partly masked, and such a
   * message is shown to the reader.
   */
  redact(text: string): string {
    const keys = [...this.#keys.values(), ...this.#retired, ...(this.subscriptions?.secrets ?? [])];
    let redacted = text;
    for (const key of keys) redacted = redacted.replaceAll(key, "[credential]");
    // A masked key, such as `sk-ant-…wxyz` or `sk-****wxyz`, is shorter than the key; a token
    // with a mask character therefore counts from eight characters.
    return redacted.replace(/[\w*.…-]{8,}/gu, (token) => {
      const unmasked = token.replace(/[*…]/gu, "");
      const masked = unmasked.length < token.length;
      return (masked || token.length >= 12) && keys.some((key) => sharesEdge(unmasked, key))
        ? "[credential]"
        : token;
    });
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/** Whether `token` begins with the first six characters of `key` or ends with its last four. */
function sharesEdge(token: string, key: string): boolean {
  return (
    (key.length >= 6 && token.startsWith(key.slice(0, 6))) ||
    (key.length >= 4 && token.endsWith(key.slice(-4)))
  );
}
