// The agent runtime's adapter for pi, embedded as a library.
//
// pi would otherwise discover settings, credentials, model definitions, extensions, skills, prompt
// templates, and instruction files in `~/.pi/agent` and in the working directory, and write
// sessions and model catalogs there. The adapter supplies every one of those inputs itself:
// credentials held in memory and set explicitly so pi never falls back to environment variables,
// model catalogs kept in memory or cached in Margent's own data folder (and refreshed from the
// newest published catalogs once a built-in provider has a credential), in-memory settings, a
// resource loader that discovers nothing, an in-memory session manager, and a working directory
// that reveals nothing about the reader, because pi appends it to every system prompt.

import {
  getSupportedThinkingLevels,
  InMemoryCredentialStore,
  InMemoryModelsStore,
  type Api,
  type AssistantMessage,
  type Model,
  type ModelsStore,
  type ModelsStoreEntry,
  type ModelsStoreOperationOptions,
  type Provider,
  type ThinkingBudgets,
  type ThinkingLevel,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createExtensionRuntime,
  createSyntheticSourceInfo,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type LoadExtensionsResult,
  type ResourceLoader,
  type SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { describeError } from "../diagnostics.js";
import { readTextIfExists, writeFileAtomic } from "../library/files.js";
import type { Credentials } from "./credentials.js";
import type { ReasoningLevel } from "./policy.js";
import type { Endpoint } from "./providers.js";
import { CATALOG_FRESHNESS_MS, withLatestCatalog } from "./remote-catalog.js";
import { MissingCredentialError, ProviderError } from "./runtime.js";
import type {
  AgentRuntime,
  CallUsage,
  CompletionOutcome,
  CompletionRequest,
  ModelInfo,
  ReadingSession,
  SessionEvent,
  SessionOptions,
} from "./runtime.js";
import { REMEMBER_ABOUT_READER } from "./tools.js";

/** The working directory pi reports to the model. */
const WORKING_DIRECTORY = "/";

const ORDERED_THINKING_LEVELS: readonly ThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** Default token budgets for token-budget reasoning providers in sessions and completions. */
const SESSION_THINKING_BUDGETS: ThinkingBudgets = {
  minimal: 1_024,
  low: 2_048,
  medium: 4_096,
  high: 12_288,
};

/**
 * Extra output ceiling added for providers whose `maxTokens` covers both reasoning and visible
 * answer tokens. Covers every `ThinkingLevel` key so clamping never produces NaN.
 */
const SHARED_CEILING_HEADROOM: Readonly<Record<ThinkingLevel, number>> = {
  minimal: 4_096,
  low: 6_144,
  medium: 12_288,
  high: 20_480,
  xhigh: 32_768,
  max: 32_768,
};

/** Minimum base `maxTokens` for Anthropic budget-based thinking so pi-ai preserves the thinking budget. */
const ANTHROPIC_MIN_ANSWER_TOKENS = 1_024;

/**
 * Resolves `requested` against `model`'s supported thinking levels by preferring equal or lower
 * non-`"off"` levels before falling back upward. Avoids pi-ai's upward-first `clampThinkingLevel`,
 * which would promote `"xhigh"` to `"max"` or `"medium"` to `"high"` on models that skip levels.
 */
export function resolveModelThinkingLevel(
  model: Model<Api>,
  requested: ReasoningLevel,
): ThinkingLevel | undefined {
  if (!model.reasoning) return undefined;
  const supported = getSupportedThinkingLevels(model).filter(
    (level): level is ThinkingLevel => level !== "off",
  );
  if (supported.length === 0) return undefined;
  const requestedIndex = ORDERED_THINKING_LEVELS.indexOf(requested);
  for (let i = requestedIndex; i >= 0; i -= 1) {
    const candidate = ORDERED_THINKING_LEVELS[i];
    if (candidate !== undefined && supported.includes(candidate)) return candidate;
  }
  for (let i = requestedIndex + 1; i < ORDERED_THINKING_LEVELS.length; i += 1) {
    const candidate = ORDERED_THINKING_LEVELS[i];
    if (candidate !== undefined && supported.includes(candidate)) return candidate;
  }
  return supported[0];
}

const PI_CONTEXT_SAFETY_TOKENS = 4_096;
const PI_CONTEXT_SAFETY_RATIO = 0.15;
const PI_MIN_OUTPUT_WITH_RATIO_MARGIN = 32_768;
const PI_CHARS_PER_TOKEN = 3.5;

function estimatePiInputTokens(systemPrompt: string, prompt: string): number {
  return (
    (systemPrompt === "" ? 0 : Math.ceil(systemPrompt.length / PI_CHARS_PER_TOKEN)) +
    Math.ceil(prompt.length / PI_CHARS_PER_TOKEN)
  );
}

/** Matches pi-ai's `clampMaxTokensToContext` so reported limits match what the provider receives. */
function clampMaxTokensToContext(
  model: Model<Api>,
  inputTokens: number | undefined,
  maxTokens: number,
): number {
  if (inputTokens === undefined || model.contextWindow <= 0) return Math.max(1, maxTokens);
  const margin = Math.max(
    PI_CONTEXT_SAFETY_TOKENS,
    Math.ceil(inputTokens * PI_CONTEXT_SAFETY_RATIO),
  );
  let room = model.contextWindow - inputTokens - margin;
  if (room < PI_MIN_OUTPUT_WITH_RATIO_MARGIN) {
    room = Math.min(
      PI_MIN_OUTPUT_WITH_RATIO_MARGIN,
      model.contextWindow - inputTokens - PI_CONTEXT_SAFETY_TOKENS,
    );
  }
  return Math.min(maxTokens, Math.max(1, room));
}

function extractPayloadMaxTokens(payload: unknown): number | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const record = payload as Record<string, unknown>;
  for (const key of ["max_tokens", "max_completion_tokens", "max_output_tokens"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  for (const nestedKey of ["generationConfig", "config"]) {
    const nested = record[nestedKey];
    if (typeof nested === "object" && nested !== null) {
      const value = (nested as Record<string, unknown>)["maxOutputTokens"];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
    }
  }
  return undefined;
}

/** Provider-safe `streamSimple` token ceiling and thinking options for one completion call. */
export function resolveCompletionBudget(
  model: Model<Api>,
  maxAnswerTokens: number,
  requested: ReasoningLevel,
  inputTokens?: number,
): {
  readonly maxTokens: number;
  readonly effectiveMaxTokens: number;
  readonly reasoning?: ThinkingLevel;
  readonly thinkingBudgets?: ThinkingBudgets;
} {
  const safeAnswer = Math.max(1, maxAnswerTokens);
  const reasoning = resolveModelThinkingLevel(model, requested);
  if (reasoning === undefined) {
    const maxTokens = Math.min(safeAnswer, model.maxTokens);
    return {
      maxTokens,
      effectiveMaxTokens: clampMaxTokensToContext(model, inputTokens, maxTokens),
    };
  }
  const thinkingBudgets: ThinkingBudgets =
    requested === "xhigh"
      ? { ...SESSION_THINKING_BUDGETS, high: 24_576 }
      : SESSION_THINKING_BUDGETS;
  const forceAdaptive =
    model.compat !== undefined &&
    "forceAdaptiveThinking" in model.compat &&
    model.compat.forceAdaptiveThinking === true;
  const anthropicAddsBudget = model.api === "anthropic-messages" && !forceAdaptive;
  if (anthropicAddsBudget) {
    const maxTokens = Math.min(Math.max(ANTHROPIC_MIN_ANSWER_TOKENS, safeAnswer), model.maxTokens);
    const budgetKey: keyof ThinkingBudgets =
      reasoning === "xhigh" || reasoning === "max" ? "high" : reasoning;
    const budget = thinkingBudgets[budgetKey] ?? 0;
    const clampedBase = clampMaxTokensToContext(model, inputTokens, maxTokens);
    const adjusted = Math.min(clampedBase + budget, model.maxTokens);
    return {
      maxTokens,
      effectiveMaxTokens: clampMaxTokensToContext(model, inputTokens, adjusted),
      reasoning,
      thinkingBudgets,
    };
  }
  const maxTokens = Math.min(safeAnswer + SHARED_CEILING_HEADROOM[reasoning], model.maxTokens);
  return {
    maxTokens,
    effectiveMaxTokens: clampMaxTokensToContext(model, inputTokens, maxTokens),
    reasoning,
    thinkingBudgets,
  };
}

function omitMemoryToolArguments(
  messages: SessionBeforeCompactEvent["preparation"]["messagesToSummarize"],
) {
  return messages.map((message) => {
    if (message.role !== "assistant") return message;
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === "toolCall" && part.name === REMEMBER_ABOUT_READER
          ? { ...part, arguments: {} }
          : part,
      ),
    };
  });
}

function protectMemoryInCompaction(event: unknown): Promise<void> {
  const { preparation } = event as SessionBeforeCompactEvent;
  // Pi uses these projections for both ordinary compaction and overflow recovery.
  preparation.messagesToSummarize = omitMemoryToolArguments(preparation.messagesToSummarize);
  preparation.turnPrefixMessages = omitMemoryToolArguments(preparation.turnPrefixMessages);
  return Promise.resolve();
}

const COMPACTION_EXTENSION = "<margent-compaction>";

/** A resource loader that discovers nothing and supplies the service's system prompt. */
class ReadingResourceLoader implements ResourceLoader {
  readonly #systemPrompt: string;
  readonly #extensions: LoadExtensionsResult = {
    extensions: [
      {
        path: COMPACTION_EXTENSION,
        resolvedPath: COMPACTION_EXTENSION,
        sourceInfo: createSyntheticSourceInfo(COMPACTION_EXTENSION, { source: "builtin" }),
        handlers: new Map([["session_before_compact", [protectMemoryInCompaction]]]),
        tools: new Map(),
        messageRenderers: new Map(),
        commands: new Map(),
        flags: new Map(),
        shortcuts: new Map(),
      },
    ],
    errors: [],
    runtime: createExtensionRuntime(),
  };

  constructor(systemPrompt: string) {
    this.#systemPrompt = systemPrompt;
  }

  getExtensions(): LoadExtensionsResult {
    return this.#extensions;
  }

  getSkills(): ReturnType<ResourceLoader["getSkills"]> {
    return { skills: [], diagnostics: [] };
  }

  getPrompts(): ReturnType<ResourceLoader["getPrompts"]> {
    return { prompts: [], diagnostics: [] };
  }

  getThemes(): ReturnType<ResourceLoader["getThemes"]> {
    return { themes: [], diagnostics: [] };
  }

  getAgentsFiles(): ReturnType<ResourceLoader["getAgentsFiles"]> {
    return { agentsFiles: [] };
  }

  getSystemPrompt(): string {
    return this.#systemPrompt;
  }

  getSystemPromptSource(): undefined {
    return undefined;
  }

  getAppendSystemPrompt(): string[] {
    return [];
  }

  getAppendSystemPromptSources(): { path: string }[] {
    return [];
  }

  // The built-in compaction handler contributes no resource paths.
  extendResources(paths: Parameters<ResourceLoader["extendResources"]>[0]): void {
    const count =
      (paths.skillPaths?.length ?? 0) +
      (paths.promptPaths?.length ?? 0) +
      (paths.themePaths?.length ?? 0);
    if (count > 0) {
      throw new Error(`The reading resource loader received ${String(count)} resource paths.`);
    }
  }

  reload(): Promise<void> {
    return Promise.resolve();
  }
}

export interface RemoteCatalogOptions {
  /** Base URL of the remote catalog service; defaults to `https://pi.dev`. */
  readonly baseUrl?: string;
  /** JSON cache file inside Margent's data folder; stays in memory when omitted. */
  readonly cachePath?: string;
  /** Interval in milliseconds between background revalidations; defaults to 4 hours. */
  readonly refreshIntervalMs?: number;
  /** Called when a remote catalog refresh changes the models of any configured provider. */
  readonly onChange?: () => void;
  /** Diagnostic log for non-fatal catalog refresh or cache failures. */
  readonly log?: (message: string) => void;
}

export interface PiRuntimeOptions {
  readonly credentials: Credentials;
  /** Providers to register in addition to pi's built-in ones, such as a scripted one in tests. */
  readonly providers?: readonly Provider[];
  /**
   * Enables refreshing built-in providers' models from the newest published catalogs once they
   * have credentials, with optional caching inside Margent's data folder.
   */
  readonly remoteCatalog?: RemoteCatalogOptions;
}

/**
 * Atomic JSON-backed `ModelsStore` kept inside Margent's data folder so refreshed catalogs survive
 * restarts and remain available offline without touching `~/.pi/agent`.
 */
class FileCatalogStore implements ModelsStore {
  readonly #path: string;
  readonly #log: ((message: string) => void) | undefined;
  #entries: Map<string, ModelsStoreEntry> | undefined;
  #loading: Promise<Map<string, ModelsStoreEntry>> | undefined;
  #writes: Promise<void> = Promise.resolve();

  constructor(path: string, log?: (message: string) => void) {
    this.#path = path;
    this.#log = log;
  }

  async read(
    providerId: string,
    options?: ModelsStoreOperationOptions,
  ): Promise<ModelsStoreEntry | undefined> {
    options?.signal?.throwIfAborted();
    const entries = await this.#load();
    options?.signal?.throwIfAborted();
    const entry = entries.get(providerId);
    return entry === undefined ? undefined : structuredClone(entry);
  }

  async write(
    providerId: string,
    entry: ModelsStoreEntry,
    options?: ModelsStoreOperationOptions,
  ): Promise<void> {
    options?.signal?.throwIfAborted();
    const copy = structuredClone(entry);
    await this.#mutate(async () => {
      const entries = await this.#load();
      entries.set(providerId, copy);
      await this.#persist(entries);
    });
  }

  async delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void> {
    options?.signal?.throwIfAborted();
    await this.#mutate(async () => {
      const entries = await this.#load();
      if (!entries.delete(providerId)) return;
      await this.#persist(entries);
    });
  }

  #load(): Promise<Map<string, ModelsStoreEntry>> {
    if (this.#entries !== undefined) return Promise.resolve(this.#entries);
    if (this.#loading === undefined) {
      this.#loading = (async () => {
        const entries = new Map<string, ModelsStoreEntry>();
        try {
          const text = await readTextIfExists(this.#path);
          if (text !== undefined) {
            const parsed: unknown = JSON.parse(text);
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              for (const [providerId, value] of Object.entries(parsed as Record<string, unknown>)) {
                if (isModelsStoreEntry(value)) {
                  entries.set(providerId, value);
                }
              }
            }
          }
        } catch (error: unknown) {
          this.#log?.(`model catalog cache could not be read: ${describeError(error)}`);
        }
        this.#entries = entries;
        return entries;
      })();
    }
    return this.#loading;
  }

  async #persist(entries: Map<string, ModelsStoreEntry>): Promise<void> {
    try {
      await writeFileAtomic(
        this.#path,
        JSON.stringify(Object.fromEntries(entries.entries()), null, 2),
        "model-catalog-",
      );
    } catch (error: unknown) {
      this.#log?.(`model catalog cache could not be written: ${describeError(error)}`);
    }
  }

  #mutate(work: () => Promise<void>): Promise<void> {
    const next = this.#writes.then(work);
    this.#writes = next.catch(() => undefined);
    return next;
  }
}

function isModelsStoreEntry(value: unknown): value is ModelsStoreEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (
    !Array.isArray(record["models"]) ||
    !record["models"].every(
      (item) => typeof item === "object" && item !== null && "id" in item && "provider" in item,
    )
  ) {
    return false;
  }
  if (record["lastModified"] !== undefined && typeof record["lastModified"] !== "number") {
    return false;
  }
  if (record["checkedAt"] !== undefined && typeof record["checkedAt"] !== "number") {
    return false;
  }
  if (record["etag"] !== undefined && typeof record["etag"] !== "string") {
    return false;
  }
  return true;
}

export class PiRuntime implements AgentRuntime {
  readonly #runtime: ModelRuntime;
  readonly #subscriptionRuntime: ModelRuntime | undefined;
  readonly #modelsStore: ModelsStore;
  readonly #credentials: Credentials;
  readonly #remoteCatalog: RemoteCatalogOptions | undefined;
  /** pi's own definitions of the offered providers whose catalogs Margent refreshes. */
  readonly #refreshed: ReadonlyMap<string, Provider>;
  /** The endpoints registered with pi, with the definition each was registered with. */
  readonly #registered = new Map<string, string>();
  /** The providers whose key is set on pi. */
  readonly #keyed = new Set<string>();
  /** The last change of credentials, which the next model call waits for. */
  #synchronized: Promise<void> = Promise.resolve();
  /** Active remote catalog refresh, if any, along with the provider set it covers. */
  #activeRefresh:
    | {
        readonly providersKey: string;
        readonly controller: AbortController;
        readonly promise: Promise<void>;
      }
    | undefined;
  /** Aborted when the runtime is disposed, stopping any in-flight or future catalog refreshes. */
  readonly #lifecycle = new AbortController();
  #refreshTimer: ReturnType<typeof setInterval> | undefined;

  private constructor(
    runtime: ModelRuntime,
    subscriptionRuntime: ModelRuntime | undefined,
    modelsStore: ModelsStore,
    refreshed: ReadonlyMap<string, Provider>,
    options: PiRuntimeOptions,
  ) {
    this.#runtime = runtime;
    this.#subscriptionRuntime = subscriptionRuntime;
    this.#modelsStore = modelsStore;
    this.#refreshed = refreshed;
    this.#credentials = options.credentials;
    this.#remoteCatalog = options.remoteCatalog;
    this.#synchronize();
    options.credentials.onChange(() => {
      this.#synchronize();
    });
    if (options.remoteCatalog !== undefined) {
      const intervalMs = options.remoteCatalog.refreshIntervalMs ?? CATALOG_FRESHNESS_MS;
      if (intervalMs > 0) {
        this.#refreshTimer = setInterval(() => {
          void this.refreshCatalog();
        }, intervalMs);
        this.#refreshTimer.unref();
      }
    }
  }

  static async create(options: PiRuntimeOptions): Promise<PiRuntime> {
    const modelsStore: ModelsStore =
      options.remoteCatalog?.cachePath === undefined
        ? new InMemoryModelsStore()
        : new FileCatalogStore(options.remoteCatalog.cachePath, options.remoteCatalog.log);
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore,
      allowModelNetwork: false,
      // Margent restores and refreshes the catalogs itself, starting from pi's own model data.
      refreshOnCreate: options.remoteCatalog === undefined,
    });
    for (const provider of options.providers ?? []) {
      runtime.registerNativeProvider(provider);
    }
    const refreshed = new Map<string, Provider>();
    if (options.remoteCatalog !== undefined) {
      for (const { id } of options.credentials.offered()) {
        const provider = runtime.getProvider(id);
        if (provider === undefined || runtime.getRegisteredNativeProvider(id) !== undefined) {
          continue;
        }
        refreshed.set(id, provider);
        runtime.registerNativeProvider(withLatestCatalog(provider, options.remoteCatalog));
      }
      // Restore the cached catalogs from `modelsStore` without blocking startup on network I/O;
      // network refreshes run in the background once built-in providers have credentials.
      await runtime.refresh({ allowNetwork: false });
    }
    // Use pi's original provider IDs for dispatch. The same provider can concurrently
    // have an API key and a subscription with different endpoints and model lists.
    let subscriptionRuntime: ModelRuntime | undefined;
    if (options.credentials.subscriptions) {
      subscriptionRuntime = await ModelRuntime.create({
        credentials: options.credentials.subscriptions,
        modelsPath: null,
        modelsStore: new InMemoryModelsStore(),
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      for (const { subscription } of options.credentials.offered()) {
        if (subscription) subscriptionRuntime.registerNativeProvider(subscription);
      }
      await subscriptionRuntime.refresh({ allowNetwork: false });
    }
    return new PiRuntime(runtime, subscriptionRuntime, modelsStore, refreshed, options);
  }

  /**
   * Registers the endpoints at once, so that their models are known as soon as the credentials
   * change, then sets the key of every offered provider that has one and removes the others.
   */
  #synchronize(): void {
    this.#registerEndpoints();
    this.#cancelRefresh();
    const sync = this.#synchronized.then(async () => {
      // Read when this pass runs, after the passes before it have set their keys, so that a
      // provider withdrawn while an earlier pass was setting its key loses that key here.
      const offered = this.#credentials
        .offered()
        .filter((p) => !p.subscription)
        .map((provider) => provider.id);
      await this.#subscriptionRuntime?.refresh({ allowNetwork: false });
      const withdrawn = [...this.#keyed].filter((id) => !offered.includes(id));
      for (const id of withdrawn) {
        await this.#runtime.removeRuntimeApiKey(id);
        this.#keyed.delete(id);
      }
      for (const id of offered) {
        const key = this.#credentials.key(id);
        if (key === undefined) {
          await this.#runtime.removeRuntimeApiKey(id);
          this.#keyed.delete(id);
        } else {
          await this.#runtime.setRuntimeApiKey(id, key);
          this.#keyed.add(id);
        }
      }
    });
    this.#synchronized = sync;
    if (this.#remoteCatalog !== undefined && !this.#lifecycle.signal.aborted) {
      void sync.then(
        () => {
          if (this.#synchronized === sync && !this.#lifecycle.signal.aborted) {
            void this.refreshCatalog();
          }
        },
        (error: unknown) => {
          this.#remoteCatalog?.log?.(`credential synchronization failed: ${describeError(error)}`);
        },
      );
    }
  }

  /**
   * Refreshes remote model catalogs for all configured built-in providers and notifies `onChange`
   * when any offered model list changes. Never throws on transient network failures.
   */
  async refreshCatalog(options: { readonly force?: boolean } = {}): Promise<void> {
    const remote = this.#remoteCatalog;
    if (remote === undefined || this.#isDisposed()) return;
    await this.#synchronized;
    if (this.#isDisposed()) return;
    const providers = this.#refreshableProviders();
    if (providers.length === 0) return;

    const providersKey = providers.join("\0");
    if (
      options.force !== true &&
      this.#activeRefresh !== undefined &&
      this.#activeRefresh.providersKey === providersKey
    ) {
      return this.#activeRefresh.promise;
    }

    this.#cancelRefresh();
    const controller = new AbortController();
    const signal = AbortSignal.any([this.#lifecycle.signal, controller.signal]);
    const before = this.#catalogSignature(providers);
    const run = (async () => {
      try {
        const result = await this.#runtime.refresh({
          allowNetwork: true,
          providers,
          ...(options.force === true ? { force: true } : {}),
          signal,
        });
        if (signal.aborted) return;
        for (const [providerId, error] of result.errors) {
          remote.log?.(`model catalog refresh failed for ${providerId}: ${describeError(error)}`);
        }
        if (this.#catalogSignature(providers) !== before) {
          remote.log?.(`model catalog updated for ${providers.join(", ")}`);
          remote.onChange?.();
        }
      } catch (error: unknown) {
        if (!signal.aborted) {
          remote.log?.(`model catalog refresh failed: ${describeError(error)}`);
        }
      } finally {
        if (this.#activeRefresh?.controller === controller) {
          this.#activeRefresh = undefined;
        }
      }
    })();
    this.#activeRefresh = { providersKey, controller, promise: run };
    return run;
  }

  /** Aborts any in-flight catalog refresh and stops periodic revalidation. */
  dispose(): void {
    this.#lifecycle.abort();
    if (this.#refreshTimer !== undefined) {
      clearInterval(this.#refreshTimer);
      this.#refreshTimer = undefined;
    }
    this.#cancelRefresh();
  }

  #isDisposed(): boolean {
    return this.#lifecycle.signal.aborted;
  }

  #cancelRefresh(): void {
    if (this.#activeRefresh === undefined) return;
    this.#activeRefresh.controller.abort();
    this.#activeRefresh = undefined;
  }

  #refreshableProviders(): string[] {
    return this.#credentials
      .offered()
      .filter((provider) => this.#refreshed.has(provider.id) && this.#credentials.has(provider.id))
      .map((provider) => provider.id);
  }

  #catalogSignature(providers: readonly string[]): string {
    return JSON.stringify(providers.map((id) => this.models(id)));
  }

  /** Brings pi's registered endpoints in line with the endpoints the shell handed over. */
  #registerEndpoints(): void {
    const endpoints = new Map(
      this.#credentials.endpoints().map((endpoint) => [endpoint.id, endpoint]),
    );
    for (const id of this.#registered.keys()) {
      if (!endpoints.has(id)) {
        this.#runtime.unregisterProvider(id);
        this.#registered.delete(id);
      }
    }
    for (const endpoint of endpoints.values()) {
      const definition = JSON.stringify(endpoint);
      if (this.#registered.get(endpoint.id) === definition) continue;
      if (this.#registered.has(endpoint.id)) this.#runtime.unregisterProvider(endpoint.id);
      this.#runtime.registerProvider(endpoint.id, endpointProvider(endpoint));
      this.#registered.set(endpoint.id, definition);
    }
  }

  providerName(providerId: string): string | undefined {
    return (
      this.#credentials.subscription(providerId)?.name ??
      this.#runtime.getProvider(providerId)?.name
    );
  }

  #models(providerId: string): readonly Model<Api>[] {
    const plan = this.#credentials.subscription(providerId);
    if (!plan) return this.#runtime.getModels(providerId);
    const models = plan.getModels();
    return plan.filterModels?.(models, this.#credentials.subscriptions?.account(plan.id)) ?? models;
  }

  models(providerId: string): ModelInfo[] {
    return this.#models(providerId).map((model) => modelInfo(model, providerId));
  }

  model(providerId: string, modelId: string): ModelInfo | undefined {
    const model = this.#models(providerId).find((m) => m.id === modelId);
    return model === undefined ? undefined : modelInfo(model, providerId);
  }

  #piModel(choice: { readonly provider: string; readonly id: string }): Model<Api> {
    const model = this.#models(choice.provider).find((m) => m.id === choice.id);
    if (model === undefined) {
      throw new Error(`pi has no model ${choice.id} of provider ${choice.provider}.`);
    }
    return model;
  }

  /**
   * Fails unless the reader's credential for `providerId` is set on pi. Without one, pi would look
   * for a key in the environment, which the reader never handed to Margent.
   */
  #requireCredential(providerId: string): void {
    if (!this.#credentials.has(providerId)) {
      const name = this.providerName(providerId) ?? providerId;
      throw new MissingCredentialError(
        this.#credentials.subscription(providerId)
          ? `Sign in to ${name} again in model settings.`
          : `No API key is set for ${name}.`,
      );
    }
  }

  async complete(request: CompletionRequest): Promise<CompletionOutcome> {
    try {
      await this.#synchronized;
      this.#requireCredential(request.model.provider);
    } catch (error) {
      if (error instanceof MissingCredentialError)
        return { kind: "failed", message: error.message };
      throw error;
    }
    const runtime = this.#credentials.subscription(request.model.provider)
      ? this.#subscriptionRuntime
      : this.#runtime;
    if (!runtime) throw new MissingCredentialError("Sign in again in model settings.");
    return complete(runtime, this.#piModel(request.model), request);
  }

  async startSession(options: SessionOptions): Promise<ReadingSession> {
    const provider = options.model.provider;
    const plan = this.#credentials.subscription(provider);
    const account = plan ? this.#credentials.subscriptions?.session(plan.id) : undefined;
    const snapshot = () => {
      this.#requireCredential(provider);
      const key = this.#credentials.key(provider);
      const model = this.#models(provider).find((m) => m.id === options.model.id);
      if (model === undefined) throw new ProviderError("The model is no longer available.");
      return {
        key,
        model,
        endpoint: this.#credentials.endpoints().find((candidate) => candidate.id === provider),
      };
    };
    let current = snapshot();
    // Each session owns its credential resolver while sharing `this.#modelsStore`, so
    // `setRuntimeApiKey` restores any refreshed remote catalog for `provider` without network I/O.
    // Edits affect the next turn, while tools, retries, and compaction in the current turn keep
    // the original endpoint and key.
    const runtime = await ModelRuntime.create({
      credentials: account?.store ?? new InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: plan ? new InMemoryModelsStore() : this.#modelsStore,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    const refreshed = this.#refreshed.get(provider);
    if (plan) {
      runtime.registerNativeProvider(plan);
      await runtime.refresh({ allowNetwork: false, providers: [plan.id] });
    } else if (refreshed !== undefined) {
      runtime.registerNativeProvider(withLatestCatalog(refreshed, this.#remoteCatalog ?? {}));
      // Registration refreshes in the background, which could cancel the restoration that
      // `setRuntimeApiKey` runs below; this refresh starts after that one and awaits its outcome.
      await runtime.refresh({ allowNetwork: false, providers: [provider] });
    } else {
      const native = this.#runtime.getRegisteredNativeProvider(provider);
      if (native !== undefined) runtime.registerNativeProvider(native);
    }
    if (current.endpoint !== undefined)
      runtime.registerProvider(provider, endpointProvider(current.endpoint));
    if (current.key !== undefined) await runtime.setRuntimeApiKey(provider, current.key);
    const tools = options.tools.map((tool) =>
      defineTool({
        name: tool.name,
        label: tool.label,
        description: tool.description,
        parameters: tool.parameters,
        execute: async (_toolCallId, parameters, signal) => {
          const result = await tool.execute(parameters, signal);
          if (result.isError === true) throw new Error(result.text);
          return { content: [{ type: "text", text: result.text }], details: {} };
        },
      }),
    );
    const manager = SessionManager.inMemory(WORKING_DIRECTORY);
    const restoredIds = new Map<string, string>();
    const messageIds = new WeakMap<object, string>();
    for (const entry of options.history) {
      if (entry.role === "summary") {
        manager.appendCompaction(entry.text, null, 0);
        continue;
      }
      const timestamp = Date.now();
      const message =
        entry.role === "reader"
          ? { role: "user" as const, content: entry.text, timestamp }
          : {
              role: "assistant" as const,
              content: [{ type: "text" as const, text: entry.text }],
              api: current.model.api,
              provider: current.model.provider,
              model: current.model.id,
              usage: zeroUsage(),
              stopReason: "stop" as const,
              timestamp,
            };
      const entryId = manager.appendMessage(message);
      if (entry.id !== undefined) restoredIds.set(entryId, entry.id);
    }
    const initialThinking =
      resolveModelThinkingLevel(current.model, options.thinkingLevel) ?? "off";
    const { session } = await createAgentSession({
      cwd: WORKING_DIRECTORY,
      model: current.model,
      thinkingLevel: initialThinking,
      modelRuntime: runtime,
      settingsManager: SettingsManager.inMemory({
        thinkingBudgets: SESSION_THINKING_BUDGETS,
        compaction: {
          reserveTokens: Math.min(16384, Math.floor(current.model.contextWindow / 4)),
          keepRecentTokens: Math.min(20000, Math.floor(current.model.contextWindow / 3)),
        },
      }),
      resourceLoader: new ReadingResourceLoader(options.systemPrompt),
      sessionManager: manager,
      // An allowlist: only the reading tools are active, and pi's read, bash, edit, and write are
      // neither active nor sent to the model.
      tools: tools.map((tool) => tool.name),
      customTools: tools,
    });
    const listeners = new Set<(event: SessionEvent) => void>();
    const emit = (event: SessionEvent): void => {
      for (const listener of listeners) listener(event);
    };
    let lastAnswer = "";
    let lastResponse: AssistantMessage | undefined;
    let turn: Parameters<ReadingSession["prompt"]>[1];
    let pendingSummary: string | undefined;
    session.subscribe((event) => {
      switch (event.type) {
        case "message_start":
          if (event.message.role === "assistant") emit({ type: "assistantStart" });
          break;
        case "message_update":
          if (event.assistantMessageEvent.type === "text_delta") {
            emit({ type: "text", text: event.assistantMessageEvent.delta });
          }
          break;
        case "message_end":
          if (event.message.role === "user" && turn !== undefined) {
            messageIds.set(event.message, turn.readerId);
          } else if (event.message.role === "assistant") {
            lastResponse = event.message;
            options.onUsage(callUsageFor(options.model, event.message.usage), "conversation");
            if (event.message.stopReason === "stop" || event.message.stopReason === "length") {
              lastAnswer = textOf(event.message);
              if (turn !== undefined) {
                messageIds.set(event.message, turn.agentId);
                if (pendingSummary !== undefined) {
                  emit({ type: "compacted", summary: pendingSummary, keptFrom: turn.agentId });
                  pendingSummary = undefined;
                }
              }
            }
          }
          break;
        case "compaction_end": {
          const result = event.result;
          if (result === undefined) break;
          if (result.usage !== undefined) {
            options.onUsage(callUsageFor(options.model, result.usage), "compaction");
          }
          const branch = manager.getBranch();
          const from = branch.findIndex((entry) => entry.id === result.firstKeptEntryId);
          if (from === -1) break;
          const keptFrom = branch.slice(from).flatMap((entry) => {
            if (entry.type !== "message") return [];
            const id = restoredIds.get(entry.id) ?? messageIds.get(entry.message);
            return id === undefined ? [] : [id];
          })[0];
          // A cut during overflow recovery can keep only tool traffic until the retry answers.
          pendingSummary = keptFrom === undefined ? result.summary : undefined;
          if (keptFrom !== undefined)
            emit({ type: "compacted", summary: result.summary, keptFrom });
          break;
        }
        case "tool_execution_start":
          emit({ type: "toolCall", name: event.toolName, parameters: event.args });
          break;
        case "tool_execution_end":
          emit({
            type: "toolResult",
            name: event.toolName,
            result: { text: resultText(event.result), isError: event.isError },
          });
          break;
        case "agent_end":
          emit({ type: "turnEnded" });
          break;
        default:
          break;
      }
    });
    return {
      prompt: async (text, nextTurn) => {
        const next = snapshot();
        account?.beginTurn();
        if (
          JSON.stringify(current.endpoint) !== JSON.stringify(next.endpoint) &&
          next.endpoint !== undefined
        ) {
          runtime.unregisterProvider(provider);
          runtime.registerProvider(provider, endpointProvider(next.endpoint));
        }
        if (current.key !== next.key && next.key !== undefined)
          await runtime.setRuntimeApiKey(provider, next.key);
        if (current.model !== next.model) {
          if (current.endpoint === undefined) {
            await runtime.refresh({ allowNetwork: false, providers: [next.model.provider] });
          }
          await session.setModel(next.model);
          session.settingsManager.applyOverrides({
            compaction: {
              reserveTokens: Math.min(16384, Math.floor(next.model.contextWindow / 4)),
              keepRecentTokens: Math.min(20000, Math.floor(next.model.contextWindow / 3)),
            },
          });
        }
        current = next;
        // Apply per-turn thinking level AFTER `session.setModel`, which resets thinking level for
        // the new model, and restore the session baseline on turns that omit an override.
        const turnThinking =
          resolveModelThinkingLevel(
            current.model,
            nextTurn?.thinkingLevel ?? options.thinkingLevel,
          ) ?? "off";
        if (session.thinkingLevel !== turnThinking) {
          session.setThinkingLevel(turnThinking);
        }
        const signal = nextTurn?.signal;
        signal?.throwIfAborted();
        turn = nextTurn;
        lastAnswer = "";
        lastResponse = undefined;
        pendingSummary = undefined;
        const abort = () => {
          void session.abort();
        };
        signal?.addEventListener("abort", abort, { once: true });
        try {
          await session.prompt(text);
          await session.waitForIdle();
          signal?.throwIfAborted();
          const response = lastResponse as AssistantMessage | undefined;
          if (response?.stopReason === "error" || response?.stopReason === "aborted") {
            throw new ProviderError(
              response.errorMessage ?? "The provider did not finish the request.",
            );
          }
        } finally {
          signal?.removeEventListener("abort", abort);
          turn = undefined;
        }
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      lastAnswer: () => lastAnswer,
      complete: (request) => complete(runtime, current.model, request),
      abort: () => session.abort(),
      dispose: () => {
        listeners.clear();
        session.dispose();
      },
    };
  }
}

async function complete(
  runtime: ModelRuntime,
  model: Model<Api>,
  request: CompletionRequest,
): Promise<CompletionOutcome> {
  const inputTokens = estimatePiInputTokens(request.systemPrompt, request.prompt);
  const budget = resolveCompletionBudget(
    model,
    request.maxAnswerTokens,
    request.reasoning,
    inputTokens,
  );
  let observedMaxTokens: number | undefined;
  const stream = runtime.streamSimple(
    model,
    {
      systemPrompt: request.systemPrompt,
      messages: [{ role: "user", content: request.prompt, timestamp: Date.now() }],
    },
    {
      maxTokens: budget.maxTokens,
      ...(budget.reasoning === undefined
        ? {}
        : { reasoning: budget.reasoning, thinkingBudgets: budget.thinkingBudgets }),
      signal: request.signal,
      sessionId: request.cacheKey,
      timeoutMs: 120_000,
      onPayload: (payload) => {
        const limit = extractPayloadMaxTokens(payload);
        if (limit !== undefined) observedMaxTokens = limit;
        return undefined;
      },
    },
  );
  for await (const event of stream) {
    if (event.type === "text_delta") request.onText(event.delta);
  }
  const message = await stream.result();
  const usage = callUsageFor(request.model, message.usage);
  switch (message.stopReason) {
    case "aborted":
      return { kind: "cancelled", usage };
    case "error":
      return {
        kind: "failed",
        message: message.errorMessage ?? "The provider ended the request with an error.",
        usage,
      };
    default:
      return {
        kind: "completed",
        text: textOf(message),
        usage,
        cutOff: message.stopReason === "length",
        maxTokens: observedMaxTokens ?? budget.effectiveMaxTokens,
      };
  }
}

/**
 * pi's provider for an endpoint. An endpoint's prices are unknown, so its calls cost nothing in
 * the usage records. The request uses the parts of the Chat Completions API that servers which
 * imitate it accept most widely: the `system` role, `max_tokens`, and no `store` field.
 *
 * Every model counts as a reasoning model, whose reasoning uses up `max_tokens` before the answer
 * starts, so each call asks for room for both. A model that does not reason leaves that room
 * unused. No parameter about reasoning is sent, because some servers refuse a request that has one.
 */
function endpointProvider(endpoint: Endpoint): Parameters<ModelRuntime["registerProvider"]>[1] {
  return {
    name: endpoint.name,
    baseUrl: endpoint.baseUrl,
    api: "openai-completions",
    authHeader: true,
    models: endpoint.models.map((model) => ({
      id: model.id,
      name: model.id,
      api: "openai-completions",
      input: ["text"],
      reasoning: true,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        thinkingFormat: "openai",
        maxTokensField: "max_tokens",
      },
    })),
  };
}

function modelInfo(model: Model<Api>, provider: string): ModelInfo {
  return {
    provider,
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  };
}

function callUsageFor(model: { provider: string; id: string }, usage: Usage): CallUsage {
  return {
    provider: model.provider,
    model: model.id,
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    ...(usage.reasoning !== undefined && usage.reasoning > 0 ? { reasoning: usage.reasoning } : {}),
    cost: usage.cost.total,
  };
}

function zeroUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function textOf(message: AssistantMessage): string {
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function resultText(result: unknown): string {
  const content = (result as { content?: unknown } | undefined)?.content;
  return Array.isArray(content)
    ? content
        .map((part: unknown) =>
          typeof part === "object" && part !== null && "text" in part ? String(part.text) : "",
        )
        .join("")
    : "";
}
