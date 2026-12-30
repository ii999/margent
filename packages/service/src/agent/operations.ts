// Operations on a selection: a single model call whose result lands at the selection.
//
// An operation streams its result to every client subscribed to the source. The service keeps the
// text of each running operation, so a client that subscribes during the stream receives it from
// the start, followed by the popovers it keeps for the source. The complete result is committed as one transaction under the transaction ID the
// requesting client chose, except a popover, which stays with the service until the reader pins
// or dismisses it. An operation that fails or is cancelled commits nothing.

import { randomUUID } from "node:crypto";
import {
  blockText,
  createAnchor,
  guideProfile,
  indexLeafBlocks,
  resolveAnchor,
  type Anchor,
  type Block,
  type LeafBlock,
  type Patch,
} from "@margent/document";
import {
  LANDING_FORMS,
  TERM_LIMIT,
  codeLanguageOf,
  offersAction,
  selectionKind,
  type Action,
  type ConversationEvent,
  type LandingForm,
  type OperationOutcome,
  type OperationRequest,
  type ReadingRequest,
  type ReadingResult,
  type PreviewView,
  type SharedMessage,
} from "@margent/protocol";
import { DESKTOP_DEVICE, type HandlerResult } from "../api.js";
import { DiagnosticError, describeError } from "../diagnostics.js";
import type { Documents } from "../documents.js";
import type { Gate, GateRun } from "../gate/gate.js";
import { fetchedAssets } from "../library/fetched-images.js";
import type { Library } from "../library/library.js";
import {
  explanationDependencies,
  type ExplanationDependencies,
} from "../library/memory-records.js";
import type { AgentSettings } from "./agent.js";
import type { Credentials } from "./credentials.js";
import {
  assembleContext,
  readableBlocks,
  resolveActiveBlock,
  resolveContextSelectionRange,
} from "./context.js";
import type { Listings } from "./listings.js";
import { createViewPreview } from "./reading-views.js";
import { repairReadingAnswer, showRepairProgress } from "./answer-repair.js";
import { answerEvidence, type AnswerEvidence } from "./evidence.js";
import { answerBlocks, historyBody, historyText, insertedAnswer, replacementOf } from "./output.js";
import { actionInstruction, actionPrompt, readerMemoryPrompt, systemPrompt } from "./prompts.js";
import {
  actionContextProfile,
  actionMemoryPolicy,
  actionOutputSpec,
  actionReasoning,
  type ReasoningLevel,
} from "./policy.js";
import type { AgentRuntime, CallUsage } from "./runtime.js";
import type { Rules } from "../rules/rules.js";
import { readingSubject, runReadingTask } from "./reading-task.js";
import { startMeasurement } from "../measurement/measurement.js";

/** The popovers kept for the reader to pin or dismiss. The oldest is discarded beyond this. */
const KEPT_POPOVERS = 100;
/**
 * How long the outcome of an ended operation is replayed to a window that subscribes again, such
 * as one that opened a new version of the source meanwhile, and how many outcomes are kept.
 */
const ENDED_REPLAY_MS = 5 * 60_000;
const ENDED_KEPT = 100;

interface RunningOperation {
  readonly id: string;
  readonly sourceId: string;
  /** The phone that asked for the operation, or the desktop. */
  readonly deviceId: string;
  /** How the gate applies to the result. */
  readonly gate: Omit<GateRun, "signal">;
  readonly versionId: string;
  readonly evidence: AnswerEvidence;
  readonly hasLocation: (id: string) => boolean;
  readonly transactionId: string;
  readonly action: Action;
  readonly form: LandingForm;
  readonly anchor: Anchor;
  readonly targetWords: number;
  /**
   * For a result that the history records as an explanation, its term and the profile revisions
   * it depends on.
   */
  readonly explanation?: {
    readonly term: string;
    readonly dependencies: ExplanationDependencies;
  };
  /** For a translation of a whole code listing, the language its rewrite is verified in. */
  readonly listingLanguage?: string;
  /** Source IDs of retained inferred profile entries whose removal must escalate Gate taint. */
  readonly profileOriginSourceIds: ReadonlySet<string>;
  readonly controller: AbortController;
  cancellable: boolean;
  text: string;
  views?: PreviewView[];
}

interface RunningReading {
  readonly sourceId: string;
  /** The phone that asked for the task, or the desktop. */
  readonly deviceId: string;
  /** Whether the task prepares a suggestion that the reader did not ask for. */
  readonly proactive: boolean;
  readonly controller: AbortController;
  progress?: Extract<SharedMessage, { type: "readingProgress" }>;
}

interface KeptPopover {
  readonly sourceId: string;
  readonly versionId: string;
  readonly anchor: Anchor;
  readonly body: readonly Block[];
  readonly text: string;
  readonly trigger?: "conversation";
  readonly untrusted?: boolean;
}

export interface OperationsOptions {
  readonly library: Library;
  readonly documents: Documents;
  readonly runtime: AgentRuntime;
  readonly settings: AgentSettings;
  readonly credentials: Credentials;
  readonly gate: Gate;
  readonly listings: Listings;
  readonly broadcast: (message: SharedMessage) => void;
  readonly log: (message: string) => void;
  readonly now?: () => number;
}

export class Operations {
  readonly #options: OperationsOptions;
  /** The running reading tasks, by the transaction ID that names each. */
  readonly #reading = new Map<string, RunningReading>();
  /**
   * The latest results of reading tasks, in the order they ended. They are small, and a phone can
   * come back to a task long after it ended, so only their number is limited.
   */
  readonly #readingEnded = new Map<
    string,
    { readonly sourceId: string; readonly result: ReadingResult }
  >();
  readonly #running = new Map<string, RunningOperation>();
  /** The phones revoked since the service started, whose operations still in preparation must not run. */
  readonly #revoked = new Set<string>();
  readonly #popovers = new Map<string, KeptPopover>();
  /** The recent outcomes of ended operations, other than popovers, in the order they ended. */
  readonly #ended = new Map<
    string,
    {
      readonly sourceId: string;
      readonly transactionId: string;
      readonly action: Action;
      readonly outcome: OperationOutcome;
      readonly endedAt: number;
    }
  >();
  /** The operations that have not ended, for tests and shutdown. */
  readonly #settled = new Set<Promise<void>>();
  /**
   * The number of results and allowed items of each source that may have fetched images not yet
   * committed or kept, during which no fetched image of the source is deleted.
   */
  readonly #landing = new Map<string, number>();
  /** The running deletion of unused fetched images of each source, which landing waits for. */
  readonly #cleaning = new Map<string, Promise<void>>();
  /** Sources that need cleanup after the last result or allowed item lands. */
  readonly #cleanupAfterLanding = new Set<string>();

  constructor(options: OperationsOptions) {
    this.#options = options;
    options.documents.onSubscribed = (sourceId, deliver) => {
      this.#replay(sourceId, deliver);
    };
    options.documents.keptFetched = (sourceId) => this.#keptFetched(sourceId);
    options.library.onSourceRemoved((sourceId) => {
      this.#forget(sourceId);
    });
  }

  /**
   * Cancels the running operations of a removed source and drops its kept popovers and the
   * outcomes of its ended operations.
   */
  #forget(sourceId: string): void {
    this.#cancelReading((task) => task.sourceId === sourceId);
    for (const [transactionId, ended] of this.#readingEnded) {
      if (ended.sourceId === sourceId) this.#readingEnded.delete(transactionId);
    }
    for (const [operationId, ended] of this.#ended) {
      if (ended.sourceId === sourceId) this.#ended.delete(operationId);
    }
    for (const operation of this.#running.values()) {
      if (operation.sourceId === sourceId) operation.controller.abort();
    }
    for (const [operationId, popover] of this.#popovers) {
      if (popover.sourceId === sourceId) this.#popovers.delete(operationId);
    }
    this.#cleanupAfterLanding.delete(sourceId);
  }

  /**
   * Starts a reading task and answers without waiting for the model. The result is broadcast, and
   * kept for a window that subscribes again.
   */
  async read(
    sourceId: string,
    request: ReadingRequest,
    rules: Rules,
    deviceId = DESKTOP_DEVICE,
  ): Promise<HandlerResult<"readingTask">> {
    const { transactionId, intent } = request;
    if (this.#reading.has(transactionId)) return { status: 409, body: { error: "rejected" } };
    const task: RunningReading = {
      sourceId,
      deviceId,
      proactive: intent.kind === "assist",
      controller: new AbortController(),
    };
    // Registered before the first wait, so that a cancellation meanwhile reaches the task.
    this.#reading.set(transactionId, task);
    let subject: Awaited<ReturnType<typeof readingSubject>>;
    try {
      subject = await readingSubject(this.#options, sourceId, request);
    } catch (error) {
      this.#reading.delete(transactionId);
      throw error;
    }
    if ("status" in subject) {
      this.#reading.delete(transactionId);
      return subject;
    }
    this.#readingEnded.delete(transactionId);
    const { signal } = task.controller;
    this.#track(
      runReadingTask(
        this.#options,
        sourceId,
        request,
        subject,
        rules,
        signal,
        (completed, total) => {
          task.progress = {
            type: "readingProgress",
            sourceId,
            versionId: request.versionId,
            transactionId,
            completed,
            total,
          };
          this.#options.broadcast(task.progress);
        },
      )
        .catch((error: unknown): ReadingResult => {
          if (signal.aborted) return { kind: "failed", reason: "cancelled" };
          this.#options.log("Reading task failed: " + describeError(error));
          return { kind: "failed", reason: "internal" };
        })
        .then((result) => {
          this.#reading.delete(transactionId);
          if (!this.#options.library.isSourceRemoved(sourceId)) {
            this.#readingEnded.set(transactionId, { sourceId, result });
            for (const oldest of this.#readingEnded.keys()) {
              if (this.#readingEnded.size <= ENDED_KEPT) break;
              this.#readingEnded.delete(oldest);
            }
          }
          this.#options.broadcast({ type: "readingEnded", sourceId, transactionId, result });
        }),
    );
    return { status: 202 };
  }

  cancelReading(sourceId: string, transactionId: string): HandlerResult<"cancelReadingTask"> {
    const task = this.#reading.get(transactionId);
    if (task?.sourceId !== sourceId) return { status: 404, body: { error: "notFound" } };
    task.controller.abort();
    return { status: 204 };
  }

  async start(
    sourceId: string,
    request: OperationRequest,
    deviceId = DESKTOP_DEVICE,
  ): Promise<HandlerResult<"startOperation">> {
    const { library, documents, settings } = this.#options;
    const model = settings.model();
    if (model === undefined) return { status: 409, body: { error: "noCredential" } };
    const { action, selection } = request;
    if (action === "translation" && request.language === undefined) {
      return { status: 422, body: { error: "actionNotOffered" } };
    }
    const current = await documents.current(sourceId);
    const summary = current && (await library.summary(sourceId, current.versionId));
    if (current === undefined || summary === undefined) {
      return { status: 404, body: { error: "notFound" } };
    }
    if (current.versionId !== request.versionId) {
      return { status: 409, body: { error: "versionMismatch", versionId: current.versionId } };
    }
    const source = await library.source(sourceId, current.versionId);
    const range = resolveAnchor(source, current.layer, selection.anchor);
    if (!range.ok) {
      return { status: 422, body: { error: "anchorUnresolved" } };
    }
    const exact = createAnchor(source, current.layer, { ...selection.anchor, ...range.value });
    if (!exact.ok || exact.value.anchor.quote !== selection.text) {
      return { status: 422, body: { error: "anchorUnresolved" } };
    }
    const selectionText = exact.value.anchor.quote;
    const kind = selectionKind(source, current.layer, exact.value.anchor, summary.fiction);
    if (!offersAction(kind, action)) {
      return { status: 422, body: { error: "actionNotOffered" } };
    }
    const leaves = indexLeafBlocks(source);
    const leaf = leaves.get(selection.anchor.blockId);
    if (leaf === undefined) return { status: 422, body: { error: "anchorUnresolved" } };
    const target = leaf.block;
    const positionBlock =
      request.position !== undefined && leaves.has(request.position.blockId)
        ? request.position.blockId
        : undefined;
    const visible = readableBlocks(source, summary.fiction, target.id, positionBlock);

    const flagged = new Set(
      (await library.flagged(sourceId, current.versionId)).map((passage) => passage.blockId),
    );
    const activeView = resolveActiveBlock(source, current.layer, exact.value.anchor);
    const selectionRange = resolveContextSelectionRange(
      source,
      current.layer,
      exact.value.anchor,
      activeView,
    );
    const displayedBlockText = activeView?.displayedText ?? blockText(target);
    const isWholeBlock = selectionText.trim() === displayedBlockText.trim();
    const isInlineCode = kind === "code" && target.type !== "codeListing";
    const explains = action === "meaning" || action === "background" || action === "explain";
    const wantsLineage = explains && (kind === "word" || kind === "character");
    const tokenBudget = settings.tokenBudget();
    const context = assembleContext({
      sourceId,
      source,
      title: summary.title,
      fiction: summary.fiction,
      selectionBlockId: target.id,
      ...(positionBlock === undefined ? {} : { positionBlockId: positionBlock }),
      profile: actionContextProfile(action),
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxTokens,
      tokenBudget,
      flagged,
      ...(activeView === undefined ? {} : { activeBlocks: new Map([[target.id, activeView]]) }),
      ...(wantsLineage ? { lineageTerm: selectionText } : {}),
      ...(action === "character" ? { characterName: selectionText } : {}),
      selectionQuote: selectionText,
      ...(selectionRange === undefined ? {} : { selectionRange }),
    });
    const outputSpec = actionOutputSpec(action, selectionText, {
      selectionKind: kind,
      characterMatches: context.characterMatches,
    });
    const term = kind === "word" || kind === "character" ? selectionText : undefined;
    const listingLanguage =
      action === "translation" &&
      request.language !== undefined &&
      target.type === "codeListing" &&
      isWholeBlock
        ? request.language
        : undefined;
    const recordsExplanation =
      explains && term !== undefined && Array.from(term).length <= TERM_LIMIT;
    const memory = library.readerMemory;
    const snapshot = await memory.snapshot();
    const memoryPrompt = await readerMemoryPrompt(
      library,
      snapshot,
      {
        sourceId,
        versionId: current.versionId,
        chapterId: leaf.chapterId,
        profileIds: guideProfile(current.layer, leaves, leaf.chapterId, source, target.id),
        leaves,
        ...(term === undefined ? {} : { term }),
        ...(summary.fiction ? { visible } : {}),
      },
      actionMemoryPolicy(action, summary.fiction),
      model.contextWindow,
      { tier: tokenBudget, maxOutputTokens: model.maxTokens },
    );
    await memory.record({
      kind: "asked",
      sourceId,
      versionId: current.versionId,
      blockId: target.id,
      via: action,
    });
    const requestDescription = actionInstruction({
      action,
      selectionKind: kind,
      selection: selectionText,
      isWholeBlock,
      isInlineCode,
      ...(request.language === undefined ? {} : { codeLanguage: request.language }),
      characterMatches: context.characterMatches,
      readerLanguage: request.readerLanguage,
    });
    const operation: RunningOperation = {
      id: randomUUID(),
      sourceId,
      deviceId,
      gate: {
        sourceId,
        inContext: new Set([sourceId]),
        memory: snapshot,
        untrusted:
          summary.trust === "untrusted" ||
          memoryPrompt.untrusted ||
          [...memoryPrompt.profileOriginSourceIds].some((dep) => library.isSourceRemoved(dep)),
        request: {
          request: requestDescription,
          subject: selectionText,
        },
        model,
        onUsage: (usage) => {
          void this.#recordUsage(usage, "review", sourceId);
        },
      },
      versionId: current.versionId,
      hasLocation: (id) => visible.has(id),
      evidence: answerEvidence(
        leaves,
        (id) => visible.has(id),
        request.readerLanguage,
        explains || action === "character",
      ),
      transactionId: request.transactionId,
      action,
      form: LANDING_FORMS[action],
      anchor: selection.anchor,
      targetWords: outputSpec.targetWords,
      ...(recordsExplanation
        ? {
            explanation: {
              term,
              dependencies: explanationDependencies(
                snapshot.revisions.filter(({ id }) => memoryPrompt.profileIds.has(id)),
                memoryPrompt.bodies,
              ),
            },
          }
        : {}),
      ...(listingLanguage === undefined ? {} : { listingLanguage }),
      profileOriginSourceIds: memoryPrompt.profileOriginSourceIds,
      controller: new AbortController(),
      cancellable: true,
      text: "",
    };
    // The source may have been removed, or the phone revoked, while the operation was prepared.
    if (library.isSourceRemoved(sourceId) || this.#revoked.has(deviceId)) {
      return { status: 404, body: { error: "notFound" } };
    }
    this.#running.set(operation.id, operation);
    this.#options.broadcast(startedMessage(operation));

    const run = this.#run(operation, target, {
      model,
      systemPrompt: systemPrompt(summary.title, context, {
        form: outputSpec.form,
        fiction: summary.fiction,
      }),
      prompt: actionPrompt({
        action,
        selectionKind: kind,
        selection: selectionText,
        selectionBlockId: target.id,
        blockType: target.type,
        isWholeBlock,
        isInlineCode,
        context,
        readerLanguage: request.readerLanguage,
        memory: [memoryPrompt.profile, memoryPrompt.history],
        ...(request.language === undefined ? {} : { codeLanguage: request.language }),
      }),
      maxAnswerTokens: outputSpec.maxAnswerTokens,
      reasoning: actionReasoning(action, selectionText, target.type),
      cacheKey: context.cacheKey,
    }).finally(() => {
      this.#running.delete(operation.id);
      this.#settled.delete(run);
    });
    this.#settled.add(run);
    library.measure(
      startMeasurement(sourceId, request.readingSession, "operation", request.action),
    );
    return { status: 200, body: { operationId: operation.id } };
  }

  cancel(operationId: string): HandlerResult<"cancelOperation"> {
    const operation = this.#running.get(operationId);
    if (!operation?.cancellable) {
      return { status: 404, body: { error: "notFound" } };
    }
    operation.controller.abort();
    return { status: 204 };
  }

  async pin(operationId: string, transactionId: string): Promise<HandlerResult<"pinPopover">> {
    const popover = this.#popovers.get(operationId);
    if (popover === undefined) return { status: 404, body: { error: "notFound" } };
    const patch: Patch = {
      ...this.#header(popover.anchor, popover.trigger),
      kind: "annotation",
      operation: "popover",
      pinned: true,
      body: popover.body,
    };
    const result = await this.#options.documents.submit(popover.sourceId, {
      versionId: popover.versionId,
      transactionId,
      transaction: { operations: [{ type: "add", patch }] },
    });
    if (result.status === 200) this.#popovers.delete(operationId);
    return result;
  }

  async dismiss(operationId: string): Promise<HandlerResult<"dismissPopover">> {
    const popover = this.#popovers.get(operationId);
    if (popover === undefined) return { status: 404, body: { error: "notFound" } };
    this.#popovers.delete(operationId);
    await this.removeUnusedFetched(popover.sourceId);
    return { status: 204 };
  }

  /** Allows a blocked link or image of a kept popover and answers its new body. */
  async allowInPopover(
    operationId: string,
    itemId: string,
  ): Promise<HandlerResult<"allowPopoverItem">> {
    const popover = this.#popovers.get(operationId);
    if (popover === undefined) return { status: 404, body: { error: "notFound" } };
    return this.holdingFetched(popover.sourceId, async () => {
      const allowed = await this.#options.gate.allow(popover.body, itemId, popover.sourceId);
      if (!allowed.ok) {
        return allowed.error === "notFound"
          ? { status: 404, body: { error: "notFound" } }
          : { status: 502, body: { error: "fetchFailed", reason: allowed.reason } };
      }
      // The popover may have been dismissed or pinned while the image was fetched.
      if (this.#popovers.get(operationId) !== popover) {
        await this.removeUnusedFetched(popover.sourceId);
        return { status: 409, body: { error: "rejected" } };
      }
      this.#popovers.set(operationId, { ...popover, body: allowed.content });
      return { status: 200, body: { body: [...allowed.content] } };
    });
  }

  /**
   * Allows a blocked link or image of an agent patch and commits the changed patch under
   * `transactionId`, so that the requesting window can undo it.
   */
  async allowInPatch(
    sourceId: string,
    patchId: string,
    request: {
      readonly versionId: string;
      readonly transactionId: string;
      readonly itemId: string;
    },
  ): Promise<HandlerResult<"allowPatchItem">> {
    const { documents, gate } = this.#options;
    const current = await documents.current(sourceId);
    if (current === undefined) return { status: 404, body: { error: "notFound" } };
    if (current.versionId !== request.versionId) {
      return { status: 409, body: { error: "versionMismatch", versionId: current.versionId } };
    }
    const patch = current.layer.patches.find((candidate) => candidate.id === patchId);
    if (patch === undefined) return { status: 404, body: { error: "notFound" } };
    return this.holdingFetched(sourceId, async () => {
      const allowed = await gate.allow(patch, request.itemId, sourceId);
      if (!allowed.ok) {
        return allowed.error === "notFound"
          ? { status: 404, body: { error: "notFound" } }
          : { status: 502, body: { error: "fetchFailed", reason: allowed.reason } };
      }
      // The replacement applies only to the patch as it was read: a change committed while the
      // image was fetched rejects it.
      const result = await documents.submit(sourceId, {
        versionId: request.versionId,
        transactionId: request.transactionId,
        transaction: {
          operations: [{ type: "replace", patch: allowed.content, expected: patch }],
        },
      });
      if (result.status === 200) return result;
      await this.removeUnusedFetched(sourceId);
      return result.status === 409 && result.body.error === "transactionRejected"
        ? { status: 409, body: { error: "rejected" } }
        : result;
    });
  }

  /**
   * Deletes this writer's fetched images of a source that nothing refers to any longer. While a
   * result or an allowed item of the source is landing, the deletion waits until it has landed.
   */
  async removeUnusedFetched(sourceId: string): Promise<void> {
    if ((this.#landing.get(sourceId) ?? 0) > 0) {
      this.#cleanupAfterLanding.add(sourceId);
      return;
    }
    const previous = this.#cleaning.get(sourceId) ?? Promise.resolve();
    const run = previous.then(() => this.#removeUnusedFetched(sourceId));
    this.#cleaning.set(sourceId, run);
    try {
      await run;
    } finally {
      if (this.#cleaning.get(sourceId) === run) this.#cleaning.delete(sourceId);
    }
  }

  /**
   * Runs `work`, which may fetch images for `sourceId` and commit or keep the content that refers
   * to them, while no unused fetched image of the source is deleted.
   */
  async holdingFetched<T>(sourceId: string, work: () => Promise<T>): Promise<T> {
    for (
      let cleaning = this.#cleaning.get(sourceId);
      cleaning !== undefined;
      cleaning = this.#cleaning.get(sourceId)
    ) {
      await cleaning.catch(() => undefined);
    }
    this.#landing.set(sourceId, (this.#landing.get(sourceId) ?? 0) + 1);
    try {
      return await work();
    } catch (error) {
      await this.removeUnusedFetched(sourceId);
      throw error;
    } finally {
      const left = (this.#landing.get(sourceId) ?? 1) - 1;
      if (left > 0) {
        this.#landing.set(sourceId, left);
      } else {
        this.#landing.delete(sourceId);
        if (this.#cleanupAfterLanding.delete(sourceId)) await this.removeUnusedFetched(sourceId);
      }
    }
  }

  #keptFetched(sourceId: string): ReadonlySet<string> {
    const kept = new Set<string>();
    for (const popover of this.#popovers.values()) {
      if (popover.sourceId === sourceId)
        for (const asset of fetchedAssets(popover.body)) kept.add(asset);
    }
    return kept;
  }

  async #removeUnusedFetched(sourceId: string): Promise<void> {
    try {
      await this.#options.documents.removeUnusedFetched(sourceId);
    } catch (error) {
      this.#options.log(
        `unused fetched images were not removed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Resolves when every operation that has started has ended, with its verification. */
  async settled(): Promise<void> {
    while (this.#settled.size > 0) await Promise.all([...this.#settled]);
    await this.#options.listings.settled();
  }

  #track(work: Promise<void>): void {
    this.#settled.add(work);
    void work.finally(() => this.#settled.delete(work));
  }

  #cancelReading(matches: (task: RunningReading) => boolean): void {
    for (const task of this.#reading.values()) if (matches(task)) task.controller.abort();
  }

  /** Cancels the suggestions being prepared, for one source or for all. */
  cancelSuggestions(sourceId?: string): void {
    this.#cancelReading(
      (task) => task.proactive && (sourceId === undefined || task.sourceId === sourceId),
    );
  }

  /**
   * Cancels the reading tasks and operations that a phone started, when its enrollment is revoked.
   * An operation whose result is already being saved finishes.
   */
  cancelDevice(deviceId: string): void {
    this.#revoked.add(deviceId);
    this.#cancelReading((task) => task.deviceId === deviceId);
    for (const operation of this.#running.values()) {
      if (operation.deviceId === deviceId && operation.cancellable) operation.controller.abort();
    }
  }

  /** Cancels every running operation, when the service shuts down. */
  cancelAll(): void {
    this.#cancelReading(() => true);
    for (const operation of this.#running.values()) operation.controller.abort();
  }

  async #run(
    operation: RunningOperation,
    target: LeafBlock,
    call: {
      readonly model: { readonly provider: string; readonly id: string };
      readonly systemPrompt: string;
      readonly prompt: string;
      readonly maxAnswerTokens: number;
      readonly reasoning: ReasoningLevel;
      readonly cacheKey: string;
    },
  ): Promise<void> {
    let outcome: OperationOutcome;
    try {
      const preview =
        operation.form === "insertBlocks"
          ? createViewPreview(operation.id, operation.evidence)
          : undefined;
      const completion = await this.#options.runtime.complete({
        ...call,
        signal: operation.controller.signal,
        onText: (text) => {
          const offset = operation.text.length;
          operation.text += text;
          const views = preview?.(operation.text, text);
          if (views) operation.views = [...(operation.views ?? []), ...views];
          this.#options.broadcast({
            type: "operationOutput",
            operationId: operation.id,
            sourceId: operation.sourceId,
            offset,
            text,
            ...(views && { views }),
          });
        },
      });
      if (completion.usage !== undefined) {
        await this.#recordUsage(completion.usage, operation.action, operation.sourceId);
      }
      if (completion.kind === "cancelled" || operation.controller.signal.aborted) {
        outcome = { kind: "cancelled" };
      } else if (completion.kind === "failed") {
        outcome = {
          kind: "failed",
          reason: "provider",
          message: this.#options.credentials.redact(completion.message),
        };
      } else if (completion.cutOff) {
        // The text may end in the middle of the answer, or be empty when reasoning used the
        // limit; committing it would replace the selection or explain it with an incomplete result.
        outcome = { kind: "failed", reason: "cutOff" };
      } else if (completion.text.trim() === "") {
        outcome = { kind: "failed", reason: "provider", message: "The model returned no text." };
      } else {
        const draftViews = operation.views;
        const text =
          operation.form === "rewrite"
            ? completion.text
            : await repairReadingAnswer(completion.text, {
                evidence: operation.evidence,
                anchorId: target.id,
                model: call.model,
                signal: operation.controller.signal,
                complete: (request) => this.#options.runtime.complete(request),
                recordUsage: (usage) =>
                  this.#recordUsage(usage, operation.action, operation.sourceId),
                log: this.#options.log,
                progress: (message) => {
                  showRepairProgress(operation, message, completion.text, draftViews);
                  this.#options.broadcast({
                    type: "operationOutput",
                    operationId: operation.id,
                    sourceId: operation.sourceId,
                    offset: 0,
                    text: operation.text,
                    ...(operation.views && { views: operation.views }),
                  });
                },
              });
        operation.controller.signal.throwIfAborted();
        outcome = await this.holdingFetched(operation.sourceId, () =>
          this.#land(operation, target, text),
        );
      }
    } catch (error) {
      const cancelled = operation.controller.signal.aborted;
      if (!cancelled || error instanceof DiagnosticError) {
        this.#options.log(`operation ${operation.action} failed: ${describeError(error)}`);
      }
      outcome = cancelled ? { kind: "cancelled" } : { kind: "failed", reason: "internal" };
    }
    // A removed source keeps nothing in memory, an operation that ended at its removal included.
    if (outcome.kind !== "popover" && !this.#options.library.isSourceRemoved(operation.sourceId)) {
      this.#ended.set(operation.id, {
        sourceId: operation.sourceId,
        transactionId: operation.transactionId,
        action: operation.action,
        outcome,
        endedAt: Date.now(),
      });
      this.#forgetEnded();
    }
    this.#options.broadcast({
      type: "operationEnded",
      operationId: operation.id,
      sourceId: operation.sourceId,
      outcome,
    });
  }

  /** Drops the outcomes that are too old or too many to replay. */
  #forgetEnded(): void {
    const oldest = Date.now() - ENDED_REPLAY_MS;
    for (const [operationId, ended] of this.#ended) {
      if (ended.endedAt >= oldest && this.#ended.size <= ENDED_KEPT) break;
      this.#ended.delete(operationId);
    }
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

  /** Commits the result, or keeps it as a popover. */
  async #land(
    operation: RunningOperation,
    target: LeafBlock,
    text: string,
  ): Promise<OperationOutcome> {
    const header = this.#header(operation.anchor);
    const signal = operation.controller.signal;
    let untrusted =
      operation.gate.untrusted ||
      (await this.#hasUntrustedOrigin(operation.profileOriginSourceIds));
    const gated = <T>(content: T): Promise<T> =>
      this.#options.gate.apply(content, {
        ...operation.gate,
        untrusted,
        signal,
      });
    let patch: Patch;
    switch (operation.form) {
      case "popover": {
        let body = await gated(
          answerBlocks(text, header.id, operation.hasLocation, operation.evidence),
        );
        if (!untrusted && (await this.#hasUntrustedOrigin(operation.profileOriginSourceIds))) {
          untrusted = true;
          body = await gated(
            answerBlocks(text, header.id, operation.hasLocation, operation.evidence),
          );
        }
        // Check abort synchronously immediately before crossing the non-cancellable boundary.
        signal.throwIfAborted();
        operation.cancellable = false;
        this.#keepPopover(operation.id, {
          sourceId: operation.sourceId,
          versionId: operation.versionId,
          anchor: operation.anchor,
          body,
          text,
          untrusted,
        });
        await this.#recordExplanation(operation, body, untrusted);
        return { kind: "popover", body };
      }
      case "insertBlocks": {
        let blocks = await gated(
          insertedAnswer(text, operation.id, operation.hasLocation, operation.evidence),
        );
        if (!untrusted && (await this.#hasUntrustedOrigin(operation.profileOriginSourceIds))) {
          untrusted = true;
          blocks = await gated(
            insertedAnswer(text, operation.id, operation.hasLocation, operation.evidence),
          );
        }
        patch = {
          ...header,
          kind: "annotation",
          operation: "insertBlocks",
          blocks,
        };
        break;
      }
      case "rewrite": {
        const language = operation.listingLanguage;
        let replacement = await gated(replacementOf(text, target, operation.hasLocation));
        if (!untrusted && (await this.#hasUntrustedOrigin(operation.profileOriginSourceIds))) {
          untrusted = true;
          replacement = await gated(replacementOf(text, target, operation.hasLocation));
        }
        patch = {
          ...header,
          kind: "transform",
          operation: "rewrite",
          replacement,
          // A rewrite of a whole listing is verified after it lands.
          ...(language === undefined
            ? {}
            : {
                language: codeLanguageOf(language) ?? language,
                verification: { state: "pending" } as const,
              }),
        };
        break;
      }
    }
    signal.throwIfAborted();
    const result = await this.#options.documents.commit(
      operation.sourceId,
      {
        versionId: operation.versionId,
        transactionId: operation.transactionId,
        transaction: { operations: [{ type: "add", patch }] },
      },
      {
        signal,
        startPersistence: () => {
          operation.cancellable = false;
        },
      },
    );
    if (result.status !== 200) {
      await this.removeUnusedFetched(operation.sourceId);
      const versionChanged = "body" in result && result.body.error === "versionMismatch";
      return { kind: "failed", reason: versionChanged ? "sourceUpdated" : "rejected" };
    }
    if (patch.operation === "insertBlocks") {
      await this.#recordExplanation(operation, patch.blocks, untrusted);
    }
    if (patch.operation === "rewrite" && operation.listingLanguage !== undefined) {
      this.#track(
        this.#options.listings.verifyPatch(operation.sourceId, operation.versionId, patch, {
          language: operation.listingLanguage,
          // The translation action does not say whether the listing runs as it stands.
          runnable: false,
        }),
      );
    }
    return {
      kind: "committed",
      epoch: result.body?.epoch ?? "",
      sequence: result.body?.sequence ?? 0,
    };
  }

  async #recordExplanation(
    operation: RunningOperation,
    delivered: readonly Block[],
    untrusted: boolean,
  ): Promise<void> {
    const explanation = operation.explanation;
    if (explanation === undefined) return;
    try {
      let effectiveUntrusted = untrusted;
      if (!effectiveUntrusted) {
        try {
          effectiveUntrusted = await this.#hasUntrustedOrigin(operation.profileOriginSourceIds);
        } catch (error) {
          this.#options.log(
            `the trust of a profile's origin could not be read, so it counts as untrusted: ${describeError(error)}`,
          );
          effectiveUntrusted = true;
        }
      }
      const body = historyBody(delivered);
      await this.#options.library.readerMemory.record({
        kind: "explained",
        sourceId: operation.sourceId,
        versionId: operation.versionId,
        blockId: operation.anchor.blockId,
        term: explanation.term,
        action: operation.action,
        text: historyText(body),
        body,
        ...(effectiveUntrusted ? { untrustedContext: true } : {}),
        ...explanation.dependencies,
      });
    } catch (error) {
      this.#options.log(
        `could not save the delivered explanation in reading history: ${this.#options.credentials.redact(describeError(error))}`,
      );
    }
  }

  seed(sourceId: string, versionId: string, operationId: string): KeptPopover | undefined {
    const popover = this.#popovers.get(operationId);
    return popover?.sourceId === sourceId && popover.versionId === versionId ? popover : undefined;
  }

  showConversationPopover(
    popover: KeptPopover,
    deliver: (event: Extract<ConversationEvent, { type: "conversationPopover" }>) => boolean,
  ): boolean {
    const operationId = randomUUID();
    const delivered = deliver({
      type: "conversationPopover",
      operationId,
      sourceId: popover.sourceId,
      versionId: popover.versionId,
      anchor: popover.anchor,
      body: [...popover.body],
    });
    if (!delivered) return false;
    this.#keepPopover(operationId, { ...popover, trigger: "conversation" });
    return true;
  }

  #header(anchor: Anchor, trigger: "readerAction" | "conversation" = "readerAction") {
    return {
      id: randomUUID(),
      anchor,
      author: "agent",
      trigger: { kind: trigger },
      pinned: false,
      enabled: true,
      createdAt: (this.#options.now ?? Date.now)(),
    } as const;
  }

  #keepPopover(operationId: string, popover: KeptPopover): void {
    this.#popovers.set(operationId, popover);
    while (this.#popovers.size > KEPT_POPOVERS) {
      const oldest = this.#popovers.entries().next().value;
      if (oldest === undefined) break;
      this.#popovers.delete(oldest[0]);
      void this.removeUnusedFetched(oldest[1].sourceId);
    }
  }

  async #recordUsage(usage: CallUsage, operation: string, sourceId: string): Promise<void> {
    try {
      await this.#options.library.recordUsage(usage, operation, sourceId);
    } catch (error) {
      // The result still reaches the reader; the missing record is reported in the log.
      this.#options.log(
        `usage of operation ${operation} was not recorded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Sends a subscriber the operations of the source that are still running, with their text so
   * far, the state of its reading tasks, and then the popovers kept for the source, which end the
   * replay.
   */
  #replay(sourceId: string, deliver: (message: SharedMessage) => void): void {
    for (const operation of this.#running.values()) {
      if (operation.sourceId !== sourceId) continue;
      deliver(startedMessage(operation));
      if (operation.text !== "") {
        deliver({
          type: "operationOutput",
          operationId: operation.id,
          sourceId,
          offset: 0,
          text: operation.text,
          ...(operation.views && { views: operation.views }),
        });
      }
    }
    const running = [...this.#reading].filter(([, task]) => task.sourceId === sourceId);
    for (const [, { progress }] of running) if (progress) deliver(progress);
    deliver({
      type: "readingTasksReplayed",
      sourceId,
      running: running.map(([transactionId]) => transactionId),
      ended: [...this.#readingEnded]
        .filter(([, entry]) => entry.sourceId === sourceId)
        .map(([transactionId, { result }]) => ({ transactionId, result })),
    });
    const popovers: { operationId: string; body: Block[] }[] = [];
    for (const [operationId, popover] of this.#popovers) {
      if (popover.sourceId === sourceId) popovers.push({ operationId, body: [...popover.body] });
    }
    this.#forgetEnded();
    const ended = [...this.#ended]
      .filter(([, entry]) => entry.sourceId === sourceId)
      .map(([operationId, { transactionId, action, outcome }]) => ({
        operationId,
        transactionId,
        action,
        outcome,
      }));
    deliver({ type: "operationsReplayed", sourceId, popovers, ended });
  }
}

function startedMessage(operation: RunningOperation): SharedMessage {
  return {
    type: "operationStarted",
    operationId: operation.id,
    sourceId: operation.sourceId,
    versionId: operation.versionId,
    transactionId: operation.transactionId,
    action: operation.action,
    form: operation.form,
    anchor: operation.anchor,
    targetWords: operation.targetWords,
  };
}
