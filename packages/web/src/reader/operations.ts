/**
 * The operations on a selection of one open document, as the service streams them.
 *
 * Every window that shows the document follows every operation on it, so a result that streams
 * into one window also streams into another. While an operation runs, its text so far is shown as
 * a provisional patch: an inserted block that holds the text, or a rewrite of the selected passage
 * once the first words have arrived. A provisional patch exists only in this window's view and is
 * never submitted. When the operation ends, the committed patch, which reaches the layer through
 * the service's transaction, takes its place.
 *
 * The window that started an operation also shows its popover, its progress, and its outcome.
 * The window keeps one tracker for a source while it shows the source, across the move to a new
 * version, so that an operation started on the earlier version still reports its outcome, such as
 * its failure because the source gained a version. Only the operations on the version on screen
 * have provisional patches.
 *
 * Each answer to a subscription to the layer, such as after a reconnection, is followed by the
 * operations still running and the popovers the service keeps. What this window held before the
 * answer and the service did not send again ended while the window was not subscribed: its
 * provisional patch and its running state are dropped, and a popover it was streaming shows the
 * kept result or is reported as lost.
 */

import {
  applyTransaction,
  type Anchor,
  type Block,
  type Patch,
  type PatchLayer,
} from "@interleaf/document";
import type {
  Action,
  LandingForm,
  OperationMessage,
  OperationOutcome,
  OperationRequest,
  ServerMessage,
} from "@interleaf/protocol";
import { call, ServiceError } from "../api.js";

/** The prefix of the IDs of provisional patches and their blocks. */
export const PROVISIONAL_PREFIX = "operation:";

export interface RunningOperation {
  readonly id: string;
  /** The version the operation reads and commits to. */
  readonly versionId: string;
  readonly action: Action;
  readonly form: LandingForm;
  readonly anchor: Anchor;
  readonly transactionId: string;
  readonly targetWords: number;
  /** Whether this window started the operation. */
  readonly mine: boolean;
  readonly text: string;
}

/** A popover of this window: streaming, or ended and waiting for the reader to pin or dismiss. */
export interface PopoverState {
  /** The version whose passage the popover explains, the only one it is shown on. */
  readonly versionId: string;
  readonly anchor: Anchor;
  readonly operationId: string;
  readonly action: Action | "conversation";
  readonly text: string;
  readonly body?: readonly Block[];
  /** Where the selection was on screen when the operation started. */
  readonly rect?: { readonly left: number; readonly top: number; readonly bottom: number };
}

/** An outcome that this window reports to the reader. */
export type Report =
  | { readonly kind: "noCredential"; readonly action: Action }
  | { readonly kind: "unavailable"; readonly action: Action | "conversation" }
  | { readonly kind: "provider"; readonly action: Action; readonly message?: string }
  | { readonly kind: "cutOff"; readonly action: Action }
  | { readonly kind: "rejected"; readonly action: Action }
  /** The source gained a new version while the answer was written. */
  | { readonly kind: "sourceUpdated"; readonly action: Action }
  | { readonly kind: "internal"; readonly action: Action }
  | { readonly kind: "cancelled"; readonly action: Action }
  /** The popover's operation ended while the window was disconnected, and its result is gone. */
  | { readonly kind: "lost"; readonly action: Action };

export interface StartOptions {
  readonly request: Omit<OperationRequest, "transactionId">;
  readonly rect?: PopoverState["rect"];
  /** Called with the transaction ID before the request is sent, for the undo history. */
  readonly expect: (transactionId: string) => void;
}

export class OperationTracker {
  readonly #sourceId: string;
  readonly #running = new Map<string, RunningOperation>();
  /** Transaction IDs of the operations this window started, which it recognizes when they start. */
  readonly #mine = new Set<string>();
  readonly #rects = new Map<string, PopoverState["rect"]>();
  readonly #listeners = new Set<() => void>();
  /**
   * After an answer to a subscription, the running operations that the service has not sent
   * again yet. Undefined outside a replay.
   */
  #unconfirmed: Set<string> | undefined;
  popover: PopoverState | undefined;
  /** The outcomes to report, oldest first, so that several that end together are each shown. */
  #reports: Report[] = [];

  constructor(sourceId: string) {
    this.#sourceId = sourceId;
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  get running(): readonly RunningOperation[] {
    return [...this.#running.values()];
  }

  /** Starts an operation; resolves to whether the service accepted it. */
  async start(options: StartOptions): Promise<boolean> {
    const transactionId = crypto.randomUUID();
    this.#mine.add(transactionId);
    if (options.rect !== undefined) this.#rects.set(transactionId, options.rect);
    options.expect(transactionId);
    this.#reports = [];
    this.#notify();
    try {
      await call(
        "startOperation",
        { sourceId: this.#sourceId },
        {
          ...options.request,
          transactionId,
        },
      );
      return true;
    } catch (error) {
      this.#mine.delete(transactionId);
      this.#rects.delete(transactionId);
      const code = error instanceof ServiceError ? error.code : undefined;
      this.#reports.push({
        kind: code === "noCredential" ? "noCredential" : "unavailable",
        action: options.request.action,
      });
      this.#notify();
      return false;
    }
  }

  async cancel(operationId: string): Promise<void> {
    await call("cancelOperation", { operationId }, null).catch(() => undefined);
  }

  /** Keeps the popover as a pinned patch. Returns whether the service committed it. */
  async pin(expect: (transactionId: string) => void): Promise<boolean> {
    const popover = this.popover;
    if (popover?.body === undefined) return false;
    const transactionId = crypto.randomUUID();
    expect(transactionId);
    try {
      await call("pinPopover", { operationId: popover.operationId }, { transactionId });
      this.popover = undefined;
      this.#notify();
      return true;
    } catch {
      this.#reports.push({ kind: "unavailable", action: popover.action });
      this.#notify();
      return false;
    }
  }

  dismissPopover(): void {
    const popover = this.popover;
    if (popover === undefined) return;
    this.popover = undefined;
    if (popover.body === undefined) void this.cancel(popover.operationId);
    else
      void call("dismissPopover", { operationId: popover.operationId }, null).catch(
        () => undefined,
      );
    this.#notify();
  }

  /** Updates the body of an open popover after a blocked item in it was allowed. */
  setPopoverBody(operationId: string, body: readonly Block[]): void {
    if (this.popover?.operationId !== operationId) return;
    this.popover = { ...this.popover, body };
    this.#notify();
  }

  /** The outcome the window reports now. */
  get report(): Report | undefined {
    return this.#reports[0];
  }

  dismissReport(): void {
    this.#reports.shift();
    this.#notify();
  }

  receive(message: ServerMessage): void {
    if (message.type === "conversationPopover") {
      if (message.sourceId !== this.#sourceId) return;
      this.dismissPopover();
      this.popover = {
        versionId: message.versionId,
        anchor: message.anchor,
        operationId: message.operationId,
        action: "conversation",
        text: "",
        body: message.body,
      };
      this.#notify();
      return;
    }
    if (
      (message.type === "layerSnapshot" && message.snapshot.sourceId === this.#sourceId) ||
      (message.type === "layerTransactions" && message.sourceId === this.#sourceId)
    ) {
      // The service follows the answer with the operations it still runs. Until the replay ends,
      // the provisional patches stay, so that they do not disappear and return.
      this.#unconfirmed = new Set(this.#running.keys());
      return;
    }
    if (!isOperationMessage(message) || message.sourceId !== this.#sourceId) return;
    switch (message.type) {
      case "operationStarted": {
        this.#unconfirmed?.delete(message.operationId);
        const mine = this.#mine.has(message.transactionId);
        const existing = this.#running.get(message.operationId);
        this.#running.set(message.operationId, {
          id: message.operationId,
          versionId: message.versionId,
          action: message.action,
          form: message.form,
          anchor: message.anchor,
          transactionId: message.transactionId,
          targetWords: message.targetWords,
          mine,
          text: existing?.text ?? "",
        });
        if (mine && message.form === "popover") {
          const rect = this.#rects.get(message.transactionId);
          this.popover = {
            versionId: message.versionId,
            anchor: message.anchor,
            operationId: message.operationId,
            action: message.action,
            text: "",
            ...(rect === undefined ? {} : { rect }),
          };
        }
        break;
      }
      case "operationOutput": {
        const operation = this.#running.get(message.operationId);
        if (operation === undefined) return;
        // A replay after reconnecting starts again at offset 0 and replaces the text.
        const text = operation.text.slice(0, message.offset) + message.text;
        this.#running.set(message.operationId, { ...operation, text });
        if (this.popover?.operationId === message.operationId) {
          this.popover = { ...this.popover, text };
        }
        break;
      }
      case "operationEnded": {
        const operation = this.#running.get(message.operationId);
        this.#running.delete(message.operationId);
        if (operation === undefined) return;
        this.#mine.delete(operation.transactionId);
        this.#rects.delete(operation.transactionId);
        if (operation.mine) this.#end(operation, message.outcome);
        break;
      }
      case "operationsReplayed":
        // Most replays change nothing; a notification would display the chapter again.
        if (!this.#endReplay(message.popovers, message.ended)) return;
        break;
    }
    this.#notify();
  }

  /**
   * Drops the operations that ended while the window was not subscribed, and reports the outcome
   * of those this window started. Returns whether it changed anything.
   */
  #endReplay(
    kept: readonly { readonly operationId: string; readonly body: readonly Block[] }[],
    ended: Extract<OperationMessage, { type: "operationsReplayed" }>["ended"],
  ): boolean {
    const unconfirmed = this.#unconfirmed;
    this.#unconfirmed = undefined;
    let changed = false;
    // An operation of this window that ended before the window saw it start, or after it last
    // saw it, has its outcome in the replay. Its live end, if it arrived, already removed it.
    for (const entry of ended) {
      if (!this.#mine.has(entry.transactionId)) continue;
      const operation = this.#running.get(entry.operationId);
      changed = true;
      this.#running.delete(entry.operationId);
      this.#mine.delete(entry.transactionId);
      this.#rects.delete(entry.transactionId);
      this.#end(
        operation ?? { id: entry.operationId, action: entry.action, mine: true },
        entry.outcome,
      );
    }
    for (const id of unconfirmed ?? []) {
      const operation = this.#running.get(id);
      if (operation === undefined) continue;
      changed = true;
      this.#running.delete(id);
      this.#mine.delete(operation.transactionId);
      this.#rects.delete(operation.transactionId);
      const popover = this.popover;
      if (!operation.mine || popover?.operationId !== id || popover.body !== undefined) continue;
      // The window was streaming this popover. A committed result reaches the layer by itself, but
      // a popover's result exists only while the service keeps it.
      const body = kept.find((entry) => entry.operationId === id)?.body;
      if (body !== undefined) {
        this.popover = { ...popover, body };
      } else {
        this.popover = undefined;
        this.#reports.push({ kind: "lost", action: operation.action });
      }
    }
    return changed;
  }

  #end(
    operation: Pick<RunningOperation, "id" | "action" | "mine">,
    outcome: OperationOutcome,
  ): void {
    const popover = this.popover?.operationId === operation.id ? this.popover : undefined;
    switch (outcome.kind) {
      case "popover":
        if (popover !== undefined) this.popover = { ...popover, body: outcome.body };
        return;
      case "committed":
        return;
      case "cancelled":
        if (popover !== undefined) this.popover = undefined;
        this.#reports.push({ kind: "cancelled", action: operation.action });
        return;
      case "failed": {
        if (popover !== undefined) this.popover = undefined;
        const { action } = operation;
        switch (outcome.reason) {
          case "provider":
            this.#reports.push({
              kind: "provider",
              action,
              ...(outcome.message === undefined ? {} : { message: outcome.message }),
            });
            return;
          case "cutOff":
            this.#reports.push({ kind: "cutOff", action });
            return;
          case "rejected":
            this.#reports.push({ kind: "rejected", action });
            return;
          case "sourceUpdated":
            this.#reports.push({ kind: "sourceUpdated", action });
            return;
          case "internal":
            this.#reports.push({ kind: "internal", action });
            return;
        }
      }
    }
  }

  /** The running operations on a version of the source. */
  runningOn(versionId: string | undefined): readonly RunningOperation[] {
    return this.running.filter((operation) => operation.versionId === versionId);
  }

  /**
   * The layer of a version with a provisional patch for each running operation on that version
   * that lands in the document: an inserted block for an insertion from its start, and a rewrite
   * once text has arrived.
   */
  provisional(layer: PatchLayer, versionId: string | undefined): PatchLayer {
    let current = layer;
    for (const operation of this.runningOn(versionId)) {
      const patch = provisionalPatch(operation);
      if (patch === undefined) continue;
      const applied = applyTransaction(current, { operations: [{ type: "add", patch }] });
      if (applied.ok) current = applied.value.layer;
    }
    return current;
  }
}

function provisionalPatch(operation: RunningOperation): Patch | undefined {
  const id = `${PROVISIONAL_PREFIX}${operation.id}`;
  const header = {
    id,
    anchor: operation.anchor,
    author: "agent",
    trigger: { kind: "readerAction" },
    pinned: false,
    enabled: true,
    createdAt: Number.MAX_SAFE_INTEGER,
  } as const;
  if (operation.form === "insertBlocks") {
    return {
      ...header,
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [
        {
          type: "callout",
          id,
          blocks: paragraphsOf(operation.text, id),
        },
      ],
    };
  }
  if (operation.form === "rewrite") {
    return operation.text.trim() === ""
      ? { ...header, kind: "annotation", operation: "highlight" }
      : {
          ...header,
          kind: "transform",
          operation: "rewrite",
          replacement: [{ type: "text", text: operation.text.trim() }],
        };
  }
  return undefined;
}

/** Streamed Markdown shown as plain paragraphs until the committed patch replaces it. */
function paragraphsOf(text: string, id: string): Block[] {
  return text
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "")
    .map((paragraph, index) => ({
      type: "paragraph",
      id: `${id}.${String(index)}`,
      content: [{ type: "text", text: paragraph }],
    }));
}

function isOperationMessage(message: ServerMessage): message is OperationMessage {
  return (
    message.type === "operationStarted" ||
    message.type === "operationOutput" ||
    message.type === "operationEnded" ||
    message.type === "operationsReplayed"
  );
}
