import {
  applyTransaction,
  emptyLayer,
  type Chapter,
  type PatchLayer,
  type Transaction,
} from "@interleaf/document";
import type {
  ClientMessage,
  LayerMessage,
  LayerSnapshot,
  SubmitTransactionRequest,
} from "@interleaf/protocol";

type Intent = "change" | "undo" | "redo";
interface Transport {
  send(message: ClientMessage): void;
  submit(body: SubmitTransactionRequest): Promise<unknown>;
}

/** A window's authoritative layer copy, chapter cache, and transaction history. */
export class LayerSession {
  readonly chapters = new Map<string, Chapter>();
  readonly #listeners = new Set<() => void>();
  readonly #transport: Transport;
  readonly #sourceId: string;
  #snapshot: LayerSnapshot | undefined;
  #resyncing = false;
  #undo: Transaction[] = [];
  #redo: Transaction[] = [];
  #pending = new Map<string, Intent>();
  error: "rejected" | "failed" | "resynced" | undefined;

  constructor(sourceId: string, transport: Transport) {
    this.#sourceId = sourceId;
    this.#transport = transport;
  }

  get layer(): PatchLayer {
    return this.#snapshot?.layer ?? emptyLayer;
  }
  get versionId(): string | undefined {
    return this.#snapshot?.versionId;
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
        this.chapters.clear();
        this.#undo = [];
        this.#redo = [];
      }
      if (this.#pending.size > 0) {
        this.#pending.clear();
        this.error = "resynced";
      }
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
      const intent = this.#pending.get(numbered.transactionId);
      this.#pending.delete(numbered.transactionId);
      if (intent === "undo") this.#redo.push(applied.value.inverse);
      if (intent === "redo" || intent === "change") this.#undo.push(applied.value.inverse);
      if (intent === "change") this.#redo = [];
    }
    this.#notify();
  }

  async change(transaction: Transaction): Promise<boolean> {
    return this.#submit(transaction, "change");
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
    const transaction = stack.pop();
    if (transaction === undefined) return false;
    await this.#submit(transaction, intent);
    return true;
  }
  async #submit(transaction: Transaction, intent: Intent): Promise<boolean> {
    const versionId = this.versionId;
    if (!this.ready || versionId === undefined) return false;
    const transactionId = crypto.randomUUID();
    this.error = undefined;
    this.#pending.set(transactionId, intent);
    try {
      await this.#transport.submit({ versionId, transactionId, transaction });
      return true;
    } catch (error) {
      this.#pending.delete(transactionId);
      this.error =
        error instanceof Error && "status" in error && error.status === 409 ? "rejected" : "failed";
      this.#notify();
      return false;
    }
  }
}
