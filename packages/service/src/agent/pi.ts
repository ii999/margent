// The agent runtime's adapter for pi, embedded as a library.
//
// pi would otherwise discover settings, credentials, model definitions, extensions, skills, prompt
// templates, and instruction files in `~/.pi/agent` and in the working directory, and write
// sessions and model catalogs there. The adapter supplies every one of those inputs itself: a
// model runtime whose credentials and model catalogs are held in memory, credentials set
// explicitly so pi never falls back to environment variables, in-memory settings, a resource
// loader that discovers nothing, an in-memory session manager, and a working directory that
// reveals nothing about the reader, because pi appends it to every system prompt.

import {
  InMemoryCredentialStore,
  InMemoryModelsStore,
  type Api,
  type AssistantMessage,
  type Model,
  type Provider,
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
import type { Credentials } from "./credentials.js";
import type { Endpoint } from "./providers.js";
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

const COMPACTION_EXTENSION = "<interleaf-compaction>";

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

export interface PiRuntimeOptions {
  readonly credentials: Credentials;
  /** Providers to register in addition to pi's built-in ones, such as a scripted one in tests. */
  readonly providers?: readonly Provider[];
}

export class PiRuntime implements AgentRuntime {
  readonly #runtime: ModelRuntime;
  readonly #credentials: Credentials;
  /** The endpoints registered with pi, with the definition each was registered with. */
  readonly #registered = new Map<string, string>();
  /** The providers whose key is set on pi. */
  readonly #keyed = new Set<string>();
  /** The last change of credentials, which the next model call waits for. */
  #synchronized: Promise<void> = Promise.resolve();

  private constructor(runtime: ModelRuntime, options: PiRuntimeOptions) {
    this.#runtime = runtime;
    this.#credentials = options.credentials;
    this.#synchronize();
    options.credentials.onChange(() => {
      this.#synchronize();
    });
  }

  static async create(options: PiRuntimeOptions): Promise<PiRuntime> {
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new InMemoryModelsStore(),
    });
    for (const provider of options.providers ?? []) {
      runtime.registerNativeProvider(provider);
    }
    return new PiRuntime(runtime, options);
  }

  /**
   * Registers the endpoints at once, so that their models are known as soon as the credentials
   * change, then sets the key of every offered provider that has one and removes the others.
   */
  #synchronize(): void {
    this.#registerEndpoints();
    this.#synchronized = this.#synchronized.then(async () => {
      // Read when this pass runs, after the passes before it have set their keys, so that a
      // provider withdrawn while an earlier pass was setting its key loses that key here.
      const offered = this.#credentials.offered().map((provider) => provider.id);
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
    return this.#runtime.getProvider(providerId)?.name;
  }

  models(providerId: string): ModelInfo[] {
    return this.#runtime.getModels(providerId).map(modelInfo);
  }

  model(providerId: string, modelId: string): ModelInfo | undefined {
    const model = this.#runtime.getModel(providerId, modelId);
    return model === undefined ? undefined : modelInfo(model);
  }

  #piModel(choice: { readonly provider: string; readonly id: string }): Model<Api> {
    const model = this.#runtime.getModel(choice.provider, choice.id);
    if (model === undefined) {
      throw new Error(`pi has no model ${choice.id} of provider ${choice.provider}.`);
    }
    return model;
  }

  /**
   * Fails unless the reader's credential for `providerId` is set on pi. Without one, pi would look
   * for a key in the environment, which the reader never handed to Interleaf.
   */
  async #requireCredential(providerId: string): Promise<void> {
    await this.#synchronized;
    if (!this.#credentials.has(providerId)) {
      const name = this.providerName(providerId) ?? providerId;
      throw new MissingCredentialError(`No API key is set for ${name}.`);
    }
  }

  async complete(request: CompletionRequest): Promise<CompletionOutcome> {
    try {
      await this.#requireCredential(request.model.provider);
    } catch (error) {
      if (error instanceof MissingCredentialError)
        return { kind: "failed", message: error.message };
      throw error;
    }
    return complete(this.#runtime, this.#piModel(request.model), request);
  }

  async startSession(options: SessionOptions): Promise<ReadingSession> {
    const provider = options.model.provider;
    const snapshot = () => {
      const key = this.#credentials.key(provider);
      if (key === undefined) {
        throw new MissingCredentialError(
          `No API key is set for ${this.providerName(provider) ?? provider}.`,
        );
      }
      const model = this.#runtime.getModel(provider, options.model.id);
      if (model === undefined) throw new ProviderError("The model is no longer available.");
      return {
        key,
        model,
        endpoint: this.#credentials.endpoints().find((candidate) => candidate.id === provider),
      };
    };
    let current = snapshot();
    // Each session owns its credential resolver. Edits affect the next turn, while tools,
    // retries, and compaction in the current turn keep the original endpoint and key.
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new InMemoryModelsStore(),
      refreshOnCreate: false,
    });
    const native = this.#runtime.getRegisteredNativeProvider(provider);
    if (native !== undefined) runtime.registerNativeProvider(native);
    if (current.endpoint !== undefined)
      runtime.registerProvider(provider, endpointProvider(current.endpoint));
    await runtime.setRuntimeApiKey(provider, current.key);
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
              provider,
              model: current.model.id,
              usage: zeroUsage(),
              stopReason: "stop" as const,
              timestamp,
            };
      const entryId = manager.appendMessage(message);
      if (entry.id !== undefined) restoredIds.set(entryId, entry.id);
    }
    const { session } = await createAgentSession({
      cwd: WORKING_DIRECTORY,
      model: current.model,
      thinkingLevel: "off",
      modelRuntime: runtime,
      settingsManager: SettingsManager.inMemory({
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
            options.onUsage(callUsage(event.message), "conversation");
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
            options.onUsage(callUsageFor(current.model, result.usage), "compaction");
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
        if (
          JSON.stringify(current.endpoint) !== JSON.stringify(next.endpoint) &&
          next.endpoint !== undefined
        ) {
          runtime.unregisterProvider(provider);
          runtime.registerProvider(provider, endpointProvider(next.endpoint));
        }
        if (current.key !== next.key) await runtime.setRuntimeApiKey(provider, next.key);
        if (current.model !== next.model) {
          await session.setModel(next.model);
          session.settingsManager.applyOverrides({
            compaction: {
              reserveTokens: Math.min(16384, Math.floor(next.model.contextWindow / 4)),
              keepRecentTokens: Math.min(20000, Math.floor(next.model.contextWindow / 3)),
            },
          });
        }
        current = next;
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
  const stream = runtime.streamSimple(
    model,
    {
      systemPrompt: request.systemPrompt,
      messages: [{ role: "user", content: request.prompt, timestamp: Date.now() }],
    },
    {
      maxTokens: Math.min(request.maxTokens, model.maxTokens),
      signal: request.signal,
      sessionId: request.cacheKey,
      timeoutMs: 120_000,
    },
  );
  for await (const event of stream) {
    if (event.type === "text_delta") request.onText(event.delta);
  }
  const message = await stream.result();
  const usage = callUsage(message);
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
      };
  }
}

/**
 * pi's provider for an endpoint. An endpoint's prices are unknown, so its calls cost nothing in
 * the usage records. The request uses the parts of the Chat Completions API that servers which
 * imitate it accept most widely: the `system` role, `max_tokens`, and no `store` field.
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
      reasoning: false,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: "max_tokens" },
    })),
  };
}

function modelInfo(model: Model<Api>): ModelInfo {
  return {
    provider: model.provider,
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  };
}

function callUsage(message: AssistantMessage): CallUsage {
  return callUsageFor({ provider: message.provider, id: message.model }, message.usage);
}

function callUsageFor(model: { provider: string; id: string }, usage: Usage): CallUsage {
  return {
    provider: model.provider,
    model: model.id,
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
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
