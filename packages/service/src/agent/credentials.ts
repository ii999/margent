// The model credentials the shell handed over, held in memory only.
//
// The shell keeps the credentials in the platform's secure store and sends the complete set over
// standard input at start and after every change. Nothing here writes a credential to disk, to the
// log, or to a client: the rest of the service learns only which providers have one.

import type { OfferedProvider } from "./providers.js";

export class Credentials {
  readonly #offered: ReadonlySet<string>;
  #keys = new Map<string, string>();
  #agreed = new Set<string>();
  readonly #listeners = new Set<() => void>();

  constructor(offered: readonly OfferedProvider[]) {
    this.#offered = new Set(offered.map((provider) => provider.id));
  }

  /**
   * Replaces the credentials and the providers the reader agreed to. A credential for a provider
   * the product does not offer, or whose notice the reader has not agreed to, is ignored: the
   * shell stores a credential only after agreement, so such a pair comes from a defect, and no
   * model call may use it.
   */
  replace(keys: Readonly<Record<string, string>>, agreed: readonly string[]): void {
    this.#agreed = new Set(agreed.filter((provider) => this.#offered.has(provider)));
    this.#keys = new Map(Object.entries(keys).filter(([provider]) => this.#agreed.has(provider)));
    for (const listener of this.#listeners) listener();
  }

  key(providerId: string): string | undefined {
    return this.#keys.get(providerId);
  }

  has(providerId: string): boolean {
    return this.#keys.has(providerId);
  }

  agreed(providerId: string): boolean {
    return this.#agreed.has(providerId);
  }

  /** The providers that have a credential. */
  providers(): string[] {
    return [...this.#keys.keys()];
  }

  /**
   * `text` with every credential, and every token that looks like part of one, replaced. A
   * provider's error message can repeat the key it received, in full or partly masked, and such a
   * message is shown to the reader.
   */
  redact(text: string): string {
    let redacted = text;
    for (const key of this.#keys.values()) redacted = redacted.replaceAll(key, "[credential]");
    const keys = [...this.#keys.values()];
    return redacted.replace(/[\w*.-]{12,}/gu, (token) =>
      keys.some((key) => sharesEdge(token.replaceAll("*", ""), key)) ? "[credential]" : token,
    );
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
