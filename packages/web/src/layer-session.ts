import { applyTransaction, emptyLayer, type PatchLayer, type Transaction } from "@margent/document";
import type {
  ClientMessage,
  LayerMessage,
  LayerSnapshot,
  SubmitTransactionRequest,
} from "@margent/protocol";

type Intent = "change" | "undo" | "redo";
interface PendingSubmission {
  readonly intent: Intent;
  acknowledged: boolean;
}
interface Transport {
  send(message: ClientMessage): void;
  submit(body: SubmitTransactionRequest): Promise<unknown>;
}

/** A window's authoritative layer copy and transaction history. */
export class LayerSession {
  readonly #listeners = new Set<() => void>();
  readonly #transport: Transport;
  readonly #sourceId: string;
  #snapshot: LayerSnapshot | undefined;
  #saved: Pick<LayerSnapshot, "versionId" | "layer"> | undefined;
  #resyncing = false;
  #undo: Transaction[] = [];
  #redo: Transaction[] = [];
  #pending = new Map<string, PendingSubmission>();
  /**
   * Submissions that failed without a rejection from the service. Such a request may still have
   * committed, so the service's transaction with that id, if it arrives, is taken as this window's.
   * An undo or redo entry stays in its stack meanwhile, and leaves it if the transaction arrives.
   */
  #unconfirmed = new Map<string, { intent: Intent; entry?: Transaction }>();
  /**
   * Transactions that the service commits for this window, such as the result of an operation the
   * reader started here. They enter the undo history as this window's changes when they arrive.
   */
  readonly #expected = new Set<string>();
  error: "rejected" | "failed" | "resynced" | undefined;

  constructor(sourceId: string, transport: Transport) {
    this.#sourceId = sourceId;
    this.#transport = transport;
  }

  get snapshot(): LayerSnapshot | undefined {
    return this.#snapshot;
  }

  /** A local layer has no authority to advance the computer's event cursor. */
  restore(versionId: string, layer: PatchLayer): void {
    if (this.#snapshot !== undefined) return;
    this.#saved = { versionId, layer };
    this.#notify();
  }

  get layer(): PatchLayer {
    return this.#snapshot?.layer ?? this.#saved?.layer ?? emptyLayer;
  }
  get versionId(): string | undefined {
    return this.#snapshot?.versionId ?? this.#saved?.versionId;
  }
  get ready(): boolean {
    return this.#snapshot !== undefined && !this.#resyncing;
  }
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  subscribe(fresh = false): void {
    if (fresh) this.#resyncing = true;
    const snapshot = this.#snapshot;
    this.#transport.send({
      type: "subscribeLayer",
      sourceId: this.#sourceId,
      ...(!fresh && !this.#resyncing && snapshot !== undefined
        ? { after: { epoch: snapshot.epoch, sequence: snapshot.sequence } }
        : {}),
    });
  }

  receive(message: LayerMessage): void {
    if (message.type === "layerSnapshot") {
      if (message.snapshot.sourceId !== this.#sourceId) return;
      if (this.#snapshot !== undefined && this.#snapshot.versionId !== message.snapshot.versionId) {
        this.#undo = [];
        this.#redo = [];
      }
      if (this.#pending.size > 0) {
        this.#pending.clear();
        this.error = "resynced";
      }
      this.#unconfirmed.clear();
      this.#saved = undefined;
      this.#snapshot = message.snapshot;
      this.#resyncing = false;
      this.#notify();
      return;
    }
    if (message.sourceId !== this.#sourceId || this.#resyncing) return;
    const snapshot = this.#snapshot;
    if (snapshot?.epoch !== message.epoch || snapshot.versionId !== message.versionId) {
      this.subscribe(true);
      return;
    }
    const transactions =
      message.type === "layerTransaction" ? [message.transaction] : message.transactions;
    let current = snapshot;
    for (const numbered of transactions) {
      if (numbered.sequence <= current.sequence) continue;
      if (numbered.sequence !== current.sequence + 1) {
        this.subscribe(true);
        return;
      }
      const applied = applyTransaction(current.layer, numbered.transaction);
      if (!applied.ok) {
        this.subscribe(true);
        return;
      }
      this.#snapshot = { ...current, sequence: numbered.sequence, layer: applied.value.layer };
      current = this.#snapshot;
      const unconfirmed = this.#unconfirmed.get(numbered.transactionId);
      const pending = this.#pending.get(numbered.transactionId);
      if (pending !== undefined) pending.acknowledged = true;
      const expected = this.#expected.delete(numbered.transactionId) ? "change" : undefined;
      const intent = pending?.intent ?? unconfirmed?.intent ?? expected;
      this.#pending.delete(numbered.transactionId);
      this.#unconfirmed.delete(numbered.transactionId);
      if (unconfirmed?.entry !== undefined) {
        const stack = unconfirmed.intent === "undo" ? this.#undo : this.#redo;
        const index = stack.lastIndexOf(unconfirmed.entry);
        if (index >= 0) stack.splice(index, 1);
      }
      if (intent === "undo") this.#redo.push(applied.value.inverse);
      if (intent === "redo" || intent === "change") this.#undo.push(applied.value.inverse);
      if (intent === "change") this.#redo = [];
    }
    this.#notify();
  }

  /** Records that the service will commit transaction `transactionId` on this window's behalf. */
  expect(transactionId: string): void {
    this.#expected.add(transactionId);
  }

  /** Stops tracking a request the service declined before committing. */
  forget(transactionId: string): void {
    this.#expected.delete(transactionId);
  }

  async change(transaction: Transaction): Promise<boolean> {
    return (await this.#submit(transaction, "change")) === "submitted";
  }
  async undo(): Promise<boolean> {
    return this.#history("undo");
  }
  async redo(): Promise<boolean> {
    return this.#history("redo");
  }
  async #history(intent: "undo" | "redo"): Promise<boolean> {
    if (!this.ready || this.#pending.size > 0) return false;
    const stack = intent === "undo" ? this.#undo : this.#redo;
    const entry = stack.pop();
    if (entry === undefined) return false;
    // A rejected inverse no longer applies to the layer and is dropped. An entry whose submission
    // failed otherwise goes back on its stack, so the same action can be retried.
    if ((await this.#submit(entry, intent)) === "failed") stack.push(entry);
    return true;
  }
  async #submit(
    transaction: Transaction,
    intent: Intent,
  ): Promise<"submitted" | "rejected" | "failed" | "unavailable"> {
    const versionId = this.versionId;
    if (!this.ready || versionId === undefined) return "unavailable";
    const transactionId = crypto.randomUUID();
    const pending: PendingSubmission = { intent, acknowledged: false };
    this.error = undefined;
    this.#pending.set(transactionId, pending);
    try {
      await this.#transport.submit({ versionId, transactionId, transaction });
      return "submitted";
    } catch (error) {
      // The service's echo confirms commitment even if the HTTP response fails afterward.
      // Only an echo sets this flag; clearing pending requests during a resync does not.
      if (pending.acknowledged) return "submitted";
      this.#pending.delete(transactionId);
      const rejected = error instanceof Error && "status" in error && error.status === 409;
      if (!rejected)
        this.#unconfirmed.set(transactionId, {
          intent,
          ...(intent === "change" ? {} : { entry: transaction }),
        });
      this.error = rejected ? "rejected" : "failed";
      this.#notify();
      return this.error;
    }
  }
}
