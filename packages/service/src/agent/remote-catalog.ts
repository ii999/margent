// The newest published model catalogs for pi's built-in providers.
//
// pi.dev publishes the catalogs separately from pi's releases. For a request that identifies itself
// as pi, it answers with the newest catalog whose minimum pi version that release meets, so an
// embedded pi stops receiving new models once the minimum passes it. Margent therefore requests the
// catalogs under its own name, which returns the newest ones, and decides here which models the
// embedded pi can call: a model needs an API that its provider implements in this pi release and
// only compatibility settings that this release knows. The other models are withheld until pi is
// upgraded, because pi would ignore an unknown setting and send a malformed request.

import { setTimeout as delay } from "node:timers/promises";
import type { Api, Model, ModelsStoreEntry, Provider } from "@earendil-works/pi-ai";
import { CompatSchemasByApi } from "@earendil-works/pi-ai/providers/compat-schema";
import { getBuiltinModelDataGeneratedAt } from "@earendil-works/pi-ai/providers/model-data-generated-at";
import {
  ModelCostSchema,
  ThinkingLevelMapSchema,
} from "@earendil-works/pi-ai/providers/model-schema";
import { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter-user-models";
import { Type, type TSchema } from "typebox";
import { Compile, type Validator } from "typebox/compile";

const DEFAULT_BASE_URL = "https://pi.dev";

/** How long a downloaded catalog is used before it is checked again. */
export const CATALOG_FRESHNESS_MS = 4 * 60 * 60 * 1000;

const USER_AGENT = "Margent";
const ATTEMPTS = 3;
const ATTEMPT_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 500;

export interface LatestCatalogOptions {
  /** Base URL of the catalog service; defaults to `https://pi.dev`. */
  readonly baseUrl?: string | undefined;
  readonly log?: ((message: string) => void) | undefined;
}

/** The fields that pi reads from every chat model. Fields beyond these are passed on unchanged. */
const CatalogModel = Compile(
  Type.Object({
    id: Type.String({ minLength: 1 }),
    name: Type.String(),
    api: Type.String(),
    baseUrl: Type.String(),
    reasoning: Type.Boolean(),
    input: Type.Array(Type.String()),
    cost: Type.Unsafe(ModelCostSchema),
    contextWindow: Type.Number({ exclusiveMinimum: 0 }),
    maxTokens: Type.Number({ exclusiveMinimum: 0 }),
    thinkingLevelMap: Type.Optional(Type.Unsafe(ThinkingLevelMapSchema)),
    compat: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  }),
);

interface CompatCheck {
  readonly settings: ReadonlySet<string>;
  readonly validator: Validator;
}

const compatChecks = new Map<string, CompatCheck>(
  Object.entries(CompatSchemasByApi).map(([api, schema]) => [
    api,
    {
      settings: new Set(Object.keys(schema["properties"] as Record<string, unknown>)),
      validator: Compile(schema as TSchema),
    },
  ]),
);

function isCompatKnown(api: string, compat: Readonly<Record<string, unknown>>): boolean {
  const settings = Object.keys(compat);
  if (settings.length === 0) return true;
  const check = compatChecks.get(api);
  return (
    check !== undefined &&
    settings.every((setting) => check.settings.has(setting)) &&
    check.validator.Check(compat)
  );
}

interface Admission {
  readonly models: readonly Model<Api>[];
  /** The IDs of the models that the embedded pi cannot call. */
  readonly withheld: readonly string[];
}

/** Splits a downloaded catalog into the chat models that the embedded pi can call and the others. */
function admit(provider: Provider, body: unknown): Admission {
  if (!Array.isArray(body)) {
    throw new Error(`The model catalog for ${provider.id} is not a list of models.`);
  }
  const apis = new Set<string>([
    ...(provider.chatApis ?? []),
    ...provider.getModels().map((model) => model.api),
  ]);
  const models: Model<Api>[] = [];
  const withheld: string[] = [];
  for (const entry of body as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    if ("type" in entry && entry.type !== undefined && entry.type !== "chat") continue;
    if (
      CatalogModel.Check(entry) &&
      apis.has(entry.api) &&
      isCompatKnown(entry.api, entry.compat ?? {})
    ) {
      models.push({ ...entry, provider: provider.id } as Model<Api>);
    } else {
      withheld.push("id" in entry && typeof entry.id === "string" ? entry.id : "(no ID)");
    }
  }
  return { models, withheld };
}

type CatalogResponse =
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "catalog";
      readonly body: unknown;
      readonly lastModified: number;
      readonly etag: string | undefined;
    };

/** Downloads a provider's newest catalog, retrying failures that may pass. */
async function download(
  providerId: string,
  baseUrl: string,
  etag: string | undefined,
  signal: AbortSignal,
): Promise<CatalogResponse> {
  const url = new URL(`/api/models/providers/${encodeURIComponent(providerId)}`, baseUrl);
  url.searchParams.set("types", "chat");
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await request(url, etag, signal);
    } catch (error: unknown) {
      signal.throwIfAborted();
      if (attempt === ATTEMPTS || error instanceof RefusedRequestError) throw error;
    }
    await delay(RETRY_DELAY_MS * attempt, undefined, { signal });
  }
}

/** The catalog service refused the request, which repeating it would not change. */
class RefusedRequestError extends Error {}

async function request(
  url: URL,
  etag: string | undefined,
  signal: AbortSignal,
): Promise<CatalogResponse> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": USER_AGENT,
      ...(etag === undefined ? {} : { "if-none-match": etag }),
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]),
  });
  if (response.status === 304 && etag !== undefined) return { kind: "unchanged" };
  if (!response.ok) {
    await response.body?.cancel();
    const message = `The model catalog service answered with status ${String(response.status)}.`;
    throw response.status >= 500 || response.status === 429
      ? new Error(message)
      : new RefusedRequestError(message);
  }
  const lastModified = Date.parse(response.headers.get("last-modified") ?? "");
  return {
    kind: "catalog",
    body: await response.json(),
    lastModified: Number.isNaN(lastModified) ? 0 : lastModified,
    etag: response.headers.get("etag") ?? undefined,
  };
}

/** `overrides` replace the models of `baseline` with the same ID; the others follow them. */
function merge(
  baseline: readonly Model<Api>[],
  overrides: readonly Model<Api>[],
): readonly Model<Api>[] {
  return [...new Map([...baseline, ...overrides].map((model) => [model.id, model])).values()];
}

/** Whether a catalog is newer than the model data that the embedded pi was released with. */
function isNewerThanPi(lastModified: number | undefined): boolean {
  const generatedAt = getBuiltinModelDataGeneratedAt();
  return lastModified !== undefined && (generatedAt === undefined || lastModified > generatedAt);
}

/** The chat models of a cached entry, which holds only models that were admitted before. */
function cachedModels(
  provider: Provider,
  entry: Readonly<ModelsStoreEntry> | undefined,
): readonly Model<Api>[] {
  return (entry?.models ?? []).filter(
    (model): model is Model<Api> =>
      model.provider === provider.id && (model.type === undefined || model.type === "chat"),
  );
}

/**
 * One of pi's built-in providers, with its models brought up to date from the newest published
 * catalog. `provider` must not have restored or downloaded a catalog itself. The returned provider
 * holds the models of one model runtime; wrap `provider` again for another runtime.
 */
export function withLatestCatalog(provider: Provider, options: LatestCatalogOptions): Provider {
  return provider.id === "openrouter"
    ? withOpenRouterCatalog(provider, options)
    : withPublishedCatalog(provider, options);
}

/**
 * Downloads the newest catalog and returns the models to use from it. A withheld model that
 * `current` holds keeps that definition, so that a change of the catalog never takes a model away
 * that the embedded pi can call.
 */
async function latestModels(
  provider: Provider,
  options: LatestCatalogOptions,
  current: readonly Model<Api>[],
  etag: string | undefined,
  signal: AbortSignal,
): Promise<{ models: readonly Model<Api>[]; lastModified: number; etag?: string } | "unchanged"> {
  const response = await download(provider.id, options.baseUrl ?? DEFAULT_BASE_URL, etag, signal);
  if (response.kind === "unchanged") return "unchanged";
  const { models, withheld } = admit(provider, response.body);
  if (withheld.length === 0) {
    return {
      models,
      lastModified: response.lastModified,
      ...(response.etag === undefined ? {} : { etag: response.etag }),
    };
  }
  options.log?.(
    `model catalog for ${provider.id} has ${String(withheld.length)} models that the embedded pi cannot call: ${withheld.join(", ")}`,
  );
  const ids = new Set(withheld);
  // Without the validator, the next check downloads the catalog again, so that an upgraded pi
  // receives the withheld models even when the catalog itself has not changed.
  return {
    models: [...models, ...current.filter((model) => ids.has(model.id))],
    lastModified: response.lastModified,
  };
}

function withPublishedCatalog(provider: Provider, options: LatestCatalogOptions): Provider {
  const baseline = provider.getModels();
  // Merged when a catalog is published, because pi reads the list on every model lookup.
  let models = baseline;
  return {
    ...provider,
    getModels: () => models,
    getAllModels: () => models,
    // The catalog service needs no credential of the provider.
    refreshModelsAuth: "configured",
    refreshModels: async (context) => {
      const { stored, signal } = context;
      const usable = stored !== undefined && isNewerThanPi(stored.lastModified);
      const restored = usable ? cachedModels(provider, stored) : [];
      const published = await context.publish({
        update: () => {
          models = merge(baseline, restored);
        },
      });
      if (!published || !context.allowNetwork || signal.aborted) return;
      if (
        context.force !== true &&
        usable &&
        stored.checkedAt !== undefined &&
        Date.now() - stored.checkedAt < CATALOG_FRESHNESS_MS
      ) {
        return;
      }
      const latest = await latestModels(
        provider,
        options,
        restored,
        usable && restored.length > 0 ? stored.etag : undefined,
        signal,
      );
      signal.throwIfAborted();
      const checkedAt = Date.now();
      if (latest === "unchanged") {
        if (stored !== undefined) await context.publish({ persist: { ...stored, checkedAt } });
        return;
      }
      await context.publish({
        persist: { ...latest, checkedAt },
        update: () => {
          models = isNewerThanPi(latest.lastModified) ? merge(baseline, latest.models) : baseline;
        },
      });
    },
  };
}

/**
 * OpenRouter's list holds only the models that the reader's key may use, with the key's limits and
 * prices. The cache holds that personal list, which replaces the catalog and depends on the key, so
 * every refresh requests it again.
 */
function withOpenRouterCatalog(provider: Provider, options: LatestCatalogOptions): Provider {
  const baseline = provider.getModels();
  let models = baseline;
  return {
    ...provider,
    getModels: () => models,
    getAllModels: () => models,
    refreshModels: async (context) => {
      const { signal } = context;
      const restored = cachedModels(provider, context.stored);
      const published = await context.publish({
        update: () => {
          models = restored.length > 0 ? restored : baseline;
        },
      });
      if (!published || !context.allowNetwork || signal.aborted) return;
      const latest = await latestModels(provider, options, restored, undefined, signal);
      const catalog =
        latest !== "unchanged" && isNewerThanPi(latest.lastModified) ? latest.models : [];
      const personal = (
        await personalizeOpenRouterCatalog(merge(baseline, catalog), context)
      ).filter((model): model is Model<Api> => model.type === undefined || model.type === "chat");
      signal.throwIfAborted();
      await context.publish({
        persist: { models: personal, checkedAt: Date.now() },
        update: () => {
          models = personal.length > 0 ? personal : baseline;
        },
      });
    },
  };
}
