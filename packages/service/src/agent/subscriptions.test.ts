import { randomUUID } from "node:crypto";
import { setImmediate as nextTick } from "node:timers/promises";
import {
  fauxAssistantMessage,
  fauxProvider,
  type OAuthAuth,
  type Provider,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { Installation } from "../library/installation.js";
import { parseShellMessage } from "../launch.js";
import { AgentSettings } from "./agent.js";
import { Credentials } from "./credentials.js";
import { PiRuntime } from "./pi.js";
import { OFFERED_PROVIDERS } from "./providers.js";
import { SubscriptionLogin } from "./subscription-login.js";
import {
  SubscriptionStore,
  decodeAccount,
  encodeAccount,
  subscriptionProviders,
  type Subscription,
} from "./subscriptions.js";

const account = {
  type: "oauth" as const,
  access: "fixture-bearer",
  refresh: "fixture-refresh",
  expires: Date.now() + 3600000,
};
const source = "plan-duplicate";
const model = { provider: source, id: "same" };
const keys = { duplicate: "fixture-key", [source]: encodeAccount(account) };
const handover = { keys, agreed: ["duplicate", source], endpoints: [], refused: [] };
function fixture(overrides: Partial<OAuthAuth> = {}) {
  const pi = fauxProvider({ provider: "duplicate", models: [{ id: "same", name: "Identical" }] });
  const oauth: OAuthAuth = {
    name: "Plan",
    isSubscription: true,
    login: () => Promise.resolve(account),
    refresh: () => Promise.resolve(account),
    toAuth: (credential) => Promise.resolve({ apiKey: credential.access }),
    ...overrides,
  };
  const provider: Provider = {
    ...pi.provider,
    name: "Original",
    auth: {
      apiKey: {
        name: "Test API",
        resolve: ({ credential }) =>
          Promise.resolve(credential?.key ? { auth: { apiKey: credential.key } } : undefined),
      },
      oauth,
    },
  };
  const plan: Subscription = {
    id: source,
    name: "Personal plan",
    defaultModel: model.id,
    subscription: provider,
  };
  return { pi, plan, provider };
}
function setup(plan: Subscription, persist: ConstructorParameters<typeof SubscriptionStore>[0]) {
  const store = new SubscriptionStore(persist);
  const credentials = new Credentials([{ id: "duplicate", defaultModel: model.id }, plan], store);
  credentials.replace(handover);
  return { store, credentials };
}
const completion = {
  systemPrompt: "Read.",
  prompt: "Explain.",
  maxAnswerTokens: 200,
  reasoning: "medium" as const,
  cacheKey: "test",
  signal: new AbortController().signal,
  onText: () => undefined,
};

describe("desktop subscription login", () => {
  it("ignores saved credentials for excluded subscription and coding plans", () => {
    const removed = [
      "plan-google-ai-ultra",
      "plan-meta",
      "plan-anthropic",
      "zai",
      "zai-coding-cn",
      "qwen-token-plan",
      "qwen-token-plan-cn",
      "qwen-token-plan-individual",
      "qwen-token-plan-individual-cn",
      "xiaomi-token-plan-cn",
      "xiaomi-token-plan-ams",
      "xiaomi-token-plan-sgp",
    ];
    const plans = subscriptionProviders();
    const store = new SubscriptionStore(() => Promise.resolve());
    const credentials = new Credentials([...OFFERED_PROVIDERS, ...plans], store);
    const retained = {
      google: "fixture-google",
      anthropic: "fixture-anthropic",
      "plan-openai": encodeAccount(account),
    };
    const retired = Object.fromEntries(
      removed.map((id) => [id, id.startsWith("plan-") ? encodeAccount(account) : "fixture-key"]),
    );
    credentials.replace({
      keys: { ...retained, ...retired },
      agreed: [...Object.keys(retained), ...removed],
      endpoints: [],
      refused: [],
    });
    expect(credentials.offered().filter((p) => removed.includes(p.id))).toEqual([]);
    expect(credentials.providers().sort()).toEqual(Object.keys(retained).sort());
  });

  it("keeps answers tied to the active login and removes secrets from failure events", async () => {
    const { plan } = fixture({
      login: async (interaction) => {
        interaction.notify({ type: "auth_url", url: "https://example.org/login" });
        const input = await interaction.prompt({ type: "manual_code", message: "Code" });
        if (input !== "ok") throw new Error(input);
        interaction.notify({
          type: "device_code",
          userCode: "fixture",
          verificationUri: "https://example.org/device",
        });
        return account;
      },
    });
    const events: Record<string, unknown>[] = [];
    const login = new SubscriptionLogin([plan], randomUUID(), (event) => {
      events.push(event);
    });
    const start = (id: string) => {
      login.receive({ type: "subscription", action: "start", provider: source, id });
    };
    const answer = (id: string, prompt: string, value: string) => {
      login.receive({ type: "subscription", action: "answer", id, prompt, value });
    };
    start("a");
    const old = String(events.at(-1)?.["prompt"]);
    login.receive({ type: "subscription", action: "cancel", id: "a" });
    start("b");
    const current = String(events.at(-1)?.["prompt"]);
    answer("a", old, "ok");
    answer("b", old, "ok");
    await nextTick();
    expect(events.map((e) => e["step"])).toEqual(["browser", "manual", "browser", "manual"]);
    answer("b", current, "sensitive-input");
    await nextTick();
    expect(events.at(-1)?.["step"]).toBe("failed");
    expect(JSON.stringify(events)).not.toContain("sensitive-input");
    start("c");
    answer("c", String(events.at(-1)?.["prompt"]), "ok");
    await nextTick();
    expect(events.at(-2)).toMatchObject({ step: "device", code: "fixture" });
    expect(decodeAccount(String(events.at(-1)?.["credential"]))).toMatchObject(account);
    login.close();
  });

  it("routes an equal model name through the chosen credential for one-shot and conversation calls", async () => {
    const { pi, plan, provider } = fixture();
    const { credentials } = setup(plan, () => Promise.reject(new Error("Unexpected refresh")));
    const used: (string | undefined)[] = [];
    pi.setResponses(
      Array.from({ length: 3 }, () => (_context: unknown, options?: { apiKey?: string }) => {
        used.push(options?.apiKey);
        return fauxAssistantMessage("Read.");
      }),
    );
    const runtime = await PiRuntime.create({ credentials, providers: [provider] });
    const installation = {
      model: null,
      setModel(next: unknown) {
        Object.assign(this, { model: next });
        return Promise.resolve();
      },
    } as unknown as Installation;
    const settings = new AgentSettings({ credentials, runtime, installation });
    expect(settings.status().models.map((m) => [m.provider, m.name])).toEqual([
      ["duplicate", "Identical"],
      [source, "Identical"],
    ]);
    expect(await settings.setModel(model)).toBe(true);
    expect(settings.status().model).toEqual(model);
    expect(JSON.stringify(settings.status())).not.toContain("fixture");
    const api = await runtime.complete({
      ...completion,
      model: { provider: "duplicate", id: "same" },
    });
    expect(api.kind).toBe("completed");
    const result = await runtime.complete({ ...completion, model });
    expect(result).toMatchObject({ kind: "completed", usage: { provider: source } });
    const session = await runtime.startSession({
      model,
      systemPrompt: "Read.",
      thinkingLevel: "medium",
      history: [],
      tools: [],
      onUsage: () => undefined,
    });
    await session.prompt("Explain.");
    expect(used).toEqual(["fixture-key", "fixture-bearer", "fixture-bearer"]);
    credentials.replace({ ...handover, keys: { duplicate: keys.duplicate } });
    expect(settings.status().models.map((m) => m.provider)).toEqual(["duplicate"]);
    await expect(session.prompt("Again")).rejects.toThrow();
    expect(credentials.redact(account.refresh + " " + account.access)).toBe(
      "[credential] [credential]",
    );
    session.dispose();
    runtime.dispose();
  });

  it("serializes pi token rotation and does not restore an account after logout", async () => {
    let rotations = 0;
    const { plan, pi } = fixture({
      refresh: () => {
        rotations++;
        return Promise.resolve({ ...account, access: "renewed-value" });
      },
    });
    const writes: string[] = [];
    const { credentials, store } = setup(plan, (_id, _expected, text) => {
      writes.push(text);
      return Promise.resolve();
    });
    credentials.replace({
      ...handover,
      keys: { [source]: encodeAccount({ ...account, expires: 0, availableModelIds: ["same"] }) },
    });
    pi.setResponses([fauxAssistantMessage("First"), fauxAssistantMessage("Second")]);
    const runtime = await PiRuntime.create({ credentials });
    const results = await Promise.all([
      runtime.complete({ ...completion, model }),
      runtime.complete({ ...completion, model }),
    ]);
    expect(results.map((r) => r.kind)).toEqual(["completed", "completed"]);
    expect(rotations).toBe(1);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0] ?? "{}")).toMatchObject({
      access: "renewed-value",
      availableModelIds: ["same"],
    });
    const race = store.modify("duplicate", () => {
      credentials.replace({ ...handover, keys: {} });
      return Promise.resolve(account);
    });
    await expect(race).rejects.toThrow("changed");
    expect(writes).toHaveLength(1);
    expect(credentials.has(source)).toBe(false);
    runtime.dispose();
  });

  it("keeps the shell pipe open until a delayed refresh has been saved for the next launch", async () => {
    const { plan } = fixture();
    const events: Record<string, unknown>[] = [];
    const login = new SubscriptionLogin([plan], randomUUID(), (event) => {
      events.push(event);
    });
    const credentials = new Credentials([plan], login.store);
    credentials.replace(handover);
    const renewal = login.store.modify("duplicate", async () => {
      await nextTick();
      return { ...account, access: "rotated" };
    });
    await Promise.resolve();
    login.receive({ type: "subscription", action: "drain", id: "quit" });
    await expect(login.store.modify("duplicate", () => Promise.resolve(account))).rejects.toThrow(
      "stopping",
    );
    await nextTick();
    expect(events.map((e) => e["step"])).toEqual(["refresh"]);
    const write = events[0];
    const credential = String(write?.["credential"]);
    login.receive({
      type: "subscription",
      action: "saved",
      id: String(write?.["id"]),
      accepted: true,
    });
    await renewal;
    await nextTick();
    expect(events.at(-1)).toMatchObject({ step: "drained", id: "quit" });
    login.close();
    const restarted = setup(plan, () => Promise.resolve());
    restarted.credentials.replace({ ...handover, keys: { [source]: credential } });
    expect(restarted.store.account("duplicate")?.access).toBe("rotated");
  });

  it("discards token endpoint error bodies before pi can expose them to a reader", async () => {
    const { plan } = fixture();
    const { store } = setup(plan, () => Promise.resolve());
    const renewal = store.modify("duplicate", () =>
      Promise.reject(new Error("invalid payload with previously-unknown-token")),
    );
    await expect(renewal).rejects.toThrow("Sign in again");
    await expect(renewal).rejects.not.toThrow("previously-unknown-token");
  });

  it("filters Copilot by the account catalog and preserves large encrypted handovers separately from API keys", async () => {
    const plans = subscriptionProviders();
    const entry = plans.find((p) => p.id === "plan-github-copilot");
    if (!entry) throw new Error("Missing Copilot flow");
    const credentials = new Credentials(plans, new SubscriptionStore(() => Promise.resolve()));
    const encoded = encodeAccount({
      ...account,
      access: "x".repeat(6000),
      availableModelIds: ["gpt-6.2-sol"],
    });
    const message = parseShellMessage(
      JSON.stringify({
        type: "credentials",
        credentials: { [entry.id]: encoded },
        agreed: [entry.id],
        endpoints: [],
      }),
    );
    if (message.type !== "credentials") throw new Error("Missing credentials");
    credentials.replace({ ...message, keys: message.credentials });
    const runtime = await PiRuntime.create({ credentials });
    expect(runtime.models(entry.id).map((m) => m.id)).toEqual(["gpt-6.2-sol"]);
    expect(credentials.key(entry.id)).toBeUndefined();
    expect(() =>
      parseShellMessage(
        JSON.stringify({
          type: "credentials",
          credentials: { openai: encoded },
          agreed: ["openai"],
          endpoints: [],
        }),
      ),
    ).toThrow();
    runtime.dispose();
  });
});
