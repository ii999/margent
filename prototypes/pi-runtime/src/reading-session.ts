// Builds pi agent sessions the way the Interleaf service would: no built-in
// coding tools, the reading tools registered in their place, and every
// input that pi would otherwise discover on disk (resources, settings,
// credentials, custom models) supplied by the service.

import {
  InMemoryCredentialStore,
  InMemoryModelsStore,
  type Api,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createExtensionRuntime,
  defineTool,
  ModelRuntime,
  SettingsManager,
  type AgentSession,
  type LoadExtensionsResult,
  type ResourceLoader,
  type SessionManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/**
 * A resource loader that discovers nothing. The service passes the system
 * prompt; there are no extensions, skills, prompt templates, themes, or
 * context files, whatever exists under the home directory or the working
 * directory.
 */
export class ReadingResourceLoader implements ResourceLoader {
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

  // pi calls this when an extension contributes resource paths. This loader
  // loads no extensions, so a call with paths means something unexpected
  // registered resources.
  extendResources(paths: Parameters<ResourceLoader["extendResources"]>[0]): void {
    const count =
      (paths.skillPaths?.length ?? 0) +
      (paths.promptPaths?.length ?? 0) +
      (paths.themePaths?.length ?? 0);
    if (count > 0) {
      throw new Error(`ReadingResourceLoader received ${String(count)} extension resource paths`);
    }
  }

  reload(): Promise<void> {
    return Promise.resolve();
  }
}

export interface BookBlock {
  id: string;
  text: string;
}

export interface ReadBlockCall {
  blockId: string;
  startedAt: number;
  endedAt: number;
}

/** The reading tool used by the prototypes: returns the text of one block. */
export function createReadBlockTool(
  blocks: ReadonlyMap<string, BookBlock>,
  calls: ReadBlockCall[],
  delayMs = 0,
): ToolDefinition {
  return defineTool({
    name: "read_block",
    label: "Read block",
    description: "Return the text of one block of the open book.",
    parameters: Type.Object({
      blockId: Type.String({ description: "Identifier of the block to read" }),
    }),
    execute: async (_toolCallId, params) => {
      const startedAt = performance.now();
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      const block = blocks.get(params.blockId);
      calls.push({ blockId: params.blockId, startedAt, endedAt: performance.now() });
      if (block === undefined) {
        throw new Error(`No block with id ${params.blockId}`);
      }
      return { content: [{ type: "text", text: block.text }], details: { blockId: block.id } };
    },
  });
}

export interface ServiceModelRuntimeOptions {
  /** Providers the service registers in addition to pi's built-in ones. */
  providers?: Provider[];
  /** API keys by provider id, as the service reads them from the platform's secure store. */
  apiKeys: Record<string, string>;
}

/**
 * The model runtime the service creates once and shares between sessions:
 * credentials and model catalogs held in memory, no `models.json`, and the
 * reader's keys set explicitly.
 */
export async function createServiceModelRuntime(
  options: ServiceModelRuntimeOptions,
): Promise<ModelRuntime> {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStore: new InMemoryModelsStore(),
  });
  for (const provider of options.providers ?? []) {
    runtime.registerNativeProvider(provider);
  }
  for (const [providerId, apiKey] of Object.entries(options.apiKeys)) {
    await runtime.setRuntimeApiKey(providerId, apiKey);
  }
  return runtime;
}

export interface ReadingSessionOptions {
  modelRuntime: ModelRuntime;
  model: Model<Api>;
  systemPrompt: string;
  sessionManager: SessionManager;
  tools: ToolDefinition[];
  /** Directory reported to the model as the working directory. */
  cwd: string;
}

export async function createReadingSession(options: ReadingSessionOptions): Promise<AgentSession> {
  const { session } = await createAgentSession({
    cwd: options.cwd,
    model: options.model,
    thinkingLevel: "off",
    modelRuntime: options.modelRuntime,
    settingsManager: SettingsManager.inMemory(),
    resourceLoader: new ReadingResourceLoader(options.systemPrompt),
    sessionManager: options.sessionManager,
    // Allowlist: only the reading tools are active; read, bash, edit, and
    // write are not.
    tools: options.tools.map((tool) => tool.name),
    customTools: options.tools,
  });
  return session;
}
