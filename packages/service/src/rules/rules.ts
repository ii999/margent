// Standing rewrite rules: their routes, the reading sessions of windows, the scheduler that
// applies rules to blocks, the model call, and the landing of results.
//
// A rule applies lazily. Each open window's last reading window defines its near blocks, which are
// processed first, in document order from the top of the view; further blocks follow when the
// budget allows rules ahead. A preview applies to its block at once in every mode. One model call
// applies a rule to a batch of consecutive blocks and caches its result per block, under a key of
// the block's input text, the rule's revision, and the model, so a result is recomputed only when
// one of them changes. The results of one call land as one transaction of agent patches whose
// trigger names the rule, through the gate as an operation's output does.

import { createHash, randomUUID } from "node:crypto";
import {
  indexLeafBlocks,
  leavesOf,
  unfoldedReadingOrder,
  visibleReadingOrder,
  type Block,
  type IndexedBlock,
  type Inline,
  type Patch,
  type PatchLayer,
  type RewritePatch,
  type SourceVersion,
  type Transaction,
} from "@margent/document";
import {
  GLOSS_PASS_LIMIT,
  RULE_LIMIT,
  inRuleScope,
  isRuleCandidate,
  ruleCandidates,
  termKey,
  termOccurrences,
  termText,
  type CreateRuleRequest,
  type GlossReport,
  type ReadingWindow,
  type ReadingLens,
  type SubmitTransactionRequest,
  type Rule,
  type RuleBlockFailure,
  type RuleBlockOutcome,
  type RuleParameters,
  type RuleScope,
  type SharedMessage,
  type SourceSummary,
  type UpdateRuleRequest,
} from "@margent/protocol";
import type { AgentSettings } from "../agent/agent.js";
import { assembleContext, estimateTokens, readableBlocks } from "../agent/context.js";
import type { Credentials } from "../agent/credentials.js";
import { listingCode, type Listings } from "../agent/listings.js";
import type { Operations } from "../agent/operations.js";
import { answerBlocks, insertedAnswer, replacementOf } from "../agent/output.js";
import {
  contextBudget,
  ruleBatchTokens,
  ruleContextProfile,
  ruleMaxAnswerTokens,
  ruleMemoryPolicy,
  ruleReasoning,
  ruleRepairBudget,
  ruleSingleItemCap,
} from "../agent/policy.js";
import { readerMemoryPrompt, ruleSystemPrompt } from "../agent/prompts.js";
import type { AgentRuntime, CallUsage, ModelInfo } from "../agent/runtime.js";
import type { EventsConnection, HandlerResult } from "../api.js";
import { describeError } from "../diagnostics.js";
import type { CommitGuard, Documents } from "../documents.js";
import type { Gate, GateRun } from "../gate/gate.js";
import type { Library } from "../library/library.js";
import { glossMeetings } from "../library/memory-records.js";
import { deletedRuleMeasurements, startMeasurement } from "../measurement/measurement.js";
import {
  canonicalJson,
  itemKey,
  ruleRevision,
  type RuleResultRecord,
  type RuleSet,
  type UnstampedRuleRecord,
} from "../library/rule-records.js";
import type { Installation } from "../library/installation.js";
import {
  estimateBatchTokens,
  estimateRepairTokens,
  estimateRuleBlockTokens,
  glossaryPurpose,
  kindInstruction,
  parseAnswer,
  PROMPT_DECISIONS,
  rulePrompt,
  usesDecisions,
  type BlockResult,
  type ResultFailure,
  type PromptBlock,
} from "./answer.js";
import {
  anchorOn,
  blockChain,
  changeTransaction,
  ruleInput,
  versionTextOf,
  type RuleInput,
} from "./chain.js";

/** At most this many rule calls run at once in the installation. */
export const CONCURRENT_CALLS = 6;
/** At most this many calls of one rule run at once. */
export const CALLS_PER_RULE = 2;
/** At most this many blocks go into one call. */
export const BATCH_BLOCKS = 6;
/** Soft target of estimated block tokens packed into one multi-block rule call. */
export const BATCH_TOKENS = 4_000;
/** Maximum non-candidate block gap inside one sparse rule batch (`codeTranslation` / `substitution`). */
const SPARSE_BATCH_GAP = 12;
/** The delays after which an item whose call failed at the provider is tried again. */
export const RETRY_DELAYS: readonly number[] = [30_000, 120_000, 600_000, 1_800_000];
/** The number of times a result is committed again after another change rejected it. */
const COMMIT_ATTEMPTS = 3;

export interface RulesOptions {
  readonly library: Library;
  readonly documents: Documents;
  readonly runtime: AgentRuntime;
  readonly settings: AgentSettings;
  readonly credentials: Credentials;
  readonly installation: Installation;
  readonly gate: Gate;
  readonly operations: Operations;
  readonly listings: Listings;
  readonly broadcast: (message: SharedMessage) => void;
  readonly log: (message: string) => void;
  readonly now?: () => number;
  /** The delays of retries after provider failures; `RETRY_DELAYS` by default. */
  readonly retryDelays?: readonly number[];
}

/** A window's reading session of a source, from its subscription to its unsubscription. */
interface ReadingSession {
  readonly connection: EventsConnection;
  readonly sourceId: string;
  /** The version of the layer the window subscribed to, the only one whose views it counts. */
  readonly versionId: string;
  view?: ReadingWindow;
  readonly seen: Set<string>;
  ready: number;
  total: number;
}

type ItemStatus = "work" | "done" | "failed" | "excluded" | "pinned";

interface ItemState {
  readonly status: ItemStatus;
  readonly input?: RuleInput;
  readonly key?: string;
}

interface ReadingOrder {
  readonly ids: readonly string[];
  readonly index: ReadonlyMap<string, number>;
}

function readingOrder(ids: readonly string[]): ReadingOrder {
  return { ids, index: new Map(ids.map((id, index) => [id, index])) };
}

/** What one pass of the scheduler knows about a source. */
interface Snapshot {
  readonly sourceId: string;
  readonly versionId: string;
  readonly source: SourceVersion;
  readonly summary: SourceSummary;
  readonly layer: PatchLayer;
  readonly ruleSet: RuleSet;
  /** The live rules of the current version, oldest first. */
  readonly rules: readonly Rule[];
  readonly positions: ReadonlyMap<string, number>;
  readonly leaves: ReadonlyMap<string, IndexedBlock>;
  /** The source leaves shown by the shared layer, in the order the reader encounters them. */
  readonly visible: ReadingOrder;
  /** The same order with every fold open, for a window whose reader opened one locally. */
  readonly unfolded: ReadingOrder;
  readonly candidates: ReadonlyMap<string, ReadonlySet<string>>;
  /** The patches of each rule and block. */
  readonly patches: ReadonlyMap<string, readonly Patch[]>;
  readonly model: ModelInfo | undefined;
  readonly states: Map<string, ItemState>;
  /** The calls that had ended when the snapshot began to be read. */
  readonly ended: number;
}

interface BatchItem {
  readonly blockId: string;
  readonly input: RuleInput;
  readonly key: string;
}

interface Call {
  readonly id: string;
  readonly sourceId: string;
  readonly versionId: string;
  readonly rule: Rule;
  readonly items: readonly BatchItem[];
  readonly model: ModelInfo;
  readonly controller: AbortController;
}

/** A result of one block that is ready to land. */
interface Landed {
  readonly blockId: string;
  readonly outcome: RuleBlockOutcome;
  readonly message?: string;
}

type Drafts = ReadonlyMap<string, DraftResult>;

/** The results a commit landed, and the verifications of its rewritten listings to start. */
interface Committed {
  readonly landed: Landed[];
  readonly verifications: readonly (() => Promise<void>)[];
}

/** A block's result with its content through the gate, before it is anchored. */
type DraftResult =
  | { readonly form: "unchanged" }
  | { readonly form: "failed"; readonly message: string }
  | { readonly form: "code"; readonly code: string; readonly runnable: boolean }
  | {
      readonly form: "passages";
      readonly passages: readonly { readonly quote: string; readonly replacement: Inline[] }[];
    }
  | {
      readonly form: "glosses";
      readonly glosses: readonly {
        readonly term: string;
        readonly subject: string;
        readonly short: string;
        readonly body: Block[];
        readonly outside: boolean;
      }[];
    }
  | { readonly form: "alongside"; readonly blocks: ReturnType<typeof insertedAnswer> };

const NOT_FOUND = { status: 404, body: { error: "notFound" } } as const;

export class Rules {
  readonly #options: RulesOptions;
  readonly #sessions = new Map<string, ReadingSession>();
  readonly #calls = new Map<string, Call>();
  /** Items in calls, by `source / rule / block`. */
  readonly #running = new Set<string>();
  readonly #runningPerRule = new Map<string, number>();
  /** Counts the calls that ended, so that a pass does not start work from an older snapshot. */
  #ended = 0;
  readonly #backoff = new Map<string, { attempts: number; until: number }>();
  /** Failed items that the retry route applies again. */
  readonly #retry = new Set<string>();
  /** Sources whose previews may wait to be processed. */
  readonly #previewSources = new Set<string>();
  /** Rules being deleted, which nothing applies any longer. */
  readonly #deleting = new Set<string>();
  readonly #signatures = new Map<string, string>();
  readonly #work = new Set<Promise<unknown>>();
  #pumping: Promise<void> | undefined;
  #again = false;
  #turn = 0;
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;
  /** The running change of each source's rules, which the next one waits for. */
  readonly #mutations = new Map<string, Promise<unknown>>();

  constructor(options: RulesOptions) {
    this.#options = options;
    options.documents.onClientCommitted = (sourceId, versionId, previous, transaction) =>
      this.#clientCommitted(sourceId, versionId, previous, transaction);
    options.documents.settleLoaded = (sourceId, versionId, layer) =>
      this.#withoutDeletedRules(sourceId, versionId, layer);
    options.library.onSourceRemoved((sourceId) => {
      this.#forget(sourceId);
    });
  }

  /** Cancels the calls of a removed source and drops its reading sessions and schedule. */
  #forget(sourceId: string): void {
    for (const call of this.#calls.values()) {
      if (call.sourceId === sourceId) call.controller.abort();
    }
    for (const [key, session] of this.#sessions) {
      if (session.sourceId === sourceId) this.#sessions.delete(key);
    }
    this.#previewSources.delete(sourceId);
    this.#signatures.delete(sourceId);
    const prefix = `${sourceId}\u0000`;
    for (const key of this.#backoff.keys()) if (key.startsWith(prefix)) this.#backoff.delete(key);
    for (const key of this.#retry) if (key.startsWith(prefix)) this.#retry.delete(key);
  }

  // Routes.

  async list(sourceId: string): Promise<HandlerResult<"listRules">> {
    const snapshot = await this.#snapshot(sourceId);
    if (snapshot === undefined) return NOT_FOUND;
    const { ruleSet, versionId, rules } = snapshot;
    // The failures the scheduler holds back until the reader asks to apply the rule again.
    const failures: RuleBlockFailure[] = [];
    for (const rule of rules) {
      for (const result of ruleSet.results(versionId, rule.id)) {
        if (
          result.outcome !== "failed" ||
          snapshot.candidates.get(rule.id)?.has(result.blockId) !== true ||
          this.#running.has(runningKey(sourceId, rule.id, result.blockId)) ||
          this.#state(snapshot, rule, result.blockId).status !== "failed"
        )
          continue;
        failures.push({
          ruleId: rule.id,
          blockId: result.blockId,
          ...(result.message === undefined ? {} : { message: result.message }),
        });
      }
    }
    // Reopening a source reflects what the reader learned elsewhere. No history
    // is copied into the patch log and an explicitly pinned gloss stays visible.
    const fading = new Set(
      rules.flatMap((rule) =>
        rule.parameters.kind === "gloss" && rule.parameters.fading !== false ? [rule.id] : [],
      ),
    );
    const glosses = [];
    if (fading.size) {
      const meetings = glossMeetings(await this.#options.library.readerMemory.history());
      for (const patch of snapshot.layer.patches) {
        if (
          patch.operation !== "gloss" ||
          patch.trigger.kind !== "rule" ||
          !fading.has(patch.trigger.ruleId)
        )
          continue;
        const count = meetings.get(termKey(patch.term))?.passed ?? 0;
        const display =
          count >= GLOSS_PASS_LIMIT
            ? ("hidden" as const)
            : count > 0
              ? ("compact" as const)
              : ("full" as const);
        if (display !== (patch.compact ? "compact" : "full"))
          glosses.push({ patchId: patch.id, display });
      }
    }
    return {
      status: 200,
      body: { versionId, rules: [...rules], failures, ...(glosses.length > 0 && { glosses }) },
    };
  }

  /** The guide and its new rules enter the same source log in a single publication. */
  commitLens(
    sourceId: string,
    request: SubmitTransactionRequest,
    lens: ReadingLens,
    scope: RuleScope,
    guard: CommitGuard,
  ): Promise<"applied" | "limit" | "conflict"> {
    return this.exclusive(sourceId, async () => {
      const active = (await this.#ruleSet(sourceId)).rules.filter(
        (rule) => rule.versionId === request.versionId,
      );
      if (!(await this.#options.library.lenses()).some((item) => item.id === lens.id))
        return "conflict";
      const fresh: Rule[] = [];
      const now = this.#now();
      for (const { parameters, wording } of lens.rules) {
        const revision = ruleRevision(parameters, wording);
        if (
          [...active, ...fresh].some(
            (rule) =>
              rule.revision === revision &&
              rule.state === "active" &&
              canonicalJson(rule.scope) === canonicalJson(scope) &&
              (!rule.profileIds ||
                canonicalJson(rule.profileIds) === canonicalJson(lens.profileIds)),
          )
        )
          continue;
        const at = now + fresh.length;
        fresh.push({
          id: randomUUID(),
          parameters,
          wording,
          revision,
          scope,
          versionId: request.versionId,
          state: "active",
          createdAt: at,
          updatedAt: at,
          profileIds: lens.profileIds,
        });
      }
      if (active.length + fresh.length > RULE_LIMIT) return "limit";
      const result = await this.#options.documents.commit(sourceId, request, guard, fresh);
      if (result.status !== 200) return "conflict";
      if (fresh.length) {
        this.#signatures.delete(sourceId);
        this.#options.broadcast({ type: "rulesChanged", sourceId });
        this.wake();
      }
      return "applied";
    });
  }

  create(sourceId: string, body: CreateRuleRequest): Promise<HandlerResult<"createRule">> {
    return this.exclusive(sourceId, () => this.#create(sourceId, body));
  }

  async #create(sourceId: string, body: CreateRuleRequest): Promise<HandlerResult<"createRule">> {
    // Reading the current document moves a new version's rules to it first.
    await this.#options.documents.current(sourceId);
    const { library, settings } = this.#options;
    const versionId = await library.currentVersion(sourceId);
    if (versionId === undefined) return NOT_FOUND;
    if (body.versionId !== versionId)
      return { status: 409, body: { error: "versionMismatch", versionId } };
    const source = await library.source(sourceId, versionId);
    const scopeError = checkScope(source, body.parameters, body.scope);
    if (scopeError !== undefined) return { status: 422, body: { error: scopeError } };
    const ruleSet = await this.#ruleSet(sourceId);
    if (ruleSet.rules.filter((rule) => rule.versionId === versionId).length >= RULE_LIMIT)
      return { status: 409, body: { error: "tooManyRules" } };
    if (settings.model() === undefined) return { status: 409, body: { error: "noCredential" } };
    const now = this.#now();
    const rule: Rule = {
      id: randomUUID(),
      versionId,
      parameters: body.parameters,
      wording: body.wording,
      scope: body.scope,
      state: "active",
      revision: ruleRevision(body.parameters, body.wording),
      createdAt: now,
      updatedAt: now,
    };
    await library.recordRules(sourceId, [{ kind: "rule", rule }]);
    library.measure(startMeasurement(sourceId, body.readingSession, "rule"));
    if (rule.scope.kind === "block") this.#previewSources.add(sourceId);
    await this.#changed(sourceId);
    return { status: 201, body: { rule } };
  }

  update(
    sourceId: string,
    ruleId: string,
    body: UpdateRuleRequest,
  ): Promise<HandlerResult<"updateRule">> {
    return this.exclusive(sourceId, () => this.#update(sourceId, ruleId, body));
  }

  async #update(
    sourceId: string,
    ruleId: string,
    body: UpdateRuleRequest,
  ): Promise<HandlerResult<"updateRule">> {
    const { library } = this.#options;
    await this.#options.documents.current(sourceId);
    const rule = (await this.#ruleSet(sourceId)).rules.find((candidate) => candidate.id === ruleId);
    if (rule === undefined || this.#deleting.has(ruleId)) return NOT_FOUND;
    const earlier = await this.#earlierVersion(sourceId, rule);
    if (earlier !== undefined) return earlier;
    const source = await library.source(sourceId, rule.versionId);
    if (body.scope !== undefined) {
      const scopeError = checkScope(source, rule.parameters, body.scope);
      if (scopeError !== undefined) return { status: 422, body: { error: scopeError } };
    }
    const wording = body.wording ?? rule.wording;
    const next: Rule = {
      ...rule,
      wording,
      scope: body.scope ?? rule.scope,
      state: body.state ?? rule.state,
      revision: ruleRevision(rule.parameters, wording),
      updatedAt: this.#now(),
    };
    if (canonicalJson({ ...next, updatedAt: 0 }) === canonicalJson({ ...rule, updatedAt: 0 })) {
      return { status: 200, body: { rule } };
    }
    await library.recordRules(sourceId, [{ kind: "rule", rule: next }]);
    // Switching a paused rule on starts it again; the state is the one this update replaced.
    if (rule.state === "paused" && next.state === "active")
      library.measure(startMeasurement(sourceId, body.readingSession, "rule"));
    if (body.scope !== undefined) await this.#removeOutside(sourceId, next);
    if (next.scope.kind === "block") this.#previewSources.add(sourceId);
    await this.#changed(sourceId);
    return { status: 200, body: { rule: next } };
  }

  delete(sourceId: string, ruleId: string): Promise<HandlerResult<"deleteRule">> {
    return this.exclusive(sourceId, () => this.#delete(sourceId, ruleId));
  }

  async #delete(sourceId: string, ruleId: string): Promise<HandlerResult<"deleteRule">> {
    await this.#options.documents.current(sourceId);
    const { library } = this.#options;
    const rule = (await this.#ruleSet(sourceId)).rules.find((candidate) => candidate.id === ruleId);
    if (rule === undefined || this.#deleting.has(ruleId)) return NOT_FOUND;
    const earlier = await this.#earlierVersion(sourceId, rule);
    if (earlier !== undefined) return earlier;
    this.#deleting.add(ruleId);
    try {
      for (const call of this.#calls.values()) {
        if (call.rule.id === ruleId) call.controller.abort();
      }
      let removed: Patch[] = [];
      const committed = await this.#commitChange(sourceId, rule.versionId, (layer) => {
        removed = layer.patches.filter((patch) => ruleOf(patch) === ruleId);
        return { put: [], remove: removed };
      });
      await library.recordRules(sourceId, [{ kind: "ruleDeleted", ruleId }]);
      // Deleting a rule reverts its patches on the reader's request.
      if (committed !== undefined) library.measure(...deletedRuleMeasurements(sourceId, removed));
      await this.#changed(sourceId);
      return committed === undefined ? { status: 204 } : { status: 200, body: committed };
    } finally {
      this.#deleting.delete(ruleId);
    }
  }

  retry(sourceId: string, ruleId: string): Promise<HandlerResult<"retryRule">> {
    return this.exclusive(sourceId, () => this.#retryRule(sourceId, ruleId));
  }

  async #retryRule(sourceId: string, ruleId: string): Promise<HandlerResult<"retryRule">> {
    await this.#options.documents.current(sourceId);
    const ruleSet = await this.#ruleSet(sourceId);
    const rule = ruleSet.rules.find((candidate) => candidate.id === ruleId);
    if (rule === undefined || this.#deleting.has(ruleId)) return NOT_FOUND;
    const earlier = await this.#earlierVersion(sourceId, rule);
    if (earlier !== undefined) return earlier;
    for (const result of ruleSet.results(rule.versionId, ruleId)) {
      if (result.outcome === "failed")
        this.#retry.add(runningKey(sourceId, ruleId, result.blockId));
    }
    const prefix = `${sourceId}\u0000${ruleId}\u0000`;
    for (const key of this.#backoff.keys()) if (key.startsWith(prefix)) this.#backoff.delete(key);
    this.wake();
    return { status: 204 };
  }

  /** Records that the reader opened or passed a gloss. */
  async reportGloss(sourceId: string, report: GlossReport): Promise<HandlerResult<"reportGloss">> {
    const { library, documents } = this.#options;
    if ((await library.versionTitle(sourceId, report.versionId)) === undefined) return NOT_FOUND;
    const current = await documents.current(sourceId);
    const layer =
      current?.versionId === report.versionId
        ? current.layer
        : await library.loadLayer(sourceId, report.versionId);
    const patch = layer.patches.find((candidate) => candidate.id === report.patchId);
    if (patch?.operation !== "gloss") return { status: 422, body: { error: "glossNotFound" } };
    await library.readerMemory.record(
      {
        kind: "gloss",
        sourceId,
        versionId: report.versionId,
        blockId: patch.anchor.blockId,
        term: patch.term,
        outcome: report.outcome,
      },
      report.id,
    );
    return { status: 204 };
  }

  // Reading sessions.

  /**
   * Starts a window's reading session of a source when it subscribes to a version of the source's
   * layer. A subscription to another version on the same connection ends the earlier session.
   */
  openSession(sourceId: string, versionId: string, connection: EventsConnection): void {
    const key = sessionKey(connection, sourceId);
    if (this.#sessions.get(key)?.versionId === versionId) return;
    this.closeSession(sourceId, connection);
    this.#sessions.set(key, {
      connection,
      sourceId,
      versionId,
      seen: new Set(),
      ready: 0,
      total: 0,
    });
  }

  /** Ends every reading session, as when the service stops, so that their readiness is recorded. */
  closeAllSessions(): void {
    for (const session of [...this.#sessions.values()])
      this.closeSession(session.sourceId, session.connection);
  }

  /** Ends a window's reading session and logs its readiness. */
  closeSession(sourceId: string, connection: EventsConnection): void {
    const key = sessionKey(connection, sourceId);
    const session = this.#sessions.get(key);
    if (session === undefined) return;
    this.#sessions.delete(key);
    const share =
      session.total === 0
        ? "no blocks"
        : `${String(Math.round((100 * session.ready) / session.total))}%`;
    this.#options.log(
      `rule readiness of source ${sourceId}: ${String(session.ready)} of ${String(session.total)} blocks ready on arrival (${share})`,
    );
    if (session.total > 0) {
      this.#options.library.measure({
        kind: "readiness",
        sourceId,
        versionId: session.versionId,
        ready: session.ready,
        total: session.total,
      });
    }
  }

  /** Takes a window's report of its view, counts its readiness, and schedules its near blocks. */
  readingWindow(message: ReadingWindow, connection: EventsConnection): void {
    const session = this.#sessions.get(sessionKey(connection, message.sourceId));
    if (session?.versionId !== message.versionId) return;
    this.#track(
      this.#takeWindow(session, message).catch((error: unknown) => {
        this.#options.log(`a reading window was not taken: ${describeError(error)}`);
      }),
    );
  }

  async #takeWindow(session: ReadingSession, message: ReadingWindow): Promise<void> {
    const snapshot = await this.#snapshot(message.sourceId);
    if (snapshot?.versionId !== session.versionId) return;
    // A window that subscribed again meanwhile, such as to a new version, has a new session.
    if (this.#sessions.get(sessionKey(session.connection, session.sourceId)) !== session) return;
    const place = locateWindow(snapshot, message);
    if (place === undefined) return;
    const { order, first, last } = place;
    session.view = message;
    for (const blockId of order.ids.slice(first, Math.max(first, last) + 1)) {
      if (session.seen.has(blockId)) continue;
      session.seen.add(blockId);
      const rules = snapshot.rules.filter(
        (rule) => rule.state === "active" && snapshot.candidates.get(rule.id)?.has(blockId),
      );
      if (rules.length === 0) continue;
      session.total += 1;
      if (
        rules.every((rule) => {
          const status = this.#state(snapshot, rule, blockId).status;
          return status === "done" || status === "excluded" || status === "pinned";
        })
      ) {
        session.ready += 1;
      }
    }
    session.connection.deliver({
      type: "ruleReadiness",
      sourceId: session.sourceId,
      versionId: session.versionId,
      ready: session.ready,
      total: session.total,
    });
    this.wake();
  }

  /** Gives a client that subscribes the calls in flight on the source. */
  replay(sourceId: string, deliver: (message: SharedMessage) => void): void {
    for (const call of this.#calls.values()) {
      if (call.sourceId === sourceId) deliver(applyingMessage(call));
    }
  }

  // The scheduler.

  /** Looks for work, after a change of the rules, the budget, the model, or the credentials. */
  wake(): void {
    if (this.#stopped) return;
    if (this.#pumping !== undefined) {
      this.#again = true;
      return;
    }
    const pump = (async () => {
      do {
        this.#again = false;
        try {
          await this.#pass();
        } catch (error) {
          this.#options.log(`the rule scheduler failed: ${describeError(error)}`);
        }
      } while (this.#repeats());
    })().finally(() => {
      this.#pumping = undefined;
    });
    this.#pumping = pump;
    this.#track(pump);
  }

  /** Whether a wake arrived during the scheduler's last pass. */
  #repeats(): boolean {
    return this.#again && !this.#stopped;
  }

  /** Resolves when no call, landing, or verification of a rule is running or waiting to start. */
  async settled(): Promise<void> {
    while (this.#work.size > 0) await Promise.allSettled([...this.#work]);
    await this.#options.listings.settled();
    if (this.#work.size > 0) await this.settled();
  }

  /** Cancels every call when the service shuts down. */
  cancelAll(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    for (const call of this.#calls.values()) call.controller.abort();
  }

  async #pass(): Promise<void> {
    const model = this.#options.settings.model();
    if (model === undefined) return;
    const sources = new Set([
      ...this.#previewSources,
      ...[...this.#sessions.values()].map((session) => session.sourceId),
    ]);
    const snapshots = new Map<string, Snapshot>();
    for (const sourceId of sources) {
      const snapshot = await this.#snapshot(sourceId);
      if (snapshot !== undefined) snapshots.set(sourceId, snapshot);
    }

    // Previews are processed at once, whatever the budget and the reading position.
    for (const sourceId of [...this.#previewSources]) {
      const snapshot = snapshots.get(sourceId);
      let waiting = false;
      for (const preview of snapshot?.rules ?? []) {
        if (snapshot === undefined || preview.scope.kind !== "block" || preview.state !== "active")
          continue;
        const blockId = preview.scope.blockId;
        for (const rule of snapshot.rules) {
          if (rule.state !== "active" || !snapshot.candidates.get(rule.id)?.has(blockId)) continue;
          const { status, input, key } = this.#state(snapshot, rule, blockId);
          if (status !== "work" || input === undefined || key === undefined) continue;
          waiting = true;
          if (this.#ready(snapshot, rule, blockId) && this.#hasCapacity(rule)) {
            this.#start(snapshot, rule, [{ blockId, input, key }]);
          }
          break;
        }
      }
      if (!waiting) this.#previewSources.delete(sourceId);
    }

    // Each window in turn, one batch each.
    const sessions = [...this.#sessions.values()].filter((session) => session.view !== undefined);
    for (let idle = 0; idle < sessions.length && this.#calls.size < CONCURRENT_CALLS;) {
      const session = sessions[this.#turn % sessions.length];
      this.#turn += 1;
      const snapshot = session === undefined ? undefined : snapshots.get(session.sourceId);
      const batch =
        session === undefined || snapshot === undefined ? undefined : this.#pick(snapshot, session);
      if (batch === undefined || snapshot === undefined) {
        idle += 1;
        continue;
      }
      idle = 0;
      this.#start(snapshot, batch.rule, batch.items);
    }
    this.#scheduleRetry();
  }

  /** The next batch of a window: near blocks first, then ahead when the budget allows. */
  #pick(
    snapshot: Snapshot,
    session: ReadingSession,
  ): { rule: Rule; items: BatchItem[] } | undefined {
    const view = session.view;
    if (view?.versionId !== snapshot.versionId || this.#calls.size >= CONCURRENT_CALLS) return;
    const place = locateWindow(snapshot, view);
    if (place === undefined) return;
    const { order, first, last, ahead } = place;
    const end = Math.max(first, last, ahead);
    const zones: number[][] = [range(first, end)];
    const { budget } = this.#options.installation.settings;
    if (budget.mode === "high" || budget.lowBudget.rulesAhead) {
      // Text that stays folded outside this window waits until a reader opens it.
      const shown = (index: number) => snapshot.visible.index.has(order.ids[index] ?? "");
      zones.push(
        range(end + 1, order.ids.length - 1).filter(shown),
        range(first - 1, 0).filter(shown),
      );
    }
    for (const zone of zones) {
      for (const [position, index] of zone.entries()) {
        const blockId = order.ids[index];
        if (blockId === undefined) continue;
        for (const rule of snapshot.rules) {
          if (!this.#isItem(snapshot, rule, blockId)) continue;
          if (!this.#ready(snapshot, rule, blockId) || !this.#hasCapacity(rule)) continue;
          return { rule, items: this.#batch(snapshot, rule, order, zone.slice(position)) };
        }
      }
    }
    return undefined;
  }

  /** Consecutive ready items of a rule along `indexes`, staying within chapter and token limits. */
  #batch(
    snapshot: Snapshot,
    rule: Rule,
    order: ReadingOrder,
    indexes: readonly number[],
  ): BatchItem[] {
    const items: BatchItem[] = [];
    let tokens = estimateTokens("<batch>\n</batch>");
    let chapterId: string | undefined;
    let lastIndex: number | undefined;
    const sparse =
      rule.parameters.kind === "codeTranslation" || rule.parameters.kind === "substitution";
    const tokenBudget = this.#options.settings.tokenBudget();
    const batchLimit =
      snapshot.model === undefined
        ? BATCH_TOKENS
        : ruleBatchTokens(snapshot.model.contextWindow, tokenBudget, snapshot.model.maxTokens);
    for (const index of indexes) {
      const blockId = order.ids[index];
      if (blockId === undefined || !this.#isItem(snapshot, rule, blockId)) continue;
      const leafChapter = snapshot.leaves.get(blockId)?.chapterId;
      if (chapterId !== undefined && leafChapter !== chapterId) break;
      if (sparse && lastIndex !== undefined && Math.abs(index - lastIndex) > SPARSE_BATCH_GAP)
        break;
      if (!this.#ready(snapshot, rule, blockId)) break;
      const state = this.#state(snapshot, rule, blockId);
      const input = state.input;
      const key = state.key;
      if (input === undefined || key === undefined) break;
      const cost =
        estimateRuleBlockTokens({
          id: blockId,
          type: input.block.type,
          language: input.block.type === "codeListing" ? input.block.language : undefined,
          text: input.text,
          flagged: true,
        }) + 1;
      if (items.length > 0 && tokens + cost > batchLimit) break;
      items.push({ blockId, input, key });
      tokens += cost;
      chapterId = leafChapter;
      lastIndex = index;
      // Isolate any single oversized block into its own batch so `#apply` fails it explicitly.
      if (tokens > batchLimit || items.length >= BATCH_BLOCKS) break;
    }
    return items;
  }

  /** Whether a rule applies to a block now: active, in scope, and a candidate. */
  #isItem(snapshot: Snapshot, rule: Rule, blockId: string): boolean {
    return (
      rule.state === "active" &&
      !this.#deleting.has(rule.id) &&
      snapshot.candidates.get(rule.id)?.has(blockId) === true
    );
  }

  /**
   * Whether an item can start: the snapshot is not older than the end of a call, the item has
   * work, is not running or waiting for a retry, and no active rule created before its rule still
   * has work on the block, because it applies to their result.
   */
  #ready(snapshot: Snapshot, rule: Rule, blockId: string): boolean {
    // A call that ended while the snapshot was read recorded results that the snapshot lacks; the
    // wake at its end runs another pass.
    if (snapshot.ended !== this.#ended) return false;
    const key = runningKey(snapshot.sourceId, rule.id, blockId);
    if (this.#running.has(key)) return false;
    const backoff = this.#backoff.get(key);
    if (backoff !== undefined && backoff.until > this.#now()) return false;
    if (this.#state(snapshot, rule, blockId).status !== "work") return false;
    const position = snapshot.positions.get(rule.id) ?? 0;
    return snapshot.rules.every(
      (earlier, index) =>
        index >= position ||
        !this.#isItem(snapshot, earlier, blockId) ||
        (!this.#running.has(runningKey(snapshot.sourceId, earlier.id, blockId)) &&
          this.#state(snapshot, earlier, blockId).status !== "work"),
    );
  }

  #hasCapacity(rule: Rule): boolean {
    if (this.#calls.size >= CONCURRENT_CALLS) return false;
    const limit =
      rule.parameters.kind === "gloss" ||
      (rule.parameters.kind === "alongside" && rule.parameters.mode === "translation")
        ? 1
        : CALLS_PER_RULE;
    return (this.#runningPerRule.get(rule.id) ?? 0) < limit;
  }

  #state(snapshot: Snapshot, rule: Rule, blockId: string): ItemState {
    const key = itemKey(rule.id, blockId);
    const known = snapshot.states.get(key);
    if (known !== undefined) return known;
    const state = this.#computeState(snapshot, rule, blockId);
    snapshot.states.set(key, state);
    return state;
  }

  #computeState(snapshot: Snapshot, rule: Rule, blockId: string): ItemState {
    const { ruleSet, versionId, sourceId } = snapshot;
    if (ruleSet.excluded(versionId, rule.id, blockId)) return { status: "excluded" };
    const patches = snapshot.patches.get(itemKey(rule.id, blockId)) ?? [];
    if (patches.some((patch) => patch.pinned)) return { status: "pinned" };
    const leaf = snapshot.leaves.get(blockId);
    if (leaf === undefined) return { status: "excluded" };
    const input = ruleInput(
      snapshot.source,
      snapshot.layer,
      leaf.block,
      snapshot.positions.get(rule.id) ?? 0,
      (id) => snapshot.positions.get(id),
    );
    const key = resultKey(input.text, rule, snapshot.model);
    const result = ruleSet.result(versionId, rule.id, blockId);
    let status: ItemStatus;
    if (result?.key !== key || result.glossary.some((id) => ruleSet.losingEntries.has(id))) {
      status = "work";
    } else if (result.outcome === "failed") {
      status = this.#retry.has(runningKey(sourceId, rule.id, blockId)) ? "work" : "failed";
    } else {
      // A result whose patches left the layer without an exclusion, such as by a restriction of
      // the rule's scope that was widened again, is computed anew.
      status = result.outcome === "modified" && patches.length === 0 ? "work" : "done";
    }
    return { status, input, key };
  }

  async #snapshot(sourceId: string): Promise<Snapshot | undefined> {
    const { documents, library, settings } = this.#options;
    const ended = this.#ended;
    const current = await documents.current(sourceId);
    const summary = current && (await library.summary(sourceId, current.versionId));
    if (current === undefined || summary === undefined) return undefined;
    const ruleSet = await this.#ruleSet(sourceId);
    const source = await library.source(sourceId, current.versionId);
    const rules = ruleSet.rules.filter((rule) => rule.versionId === current.versionId);
    const leaves = indexLeafBlocks(source);
    const visible = readingOrder(visibleReadingOrder(source, current.layer, leaves));
    const unfolded =
      visible.ids.length === leaves.size
        ? visible
        : readingOrder(unfoldedReadingOrder(source, current.layer, leaves));
    const patches = new Map<string, Patch[]>();
    for (const patch of current.layer.patches) {
      const ruleId = ruleOf(patch);
      if (ruleId === undefined) continue;
      const key = itemKey(ruleId, patch.anchor.blockId);
      const list = patches.get(key) ?? [];
      list.push(patch);
      patches.set(key, list);
    }
    return {
      sourceId,
      versionId: current.versionId,
      source,
      summary,
      layer: current.layer,
      ruleSet,
      rules,
      positions: new Map(rules.map((rule, index) => [rule.id, index])),
      leaves,
      visible,
      unfolded,
      candidates: new Map(
        rules.map((rule) => [
          rule.id,
          new Set(ruleCandidates(source, rule.parameters, rule.scope)),
        ]),
      ),
      patches,
      model: settings.model(),
      states: new Map(),
      ended,
    };
  }

  #start(snapshot: Snapshot, rule: Rule, items: readonly BatchItem[]): void {
    const model = snapshot.model;
    // The source may have been removed while the scheduler read it.
    if (
      items.length === 0 ||
      model === undefined ||
      this.#options.library.isSourceRemoved(snapshot.sourceId)
    )
      return;
    const call: Call = {
      id: randomUUID(),
      sourceId: snapshot.sourceId,
      versionId: snapshot.versionId,
      rule,
      items,
      model,
      controller: new AbortController(),
    };
    this.#calls.set(call.id, call);
    for (const item of items) {
      this.#running.add(runningKey(call.sourceId, rule.id, item.blockId));
      snapshot.states.delete(itemKey(rule.id, item.blockId));
    }
    this.#runningPerRule.set(rule.id, (this.#runningPerRule.get(rule.id) ?? 0) + 1);
    this.#options.broadcast(applyingMessage(call));
    const run = this.#apply(call, snapshot)
      .catch((error: unknown) => {
        this.#options.log(`a rule call failed: ${describeError(error)}`);
        this.#options.broadcast({
          type: "ruleApplied",
          sourceId: call.sourceId,
          ruleId: rule.id,
          blockIds: items.map(({ blockId }) => blockId),
          results: items.map(({ blockId }) => ({
            blockId,
            outcome: "failed" as const,
            message: "The result could not be applied.",
          })),
        });
      })
      .finally(() => {
        this.#calls.delete(call.id);
        for (const item of items)
          this.#running.delete(runningKey(call.sourceId, rule.id, item.blockId));
        const left = (this.#runningPerRule.get(rule.id) ?? 1) - 1;
        if (left > 0) this.#runningPerRule.set(rule.id, left);
        else this.#runningPerRule.delete(rule.id);
        this.#ended += 1;
        this.wake();
      });
    this.#track(run);
  }

  #scheduleRetry(): void {
    clearTimeout(this.#timer);
    const now = this.#now();
    const next = Math.min(
      ...[...this.#backoff.values()].map(({ until }) => until).filter((until) => until > now),
    );
    if (!Number.isFinite(next)) return;
    this.#timer = setTimeout(() => {
      this.wake();
    }, next - now);
    this.#timer.unref();
  }

  // The model call.

  async #apply(call: Call, snapshot: Snapshot): Promise<void> {
    const { runtime, credentials, library } = this.#options;
    const { rule, items, sourceId, versionId } = call;
    const singleItemCap = ruleSingleItemCap(
      call.model.contextWindow,
      this.#options.settings.tokenBudget(),
      call.model.maxTokens,
    );
    const flagged = new Set(
      (await library.flagged(sourceId, versionId)).map((passage) => passage.blockId),
    );
    const renderedBlocks: PromptBlock[] = items.map(({ blockId, input }) => ({
      id: blockId,
      type: input.block.type,
      language: input.block.type === "codeListing" ? input.block.language : undefined,
      text: input.text,
      flagged: flagged.has(blockId),
    }));
    const renderedCost = estimateBatchTokens(renderedBlocks);
    if (renderedCost > singleItemCap) {
      const blockLabel = items[0]?.blockId ?? "batch";
      const message = `This block (${String(renderedCost)} estimated tokens) exceeds the rule batch budget (${String(singleItemCap)} tokens) for ${call.model.id}.`;
      this.#options.log(
        `a rule call for block ${blockLabel} with ${call.model.id} was skipped: ${message}`,
      );
      const landed = await this.#recordFailed(
        call,
        items.map(({ blockId }) => ({ blockId, outcome: "failed" as const, message })),
      );
      this.#options.broadcast({
        type: "ruleApplied",
        sourceId,
        ruleId: rule.id,
        blockIds: items.map(({ blockId }) => blockId),
        results: landed.map(({ blockId, outcome, message }) => ({
          blockId,
          outcome,
          ...(message === undefined ? {} : { message }),
        })),
      });
      return;
    }
    const prepared = await this.#prepare(snapshot, rule, items, undefined, flagged);
    const batchTokens = items.reduce((sum, { input: { text } }) => sum + estimateTokens(text), 0);
    const completion = await runtime.complete({
      model: call.model,
      systemPrompt: prepared.systemPrompt,
      prompt: prepared.prompt(),
      maxAnswerTokens: ruleMaxAnswerTokens(rule.parameters, batchTokens),
      reasoning: ruleReasoning(
        rule.parameters,
        items.map(({ input }) => ({ text: input.text })),
      ),
      cacheKey: prepared.cacheKey,
      signal: call.controller.signal,
      onText: () => undefined,
    });
    if (completion.usage !== undefined) await this.#recordUsage(completion.usage, sourceId);
    if (completion.kind === "cancelled" || call.controller.signal.aborted) {
      this.#options.broadcast({
        type: "ruleApplied",
        sourceId,
        ruleId: rule.id,
        blockIds: items.map(({ blockId }) => blockId),
        results: [],
      });
      return;
    }
    if (completion.kind === "failed") {
      const message = credentials.redact(completion.message);
      this.#options.log(`a rule call failed at the model provider: ${message}`);
      for (const { blockId } of items) this.#backOff(runningKey(sourceId, rule.id, blockId));
      this.#options.broadcast({
        type: "ruleApplied",
        sourceId,
        ruleId: rule.id,
        blockIds: items.map(({ blockId }) => blockId),
        results: items.map(({ blockId }) => ({
          blockId,
          outcome: "failed" as const,
          message: `The model provider failed; the rule is applied again later. ${message}`.slice(
            0,
            2000,
          ),
        })),
      });
      return;
    }
    const parsed = completion.cutOff
      ? cutOffAnswer(completion.maxTokens)
      : parseAnswer(
          completion.text,
          rule.parameters,
          items.map(({ blockId, input }) => ({ id: blockId, type: input.block.type })),
        );
    if (!parsed.ok)
      this.#options.log(
        `a rule call for ${String(items.length)} block(s) with ${call.model.id} gave no usable answer: ${parsed.message}`,
      );
    else
      for (const [blockId, result] of parsed.blocks)
        if (result !== null && "failed" in result && result.detail !== undefined)
          this.#options.log(
            `a rule result for block ${blockId} with ${call.model.id} does not have the expected form ${result.detail}`,
          );
    for (const { blockId } of items) this.#backoff.delete(runningKey(sourceId, rule.id, blockId));
    const landed = await this.#options.operations.holdingFetched(sourceId, () =>
      this.#land(call, snapshot, prepared.gate, prepared.profileOriginSourceIds, parsed),
    );
    this.#options.broadcast({
      type: "ruleApplied",
      sourceId,
      ruleId: rule.id,
      blockIds: items.map(({ blockId }) => blockId),
      results: landed.map(({ blockId, outcome, message }) => ({
        blockId,
        outcome,
        ...(message === undefined ? {} : { message }),
      })),
    });
  }

  /** The prompts of a call and the gate run that its output passes. */
  async #prepare(
    snapshot: Snapshot,
    rule: Rule,
    items: readonly BatchItem[],
    repair?: { readonly code: string; readonly diagnostic: string },
    preloadedFlagged?: ReadonlySet<string>,
  ): Promise<{
    systemPrompt: string;
    prompt: () => string;
    cacheKey: string;
    profileOriginSourceIds: ReadonlySet<string>;
    gate: Omit<GateRun, "signal">;
  }> {
    const { library } = this.#options;
    const { sourceId, versionId, source, summary, ruleSet } = snapshot;
    const model = snapshot.model;
    if (model === undefined) throw new Error("No model is available.");
    // Scheduling follows the reading order. Context bounds and fiction cutoffs refer to the source.
    const members = new Set(items.map((item) => item.blockId));
    const sortedByOrder = [...snapshot.leaves.keys()].filter((id) => members.has(id));
    const firstId = sortedByOrder[0] ?? "";
    const lastId = sortedByOrder.at(-1) ?? firstId;
    const flagged =
      preloadedFlagged ??
      new Set((await library.flagged(sourceId, versionId)).map((passage) => passage.blockId));
    const blocks: PromptBlock[] = items.map(({ blockId, input }) => ({
      id: blockId,
      type: input.block.type,
      language: input.block.type === "codeListing" ? input.block.language : undefined,
      text: input.text,
      flagged: flagged.has(blockId),
    }));
    const batchIds = new Set(items.map(({ blockId }) => blockId));
    const renderedBatchTokens = estimateBatchTokens(blocks);
    const repairTokens = repair === undefined ? 0 : estimateRepairTokens(repair) + 2;
    const tokenBudget = this.#options.settings.tokenBudget();
    const fallbackBudget = contextBudget(model.contextWindow, {
      tier: tokenBudget,
      maxOutputTokens: model.maxTokens,
    });
    const maxContextTokens = Math.max(0, fallbackBudget - renderedBatchTokens - repairTokens);
    // Bound surrounding sentences and headings as well as the batch itself.
    const selected = rule.scope.kind === "passages" ? new Set(rule.scope.blockIds) : undefined;
    const material = selected
      ? {
          ...source,
          chapters: source.chapters.flatMap((chapter) => {
            const blocks = Array.from(leavesOf(chapter.blocks)).filter((block) =>
              selected.has(block.id),
            );
            return blocks.length ? [{ ...chapter, blocks }] : [];
          }),
        }
      : source;
    const context = assembleContext({
      sourceId,
      source: material,
      title: summary.title,
      fiction: summary.fiction,
      selectionBlockId: firstId,
      batchEndBlockId: lastId,
      ...(summary.fiction ? { positionBlockId: lastId } : {}),
      profile: ruleContextProfile(rule.parameters),
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxTokens,
      tokenBudget,
      flagged,
      maxContextTokens,
      excludeBlockIds: batchIds,
    });
    const visible = readableBlocks(material, summary.fiction, firstId, lastId);
    const memory = await library.readerMemory.snapshot();
    const memoryPrompt = await readerMemoryPrompt(
      library,
      memory,
      {
        sourceId,
        versionId,
        chapterId: snapshot.leaves.get(firstId)?.chapterId ?? "",
        profileIds: rule.profileIds,
        leaves: snapshot.leaves,
        ...(summary.fiction || selected ? { visible } : {}),
      },
      ruleMemoryPolicy(rule.parameters),
      model.contextWindow,
      { tier: tokenBudget, maxOutputTokens: model.maxTokens },
    );
    const texts = items.map(({ input }) => termText(input.text));
    const occurs = (term: string) => texts.some((text) => termOccurrences(text, term).length > 0);
    const purpose = glossaryPurpose(rule.parameters);
    const glossaryEntries =
      purpose === undefined
        ? []
        : ruleSet.glossary(versionId, purpose).filter((entry) => occurs(entry.term));
    const glossary = glossaryEntries.map(({ term, rendering }) => ({ term, rendering }));
    const decisions = usesDecisions(rule.parameters)
      ? ruleSet.decisions(versionId, rule.id).slice(0, PROMPT_DECISIONS)
      : [];
    // Entries and decisions that an untrusted call produced carry its untrusted material on.
    const untrustedRecords = [...glossaryEntries, ...decisions].some(
      (record) => record.untrustedContext === true,
    );
    let glossed: string[] | undefined;
    let glossHistory: Parameters<typeof rulePrompt>[0]["glossHistory"];
    if (rule.parameters.kind === "gloss") {
      glossed = [...glossedTerms(snapshot.layer, rule.id, batchIds)].filter((term) => occurs(term));
    }
    if (
      (rule.parameters.kind === "gloss" && rule.parameters.fading !== false) ||
      (rule.parameters.kind === "alongside" && rule.parameters.adaptive)
    ) {
      const meetings = glossMeetings(await library.readerMemory.history());
      const opened: string[] = [];
      const passed: { term: string; times: number }[] = [];
      const stopped: string[] = [];
      for (const [term, meeting] of meetings) {
        if (!occurs(term)) continue;
        if (meeting.passed >= GLOSS_PASS_LIMIT) stopped.push(term);
        else if (meeting.passed > 0) passed.push({ term, times: meeting.passed });
        else if (meeting.opened) opened.push(term);
      }
      glossHistory = { opened, passed, stopped };
    }
    const prompt = () =>
      rulePrompt({
        rule,
        profile: memoryPrompt.profile,
        glossary,
        decisions: decisions.map(({ text }) => text),
        ...(glossed === undefined ? {} : { glossed }),
        ...(glossHistory === undefined ? {} : { glossHistory }),
        blocks,
        ...(repair === undefined ? {} : { repair }),
      });
    return {
      systemPrompt: ruleSystemPrompt(summary.title, context, summary.fiction),
      prompt,
      cacheKey: context.cacheKey,
      profileOriginSourceIds: memoryPrompt.profileOriginSourceIds,
      gate: {
        sourceId,
        inContext: new Set([sourceId]),
        memory,
        untrusted:
          summary.trust === "untrusted" ||
          memoryPrompt.untrusted ||
          untrustedRecords ||
          [...memoryPrompt.profileOriginSourceIds].some((dep) => library.isSourceRemoved(dep)),
        request: {
          request: [kindInstruction(rule.parameters), rule.wording].filter(Boolean).join("\n"),
        },
        model,
        onUsage: (usage) => {
          void this.#recordUsage(usage, sourceId, "review");
        },
      },
    };
  }

  async #hasUntrustedOrigin(origins: ReadonlySet<string>): Promise<boolean> {
    if (origins.size === 0) return false;
    const { library } = this.#options;
    const trusts = await Promise.all(
      [...origins].map(async (dep) =>
        library.isSourceRemoved(dep) ? undefined : (await library.summary(dep))?.trust,
      ),
    );
    return (
      trusts.some((trust) => trust !== "ownWriting") ||
      [...origins].some((dep) => library.isSourceRemoved(dep))
    );
  }

  // Landing.

  async #land(
    call: Call,
    snapshot: Snapshot,
    gate: Omit<GateRun, "signal">,
    profileOriginSourceIds: ReadonlySet<string>,
    parsed: ReturnType<typeof parseAnswer>,
  ): Promise<Landed[]> {
    const { rule, items, sourceId } = call;
    if (!parsed.ok) {
      const landed = items.map(({ blockId }) => ({
        blockId,
        outcome: "failed" as const,
        message: parsed.message,
      }));
      return this.#recordFailed(call, landed);
    }
    let untrusted = gate.untrusted || (await this.#hasUntrustedOrigin(profileOriginSourceIds));
    // The gate reads plain values, so the drafts pass it as a list of entries.
    // For gloss explanations, enforce per-block readability so a fiction batch never links forward.
    const hasLocationFor = (blockId: string): ((id: string) => boolean) => {
      const allowed = readableBlocks(snapshot.source, snapshot.summary.fiction, blockId, blockId);
      return (id) => allowed.has(id);
    };
    let drafts: Drafts = new Map(
      await this.#options.gate.apply([...draftsOf(parsed.blocks, items, hasLocationFor)], {
        ...gate,
        untrusted,
        signal: call.controller.signal,
      }),
    );
    if (!untrusted && (await this.#hasUntrustedOrigin(profileOriginSourceIds))) {
      untrusted = true;
      drafts = new Map(
        await this.#options.gate.apply([...draftsOf(parsed.blocks, items, hasLocationFor)], {
          ...gate,
          untrusted,
          signal: call.controller.signal,
        }),
      );
    }
    for (let attempt = 1; ; attempt += 1) {
      call.controller.signal.throwIfAborted();
      // The patches and the records of a result land together, before or after a new version
      // copies the rules, never between. The lock is taken before the document queue, as a new
      // version takes it, and the verification of rewritten listings starts after it is released.
      const outcome = await this.exclusive(sourceId, () =>
        this.#commitResults(call, drafts, parsed, untrusted),
      );
      if (outcome !== "rejected") {
        for (const verify of outcome.verifications) this.#track(verify());
        return outcome.landed;
      }
      if (attempt >= COMMIT_ATTEMPTS) {
        const landed = items.map(({ blockId }) => ({
          blockId,
          outcome: "failed" as const,
          message: "The result could not be applied, because the block changed meanwhile.",
        }));
        const recorded = await this.#recordFailed(call, landed);
        await this.#options.operations.removeUnusedFetched(sourceId);
        return recorded;
      }
      this.#options.log(`a result of rule ${rule.id} was rejected and is committed again`);
    }
  }

  /** Builds and commits the transaction of a call's results on the current layer. */
  async #commitResults(
    call: Call,
    drafts: Drafts,
    parsed: Extract<ReturnType<typeof parseAnswer>, { ok: true }>,
    /** Whether the call held untrusted material, which its glossary entries and decisions carry on. */
    untrusted: boolean,
  ): Promise<Committed | "rejected"> {
    const taint = untrusted ? { untrustedContext: true as const } : {};
    const { documents, library } = this.#options;
    const { rule, items, sourceId, versionId } = call;
    const snapshot = await this.#current(call);
    if (snapshot === undefined) return { landed: [], verifications: [] };
    const current = snapshot.current;
    const purpose = glossaryPurpose(rule.parameters);
    const meetings =
      rule.parameters.kind === "gloss" && rule.parameters.fading !== false
        ? glossMeetings(await library.readerMemory.history())
        : new Map<string, { passed: number }>();
    const glossed = glossedTerms(
      snapshot.layer,
      rule.id,
      new Set(items.map(({ blockId }) => blockId)),
    );
    const put: Patch[] = [];
    const remove: Patch[] = [];
    const landed: Landed[] = [];
    const patchIds = new Map<string, string[]>();
    for (const item of items) {
      const { blockId } = item;
      const leaf = snapshot.leaves.get(blockId);
      if (leaf === undefined || !inRuleScope(leaf, current.scope)) continue;
      const state = this.#state(snapshot, current, blockId);
      // An item whose input changed meanwhile, or that the reader excluded or pinned, is left to
      // the scheduler.
      if (state.key !== item.key || state.input === undefined) continue;
      const draft = drafts.get(blockId);
      const old = snapshot.patches.get(itemKey(rule.id, blockId)) ?? [];
      if (draft === undefined) continue;
      if (draft.form === "failed") {
        landed.push({ blockId, outcome: "failed", message: draft.message });
        patchIds.set(
          blockId,
          old.map((patch) => patch.id),
        );
        continue;
      }
      const built = this.#patchesOf(snapshot, rule, state.input, draft, old, glossed, meetings);
      if ("failed" in built) {
        landed.push({ blockId, outcome: "failed", message: built.failed });
        patchIds.set(
          blockId,
          old.map((patch) => patch.id),
        );
        continue;
      }
      const matched = matchOld(snapshot.layer, built.patches, old);
      put.push(...matched.put);
      remove.push(...matched.remove);
      patchIds.set(
        blockId,
        matched.put.map((patch) => patch.id),
      );
      landed.push({ blockId, outcome: matched.put.length > 0 ? "modified" : "unchanged" });
    }
    let transaction: Transaction;
    try {
      transaction = changeTransaction(snapshot.source, snapshot.layer, { put, remove });
    } catch (error) {
      this.#options.log(`a result of rule ${rule.id} could not be placed: ${describeError(error)}`);
      return "rejected";
    }
    if (transaction.operations.length > 0) {
      const result = await documents.commit(
        sourceId,
        { versionId, transactionId: randomUUID(), transaction },
        { signal: call.controller.signal, startPersistence: () => undefined },
      );
      if (result.status !== 200) {
        if (result.status === 409 && result.body.error === "transactionRejected") return "rejected";
        return { landed: [], verifications: [] };
      }
      this.#options.library.trackCommittedFetched(sourceId, put);
    }
    const entries: UnstampedRuleRecord[] = [];
    const added = new Map<string, string[]>();
    if (purpose !== undefined) {
      const seen = new Set<string>();
      for (const { term, rendering } of parsed.glossary) {
        const key = termKey(term);
        if (
          key === "" ||
          seen.has(key) ||
          snapshot.ruleSet.hasGlossaryEntry(versionId, purpose, key)
        )
          continue;
        seen.add(key);
        const home =
          landed.find(
            ({ blockId, outcome }) =>
              outcome !== "failed" &&
              termOccurrences(
                termText(items.find((item) => item.blockId === blockId)?.input.text ?? ""),
                term,
              ).length > 0,
          ) ?? landed.find(({ outcome }) => outcome !== "failed");
        if (home === undefined) continue;
        const id = randomUUID();
        entries.push({
          kind: "glossaryEntry",
          id,
          versionId,
          purpose,
          term: key,
          rendering,
          ruleId: rule.id,
          blockId: home.blockId,
          ...taint,
        });
        added.set(home.blockId, [...(added.get(home.blockId) ?? []), id]);
      }
    }
    for (const text of landed.length > 0 ? parsed.decisions : []) {
      entries.push({
        kind: "ruleDecision",
        id: randomUUID(),
        versionId,
        ruleId: rule.id,
        text,
        ...taint,
      });
    }
    await this.#recordResults(call, snapshot.layer, landed, added, entries, patchIds);
    const verifications: (() => Promise<void>)[] = [];
    for (const patch of put) {
      if (patch.operation === "rewrite" && patch.verification?.state === "pending") {
        const item = items.find(({ blockId }) => blockId === patch.anchor.blockId);
        const draft = drafts.get(patch.anchor.blockId);
        if (item === undefined || draft?.form !== "code") continue;
        const listing = {
          language:
            rule.parameters.kind === "codeTranslation"
              ? rule.parameters.language
              : item.input.block.type === "codeListing"
                ? (item.input.block.language ?? "")
                : "",
          runnable: draft.runnable,
        };
        verifications.push(() => this.#verifyListing(call, patch, listing));
      }
    }
    return { landed, verifications };
  }

  /**
   * The snapshot on which a call's results may land, with the current state of its rule: none
   * when the call ended, its version was replaced, or its rule changed or is being deleted.
   */
  async #current(call: Call): Promise<(Snapshot & { readonly current: Rule }) | undefined> {
    if (call.controller.signal.aborted) return undefined;
    const snapshot = await this.#snapshot(call.sourceId);
    const current = snapshot?.rules.find((candidate) => candidate.id === call.rule.id);
    if (
      snapshot === undefined ||
      current === undefined ||
      snapshot.versionId !== call.versionId ||
      current.revision !== call.rule.revision ||
      this.#deleting.has(call.rule.id)
    )
      return undefined;
    return { ...snapshot, current };
  }

  /**
   * Records results that failed, under the rule lock, while they may still land. Answers the
   * results it recorded: none when the call, its version, or its rule is no longer current.
   */
  #recordFailed(call: Call, landed: Landed[]): Promise<Landed[]> {
    return this.exclusive(call.sourceId, async () => {
      const snapshot = await this.#current(call);
      if (snapshot === undefined) return [];
      await this.#recordResults(call, snapshot.layer, landed, new Map(), []);
      return landed;
    });
  }

  /** The new patches of one block's result, or why the result cannot land. */
  #patchesOf(
    snapshot: Snapshot,
    rule: Rule,
    input: RuleInput,
    draft: Exclude<DraftResult, { form: "failed" }>,
    old: readonly Patch[],
    glossed: Set<string>,
    meetings: ReadonlyMap<string, { readonly passed: number }>,
  ): { patches: Patch[] } | { failed: string } {
    const { source, sourceId } = snapshot;
    const blockId = input.block.id;
    // The layer without this rule's old patches of the block, which the new ones replace.
    const oldIds = new Set(old.map((patch) => patch.id));
    const base: PatchLayer = {
      patches: snapshot.layer.patches.filter((patch) => !oldIds.has(patch.id)),
    };
    const header = (anchor: Patch["anchor"]) =>
      ({
        id: randomUUID(),
        anchor,
        author: "agent",
        trigger: { kind: "rule", ruleId: rule.id },
        pinned: false,
        enabled: true,
        createdAt: this.#now(),
      }) as const;
    const whole = anchorOn(source, base, blockId, input.transformId, {
      start: 0,
      end: input.text.length,
    });
    switch (draft.form) {
      case "unchanged":
        return { patches: [] };
      case "code": {
        if (draft.code.trim() === input.text.trim() || whole === undefined) return { patches: [] };
        const patch: RewritePatch = {
          ...header(whole),
          kind: "transform",
          operation: "rewrite",
          replacement: [{ type: "text", text: draft.code }],
          ...(rule.parameters.kind === "codeTranslation"
            ? { language: rule.parameters.language }
            : {}),
          verification: { state: "pending" },
        };
        return { patches: [patch] };
      }
      case "passages": {
        const patches: RewritePatch[] = [];
        let layer = base;
        let transformId = input.transformId;
        let text = input.text;
        for (const { quote, replacement } of draft.passages) {
          const start = text.indexOf(quote);
          if (start === -1 || text.includes(quote, start + 1)) {
            return {
              failed: `The passage "${quote.slice(0, 80)}" does not occur once in the block.`,
            };
          }
          const anchor = anchorOn(source, layer, blockId, transformId, {
            start,
            end: start + quote.length,
          });
          if (anchor === undefined) return { failed: "A passage of the result is empty." };
          const patch: RewritePatch = {
            ...header(anchor),
            kind: "transform",
            operation: "rewrite",
            replacement,
          };
          layer = { patches: [...layer.patches, patch] };
          const next = versionTextOf(sourceId, layer, input.block, patch.id);
          if (next === undefined) return { failed: "A passage of the result cannot be rewritten." };
          patches.push(patch);
          transformId = patch.id;
          text = next;
        }
        return { patches };
      }
      case "glosses": {
        if (rule.parameters.kind !== "gloss") return { patches: [] };
        const subjects: readonly string[] = rule.parameters.subjects;
        const patches: Patch[] = [];
        const prepared = termText(input.text);
        for (const gloss of draft.glosses) {
          const key = termKey(gloss.term);
          const passes = meetings.get(key)?.passed ?? 0;
          if (!subjects.includes(gloss.subject) || glossed.has(key) || passes >= GLOSS_PASS_LIMIT)
            continue;
          const [first] = termOccurrences(prepared, gloss.term);
          if (first === undefined) continue;
          const anchor = anchorOn(source, base, blockId, input.transformId, first);
          if (anchor === undefined) continue;
          glossed.add(key);
          patches.push({
            ...header(anchor),
            kind: "annotation",
            operation: "gloss",
            term: gloss.term.trim(),
            ...(passes > 0 && { compact: true as const }),
            short: gloss.short,
            body: gloss.body,
            outside: gloss.outside,
          });
        }
        return { patches };
      }
      case "alongside": {
        if (whole === undefined) return { patches: [] };
        return {
          patches: [
            {
              ...header(whole),
              kind: "annotation",
              operation: "insertBlocks",
              blocks: draft.blocks,
            },
          ],
        };
      }
    }
  }

  async #recordResults(
    call: Call,
    layer: PatchLayer,
    landed: readonly Landed[],
    glossary: ReadonlyMap<string, readonly string[]>,
    entries: readonly UnstampedRuleRecord[],
    patchIds: ReadonlyMap<string, readonly string[]> = new Map(),
  ): Promise<void> {
    const { rule, items, sourceId, versionId } = call;
    const results: UnstampedRuleRecord[] = landed.flatMap((result) => {
      const item = items.find(({ blockId }) => blockId === result.blockId);
      if (item === undefined) return [];
      this.#retry.delete(runningKey(sourceId, rule.id, result.blockId));
      return [
        {
          kind: "ruleResult" as const,
          ruleId: rule.id,
          versionId,
          blockId: result.blockId,
          key: item.key,
          outcome: result.outcome,
          patchIds: [
            ...(patchIds.get(result.blockId) ??
              layer.patches
                .filter(
                  (patch) => ruleOf(patch) === rule.id && patch.anchor.blockId === result.blockId,
                )
                .map((patch) => patch.id)),
          ],
          ...(result.message === undefined ? {} : { message: result.message.slice(0, 2000) }),
          glossary: [...(glossary.get(result.blockId) ?? [])],
        },
      ];
    });
    await this.#options.library.recordRules(sourceId, [...entries, ...results]);
  }

  // Verification of rewritten listings.

  /**
   * Verifies a listing that a rule rewrote. A listing that fails goes back to the model once with
   * the diagnostic, in a call for its block alone, and the repaired listing is verified again.
   */
  async #verifyListing(
    call: Call,
    patch: RewritePatch,
    request: { readonly language: string; readonly runnable: boolean },
  ): Promise<void> {
    const { listings } = this.#options;
    const code = listingCode(patch);
    const signal = listings.signal(call.sourceId);
    try {
      const verification = await listings.check({ ...request, code, signal }, call.sourceId);
      if (verification.state === "failed") {
        const repaired = await this.#repair(call, patch, verification.diagnostic, signal);
        if (repaired.kind === "repaired") {
          const again = await listings.check(
            {
              language: request.language,
              runnable: repaired.runnable,
              code: repaired.code,
              signal,
            },
            call.sourceId,
          );
          await listings.record(call.sourceId, call.versionId, patch.id, repaired.code, again);
          return;
        }
        if (repaired.kind === "skippedBudget") {
          const suffix = `\n\n${repaired.reason}`;
          const maxBase = Math.max(0, 4000 - suffix.length);
          const diagnostic =
            verification.diagnostic.length > maxBase
              ? `${verification.diagnostic.slice(0, Math.max(0, maxBase - 1))}…${suffix}`
              : `${verification.diagnostic}${suffix}`;
          await listings.record(call.sourceId, call.versionId, patch.id, code, {
            ...verification,
            diagnostic,
          });
          return;
        }
      }
      await listings.record(call.sourceId, call.versionId, patch.id, code, verification);
    } catch (error) {
      if (signal.aborted) return;
      this.#options.log(`a rewritten listing was not verified: ${describeError(error)}`);
    }
  }

  /**
   * Asks the model to repair a listing; answers the committed repair, a budget-skip reason, or
   * `none` if no repair landed. `signal` aborts when the source is removed, which stops the repair
   * before the model call.
   */
  async #repair(
    call: Call,
    patch: RewritePatch,
    diagnostic: string,
    signal: AbortSignal,
  ): Promise<
    | { readonly kind: "repaired"; readonly code: string; readonly runnable: boolean }
    | { readonly kind: "skippedBudget"; readonly reason: string }
    | { readonly kind: "none" }
  > {
    const { runtime, documents, library } = this.#options;
    const blockId = patch.anchor.blockId;
    signal.throwIfAborted();
    const snapshot = await this.#snapshot(call.sourceId);
    const rule = snapshot?.rules.find((candidate) => candidate.id === call.rule.id);
    const current = snapshot?.layer.patches.find((candidate) => candidate.id === patch.id);
    if (
      snapshot?.model === undefined ||
      rule?.revision !== call.rule.revision ||
      current?.operation !== "rewrite" ||
      listingCode(current) !== listingCode(patch)
    )
      return { kind: "none" };
    const state = this.#state(snapshot, rule, blockId);
    if (state.input === undefined || state.key === undefined) return { kind: "none" };
    const flagged = new Set(
      (await library.flagged(call.sourceId, snapshot.versionId)).map((passage) => passage.blockId),
    );
    const block: PromptBlock = {
      id: blockId,
      type: state.input.block.type,
      language: state.input.block.type === "codeListing" ? state.input.block.language : undefined,
      text: state.input.text,
      flagged: flagged.has(blockId),
    };
    const repairPayload = { code: listingCode(patch), diagnostic };
    const combinedRepairTokens =
      estimateBatchTokens([block]) + estimateRepairTokens(repairPayload) + 2;
    const combinedBudget = ruleRepairBudget(
      snapshot.model.contextWindow,
      this.#options.settings.tokenBudget(),
      snapshot.model.maxTokens,
    );
    if (combinedRepairTokens > combinedBudget) {
      const reason = `Automatic repair was skipped: combined repair input (${String(combinedRepairTokens)} estimated tokens) exceeds the rule context budget (${String(combinedBudget)} tokens) for ${snapshot.model.id}.`;
      this.#options.log(
        `a repair call for block ${blockId} with ${snapshot.model.id} was skipped: ${reason}`,
      );
      return { kind: "skippedBudget", reason };
    }
    const item = { blockId, input: state.input, key: state.key };
    const prepared = await this.#prepare(snapshot, rule, [item], repairPayload, flagged);
    signal.throwIfAborted();
    const prompt = prepared.prompt();
    signal.throwIfAborted();
    const completion = await runtime.complete({
      model: snapshot.model,
      systemPrompt: prepared.systemPrompt,
      prompt,
      maxAnswerTokens: ruleMaxAnswerTokens(rule.parameters, estimateTokens(state.input.text)),
      reasoning: ruleReasoning(rule.parameters, [{ text: state.input.text }], diagnostic),
      cacheKey: prepared.cacheKey,
      signal,
      onText: () => undefined,
    });
    if (completion.usage !== undefined) await this.#recordUsage(completion.usage, call.sourceId);
    if (completion.kind !== "completed") return { kind: "none" };
    const parsed = completion.cutOff
      ? cutOffAnswer(completion.maxTokens)
      : parseAnswer(completion.text, rule.parameters, [
          { id: blockId, type: state.input.block.type },
        ]);
    if (!parsed.ok)
      this.#options.log(
        `a repair call for a listing with ${snapshot.model.id} gave no usable answer: ${parsed.message}`,
      );
    const result = parsed.ok ? parsed.blocks.get(blockId) : undefined;
    if (result == null || !("form" in result) || result.form !== "code") return { kind: "none" };
    const code = result.result.code;
    if (code.trim() === "" || code === listingCode(patch)) return { kind: "none" };
    const repaired: RewritePatch = {
      ...current,
      replacement: [{ type: "text", text: code }],
      verification: { state: "pending" },
    };
    const committed = await documents.commit(call.sourceId, {
      versionId: snapshot.versionId,
      transactionId: randomUUID(),
      transaction: changeTransaction(snapshot.source, snapshot.layer, {
        put: [repaired],
        remove: [],
      }),
    });
    return committed.status === 200
      ? { kind: "repaired", code, runnable: result.result.runnable }
      : { kind: "none" };
  }

  // Changes of the layer that rules make outside a call.

  /** Removes a rule's unpinned results outside its scope, after the scope was restricted. */
  async #removeOutside(sourceId: string, rule: Rule): Promise<void> {
    const source = await this.#options.library.source(sourceId, rule.versionId);
    const leaves = indexLeafBlocks(source);
    await this.#commitChange(sourceId, rule.versionId, (layer) => ({
      put: [],
      remove: layer.patches.filter((patch) => {
        if (ruleOf(patch) !== rule.id || patch.pinned) return false;
        const leaf = leaves.get(patch.anchor.blockId);
        return leaf === undefined || !inRuleScope(leaf, rule.scope);
      }),
    }));
  }

  /**
   * Commits a change of the current layer in one transaction that no client's undo history
   * holds, building it again when another change came first. Answers the transaction's position,
   * or undefined when there was nothing to change.
   */
  async #commitChange(
    sourceId: string,
    versionId: string,
    change: (layer: PatchLayer) => { put: Patch[]; remove: Patch[] },
  ): Promise<{ epoch: string; sequence: number } | undefined> {
    const { documents, library } = this.#options;
    for (let attempt = 1; ; attempt += 1) {
      const current = await documents.current(sourceId);
      if (current?.versionId !== versionId) return undefined;
      const wanted = change(current.layer);
      if (wanted.put.length === 0 && wanted.remove.length === 0) return undefined;
      const source = await library.source(sourceId, versionId);
      const result = await documents.commit(sourceId, {
        versionId,
        transactionId: randomUUID(),
        transaction: changeTransaction(source, current.layer, wanted),
      });
      if (result.status === 200) {
        await this.#options.operations.removeUnusedFetched(sourceId);
        return result.body ?? undefined;
      }
      const error = "body" in result ? result.body.error : String(result.status);
      if (error !== "transactionRejected" || attempt >= COMMIT_ATTEMPTS) {
        throw new Error(`The rule's patches could not be changed (${error}).`);
      }
    }
  }

  /**
   * The removal of the patches of deleted rules from a layer just read, as deleting the rule
   * removes them: patches anchored to a removed rewrite move to the text below it. Deletion is
   * permanent, so a result that another writer recorded before it saw the deletion, and that
   * arrived after it, is removed when the layer is read.
   */
  async #withoutDeletedRules(
    sourceId: string,
    versionId: string,
    layer: PatchLayer,
  ): Promise<Transaction | undefined> {
    const { library } = this.#options;
    const { deleted } = await library.ruleSet(sourceId);
    const remove = layer.patches.filter((patch) => {
      const ruleId = ruleOf(patch);
      return ruleId !== undefined && deleted.has(ruleId);
    });
    if (remove.length === 0) return undefined;
    const source = await library.source(sourceId, versionId);
    return changeTransaction(source, layer, { put: [], remove });
  }

  /** Records an exclusion when a client's transaction removes a rule's patch. */
  #clientCommitted(
    sourceId: string,
    versionId: string,
    previous: PatchLayer,
    transaction: Transaction,
  ): Promise<void> {
    const excluded = new Map<string, UnstampedRuleRecord>();
    for (const operation of transaction.operations) {
      if (operation.type !== "remove") continue;
      const patch = previous.patches.find((candidate) => candidate.id === operation.patchId);
      const ruleId = patch === undefined ? undefined : ruleOf(patch);
      if (patch === undefined || ruleId === undefined) continue;
      excluded.set(itemKey(ruleId, patch.anchor.blockId), {
        kind: "ruleExcluded",
        ruleId,
        versionId,
        blockId: patch.anchor.blockId,
      });
    }
    if (excluded.size === 0) return Promise.resolve();
    const recorded = this.#options.library
      .recordRules(sourceId, [...excluded.values()])
      .then(() => {
        this.wake();
      })
      .catch((error: unknown) => {
        this.#options.log(`an exclusion of a rule was not recorded: ${describeError(error)}`);
      });
    this.#track(recorded);
    return recorded;
  }

  /**
   * Runs work that no creation, change, or deletion of the source's rules interleaves with, such
   * as the making of a new version, which copies the rules.
   */
  exclusive<T>(sourceId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.#mutations.get(sourceId) ?? Promise.resolve()).then(work);
    const barrier = next.catch(() => undefined);
    this.#mutations.set(sourceId, barrier);
    void barrier.then(() => {
      if (this.#mutations.get(sourceId) === barrier) this.#mutations.delete(sourceId);
    });
    return next;
  }

  // Helpers.

  /** The rejection of a change to a rule of an earlier version, which no client changes. */
  async #earlierVersion(
    sourceId: string,
    rule: Rule,
  ): Promise<{ status: 409; body: { error: "versionMismatch"; versionId: string } } | undefined> {
    const versionId = await this.#options.library.currentVersion(sourceId);
    return versionId === undefined || versionId === rule.versionId
      ? undefined
      : { status: 409, body: { error: "versionMismatch", versionId } };
  }

  /** Reads a source's rules and tells the windows when another writer changed them. */
  async #ruleSet(sourceId: string): Promise<RuleSet> {
    const ruleSet = await this.#options.library.ruleSet(sourceId);
    const signature = canonicalJson([ruleSet.rules, [...ruleSet.deleted].sort()]);
    const known = this.#signatures.get(sourceId);
    this.#signatures.set(sourceId, signature);
    if (known !== undefined && known !== signature) {
      this.#options.broadcast({ type: "rulesChanged", sourceId });
      this.wake();
    }
    return ruleSet;
  }

  async #changed(sourceId: string): Promise<void> {
    const known = this.#signatures.get(sourceId);
    this.#signatures.delete(sourceId);
    await this.#ruleSet(sourceId);
    if (known === this.#signatures.get(sourceId)) return;
    this.#options.broadcast({ type: "rulesChanged", sourceId });
    this.wake();
  }

  #backOff(key: string): void {
    const delays = this.#options.retryDelays ?? RETRY_DELAYS;
    const attempts = (this.#backoff.get(key)?.attempts ?? 0) + 1;
    const delay = delays[Math.min(attempts, delays.length) - 1] ?? 0;
    this.#backoff.set(key, { attempts, until: this.#now() + delay });
  }

  async #recordUsage(usage: CallUsage, sourceId: string, operation = "rule"): Promise<void> {
    try {
      await this.#options.library.recordUsage(usage, operation, sourceId);
    } catch (error) {
      this.#options.log(`usage of a rule call was not recorded: ${describeError(error)}`);
    }
  }

  #track(work: Promise<unknown>): void {
    this.#work.add(work);
    void work.finally(() => this.#work.delete(work));
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }
}

/** Where a window's view lies. A reader can open a fold in one window that the shared layer keeps. */
function locateWindow(snapshot: Snapshot, window: Pick<ReadingWindow, "view" | "ahead">) {
  for (const order of [snapshot.visible, snapshot.unfolded]) {
    const first = order.index.get(window.view.first);
    const last = order.index.get(window.view.last);
    const ahead = order.index.get(window.ahead);
    if (first !== undefined && last !== undefined && ahead !== undefined)
      return { order, first, last, ahead };
  }
  return undefined;
}

function checkScope(
  source: SourceVersion,
  parameters: RuleParameters,
  scope: RuleScope,
): "scopeNotFound" | "notCandidate" | undefined {
  switch (scope.kind) {
    case "document":
      return undefined;
    case "passages": {
      const leaves = indexLeafBlocks(source);
      return scope.blockIds.every((id) => leaves.has(id)) ? undefined : "scopeNotFound";
    }
    case "chapter":
      return source.chapters.some((chapter) => chapter.id === scope.chapterId)
        ? undefined
        : "scopeNotFound";
    case "block": {
      const leaf = indexLeafBlocks(source).get(scope.blockId);
      if (leaf === undefined) return "scopeNotFound";
      return isRuleCandidate(leaf.block, parameters) ? undefined : "notCandidate";
    }
  }
}

function ruleOf(patch: Patch): string | undefined {
  return patch.trigger.kind === "rule" ? patch.trigger.ruleId : undefined;
}

function runningKey(sourceId: string, ruleId: string, blockId: string): string {
  return `${sourceId}\u0000${ruleId}\u0000${blockId}`;
}

function sessionKey(connection: EventsConnection, sourceId: string): string {
  return `${String(connection.id)}\u0000${sourceId}`;
}

/** The cache key of a result: the input text, the rule's revision, and the model. */
function resultKey(text: string, rule: Rule, model: ModelInfo | undefined): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        text,
        rule.revision,
        model === undefined ? "" : `${model.provider}/${model.id}`,
      ]),
    )
    .digest("hex");
}

/** The indexes from `from` to `to`, inclusive, in that direction. */
function range(from: number, to: number): number[] {
  if (from < 0 || to < 0) return [];
  const step = from <= to ? 1 : -1;
  return Array.from({ length: Math.abs(to - from) + 1 }, (_, index) => from + index * step);
}

function applyingMessage(call: Call): SharedMessage {
  return {
    type: "ruleApplying",
    sourceId: call.sourceId,
    ruleId: call.rule.id,
    blockIds: call.items.map(({ blockId }) => blockId),
  };
}

/** The answer of a call that stopped at its output limit. */
function cutOffAnswer(limit: number): { readonly ok: false; readonly message: string } {
  return {
    ok: false,
    message: `The model's answer was cut off at its output limit of ${String(limit)} tokens.`,
  };
}

/** The terms that a rule glosses on blocks outside `except`, by term key. */
function glossedTerms(layer: PatchLayer, ruleId: string, except: ReadonlySet<string>): Set<string> {
  const terms = new Set<string>();
  for (const patch of layer.patches) {
    if (
      patch.operation === "gloss" &&
      ruleOf(patch) === ruleId &&
      !except.has(patch.anchor.blockId)
    )
      terms.add(termKey(patch.term));
  }
  return terms;
}

/** The content of each block's result, converted from Markdown, for the gate. */
function draftsOf(
  results: ReadonlyMap<string, BlockResult | null | ResultFailure>,
  items: readonly BatchItem[],
  hasLocationFor: (blockId: string) => (id: string) => boolean,
): Map<string, DraftResult> {
  const drafts = new Map<string, DraftResult>();
  for (const { blockId, input } of items) {
    const result = results.get(blockId);
    if (result === undefined) continue;
    if (result === null) {
      drafts.set(blockId, { form: "unchanged" });
      continue;
    }
    if ("failed" in result) {
      drafts.set(blockId, { form: "failed", message: result.failed });
      continue;
    }
    const prefix = `${blockId}.rule`;
    switch (result.form) {
      case "code":
        drafts.set(blockId, {
          form: "code",
          code: result.result.code.replace(/^\n+|\s+$/gu, ""),
          runnable: result.result.runnable,
        });
        break;
      case "passages":
        drafts.set(blockId, {
          form: "passages",
          passages: result.result.passages
            .filter(({ quote, replacement }) => quote !== replacement)
            .map(({ quote, replacement }) => ({
              quote,
              replacement: replacementOf(replacement, input.block),
            })),
        });
        break;
      case "glosses": {
        const hasLocation = hasLocationFor(blockId);
        drafts.set(blockId, {
          form: "glosses",
          glosses: result.result.glosses.map((gloss, index) => ({
            term: gloss.term,
            subject: gloss.subject,
            short: gloss.short,
            body: answerBlocks(gloss.explanation, `${prefix}.gloss${String(index)}`, hasLocation),
            outside: gloss.outside,
          })),
        });
        break;
      }
      case "alongside":
        drafts.set(blockId, {
          form: "alongside",
          blocks: insertedAnswer(result.result.text, prefix),
        });
        break;
    }
  }
  return drafts;
}

/**
 * Gives new patches the IDs of the old patches they replace: transforms in chain order, glosses
 * by term, and inserted blocks in order. A replaced patch keeps its creation time and whether it is
 * switched on. Old patches without a counterpart are removed.
 */
function matchOld(
  layer: PatchLayer,
  fresh: readonly Patch[],
  old: readonly Patch[],
): { put: Patch[]; remove: Patch[] } {
  const oldIds = new Set(old.map((patch) => patch.id));
  const oldTransforms = blockChain(
    { patches: layer.patches.filter((patch) => oldIds.has(patch.id)) },
    old[0]?.anchor.blockId ?? "",
  );
  const loose = old.filter((patch) => patch.kind !== "transform" || !oldTransforms.includes(patch));
  const renamed = new Map<string, Patch>();
  const used = new Set<string>();
  let transformIndex = 0;
  for (const patch of fresh) {
    let counterpart: Patch | undefined;
    if (patch.kind === "transform") {
      counterpart = oldTransforms[transformIndex];
      transformIndex += 1;
    } else {
      counterpart = loose.find(
        (candidate) =>
          !used.has(candidate.id) &&
          candidate.operation === patch.operation &&
          (patch.operation !== "gloss" ||
            (candidate.operation === "gloss" && termKey(candidate.term) === termKey(patch.term))),
      );
    }
    if (counterpart !== undefined) {
      used.add(counterpart.id);
      renamed.set(patch.id, {
        ...patch,
        id: counterpart.id,
        createdAt: counterpart.createdAt,
        enabled: counterpart.enabled,
      });
    }
  }
  const idOf = (id: string) => renamed.get(id)?.id ?? id;
  const put = fresh.map((patch) => {
    const next = renamed.get(patch.id) ?? patch;
    const transformId = next.anchor.transformId;
    return transformId === undefined || !renamed.has(transformId)
      ? next
      : { ...next, anchor: { ...next.anchor, transformId: idOf(transformId) } };
  });
  return { put, remove: old.filter((patch) => !used.has(patch.id)) };
}

export type { RuleResultRecord };
