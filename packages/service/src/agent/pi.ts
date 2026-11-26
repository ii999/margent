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
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type LoadExtensionsResult,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import type { Credentials } from "./credentials.js";
import type { Endpoint } from "./providers.js";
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

/** The working directory pi reports to the model. */
const WORKING_DIRECTORY = "/";

/** A resource loader that discovers nothing and supplies the service's system prompt. */
class ReadingResourceLoader implements ResourceLoader {
  readonly #systemPrompt: string;
  readonly #extensions: LoadExtensionsResult = {
    extensions: [],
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

  // pi calls this when an extension contributes resource paths. The loader loads no extensions,
  // so a call with paths means that something unexpected registered resources.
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
    const model = this.#piModel(request.model);
    const stream = this.#runtime.streamSimple(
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
        return { kind: "completed", text: textOf(message), usage };
    }
  }

  async startSession(options: SessionOptions): Promise<ReadingSession> {
    await this.#requireCredential(options.model.provider);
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
    const { session } = await createAgentSession({
      cwd: WORKING_DIRECTORY,
      model: this.#piModel(options.model),
      thinkingLevel: "off",
      modelRuntime: this.#runtime,
      settingsManager: SettingsManager.inMemory(),
      resourceLoader: new ReadingResourceLoader(options.systemPrompt),
      sessionManager: SessionManager.inMemory(WORKING_DIRECTORY),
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
    session.subscribe((event) => {
      switch (event.type) {
        case "message_update":
          if (event.assistantMessageEvent.type === "text_delta") {
            emit({ type: "text", text: event.assistantMessageEvent.delta });
          }
          break;
        case "message_end":
          if (event.message.role === "assistant") {
            options.onUsage(callUsage(event.message));
            const text = textOf(event.message);
            if (text !== "") lastAnswer = text;
          }
          break;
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
      prompt: async (text) => {
        await this.#requireCredential(options.model.provider);
        // An endpoint the reader edited since the session started is registered anew, with its
        // current address and limits; the session follows it, and fails when the model is gone.
        const model = this.#piModel(options.model);
        const current = session.model;
        if (
          current?.baseUrl !== model.baseUrl ||
          current.id !== model.id ||
          current.contextWindow !== model.contextWindow ||
          current.maxTokens !== model.maxTokens
        ) {
          await session.setModel(model);
        }
        await session.prompt(text);
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      lastAnswer: () => lastAnswer,
      abort: () => session.abort(),
      dispose: () => {
        listeners.clear();
        session.dispose();
      },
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

/** A model call for a provider the reader has not given a credential for. */
export class MissingCredentialError extends Error {
  override name = "MissingCredentialError";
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
  const usage: Usage = message.usage;
  return {
    provider: message.provider,
    model: message.model,
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    cost: usage.cost.total,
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
