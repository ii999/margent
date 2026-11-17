// Operations on a selection: a single model call whose result lands at the selection.
//
// An operation streams its result to every client subscribed to the source. The service keeps the
// text of each running operation, so a client that subscribes during the stream receives it from
// the start. The complete result is committed as one transaction under the transaction ID the
// requesting client chose, except a popover, which stays with the service until the reader pins
// or dismisses it. An operation that fails or is cancelled commits nothing.

import { randomUUID } from "node:crypto";
import {
  indexLeafBlocks,
  resolveAnchor,
  type Anchor,
  type Block,
  type LeafBlock,
  type Patch,
} from "@interleaf/document";
import {
  LANDING_FORMS,
  offersAction,
  type Action,
  type LandingForm,
  type OperationOutcome,
  type OperationRequest,
  type ServerMessage,
} from "@interleaf/protocol";
import type { HandlerResult } from "../api.js";
import type { Documents } from "../documents.js";
import type { Library } from "../library/library.js";
import type { AgentSettings } from "./agent.js";
import type { Credentials } from "./credentials.js";
import { assembleContext } from "./context.js";
import { answerBlocks, insertedAnswer, replacementOf } from "./output.js";
import { ACTION_SPECS, actionPrompt, maxTokens, systemPrompt, targetWords } from "./prompts.js";
import type { AgentRuntime, CallUsage } from "./runtime.js";

/** The popovers kept for the reader to pin or dismiss. The oldest is discarded beyond this. */
const KEPT_POPOVERS = 100;

interface RunningOperation {
  readonly id: string;
  readonly sourceId: string;
  readonly versionId: string;
  readonly transactionId: string;
  readonly action: Action;
  readonly form: LandingForm;
  readonly anchor: Anchor;
  readonly targetWords: number;
  readonly controller: AbortController;
  text: string;
}

interface KeptPopover {
  readonly sourceId: string;
  readonly versionId: string;
  readonly anchor: Anchor;
  readonly body: readonly Block[];
}

export interface OperationsOptions {
  readonly library: Library;
  readonly documents: Documents;
  readonly runtime: AgentRuntime;
  readonly settings: AgentSettings;
  readonly credentials: Credentials;
  readonly broadcast: (message: ServerMessage) => void;
  readonly log: (message: string) => void;
  readonly now?: () => number;
}

export class Operations {
  readonly #options: OperationsOptions;
  readonly #running = new Map<string, RunningOperation>();
  readonly #popovers = new Map<string, KeptPopover>();
  /** The operations that have not ended, for tests and shutdown. */
  readonly #settled = new Set<Promise<void>>();

  constructor(options: OperationsOptions) {
    this.#options = options;
    options.documents.onSubscribed = (sourceId, deliver) => {
      this.#replay(sourceId, deliver);
    };
  }

  async start(
    sourceId: string,
    request: OperationRequest,
  ): Promise<HandlerResult<"startOperation">> {
    const { library, documents, settings } = this.#options;
    const model = settings.model();
    if (model === undefined) return { status: 409, body: { error: "noCredential" } };
    const { action, selection } = request;
    if (
      !offersAction(selection.kind, action) ||
      (action === "translation" && request.language === undefined)
    ) {
      return { status: 422, body: { error: "actionNotOffered" } };
    }
    const current = await documents.current(sourceId);
    const summary = await library.summary(sourceId);
    if (current === undefined || summary === undefined) {
      return { status: 404, body: { error: "notFound" } };
    }
    if (current.versionId !== request.versionId) {
      return { status: 409, body: { error: "versionMismatch", versionId: current.versionId } };
    }
    const source = await library.source(sourceId, current.versionId);
    if (!resolveAnchor(source, current.layer, selection.anchor).ok) {
      return { status: 422, body: { error: "anchorUnresolved" } };
    }
    const leaves = indexLeafBlocks(source);
    const target = leaves.get(selection.anchor.blockId)?.block;
    if (target === undefined) return { status: 422, body: { error: "anchorUnresolved" } };
    const positionBlock =
      request.position !== undefined && leaves.has(request.position.blockId)
        ? request.position.blockId
        : undefined;

    const spec = ACTION_SPECS[action];
    const context = assembleContext({
      sourceId,
      source,
      title: summary.title,
      fiction: summary.fiction,
      selectionBlockId: target.id,
      ...(positionBlock === undefined ? {} : { positionBlockId: positionBlock }),
      scope: spec.scope,
      contextWindow: model.contextWindow,
    });
    const operation: RunningOperation = {
      id: randomUUID(),
      sourceId,
      versionId: current.versionId,
      transactionId: request.transactionId,
      action,
      form: LANDING_FORMS[action],
      anchor: selection.anchor,
      targetWords: targetWords(action, selection.text),
      controller: new AbortController(),
      text: "",
    };
    this.#running.set(operation.id, operation);
    this.#options.broadcast(startedMessage(operation));

    const run = this.#run(operation, target, {
      model,
      systemPrompt: systemPrompt(summary.title, context),
      prompt: actionPrompt({
        action,
        selection: selection.text,
        context,
        readerLanguage: request.readerLanguage,
        ...(request.language === undefined ? {} : { codeLanguage: request.language }),
      }),
      maxTokens: maxTokens(action, selection.text),
      cacheKey: context.cacheKey,
    }).finally(() => {
      this.#running.delete(operation.id);
      this.#settled.delete(run);
    });
    this.#settled.add(run);
    return { status: 200, body: { operationId: operation.id } };
  }

  cancel(operationId: string): HandlerResult<"cancelOperation"> {
    const operation = this.#running.get(operationId);
    if (operation === undefined) return { status: 404, body: { error: "notFound" } };
    operation.controller.abort();
    return { status: 204 };
  }

  async pin(operationId: string, transactionId: string): Promise<HandlerResult<"pinPopover">> {
    const popover = this.#popovers.get(operationId);
    if (popover === undefined) return { status: 404, body: { error: "notFound" } };
    const patch: Patch = {
      ...this.#header(popover.anchor),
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

  dismiss(operationId: string): HandlerResult<"dismissPopover"> {
    return this.#popovers.delete(operationId)
      ? { status: 204 }
      : { status: 404, body: { error: "notFound" } };
  }

  /** Resolves when every operation that has started has ended. */
  async settled(): Promise<void> {
    while (this.#settled.size > 0) await Promise.all([...this.#settled]);
  }

  /** Cancels every running operation, when the service shuts down. */
  cancelAll(): void {
    for (const operation of this.#running.values()) operation.controller.abort();
  }

  async #run(
    operation: RunningOperation,
    target: LeafBlock,
    call: {
      readonly model: { readonly provider: string; readonly id: string };
      readonly systemPrompt: string;
      readonly prompt: string;
      readonly maxTokens: number;
      readonly cacheKey: string;
    },
  ): Promise<void> {
    let outcome: OperationOutcome;
    try {
      const completion = await this.#options.runtime.complete({
        ...call,
        signal: operation.controller.signal,
        onText: (text) => {
          const offset = operation.text.length;
          operation.text += text;
          this.#options.broadcast({
            type: "operationOutput",
            operationId: operation.id,
            sourceId: operation.sourceId,
            offset,
            text,
          });
        },
      });
      if (completion.usage !== undefined) await this.#recordUsage(completion.usage, operation);
      if (completion.kind === "cancelled" || operation.controller.signal.aborted) {
        outcome = { kind: "cancelled" };
      } else if (completion.kind === "failed") {
        outcome = {
          kind: "failed",
          reason: "provider",
          message: this.#options.credentials.redact(completion.message),
        };
      } else if (completion.text.trim() === "") {
        outcome = { kind: "failed", reason: "provider", message: "The model returned no text." };
      } else {
        outcome = await this.#land(operation, target, completion.text);
      }
    } catch (error) {
      this.#options.log(
        `operation ${operation.action} failed: ${error instanceof Error ? error.name : "error"}`,
      );
      outcome = { kind: "failed", reason: "internal" };
    }
    this.#options.broadcast({
      type: "operationEnded",
      operationId: operation.id,
      sourceId: operation.sourceId,
      outcome,
    });
  }

  /** Commits the result, or keeps it as a popover. */
  async #land(
    operation: RunningOperation,
    target: LeafBlock,
    text: string,
  ): Promise<OperationOutcome> {
    const header = this.#header(operation.anchor);
    let patch: Patch;
    switch (operation.form) {
      case "popover": {
        const body = answerBlocks(text, header.id);
        this.#keepPopover(operation.id, {
          sourceId: operation.sourceId,
          versionId: operation.versionId,
          anchor: operation.anchor,
          body,
        });
        return { kind: "popover", body };
      }
      case "insertBlocks":
        patch = {
          ...header,
          kind: "annotation",
          operation: "insertBlocks",
          blocks: insertedAnswer(text, header.id),
        };
        break;
      case "rewrite":
        patch = {
          ...header,
          kind: "transform",
          operation: "rewrite",
          replacement: replacementOf(text, target),
        };
        break;
    }
    const result = await this.#options.documents.submit(operation.sourceId, {
      versionId: operation.versionId,
      transactionId: operation.transactionId,
      transaction: { operations: [{ type: "add", patch }] },
    });
    return result.status === 200
      ? { kind: "committed", epoch: result.body?.epoch ?? "", sequence: result.body?.sequence ?? 0 }
      : { kind: "failed", reason: "rejected" };
  }

  #header(anchor: Anchor) {
    return {
      id: randomUUID(),
      anchor,
      author: "agent",
      trigger: { kind: "readerAction" },
      pinned: false,
      enabled: true,
      createdAt: (this.#options.now ?? Date.now)(),
    } as const;
  }

  #keepPopover(operationId: string, popover: KeptPopover): void {
    this.#popovers.set(operationId, popover);
    while (this.#popovers.size > KEPT_POPOVERS) {
      const oldest = this.#popovers.keys().next().value;
      if (oldest === undefined) break;
      this.#popovers.delete(oldest);
    }
  }

  async #recordUsage(usage: CallUsage, operation: RunningOperation): Promise<void> {
    try {
      await this.#options.library.recordUsage(usage, operation.action, operation.sourceId);
    } catch (error) {
      // The result still reaches the reader; the missing record is reported in the log.
      this.#options.log(
        `usage of operation ${operation.action} was not recorded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  #replay(sourceId: string, deliver: (message: ServerMessage) => void): void {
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
        });
      }
    }
  }
}

function startedMessage(operation: RunningOperation): ServerMessage {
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
