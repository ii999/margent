// The model providers the product offers, and the model each one uses unless the reader chooses
// another.
//
// Subscription providers are added by shells that support interactive sign-in.

import type { Provider } from "@earendil-works/pi-ai";

export interface OfferedProvider {
  readonly subscription?: Provider;
  readonly name?: string;
  /** The provider's ID in pi's catalog, or the ID of an endpoint the reader added. */
  readonly id: string;
  /** The model operations use when the reader has chosen none of this provider's models. */
  readonly defaultModel: string;
  /** For an endpoint the reader added, its definition. */
  readonly endpoint?: Endpoint;
}

/**
 * A model endpoint that speaks the OpenAI Chat Completions API, which the reader added in the
 * shell's Model Providers window. The shell owns the definition, because its base URL decides
 * where the reader's key and text are sent.
 */
export interface Endpoint {
  /** `endpoint-` and 12 lowercase hexadecimal digits. */
  readonly id: string;
  readonly name: string;
  /** The address that `/chat/completions` is appended to, without a trailing slash. */
  readonly baseUrl: string;
  /** At least one model; the first is the endpoint's default. */
  readonly models: readonly EndpointModel[];
}

export interface EndpointModel {
  readonly id: string;
  /** In tokens. */
  readonly contextWindow: number;
  /** The most tokens a response may have. */
  readonly maxTokens: number;
}

/** The provider an endpoint is offered as. */
export function offeredEndpoint(endpoint: Endpoint): OfferedProvider {
  return { id: endpoint.id, defaultModel: endpoint.models[0]?.id ?? "", endpoint };
}

/** In the order the settings list them; the first with a credential supplies the default model. */
export const OFFERED_PROVIDERS: readonly OfferedProvider[] = [
  { id: "google", defaultModel: "gemini-4-carbon" },
  { id: "anthropic", defaultModel: "claude-sonnet-5-5" },
  { id: "openai", defaultModel: "gpt-6.2-sol" },
  { id: "xai", defaultModel: "grok-4.7" },
  { id: "mistral", defaultModel: "mistral-medium-latest" },
  { id: "deepseek", defaultModel: "deepseek-v4-pro" },
  { id: "moonshotai", defaultModel: "kimi-k3.1-pro" },
  { id: "groq", defaultModel: "openai/gpt-oss-120b" },
  { id: "openrouter", defaultModel: "~anthropic/claude-sonnet-latest" },
  { id: "kimi-coding", defaultModel: "k3.1-pro" },
  { id: "opencode-go", defaultModel: "minimax-m3" },
];
