import { randomUUID } from "node:crypto";
import {
  applyClientTransaction,
  applyTransaction,
  type Patch,
  type PatchLayer,
  type Transaction,
} from "@margent/document";
import type {
  NumberedTransaction,
  Rule,
  SharedMessage,
  SubscribeLayer,
  SubmitTransactionRequest,
} from "@margent/protocol";
import type { HandlerResult } from "./api.js";
import { describeError, DiagnosticError } from "./diagnostics.js";
import type { Library } from "./library/library.js";
import { transactionMeasurements } from "./measurement/measurement.js";

/** Checked in the document queue immediately before applying a generated change. */
export interface CommitGuard {
  readonly signal: AbortSignal;
  readonly startPersistence: () => void;
  readonly conflict?: (layer: PatchLayer) => string | undefined;
}

interface OpenDocument {
  versionId: string;
  epoch: string;
  sequence: number;
  layer: PatchLayer;
  recent: NumberedTransaction[];
}

/** Serializes snapshots and commits so subscriptions cannot miss a committed transaction. */
export class Documents {
  readonly #open = new Map<string, OpenDocument>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #deletedConversations = new Map<string, Set<string>>();
  /** The sources that at least one client subscribes to. */
  readonly #subscribed = new Set<string>();
  /**
   * Called right after a subscription is answered, in the same turn of the event loop, so that
   * the subscriber also receives the state of what is in progress on the document, such as the
   * output of a running operation, before any later event.
   */
  onSubscribed: (sourceId: string, deliver: (message: SharedMessage) => void) => void = () =>
    undefined;
  /**
   * Called after a client's transaction is committed, with the layer it applied to, so that the
   * service can follow a reader's change, such as the removal of a rule's patch.
   */
  onClientCommitted: (
    sourceId: string,
    versionId: string,
    previous: PatchLayer,
    transaction: Transaction,
  ) => Promise<void> | void = () => undefined;
  /**
   * Called with a layer just read from the library, before any client receives it, for a change
   * that records outside the layer's own logs call for, such as removing the patches of a rule
   * that a writer deleted before another writer's results for it arrived. The change is persisted
   * like any transaction, so the layer read next does not need it again.
   */
  settleLoaded: (
    sourceId: string,
    versionId: string,
    layer: PatchLayer,
  ) => Promise<Transaction | undefined> = () => Promise.resolve(undefined);
  /** Provides the current popover references when the source queue checks which files are unused. */
  keptFetched: (sourceId: string) => ReadonlySet<string> = () => new Set();

  constructor(
    readonly library: Library,
    readonly broadcast: (message: SharedMessage) => void,
    readonly log: (message: string) => void = () => undefined,
  ) {
    library.onSourceRemoved((sourceId) => {
      this.#forget(sourceId);
    });
  }

  /**
   * Drops the open document and layer of a removed source. A later load finds no source, so a
   * queued action of the source answers that it is not found.
   */
  #forget(sourceId: string): void {
    this.#open.delete(sourceId);
    this.#subscribed.delete(sourceId);
    this.#deletedConversations.delete(sourceId);
  }

  /** The current version of a source and its layer, or undefined for an unknown source. */
  current(
    sourceId: string,
    refreshClosed = false,
  ): Promise<{ versionId: string; layer: PatchLayer } | undefined> {
    return this.#run(sourceId, async () => {
      if (refreshClosed && !this.#subscribed.has(sourceId)) this.#open.delete(sourceId);
      const document = await this.#load(sourceId);
      return document === undefined
        ? undefined
        : { versionId: document.versionId, layer: document.layer };
    });
  }

  /**
   * Makes a new version of a source in its queue, so that no transaction of the source is
   * committed between reading the current layer and publishing the version. The open document
   * is read again at the next use, at the new version and with a new epoch. Answers null for an
   * unknown source.
   */
  replaceVersion<T>(
    sourceId: string,
    make: (current: { versionId: string; layer: PatchLayer }) => Promise<T>,
  ): Promise<T | null> {
    return this.#run(sourceId, async () => {
      const document = await this.#load(sourceId);
      if (document === undefined) return null;
      try {
        return await make({ versionId: document.versionId, layer: document.layer });
      } finally {
        this.#open.delete(sourceId);
      }
    });
  }

  #run<T>(sourceId: string, action: () => T | Promise<T>): Promise<T> {
    const next = (this.#queues.get(sourceId) ?? Promise.resolve()).then(action);
    const barrier = next.catch(() => undefined);
    this.#queues.set(sourceId, barrier);
    void barrier.then(() => {
      if (this.#queues.get(sourceId) === barrier) this.#queues.delete(sourceId);
    });
    return next;
  }

  async #load(sourceId: string): Promise<OpenDocument | undefined> {
    const versionId = await this.library.currentVersion(sourceId);
    if (versionId === undefined) return undefined;
    const existing = this.#open.get(sourceId);
    if (existing?.versionId === versionId) return existing;
    // A version whose move no writer recorded, as after an interruption or when the version
    // arrived through synchronization before its records, is moved before its layer is read. A
    // move that fails leaves the document unread, so that nothing reads or changes a version
    // whose layer is incomplete, and the next read tries again.
    await this.library.settleVersion(sourceId, versionId);
    const read = await this.library.loadLayer(sourceId, versionId);
    // A removal while the layer was read leaves nothing to open.
    if (this.library.isSourceRemoved(sourceId)) return undefined;
    const layer = await this.#settle(
      sourceId,
      versionId,
      this.#withoutDeletedConversations(sourceId, read)?.layer ?? read,
    );
    if (this.library.isSourceRemoved(sourceId)) return undefined;
    const document = {
      versionId,
      epoch: randomUUID(),
      sequence: 0,
      layer,
      recent: [],
    };
    this.#open.set(sourceId, document);
    return document;
  }

  /**
   * Applies and persists the change `settleLoaded` names for a layer just read. When the change
   * cannot be applied or saved, the layer opens as read and the failure is logged; the next read
   * of the layer tries again.
   */
  async #settle(sourceId: string, versionId: string, layer: PatchLayer): Promise<PatchLayer> {
    try {
      const transaction = await this.settleLoaded(sourceId, versionId, layer);
      if (transaction === undefined || transaction.operations.length === 0) return layer;
      const applied = applyTransaction(layer, transaction);
      if (!applied.ok) {
        this.log(
          `the layer of source ${sourceId} opened without settling it: ${applied.error.reason.kind}`,
        );
        return layer;
      }
      await this.library.persistTransaction(
        sourceId,
        versionId,
        transaction,
        layer,
        applied.value.layer,
      );
      // The settlement carries out a reader's deletion of a rule on some writer, so the agent
      // patches it removes count as reverted, like those the deletion removed where it was made.
      this.library.measure(...transactionMeasurements(sourceId, layer, transaction, true));
      return applied.value.layer;
    } catch (error) {
      this.log(
        `the layer of source ${sourceId} opened without settling it: ${describeError(error)}`,
      );
      return layer;
    }
  }

  submit(
    sourceId: string,
    request: SubmitTransactionRequest,
  ): Promise<HandlerResult<"submitTransaction">> {
    return this.#submit(sourceId, request, applyClientTransaction);
  }

  commit(
    sourceId: string,
    request: SubmitTransactionRequest,
    guard?: CommitGuard,
    newRules?: readonly Rule[],
  ): Promise<HandlerResult<"submitTransaction">> {
    return this.#submit(sourceId, request, applyTransaction, guard, newRules);
  }

  #submit(
    sourceId: string,
    request: SubmitTransactionRequest,
    apply: typeof applyTransaction,
    guard?: CommitGuard,
    newRules?: readonly Rule[],
  ): Promise<HandlerResult<"submitTransaction">> {
    return this.#run(sourceId, async () => {
      guard?.signal.throwIfAborted();
      const document = await this.#load(sourceId);
      if (document === undefined) return { status: 404, body: { error: "notFound" } };
      if (document.versionId !== request.versionId)
        return { status: 409, body: { error: "versionMismatch", versionId: document.versionId } };
      const conflict = guard?.conflict?.(document.layer);
      if (conflict !== undefined)
        return {
          status: 409,
          body: {
            error: "transactionRejected",
            operationIndex: 0,
            reason: { kind: "conflict", patchId: conflict },
          },
        };
      const applied = apply(document.layer, request.transaction);
      if (!applied.ok)
        return { status: 409, body: { error: "transactionRejected", ...applied.error } };
      const changedContent = new Map<string, { patch: Patch; operationIndex: number }>();
      for (const [operationIndex, operation] of request.transaction.operations.entries()) {
        if (operation.type === "add" || operation.type === "replace") {
          changedContent.set(operation.patch.id, { patch: operation.patch, operationIndex });
        } else if (operation.type === "remove") {
          changedContent.delete(operation.patchId);
        }
      }
      const staged = new Set<string>();
      try {
        const unavailable = await this.library.stageRestoredFetched(
          sourceId,
          changedContent.values(),
          staged,
        );
        guard?.signal.throwIfAborted();
        if (unavailable !== undefined) {
          return {
            status: 409,
            body: {
              error: "transactionRejected",
              operationIndex: unavailable.operationIndex,
              reason: { kind: "fetchedImageUnavailable", asset: unavailable.asset },
            },
          };
        }
        guard?.startPersistence();
        await this.library.persistTransaction(
          sourceId,
          document.versionId,
          request.transaction,
          document.layer,
          applied.value.layer,
          newRules,
        );
      } catch (error) {
        if (staged.size > 0) {
          try {
            await this.library.discardUncommittedStagedFetched(sourceId);
          } catch (discardError) {
            throw new DiagnosticError(
              `An error occurred during the transaction (${describeError(error)}). Its staged images could not be removed (${describeError(discardError)}).`,
              { cause: new AggregateError([error, discardError]) },
            );
          }
        }
        throw error;
      }

      this.library.trackCommittedFetched(
        sourceId,
        [...changedContent.values()].map(({ patch }) => patch),
      );
      try {
        await this.library.publishRestoredFetched(sourceId, staged);
      } catch (error) {
        this.log(
          `restored images for source ${sourceId} could not be published: ${describeError(error)}`,
        );
      }
      // A removal during the commit publishes nothing; the next read erases what was written.
      if (this.library.isSourceRemoved(sourceId))
        return { status: 404, body: { error: "notFound" } };
      const previous = document.layer;
      this.#publish(
        sourceId,
        document,
        applied.value.layer,
        request.transactionId,
        request.transaction,
      );
      this.library.measure(
        ...transactionMeasurements(
          sourceId,
          previous,
          request.transaction,
          apply === applyClientTransaction,
        ),
      );
      if (apply === applyClientTransaction) {
        // In the source's queue, so that what follows from the change, such as an exclusion of a
        // rule's block, is recorded before a new version copies the rules.
        try {
          await this.onClientCommitted(sourceId, document.versionId, previous, request.transaction);
        } catch (error) {
          this.log(`a follow-up of a change to source ${sourceId} failed: ${describeError(error)}`);
        }
      }
      return { status: 200, body: { epoch: document.epoch, sequence: document.sequence } };
    });
  }

  /** Returns whether the service is observing this deletion for the first time. */
  observeConversationDeletion(sourceId: string, id: string): boolean {
    const deleted = this.#deletedConversations.get(sourceId) ?? new Set<string>();
    if (deleted.has(id)) return false;
    deleted.add(id);
    this.#deletedConversations.set(sourceId, deleted);
    void this.#run(sourceId, () => {
      const document = this.#open.get(sourceId);
      if (document === undefined) return;
      const updated = this.#withoutDeletedConversations(sourceId, document.layer);
      if (updated !== undefined)
        this.#publish(sourceId, document, updated.layer, randomUUID(), updated.transaction);
    }).catch((error: unknown) => {
      this.log(`conversation layer update failed for source ${sourceId}: ${describeError(error)}`);
    });
    return true;
  }

  #withoutDeletedConversations(sourceId: string, layer: PatchLayer) {
    const deleted = this.#deletedConversations.get(sourceId);
    if (deleted === undefined) return;
    const operations = layer.patches.flatMap((patch) =>
      patch.operation === "conversation" && deleted.has(patch.conversationId)
        ? [{ type: "remove" as const, patchId: patch.id }]
        : [],
    );
    if (operations.length === 0) return;
    const transaction = { operations };
    const applied = applyTransaction(layer, transaction);
    if (!applied.ok)
      throw new Error(
        `Could not remove a deleted conversation's patch (${applied.error.reason.kind}).`,
      );
    return { layer: applied.value.layer, transaction };
  }

  #publish(
    sourceId: string,
    document: OpenDocument,
    layer: PatchLayer,
    transactionId: string,
    transaction: SubmitTransactionRequest["transaction"],
  ): void {
    document.layer = layer;
    const entry = { sequence: ++document.sequence, transactionId, transaction };
    document.recent.push(entry);
    if (document.recent.length > 1000) document.recent.shift();
    this.broadcast({
      type: "layerTransaction",
      sourceId,
      versionId: document.versionId,
      epoch: document.epoch,
      transaction: entry,
    });
  }

  /** Serializes new fetches with restores and cleanup for the same source. */
  storeFetched(
    sourceId: string,
    name: string,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<string> {
    return this.#run(sourceId, () => {
      signal?.throwIfAborted();
      return this.library.storeFetched(sourceId, name, bytes);
    });
  }

  /** Runs cleanup without interleaving it with image restoration or a patch commit. */
  removeUnusedFetched(sourceId: string): Promise<void> {
    return this.#run(sourceId, () =>
      this.library.removeUnusedFetched(sourceId, this.keptFetched(sourceId)),
    );
  }

  /**
   * Records that no client subscribes to the layer of a source any longer. The layer stays in
   * memory, so that a client whose connection dropped can continue from its last transaction.
   */
  release(sourceId: string): void {
    void this.#run(sourceId, () => {
      this.#subscribed.delete(sourceId);
      return Promise.resolve();
    });
  }

  /**
   * Answers a subscription with a snapshot or with the transactions after `request.after`.
   *
   * A subscription without `after` opens the document. When no other client has it open, the
   * layer is read again from the logs of all writers, so that records a file synchronization tool
   * delivered while the document was closed take effect, and a new epoch begins.
   */
  subscribe(
    request: SubscribeLayer,
    deliver: (message: SharedMessage) => void,
    /** Called after the answer, with the version it is of. */
    replay?: (versionId: string) => void,
  ): Promise<boolean> {
    return this.#run(request.sourceId, async () => {
      if (request.after === undefined && !this.#subscribed.has(request.sourceId)) {
        this.#open.delete(request.sourceId);
      }
      const document = await this.#load(request.sourceId);
      if (document === undefined) return false;
      this.#subscribed.add(request.sourceId);
      const { sourceId, after } = request;
      const { versionId, epoch, sequence, layer, recent } = document;
      if (
        after?.epoch === epoch &&
        after.sequence <= sequence &&
        after.sequence >= (recent[0]?.sequence ?? sequence + 1) - 1
      ) {
        deliver({
          type: "layerTransactions",
          sourceId,
          versionId,
          epoch,
          transactions: recent.filter((entry) => entry.sequence > after.sequence),
        });
      } else {
        deliver({
          type: "layerSnapshot",
          snapshot: { sourceId, versionId, epoch, sequence, layer },
        });
      }
      this.onSubscribed(sourceId, deliver);
      replay?.(versionId);
      return true;
    });
  }
}
