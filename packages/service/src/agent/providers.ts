// The model providers the product offers, and the model each one uses unless the reader chooses
// another.
//
// Every offered provider authenticates with a plain API key. Providers that need a cloud account's
// configuration, and pi's sign-in with a personal subscription, are not offered; docs/directions.md
// records why.

export interface OfferedProvider {
  /** The provider's ID in pi's catalog. */
  readonly id: string;
  /** The model operations use when the reader has chosen none of this provider's models. */
  readonly defaultModel: string;
}

/** In the order the settings list them; the first with a credential supplies the default model. */
export const OFFERED_PROVIDERS: readonly OfferedProvider[] = [
  { id: "anthropic", defaultModel: "claude-sonnet-5-5" },
  { id: "openai", defaultModel: "gpt-6-sol" },
  { id: "google", defaultModel: "gemini-4-argon" },
  { id: "xai", defaultModel: "grok-4.7" },
  { id: "mistral", defaultModel: "mistral-medium-latest" },
  { id: "deepseek", defaultModel: "deepseek-v4-pro" },
  { id: "moonshotai", defaultModel: "kimi-k3.1-pro" },
  { id: "zai", defaultModel: "glm-5.3" },
  { id: "groq", defaultModel: "openai/gpt-oss-120b" },
  { id: "openrouter", defaultModel: "~anthropic/claude-sonnet-latest" },
];
