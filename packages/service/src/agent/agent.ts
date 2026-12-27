// The agent's configuration: the offered providers with their credentials, and the model that
// operations use. The offered providers are the built-in ones and the endpoints the reader added
// in the shell, which `Credentials` holds.

import {
  DEFAULT_TOKEN_BUDGET_TIER,
  assistanceLevel,
  type AgentStatus,
  type ModelChoice,
  type TokenBudgetTier,
} from "@margent/protocol";
import type { Installation } from "../library/installation.js";
import type { Credentials } from "./credentials.js";
import type { AgentRuntime, ModelInfo } from "./runtime.js";

export class AgentSettings {
  readonly #runtime: AgentRuntime;
  readonly #credentials: Credentials;
  readonly #installation: Installation;

  constructor(options: {
    readonly runtime: AgentRuntime;
    readonly credentials: Credentials;
    readonly installation: Installation;
  }) {
    this.#runtime = options.runtime;
    this.#credentials = options.credentials;
    this.#installation = options.installation;
  }

  /**
   * The model operations use: the reader's choice while its provider has a credential, otherwise
   * the default model of the first offered provider with a credential, or undefined when no
   * provider has one.
   */
  model(): ModelInfo | undefined {
    const chosen = this.#installation.model;
    if (chosen !== null && this.#credentials.has(chosen.provider)) {
      const model = this.#runtime.model(chosen.provider, chosen.id);
      if (model !== undefined) return model;
    }
    for (const provider of this.#credentials.offered()) {
      if (!this.#credentials.has(provider.id)) continue;
      const model = this.#runtime.model(provider.id, provider.defaultModel);
      if (model !== undefined) return model;
      if (provider.subscription) {
        const first = this.#runtime.models(provider.id)[0];
        if (first) return first;
      }
    }
    return undefined;
  }

  /** Current fallback token budget tier (`"medium"` by default). */
  tokenBudget(): TokenBudgetTier {
    return this.#installation.settings.budget.tokenBudget ?? DEFAULT_TOKEN_BUDGET_TIER;
  }

  assistance() {
    return assistanceLevel(this.#installation.settings.budget);
  }

  status(): AgentStatus {
    const model = this.model();
    const chosen = this.#installation.model;
    const offered = this.#credentials.offered();
    const names = offered.map(
      ({ id, name, endpoint }) => name ?? endpoint?.name ?? this.#runtime.providerName(id) ?? id,
    );
    const used = new Set<string>();
    const label = (name: string, url?: string) => {
      const base =
        url && names.indexOf(name) !== names.lastIndexOf(name) ? name + " · " + url : name;
      let value = base;
      for (let number = 2; used.has(value); number++) value = `${base} (${String(number)})`;
      used.add(value);
      return value;
    };
    return {
      providers: offered.map(({ id, endpoint, subscription }, i) => ({
        id,
        name: label(names[i] ?? id, endpoint?.baseUrl),
        ...(subscription ? { subscription: true } : {}),
        hasCredential: this.#credentials.has(id),
        agreed: this.#credentials.agreed(id),
        ...(endpoint === undefined ? {} : { endpoint: { baseUrl: endpoint.baseUrl } }),
      })),
      model: model === undefined ? null : { provider: model.provider, id: model.id },
      chosen: chosen === null ? null : { ...chosen },
      models: offered
        .filter(({ id }) => this.#credentials.has(id))
        .flatMap(({ id }) =>
          this.#runtime.models(id).map((info) => ({
            provider: info.provider,
            id: info.id,
            name: info.name,
            contextWindow: info.contextWindow,
          })),
        ),
      refusedEndpoints: this.#credentials
        .refused()
        .map(({ id, name, problem }) => ({ id, name, problem })),
    };
  }

  /**
   * Stores the reader's choice of model. Returns false, storing nothing, for a model the runtime
   * does not know or a provider that is not offered.
   */
  async setModel(model: ModelChoice | null): Promise<boolean> {
    if (
      model !== null &&
      (!this.#credentials.offered().some((provider) => provider.id === model.provider) ||
        this.#runtime.model(model.provider, model.id) === undefined)
    ) {
      return false;
    }
    await this.#installation.setModel(model);
    return true;
  }

  /**
   * The built-in providers, for the shell's credentials window, which keeps the endpoints the
   * reader added itself.
   */
  providers(): { id: string; name: string; subscription?: boolean }[] {
    return this.#credentials
      .offered()
      .filter((provider) => provider.endpoint === undefined)
      .map(({ id, name, subscription }) => ({
        id,
        name: name ?? this.#runtime.providerName(id) ?? id,
        ...(subscription ? { subscription: true } : {}),
      }));
  }
}
