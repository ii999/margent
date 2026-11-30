// The service's parts with a scripted model in place of a model provider, for tests.
//
// The scripted model runs on pi-ai's faux provider, so every call goes through the pi adapter, the
// model runtime, and pi's event stream exactly as a call to a provider does, without a network
// request.

import { fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai";
import { AgentSettings } from "../agent/agent.js";
import { Conversations } from "../agent/conversations.js";
import { Credentials } from "../agent/credentials.js";
import { Listings, type ListingVerifier } from "../agent/listings.js";
import { Operations } from "../agent/operations.js";
import { PiRuntime } from "../agent/pi.js";
import type { OfferedProvider } from "../agent/providers.js";
import type { Parts } from "../api.js";
import { Documents } from "../documents.js";
import { Gate } from "../gate/gate.js";
import { Scanner } from "../gate/scan.js";
import type { Installation } from "../library/installation.js";
import type { Library } from "../library/library.js";
import { Rules } from "../rules/rules.js";
import type { Broadcast, SendToWindow } from "../transport.js";

export const SCRIPTED_PROVIDER = "scripted";
export const SCRIPTED_MODEL = "scripted-reader";
export const SCRIPTED_KEY = "sk-scripted-0123456789abcdef";
export const OFFERED: readonly OfferedProvider[] = [
  { id: SCRIPTED_PROVIDER, defaultModel: SCRIPTED_MODEL },
];

export interface ScriptedAgent {
  readonly credentials: Credentials;
  readonly runtime: PiRuntime;
  /** Replaces the answers of the next calls. */
  readonly script: (responses: FauxResponseStep[]) => void;
  /** The number of scripted answers not yet used. */
  readonly pending: () => number;
  /** The number of model calls made so far. */
  readonly calls: () => number;
}

export async function createScriptedAgent(options: {
  readonly tokensPerSecond?: number;
  readonly contextWindow?: number;
  /** The model's output limit; 8192 by default. */
  readonly maxTokens?: number;
  /** Whether the scripted model supports reasoning (`false` by default). */
  readonly reasoning?: boolean;
  readonly withCredential?: boolean;
}): Promise<ScriptedAgent> {
  const faux = fauxProvider({
    provider: SCRIPTED_PROVIDER,
    models: [
      {
        id: SCRIPTED_MODEL,
        contextWindow: options.contextWindow ?? 200_000,
        maxTokens: options.maxTokens ?? 8192,
        ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
      },
    ],
    ...(options.tokensPerSecond === undefined ? {} : { tokensPerSecond: options.tokensPerSecond }),
  });
  const credentials = new Credentials(OFFERED);
  if (options.withCredential !== false) {
    credentials.replace({
      keys: { [SCRIPTED_PROVIDER]: SCRIPTED_KEY },
      agreed: [SCRIPTED_PROVIDER],
      endpoints: [],
      refused: [],
    });
  }
  const runtime = await PiRuntime.create({
    credentials,
    providers: [faux.provider],
  });
  return {
    credentials,
    runtime,
    script: (responses) => {
      faux.setResponses(responses);
    },
    pending: () => faux.getPendingResponseCount(),
    calls: () => faux.state.callCount,
  };
}

/** The parts behind the service's handlers for tests with an in-process runtime. */
export function createParts(
  library: Library,
  installation: Installation,
  broadcast: Broadcast,
  agent: Pick<ScriptedAgent, "runtime" | "credentials">,
  options: {
    readonly fetch?: typeof globalThis.fetch;
    readonly log?: (message: string) => void;
    readonly sendToWindow?: SendToWindow;
    /** The verifier of code listings; by default one that finds no toolchain for any language. */
    readonly verifier?: ListingVerifier;
    readonly retryDelays?: readonly number[];
  } = {},
): Parts {
  const log = options.log ?? (() => undefined);
  const documents = new Documents(library, broadcast, log);
  const settings = new AgentSettings({
    runtime: agent.runtime,
    credentials: agent.credentials,
    installation,
  });
  const gate = new Gate({
    library,
    documents,
    installation,
    runtime: agent.runtime,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    log,
  });
  const verifier = options.verifier ?? NO_TOOLCHAIN;
  const listings = new Listings({ documents, verifier, log });
  const operations = new Operations({
    library,
    documents,
    runtime: agent.runtime,
    settings,
    credentials: agent.credentials,
    gate,
    listings,
    broadcast,
    log,
  });
  const scanner = new Scanner({
    library,
    installation,
    runtime: agent.runtime,
    settings,
    broadcast,
    log,
  });
  const conversations = new Conversations({
    library,
    documents,
    runtime: agent.runtime,
    settings,
    credentials: agent.credentials,
    gate,
    operations,
    listings,
    broadcast,
    sendToWindow: options.sendToWindow ?? (() => false),
    log,
  });
  const rules = new Rules({
    library,
    documents,
    runtime: agent.runtime,
    settings,
    credentials: agent.credentials,
    installation,
    gate,
    operations,
    listings,
    broadcast,
    log,
    ...(options.retryDelays === undefined ? {} : { retryDelays: options.retryDelays }),
  });
  agent.credentials.onChange(() => {
    rules.wake();
  });
  return {
    library,
    installation,
    documents,
    agent: settings,
    operations,
    conversations,
    scanner,
    rules,
    broadcast,
  };
}

/** A verifier for tests that do not verify listings: no listing finds a toolchain. */
const NO_TOOLCHAIN: ListingVerifier = {
  verify: () =>
    Promise.resolve({
      verification: { state: "unverified", reason: "noToolchain" },
      stdout: "",
      stderr: "",
    }),
};
