// The runtime interface of the agent: single model calls for short operations, and agent sessions
// with the reading tools for conversations and long tasks.
//
// The rest of the service reaches models only through this interface, so the component that runs
// the model loop can be replaced. `PiRuntime` in pi.ts is its adapter.

import type { TSchema } from "typebox";

export interface ModelInfo {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  /** The context window in tokens. */
  readonly contextWindow: number;
  /** The largest number of output tokens one call may produce. */
  readonly maxTokens: number;
}

/** The tokens and cost of one model call. */
export interface CallUsage {
  readonly provider: string;
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** In US dollars. */
  readonly cost: number;
}

export interface CompletionRequest {
  readonly model: { readonly provider: string; readonly id: string };
  /** The stable part of the context, which providers cache between calls with the same key. */
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly maxTokens: number;
  /** Identifies calls that share `systemPrompt`, for providers that cache by session. */
  readonly cacheKey: string;
  readonly signal: AbortSignal;
  /** Receives each portion of the text as it arrives. */
  readonly onText: (text: string) => void;
}

/**
 * How a model call ended. `usage` is present whenever the provider reported it, including for a
 * call that failed or was cancelled after the provider began to answer.
 */
export type CompletionOutcome =
  | {
      readonly kind: "completed";
      readonly text: string;
      readonly usage: CallUsage;
      /** Whether the answer stopped at the output limit, so that its text may be incomplete. */
      readonly cutOff: boolean;
    }
  | { readonly kind: "failed"; readonly message: string; readonly usage?: CallUsage }
  | { readonly kind: "cancelled"; readonly usage?: CallUsage };

/** What a reading tool returns to the model. An error result tells the model what to correct. */
export interface ToolResult {
  readonly text: string;
  readonly isError?: boolean;
}

export interface ReadingTool<Parameters = unknown> {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  /** The JSON Schema of the tool's parameters. */
  readonly parameters: TSchema;
  execute(parameters: Parameters, signal: AbortSignal | undefined): Promise<ToolResult>;
}

export type HistoryEntry =
  | { readonly id?: string; readonly role: "reader" | "agent"; readonly text: string }
  | {
      readonly role: "summary";
      readonly text: string;
      readonly keptFrom?: string;
      readonly summarizedIds?: readonly string[];
    };

export interface SessionOptions {
  readonly model: { readonly provider: string; readonly id: string };
  readonly systemPrompt: string;
  readonly tools: readonly ReadingTool[];
  readonly history: readonly HistoryEntry[];
  /** Called after every model call of the session. */
  readonly onUsage: (usage: CallUsage, operation: "conversation" | "compaction") => void;
}

/** An event of a session, for the parts of the service that display it. */
export type SessionEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "toolCall"; readonly name: string; readonly parameters: unknown }
  | { readonly type: "toolResult"; readonly name: string; readonly result: ToolResult }
  | { readonly type: "compacted"; readonly summary: string; readonly keptFrom: string }
  | { readonly type: "turnEnded" };

export interface ReadingSession {
  /** Sends the reader's message and resolves when the agent has finished its turn. */
  prompt(
    text: string,
    turn?: { readonly readerId: string; readonly agentId: string; readonly signal: AbortSignal },
  ): Promise<void>;
  subscribe(listener: (event: SessionEvent) => void): () => void;
  /** The text of the agent's last answer. */
  lastAnswer(): string;
  /** Completes an isolated request with the model and credential snapshot of the current turn. */
  complete(request: CompletionRequest): Promise<CompletionOutcome>;
  abort(): Promise<void>;
  dispose(): void;
}

export interface AgentRuntime {
  /** The display name of a provider. */
  providerName(providerId: string): string | undefined;
  /** The models of a provider, in the catalog's order. */
  models(providerId: string): ModelInfo[];
  model(providerId: string, modelId: string): ModelInfo | undefined;
  complete(request: CompletionRequest): Promise<CompletionOutcome>;
  startSession(options: SessionOptions): Promise<ReadingSession>;
}

export class MissingCredentialError extends Error {
  override name = "MissingCredentialError";
}

export class ProviderError extends Error {
  override name = "ProviderError";
}
