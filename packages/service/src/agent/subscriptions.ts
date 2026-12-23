// OAuth credentials travel only on the private shell pipe. A plan and an API key can use
// the same pi provider, so they have separate Margent IDs and separate pi credential stores.
import { randomUUID } from "node:crypto";
import type {
  AuthOperationOptions,
  Credential,
  CredentialStore,
  OAuthCredential,
  Provider,
} from "@earendil-works/pi-ai";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { kimiCodingProvider } from "@earendil-works/pi-ai/providers/kimi-coding";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import type { OfferedProvider } from "./providers.js";

export interface Subscription extends OfferedProvider {
  readonly subscription: Provider;
  readonly name: string;
}

export function subscriptionProviders(): Subscription[] {
  // pi's default loader resolves relative modules at runtime, which a single-file build lacks.
  registerBunOAuthFlows();
  function plan(subscription: Provider, name: string, defaultModel: string): Subscription {
    return { id: "plan-" + subscription.id, name, defaultModel, subscription };
  }
  return [
    plan(openaiProvider(), "ChatGPT", "gpt-6.2-sol"),
    plan(openaiCodexProvider(), "OpenAI Codex", "gpt-6.2-sol"),
    plan(githubCopilotProvider(), "GitHub Copilot", "gpt-6.2-sol"),
    plan(kimiCodingProvider(), "Kimi Code", "k3.1-pro"),
    plan(xaiProvider(), "SuperGrok / X Premium", "grok-4.7"),
  ];
}

export const MAX_SUBSCRIPTION_LENGTH = 256 * 1024;
export type StoredAccount = OAuthCredential & { margentId: string; margentLogin: string };
export function decodeAccount(text: string): StoredAccount | undefined {
  try {
    const account: unknown = JSON.parse(text);
    if (typeof account !== "object" || account === null) return;
    const record = account as Record<string, unknown>;
    if (
      record["type"] === "oauth" &&
      typeof record["access"] === "string" &&
      record["access"] &&
      typeof record["refresh"] === "string" &&
      typeof record["expires"] === "number" &&
      Number.isFinite(record["expires"]) &&
      typeof record["margentLogin"] === "string" &&
      !!record["margentLogin"] &&
      typeof record["margentId"] === "string" &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(record["margentId"])
    )
      return account as StoredAccount;
  } catch {
    // The caller rejects the record without echoing its contents.
  }
  return undefined;
}

export function encodeAccount(value: OAuthCredential, login: string = randomUUID()): string {
  const text = JSON.stringify({ ...value, margentId: randomUUID(), margentLogin: login });
  if (text.length > MAX_SUBSCRIPTION_LENGTH || !decodeAccount(text))
    throw new Error("Invalid subscription credential.");
  return text;
}

type Persist = (provider: string, expected: string, credential: string) => Promise<void>;

/** pi calls modify under concurrent completions, compaction and chat. Serialize refreshes
 * across all runtimes and commit each rotated credential to the vault before returning it. */
export class SubscriptionStore implements CredentialStore {
  readonly #accounts = new Map<string, StoredAccount>();
  readonly #chains = new Map<string, Promise<void>>();
  #stopping = false;
  readonly #persist: Persist;
  readonly #status: ((provider: string, failed: boolean) => void) | undefined;
  readonly secrets = new Set<string>();

  constructor(persist: Persist, status?: (provider: string, failed: boolean) => void) {
    this.#persist = persist;
    this.#status = status;
  }

  replace(records: ReadonlyMap<string, StoredAccount>): void {
    this.#accounts.clear();
    for (const [id, account] of records) this.#install(id, account);
  }

  #install(id: string, account: StoredAccount): void {
    this.#accounts.set(id, account);
    this.secrets.add(account.access);
    if (account.refresh) this.secrets.add(account.refresh);
  }

  account(id: string) {
    return this.#accounts.get(id);
  }

  /** Tools and compaction in a turn may use a rotated token from that login, but cannot
   * cross into a replacement account. A new turn binds the current login again. */
  session(provider: string) {
    let login = this.account(provider)?.margentLogin;
    const check = () => {
      if (!login || this.account(provider)?.margentLogin !== login)
        throw new Error("The subscription changed. Start a new turn.");
    };
    const store: CredentialStore = {
      read: (id, options) => {
        if (id !== provider) return Promise.resolve(undefined);
        check();
        return this.read(id, options);
      },
      list: async (options) =>
        (await this.list(options)).filter((entry) => entry.providerId === provider),
      modify: (id, fn, options) => {
        if (id !== provider) return Promise.reject(new Error("Unexpected subscription."));
        check();
        return this.modify(
          id,
          (current) => {
            check();
            return fn(current);
          },
          options,
        );
      },
      delete: () => this.delete(),
    };
    return {
      store,
      beginTurn: () => {
        login = this.account(provider)?.margentLogin;
      },
    };
  }

  read(id: string, options?: AuthOperationOptions) {
    options?.signal?.throwIfAborted();
    return Promise.resolve(this.#accounts.get(id));
  }
  list(options?: AuthOperationOptions) {
    options?.signal?.throwIfAborted();
    return Promise.resolve(
      Array.from(this.#accounts.keys(), (providerId) => ({
        providerId,
        type: "oauth" as const,
      })),
    );
  }

  /** The shell keeps acknowledging saves until every started rotation has settled. */
  async drain(): Promise<void> {
    this.#stopping = true;
    await Promise.all(this.#chains.values());
  }

  async modify(
    id: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions,
  ) {
    if (this.#stopping) throw new Error("The service is stopping.");
    const previous = this.#chains.get(id) ?? Promise.resolve();
    const work = previous.then(async () => {
      options?.signal?.throwIfAborted();
      if (this.#stopping) throw new Error("The service is stopping.");
      const current = this.#accounts.get(id);
      if (!current) return undefined;
      let next: Credential | undefined;
      try {
        next = await fn(current);
      } catch {
        options?.signal?.throwIfAborted();
        if (this.#accounts.get(id)?.margentId === current.margentId)
          this.#status?.("plan-" + id, true);
        // Some providers include the token response in a malformed-payload error.
        throw new Error("Could not renew the subscription. Sign in again in model settings.");
      }
      if (this.#accounts.get(id)?.margentId !== current.margentId)
        throw new Error("The subscription changed.");
      if (next === undefined || next === current) return current;
      if (next.type !== "oauth") throw new Error("Expected a subscription credential.");
      // Copilot refresh returns only tokens, omitting the account's allowed model IDs.
      const text = encodeAccount({ ...current, ...next }, current.margentLogin);
      const account = decodeAccount(text);
      if (!account) throw new Error("Invalid refreshed subscription.");
      try {
        await this.#persist("plan-" + id, current.margentId, text);
      } catch {
        if (this.#accounts.get(id)?.margentId === current.margentId)
          this.#status?.("plan-" + id, true);
        throw new Error(
          "Could not save the refreshed subscription. Sign in again in model settings.",
        );
      }
      const installed = this.#accounts.get(id)?.margentId;
      if (installed !== current.margentId && installed !== account.margentId)
        throw new Error("The subscription changed.");
      this.#install(id, account);
      this.#status?.("plan-" + id, false);
      return account;
    });
    const tail = work.then(
      () => undefined,
      () => undefined,
    );
    this.#chains.set(id, tail);
    try {
      return await work;
    } finally {
      if (this.#chains.get(id) === tail) this.#chains.delete(id);
    }
  }

  delete(): Promise<never> {
    return Promise.reject(new Error("Manage sign-in from the desktop’s model settings."));
  }
}
