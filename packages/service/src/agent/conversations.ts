import { randomUUID } from "node:crypto";
import {
  indexLeafBlocks,
  guideProfile,
  resolveAnchor,
  type Anchor,
  type Block,
  type ConversationPatch,
  type LeafBlock,
  type Patch,
  type SourceVersion,
} from "@margent/document";
import {
  PROFILE_LIMIT,
  type ConversationEvent,
  type ConversationOutcome,
  type ConversationRecord,
  type ConversationSeed,
  type PreviewView,
  type ProfileEntry,
  type SendConversationMessageRequest,
  type SourceSummary,
  type StartConversationRequest,
} from "@margent/protocol";
import type { HandlerResult } from "../api.js";
import { DESKTOP_DEVICE } from "../api.js";
import { describeError } from "../diagnostics.js";
import type { Documents } from "../documents.js";
import type { Gate, GateRun } from "../gate/gate.js";
import { contentOf } from "../gate/inputs.js";
import type { StoredConversation } from "../library/conversation-records.js";
import type { Library } from "../library/library.js";
import type { ReaderMemorySnapshot } from "../library/reader-memory.js";
import type { Broadcast, SendToWindow } from "../transport.js";
import type { AgentSettings } from "./agent.js";
import {
  assembleContext,
  readableBlocks,
  renderNewlyRead,
  renderViewSlice,
  resolveActiveBlock,
  resolveContextSelectionRange,
  type ActiveBlockView,
} from "./context.js";
import type { Credentials } from "./credentials.js";
import type { Listings } from "./listings.js";
import type { Operations } from "./operations.js";
import { readerText } from "./reader-text.js";
import { createViewPreview } from "./reading-views.js";
import { MAX_REPAIR_ATTEMPTS, repairReadingAnswer, showRepairProgress } from "./answer-repair.js";
import { historyBody, answerBlocks } from "./output.js";
import {
  conversationBaseReasoning,
  conversationContextProfile,
  conversationMemoryPolicy,
  conversationTurnReasoning,
  hasCodeBlocks,
  newlyReadBudget,
  viewSliceBudget,
  type TokenBudgetTier,
} from "./policy.js";
import {
  conversationPrompt,
  conversationSystemPrompt,
  readerMemoryPrompt,
  type ConversationTurnContext,
  type MemoryLocation,
} from "./prompts.js";
import {
  MissingCredentialError,
  ProviderError,
  type AgentRuntime,
  type CallUsage,
  type HistoryEntry,
  type ModelInfo,
  type ReadingSession,
} from "./runtime.js";
import { answerEvidence } from "./evidence.js";
import { createReadingTools } from "./tools.js";
import { startMeasurement } from "../measurement/measurement.js";

type AgentRecord = Extract<ConversationRecord, { kind: "message"; role: "agent" }>;
type CompactionRecord = Extract<ConversationRecord, { kind: "compacted" }>;
type ProvenanceRecord = Extract<ConversationRecord, { kind: "provenance" }>;

export interface ConversationOptions {
  readonly library: Library;
  readonly documents: Documents;
  readonly runtime: AgentRuntime;
  readonly settings: AgentSettings;
  readonly credentials: Credentials;
  readonly gate: Gate;
  readonly operations: Operations;
  /** Checks code for the session tool `check_code`, as code of the conversation's source. */
  readonly listings: Listings;
  readonly broadcast: Broadcast;
  readonly sendToWindow: SendToWindow;
  readonly log: (message: string) => void;
}

interface Prepared {
  readonly source: SourceVersion;
  readonly summary: SourceSummary;
  readonly model: ModelInfo;
  readonly tokenBudget: TokenBudgetTier;
  readonly scope: "passage" | "global";
  readonly anchor?: Anchor;
  readonly anchorKey: string;
  readonly anchoredBlockType?: LeafBlock["type"];
  readonly positionBlockId?: string;
  readonly readerLanguage?: string;
  readonly memoryLocation: MemoryLocation;
  readonly visible: ReadonlySet<string>;
  readonly flagged: ReadonlySet<string>;
  readonly flaggedKey: string;
  readonly activeBlocks?: ReadonlyMap<string, ActiveBlockView>;
  readonly systemPrompt: string;
  readonly lastReadIndex: number;
  readonly lastReadChapterId: string;
  readonly fullDocumentIncluded: boolean;
  readonly includedBlockIds: ReadonlySet<string>;
}

/** A voice session owns cancellation of its own turn and receives the committed answer. */
export interface SpokenTurn {
  readonly controller: AbortController;
  readonly onUsage: (cost: number) => void;
  readonly onTool: (name: string) => void;
  readonly finish: (conversationId: string, outcome: ConversationOutcome) => void;
}

interface Turn {
  readonly spoken: SpokenTurn | undefined;
  readonly id: string;
  readonly readerId: string;
  readonly request: SendConversationMessageRequest;
  readonly clientId: string | undefined;
  readonly deviceId: string;
  readonly controller: AbortController;
  readonly remembered: ProfileEntry[];
  memorySourceIds: ReadonlySet<string>;
  text: string;
  views?: PreviewView[];
  acted: boolean;
  cancellable: boolean;
  finished: boolean;
}

interface Active {
  readonly sourceId: string;
  readonly id: string;
  turn: Turn;
  waiting?: Turn;
  deleted: boolean;
}

interface LiveSession {
  readonly session: ReadingSession;
  readonly versionId: string;
  readonly model: ModelInfo;
  readonly tokenBudget: TokenBudgetTier;
  readonly memoryPrompt: string;
  readonly readerLanguage?: string;
  readonly anchorKey: string;
  readonly flaggedKey: string;
  tainted: boolean;
  readonly bakedSourceIds: ReadonlySet<string>;
  readonly bakedProfileOriginSourceIds: Set<string>;
  readonly bakedMemory: ReaderMemorySnapshot;
  readonly bakedIncludedBlockIds: ReadonlySet<string>;
  readonly bakedFullDocument: boolean;
  readonly state: SessionTurn;
  historyKey: string;
  lastReadIndex: number;
  lastReadChapterId: string;
  lastViewBlockId?: string;
}

interface SessionPromptContext {
  readonly systemPrompt: string;
  readonly memoryPrompt: string;
  readonly sourceIds: ReadonlySet<string>;
  readonly profileOriginSourceIds: ReadonlySet<string>;
}

interface SessionTurn {
  prepared: Prepared;
  active: Active;
  memory: ReaderMemorySnapshot;
  untrusted: boolean;
}

const NOT_FOUND = { status: 404, body: { error: "notFound" } } as const;
const NO_CREDENTIAL = { status: 409, body: { error: "noCredential" } } as const;
const UNRESOLVED = { status: 422, body: { error: "anchorUnresolved" } } as const;

export class Conversations {
  readonly #options: ConversationOptions;
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #active = new Map<string, Active>();
  readonly #sessions = new Map<string, LiveSession>();
  readonly #tainted = new Set<string>();
  readonly #settled = new Set<Promise<void>>();
  readonly #usage = new Set<Promise<void>>();
  /** The phones revoked since the service started, whose turns still in preparation must not run. */
  readonly #revoked = new Set<string>();
  #stopping = false;

  constructor(options: ConversationOptions) {
    this.#options = options;
    options.library.onConversationDeleted = (sourceId, id) => {
      this.#forget(sourceId, id);
      if (options.documents.observeConversationDeletion(sourceId, id)) this.#changed(sourceId, id);
    };
    options.library.onSourceRemoved((sourceId) => {
      this.#forgetSource(sourceId);
    });
  }

  /**
   * Cancels the running and waiting answers of a removed source and ends its sessions. A session
   * of another source whose system prompt holds the removed source's history ends as well, with
   * its answer in progress, so that the history reaches no further model call.
   */
  #forgetSource(sourceId: string): void {
    for (const active of this.#active.values()) {
      if (active.sourceId === sourceId) {
        this.#forget(sourceId, active.id);
      } else if (!active.turn.finished && active.turn.memorySourceIds.has(sourceId)) {
        active.turn.controller.abort();
      }
    }
    for (const [id, live] of this.#sessions) {
      const { active, memory } = live.state;
      if (active.sourceId === sourceId) {
        this.#dispose(id);
        this.#tainted.delete(id);
      } else if (
        live.bakedSourceIds.has(sourceId) ||
        live.bakedMemory.history.some((event) => event.sourceId === sourceId) ||
        memory.history.some((event) => event.sourceId === sourceId)
      ) {
        if (!active.turn.finished) active.turn.controller.abort();
        this.#dispose(id);
      } else if (live.bakedProfileOriginSourceIds.has(sourceId)) {
        // Retained inferred profile entries survive source removal, but lose trusted provenance.
        live.tainted = true;
        live.state.untrusted = true;
        this.#tainted.add(id);
      }
    }
  }

  /** Replays the current answer to a new subscriber in the same event turn as its layer snapshot. */
  replay(sourceId: string, deliver: (message: ConversationEvent) => void): void {
    for (const { id, sourceId: source, turn, deleted } of this.#active.values()) {
      if (source !== sourceId || deleted || turn.finished || turn.text === "") continue;
      deliver({
        type: "conversationOutput",
        conversationId: id,
        messageId: turn.id,
        offset: 0,
        text: turn.text,
        ...(turn.views && { views: turn.views }),
      });
    }
  }

  /** Opens the records with the source and erases passages whose patches another writer removed. */
  open(sourceId: string, refreshClosed = false): Promise<void> {
    return this.#withSource(sourceId, async () => {
      await this.#options.documents.current(sourceId, refreshClosed);
      await this.#options.library.conversations(sourceId);
    });
  }

  list(sourceId: string): Promise<HandlerResult<"listConversations">> {
    return this.#withSource(sourceId, async () => {
      const current = await this.#options.documents.current(sourceId);
      const conversations = await this.#options.library.conversations(sourceId);
      if (current === undefined && conversations.length === 0) return NOT_FOUND;
      return {
        status: 200,
        body: {
          conversations: conversations.map((conversation) => ({
            ...conversation.summary,
            ...passageStatus(conversation, current?.layer.patches),
          })),
        },
      };
    });
  }

  get(sourceId: string, id: string): Promise<HandlerResult<"getConversation">> {
    return this.#withSource(sourceId, async () => {
      const { library, documents } = this.#options;
      const stored = await library.conversation(sourceId, id);
      if (stored === undefined) return NOT_FOUND;
      const current = await documents.current(sourceId);
      if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
      const { summary, messages } = stored;
      const active = this.#active.get(id);
      const turn = active?.deleted === false && !active.turn.finished ? active.turn : undefined;
      return {
        status: 200,
        body: {
          id,
          scope: summary.scope,
          ...(summary.patchId === undefined ? {} : { patchId: summary.patchId }),
          ...passageStatus(stored, current?.layer.patches),
          messages,
          ...(turn === undefined
            ? {}
            : {
                running: {
                  messageId: turn.id,
                  text: turn.text,
                  ...(turn.views && { views: turn.views }),
                },
              }),
        },
      };
    });
  }

  start(
    sourceId: string,
    request: StartConversationRequest,
    clientId?: string,
    deviceId = DESKTOP_DEVICE,
    spoken?: SpokenTurn,
  ): Promise<HandlerResult<"startConversation">> {
    return this.#withSource(sourceId, async () => {
      const { documents, library, operations } = this.#options;
      const current = await documents.current(sourceId);
      if (current === undefined) return NOT_FOUND;
      if (current.versionId !== request.versionId) return versionMismatch(current.versionId);
      const anchor = request.scope.kind === "passage" ? request.scope.anchor : undefined;
      const seed =
        request.seed === undefined
          ? undefined
          : this.#seed(sourceId, request.versionId, request.seed, current.layer.patches);
      if (request.seed !== undefined && (seed === undefined || anchor === undefined))
        return NOT_FOUND;
      const prepared = await this.#prepare(sourceId, request, anchor, current, deviceId);
      if ("status" in prepared) return prepared;
      const seedAnchor = seed?.anchor;
      if (seedAnchor !== undefined) {
        const requested = resolveAnchor(
          prepared.source,
          current.layer,
          request.scope.kind === "passage" ? request.scope.anchor : seedAnchor,
        );
        const from = resolveAnchor(prepared.source, current.layer, seedAnchor);
        if (
          !requested.ok ||
          !from.ok ||
          seedAnchor.blockId !== anchor?.blockId ||
          seedAnchor.transformId !== anchor.transformId ||
          requested.value.start !== from.value.start ||
          requested.value.end !== from.value.end
        )
          return UNRESOLVED;
      }
      const id = randomUUID();
      if (spoken?.controller.signal.aborted || this.#revoked.has(deviceId)) return NOT_FOUND;
      const turn = newTurn(request, clientId, deviceId, spoken);
      const patch: ConversationPatch | undefined =
        anchor === undefined
          ? undefined
          : {
              id: randomUUID(),
              anchor: seedAnchor ?? anchor,
              author: "reader",
              trigger: { kind: "conversation" },
              pinned: false,
              enabled: true,
              createdAt: Date.now(),
              kind: "annotation",
              operation: "conversation",
              conversationId: id,
            };
      const started: ConversationRecord = {
        kind: "started",
        scope: request.scope.kind,
        ...(patch === undefined ? {} : { patchId: patch.id, pending: true }),
      };
      const seedTainted =
        prepared.summary.trust === "untrusted" ||
        (seed !== undefined && "untrusted" in seed && (seed.untrusted ?? false));
      const seedId = randomUUID();
      const seedRecord: AgentRecord[] =
        seed === undefined
          ? []
          : [
              {
                kind: "message",
                id: seedId,
                role: "agent",
                text: seed.text,
                body: [...seed.body],
              },
            ];
      const seedProvenance: ProvenanceRecord[] =
        seed === undefined
          ? []
          : [
              {
                kind: "provenance",
                target: "message",
                targetId: seedId,
                untrusted: seedTainted,
              },
            ];
      return operations.holdingFetched(sourceId, async () => {
        const record = async () => {
          if (turn.controller.signal.aborted) return false;
          const saved = await library.recordConversation(sourceId, id, [
            started,
            ...seedRecord,
            ...seedProvenance,
            readerRecord(turn),
          ]);
          if (!saved && !library.isConversationDeleted(sourceId, id))
            throw new Error("The new conversation ID is already in use.");
          return saved;
        };
        if (patch === undefined) {
          if (!(await record())) return NOT_FOUND;
        } else {
          const result = await library.startPassage(sourceId, id, async (confirm) => {
            if (!(await record())) return NOT_FOUND;
            const commit = await documents.commit(sourceId, {
              versionId: current.versionId,
              transactionId: randomUUID(),
              transaction: { operations: [{ type: "add", patch }] },
            });
            if (commit.status !== 200) {
              await library.eraseConversation(sourceId, id);
              return commit;
            }
            if (!(await confirm())) {
              if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
              throw new Error("The passage conversation disappeared before it could be anchored.");
            }
            return commit;
          });
          if (result.status !== 200) return result;
        }
        if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
        if (anchor !== undefined) {
          try {
            await library.readerMemory.record({
              kind: "asked",
              sourceId,
              versionId: current.versionId,
              blockId: anchor.blockId,
              via: "conversation",
            });
          } catch (error) {
            this.#options.log(
              `could not save the passage question in reading history: ${this.#options.credentials.redact(describeError(error))}`,
            );
          }
        }
        if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
        this.#changed(sourceId, id);
        this.#launch(
          sourceId,
          id,
          turn,
          prepared,
          seedRecord.map(({ id, role, text }) => ({ id, role, text })),
          seedRecord.length > 0 && seedTainted,
        );
        library.measure(startMeasurement(sourceId, request.readingSession, "conversation"));
        return { status: 200, body: { conversationId: id, messageId: turn.id } };
      });
    });
  }

  send(
    sourceId: string,
    id: string,
    request: SendConversationMessageRequest,
    clientId?: string,
    deviceId = DESKTOP_DEVICE,
    spoken?: SpokenTurn,
  ): Promise<HandlerResult<"sendConversationMessage">> {
    const { library, documents } = this.#options;
    return this.#withSource<HandlerResult<"sendConversationMessage">>(sourceId, async () => {
      if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
      const current = await documents.current(sourceId);
      if (current === undefined || library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
      if (current.versionId !== request.versionId) return versionMismatch(current.versionId);
      const stored = await library.conversation(sourceId, id);
      if (stored === undefined || library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
      const active = this.#active.get(id);
      if (stored.summary.passagePending || active?.waiting !== undefined)
        return { status: 409, body: { error: "busy" } };
      const anchor = passagePatch(stored, current.layer.patches)?.anchor;
      const prepared = await this.#prepare(sourceId, request, anchor, current, deviceId);
      if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
      if ("status" in prepared) return prepared;
      if (spoken?.controller.signal.aborted || this.#revoked.has(deviceId)) return NOT_FOUND;
      const turn = newTurn(request, clientId, deviceId, spoken);
      if (!(await library.recordConversation(sourceId, id, [readerRecord(turn)]))) {
        if (!library.isConversationDeleted(sourceId, id)) {
          await library.conversation(sourceId, id);
          this.#forget(sourceId, id);
        }
        return NOT_FOUND;
      }
      if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
      this.#changed(sourceId, id);
      if (active !== undefined) {
        active.waiting = turn;
        // The phone may have been revoked while its message was saved.
        if (this.#revoked.has(deviceId)) this.#cancelWaiting(active);
      } else {
        this.#launch(sourceId, id, turn, prepared, stored.history, stored.tainted);
      }
      library.measure(startMeasurement(sourceId, request.readingSession, "conversation"));
      return { status: 200, body: { messageId: turn.id } };
    }).catch((error: unknown) => {
      if (!library.isConversationDeleted(sourceId, id)) throw error;
      this.#options.log(
        `conversation reply could not finish after deletion: ${this.#options.credentials.redact(describeError(error))}`,
      );
      return NOT_FOUND;
    });
  }

  cancel(id: string): HandlerResult<"cancelConversation"> {
    const active = this.#active.get(id);
    if (active === undefined || active.deleted || !active.turn.cancellable) return NOT_FOUND;
    active.turn.controller.abort();
    return { status: 204 };
  }

  delete(sourceId: string, id: string): Promise<HandlerResult<"deleteConversation">> {
    return this.#withSource(sourceId, async () => {
      const { library, operations } = this.#options;
      const stored = await library.conversation(sourceId, id);
      if (stored === undefined) return NOT_FOUND;
      await library.eraseConversation(sourceId, id);
      await operations.removeUnusedFetched(sourceId);
      return { status: 204 };
    });
  }

  allow(
    sourceId: string,
    id: string,
    messageId: string,
    itemId: string,
  ): Promise<HandlerResult<"allowConversationItem">> {
    return this.#withSource(sourceId, async () => {
      const { library, gate, operations } = this.#options;
      const stored = await library.conversation(sourceId, id);
      const message = stored?.messages.find(({ id }) => id === messageId);
      if (message?.role !== "agent") return NOT_FOUND;
      return operations.holdingFetched(sourceId, async () => {
        const allowed = await gate.allow(message.body, itemId, sourceId);
        if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
        if (!allowed.ok)
          return allowed.error === "notFound"
            ? NOT_FOUND
            : {
                status: 502,
                body: { error: "fetchFailed", reason: allowed.reason },
              };
        if (
          !(await library.recordConversation(sourceId, id, [
            { kind: "messageChanged", id: messageId, body: allowed.content },
          ]))
        )
          return NOT_FOUND;
        if (library.isConversationDeleted(sourceId, id)) return NOT_FOUND;
        this.#changed(sourceId, id);
        return { status: 200, body: { body: allowed.content } };
      });
    });
  }

  /**
   * Cancels the answers that a revoked phone asked for, and its replies that wait for another
   * answer. An answer that is already being saved finishes, and other devices' turns continue.
   */
  cancelDevice(deviceId: string): void {
    this.#revoked.add(deviceId);
    for (const active of this.#active.values()) {
      if (active.waiting?.deviceId === deviceId) this.#cancelWaiting(active);
      if (active.turn.deviceId === deviceId && active.turn.cancellable)
        active.turn.controller.abort();
    }
  }

  cancelAll(): void {
    this.#stopping = true;
    for (const active of this.#active.values()) active.turn.controller.abort();
    for (const id of this.#sessions.keys()) {
      if (!this.#active.has(id)) this.#dispose(id);
    }
  }

  async settled(): Promise<void> {
    while (this.#settled.size > 0 || this.#usage.size > 0) {
      await Promise.all([...this.#settled, ...this.#usage]);
    }
  }

  #withSource<T>(sourceId: string, action: () => T | Promise<T>): Promise<T> {
    const work = (this.#queues.get(sourceId) ?? Promise.resolve()).then(action);
    const barrier = work.catch(() => undefined);
    this.#queues.set(sourceId, barrier);
    void barrier.then(() => {
      if (this.#queues.get(sourceId) === barrier) this.#queues.delete(sourceId);
    });
    return work;
  }

  #forget(sourceId: string, id: string): void {
    const active = this.#active.get(id);
    if (active?.sourceId === sourceId) {
      active.deleted = true;
      active.turn.controller.abort();
      this.#ended(active, { kind: "cancelled" });
      this.#cancelWaiting(active);
    }
    if (this.#sessions.get(id)?.state.active.sourceId === sourceId) this.#dispose(id);
    this.#tainted.delete(id);
  }

  #cancelWaiting(active: Active): void {
    const { waiting } = active;
    if (waiting === undefined) return;
    waiting.controller.abort();
    this.#ended(active, { kind: "cancelled" }, waiting);
    delete active.waiting;
  }

  #changed(sourceId: string, conversationId: string): void {
    this.#options.gate.conversationChanged(sourceId);
    this.#options.broadcast({ type: "conversationChanged", sourceId, conversationId }, sourceId);
  }

  #seed(sourceId: string, versionId: string, seed: ConversationSeed, patches: readonly Patch[]) {
    if (seed.kind === "operation")
      return this.#options.operations.seed(sourceId, versionId, seed.operationId);
    const patch = patches.find(({ id, author }) => id === seed.patchId && author === "agent");
    if (patch === undefined) return;
    let body: readonly Block[];
    switch (patch.operation) {
      case "insertBlocks":
        body = patch.blocks;
        break;
      case "marginNote":
        body = patch.note;
        break;
      case "popover":
        body = patch.body;
        break;
      case "rewrite":
        body = [{ id: `${patch.id}.seed`, type: "paragraph", content: patch.replacement }];
        break;
      default:
        return;
    }
    return { body, text: contentOf(historyBody(body)).texts.join("\n\n"), anchor: patch.anchor };
  }

  async #prepare(
    sourceId: string,
    request: SendConversationMessageRequest,
    anchor: Anchor | undefined,
    current: NonNullable<Awaited<ReturnType<Documents["current"]>>>,
    deviceId: string,
  ): Promise<Prepared | typeof NOT_FOUND | typeof NO_CREDENTIAL | typeof UNRESOLVED> {
    const { library, settings } = this.#options;
    const model = settings.model();
    if (model === undefined) return NO_CREDENTIAL;
    const summary = await library.summary(sourceId, current.versionId);
    if (summary === undefined) return NOT_FOUND;
    const source = await library.source(sourceId, current.versionId);
    const resolvedAnchor =
      anchor === undefined ? undefined : resolveAnchor(source, current.layer, anchor);
    if (resolvedAnchor !== undefined && !resolvedAnchor.ok) return UNRESOLVED;
    const leaves = indexLeafBlocks(source);
    const position = request.position ?? (await library.document(sourceId, deviceId))?.position;
    const positionBlockId =
      position !== undefined && leaves.get(position.blockId)?.chapterId === position.chapterId
        ? position.blockId
        : undefined;
    const selectionBlockId = anchor?.blockId ?? positionBlockId ?? leaves.keys().next().value;
    const chapterId =
      selectionBlockId === undefined ? undefined : leaves.get(selectionBlockId)?.chapterId;
    const scope: "passage" | "global" = anchor === undefined ? "global" : "passage";
    const visible = readableBlocks(source, summary.fiction, selectionBlockId, positionBlockId);
    const flagged = new Set(
      (await library.flagged(sourceId, current.versionId)).map(({ blockId }) => blockId),
    );
    const flaggedKey = [...flagged].sort().join("\0");
    const activeBlock =
      anchor === undefined ? undefined : resolveActiveBlock(source, current.layer, anchor);
    const selectionRange =
      anchor === undefined
        ? undefined
        : resolveContextSelectionRange(source, current.layer, anchor, activeBlock);
    const activeBlocks =
      activeBlock !== undefined && anchor !== undefined
        ? new Map([[anchor.blockId, activeBlock]])
        : undefined;
    const anchorKey =
      anchor === undefined
        ? ""
        : `${anchor.blockId}\0${anchor.quote}\0${anchor.transformId ?? ""}\0${activeBlock?.displayedText ?? ""}\0${activeBlock?.language ?? ""}`;
    const tokenBudget = settings.tokenBudget();
    const context =
      selectionBlockId === undefined
        ? {
            documentContext: "",
            lastReadIndex: -1,
            lastReadChapterId: "",
            fullDocumentIncluded: true,
            includedBlockIds: new Set<string>(),
          }
        : assembleContext({
            sourceId,
            source,
            title: summary.title,
            fiction: summary.fiction,
            selectionBlockId,
            ...(positionBlockId === undefined ? {} : { positionBlockId }),
            profile: conversationContextProfile(scope),
            contextWindow: model.contextWindow,
            maxOutputTokens: model.maxTokens,
            tokenBudget,
            flagged,
            ...(activeBlocks === undefined ? {} : { activeBlocks }),
            ...(anchor === undefined ? {} : { selectionQuote: anchor.quote }),
            ...(selectionRange === undefined ? {} : { selectionRange }),
          });
    const anchoredBlockType =
      anchor === undefined ? undefined : leaves.get(anchor.blockId)?.block.type;
    return {
      source,
      summary,
      model,
      tokenBudget,
      scope,
      anchorKey,
      visible,
      flagged,
      flaggedKey,
      ...(activeBlocks === undefined ? {} : { activeBlocks }),
      ...(anchor === undefined ? {} : { anchor }),
      ...(anchoredBlockType === undefined ? {} : { anchoredBlockType }),
      ...(positionBlockId === undefined ? {} : { positionBlockId }),
      ...(request.readerLanguage === undefined ? {} : { readerLanguage: request.readerLanguage }),
      memoryLocation: {
        profileIds: guideProfile(
          current.layer,
          leaves,
          chapterId,
          source,
          anchor?.blockId ?? positionBlockId,
        ),
        sourceId,
        versionId: source.id,
        leaves,
        ...(chapterId === undefined ? {} : { chapterId }),
        ...(anchor === undefined ? {} : { term: anchor.quote }),
        ...(summary.fiction ? { visible } : {}),
      },
      systemPrompt: conversationSystemPrompt(summary.title, context.documentContext, {
        scope,
        fiction: summary.fiction,
        ...(request.readerLanguage === undefined ? {} : { readerLanguage: request.readerLanguage }),
      }),
      lastReadIndex: context.lastReadIndex,
      lastReadChapterId: context.lastReadChapterId,
      fullDocumentIncluded: context.fullDocumentIncluded,
      includedBlockIds: context.includedBlockIds,
    };
  }

  #launch(
    sourceId: string,
    id: string,
    turn: Turn,
    prepared: Prepared,
    history: StoredConversation["history"],
    storedTainted: boolean,
  ): void {
    // The source may have been removed, or the phone revoked, while the turn was prepared.
    const removed = this.#options.library.isSourceRemoved(sourceId);
    if (removed || this.#revoked.has(turn.deviceId)) turn.controller.abort();
    const active: Active = { sourceId, id, turn, deleted: removed };
    this.#active.set(id, active);
    const work = this.#drive(active, prepared, history, storedTainted)
      .catch((error: unknown) =>
        this.#withSource(sourceId, () => {
          this.#options.log(
            `conversation processing failed: ${this.#options.credentials.redact(describeError(error))}`,
          );
          const outcome = { kind: "failed", reason: "internal" } as const;
          this.#ended(active, outcome);
          if (active.waiting !== undefined) this.#ended(active, outcome, active.waiting);
          if (this.#active.get(id) === active) {
            this.#active.delete(id);
            this.#dispose(id);
          }
        }),
      )
      .finally(() => {
        if (this.#active.get(id) === active) this.#active.delete(id);
        this.#settled.delete(work);
      });
    this.#settled.add(work);
  }

  async #drive(
    active: Active,
    prepared: Prepared,
    history: StoredConversation["history"],
    storedTainted: boolean,
  ): Promise<void> {
    const { sourceId, id } = active;
    const { library, documents, operations } = this.#options;
    let input:
      | {
          prepared: Prepared;
          history: StoredConversation["history"];
          storedTainted: boolean;
        }
      | undefined = {
      prepared,
      history,
      storedTainted,
    };
    while (input !== undefined) {
      const { prepared, history, storedTainted: inputTainted } = input;
      const turn = active.turn;
      await operations.holdingFetched(sourceId, async () => {
        const result = await this.#answer(active, prepared, history, inputTainted);
        await this.#withSource(sourceId, async () => {
          if (active.deleted || turn.controller.signal.aborted) {
            this.#ended(active, { kind: "cancelled" });
            this.#dispose(id);
          } else if ("record" in result) {
            turn.cancellable = false;
            const records = [result.record, ...result.compactions, ...result.provenance];
            if (!(await library.recordConversation(sourceId, id, records))) {
              if (!library.isConversationDeleted(sourceId, id)) {
                await library.conversation(sourceId, id);
                this.#forget(sourceId, id);
              }
              return;
            }
            if (library.isConversationDeleted(sourceId, id)) return;
            const saved = await library.conversation(sourceId, id);
            if (library.isConversationDeleted(sourceId, id) || saved === undefined) {
              this.#ended(active, { kind: "cancelled" });
              this.#dispose(id);
              return;
            }
            const message = saved.messages.find(
              (message) => message.role === "agent" && message.id === turn.id,
            );
            if (message?.role !== "agent") throw new Error("The saved agent message is missing.");
            this.#ended(active, { kind: "answered", message });
            this.#changed(sourceId, id);
          } else {
            this.#ended(active, result);
            this.#dispose(id);
          }
          turn.cancellable = false;
        });
      });
      input = await this.#withSource(sourceId, async () => {
        const waiting = active.waiting;
        if (waiting === undefined || active.deleted) {
          this.#active.delete(id);
          return;
        }
        delete active.waiting;
        active.turn = waiting;
        const current = await documents.current(sourceId);
        const stored = await library.conversation(sourceId, id);
        if (current === undefined || stored === undefined || waiting.controller.signal.aborted) {
          this.#ended(active, { kind: "cancelled" });
          this.#active.delete(id);
          return;
        }
        if (this.#stopping) waiting.controller.abort();
        const prepared =
          current.versionId === waiting.request.versionId
            ? await this.#prepare(
                sourceId,
                waiting.request,
                passagePatch(stored, current.layer.patches)?.anchor,
                current,
                waiting.deviceId,
              )
            : versionMismatch(current.versionId);
        if (library.isConversationDeleted(sourceId, id)) return;
        if ("status" in prepared) {
          const reason = prepared.body.error === "noCredential" ? "noCredential" : "internal";
          this.#ended(active, { kind: "failed", reason });
          this.#active.delete(id);
          this.#dispose(id);
          return;
        }
        return {
          prepared,
          history: stored.history.filter(
            (entry) => entry.role === "summary" || entry.id !== waiting.readerId,
          ),
          storedTainted: stored.tainted,
        };
      });
    }
    if (active.deleted || this.#stopping) this.#dispose(id);
    await operations.removeUnusedFetched(sourceId);
  }

  async #answer(
    active: Active,
    prepared: Prepared,
    history: StoredConversation["history"],
    storedTainted: boolean,
  ): Promise<
    | Extract<ConversationOutcome, { kind: "failed" | "cancelled" }>
    | { record: AgentRecord; compactions: CompactionRecord[]; provenance: ProvenanceRecord[] }
  > {
    const { sourceId, id, turn } = active;
    const signal = turn.controller.signal;
    const annotationLimit = new AbortController();
    const compactions: CompactionRecord[] = [];
    try {
      signal.throwIfAborted();
      const { library } = this.#options;
      const memory = await library.readerMemory.snapshot();
      const memoryPrompt = await readerMemoryPrompt(
        library,
        memory,
        prepared.memoryLocation,
        conversationMemoryPolicy(prepared.scope, prepared.summary.fiction),
        prepared.model.contextWindow,
        { tier: prepared.tokenBudget, maxOutputTokens: prepared.model.maxTokens },
      );
      const lostProfileOrigin = [...memoryPrompt.profileOriginSourceIds].some((dep) =>
        library.isSourceRemoved(dep),
      );
      const untrusted =
        prepared.summary.trust === "untrusted" || memoryPrompt.untrusted || lostProfileOrigin;
      const memoryPart = [memoryPrompt.profile, memoryPrompt.history]
        .filter((part) => part !== "")
        .join("\n\n");
      // Register cross-source memory dependencies before awaiting session startup so `#forgetSource`
      // aborts this turn if a referenced source is removed while the session is starting.
      turn.memorySourceIds = memoryPrompt.sourceIds;
      if ([...memoryPrompt.sourceIds].some((dep) => library.isSourceRemoved(dep))) {
        turn.controller.abort();
        signal.throwIfAborted();
      }
      // Session messages may be summarized and persisted. Memory belongs after the document slice
      // in the system prompt, which is kept out of the conversation records.
      const systemPrompt = [prepared.systemPrompt, memoryPart]
        .filter((part) => part !== "")
        .join("\n\n");
      signal.throwIfAborted();
      const { live, fresh, advancedFromIndex } = await this.#session(
        { active, prepared, memory, untrusted },
        {
          systemPrompt,
          memoryPrompt: memoryPart,
          sourceIds: memoryPrompt.sourceIds,
          profileOriginSourceIds: memoryPrompt.profileOriginSourceIds,
        },
        history,
        storedTainted,
      );
      if (
        [...turn.memorySourceIds].some((dep) => library.isSourceRemoved(dep)) ||
        [...live.bakedSourceIds].some((dep) => library.isSourceRemoved(dep))
      ) {
        turn.controller.abort();
        this.#dispose(id);
        signal.throwIfAborted();
      }
      await this.#recheckProfileOrigins(id, live, memoryPrompt.profileOriginSourceIds);
      signal.throwIfAborted();
      const visible = (blockId: string) => prepared.visible.has(blockId);
      const evidence = answerEvidence(
        prepared.memoryLocation.leaves,
        visible,
        prepared.readerLanguage,
        false,
      );
      const showProgress = (message: string, draft?: string, views?: PreviewView[]) => {
        showRepairProgress(turn, message, draft, views);
        this.#options.broadcast(
          {
            type: "conversationOutput",
            conversationId: id,
            messageId: turn.id,
            offset: 0,
            text: turn.text,
            ...(turn.views && { views: turn.views }),
          },
          sourceId,
        );
      };
      let annotationFailures = 0;
      let response = 0;
      let prefix = turn.id;
      let preview = createViewPreview(prefix, evidence);
      const unsubscribe = live.session.subscribe((event) => {
        if (signal.aborted) return;
        if (event.type === "assistantStart" && turn.text.length > 0) {
          // The session saves only the last assistant message. A new one after a tool or retry
          // replaces the text at offset zero and must not inherit the earlier example's controls.
          turn.text = "";
          delete turn.views;
          prefix = `${turn.id}.response-${String(++response)}`;
          preview = createViewPreview(prefix, evidence);
        } else if (event.type === "text") {
          const offset = turn.text.length;
          turn.text += event.text;
          const views = preview(turn.text, event.text);
          if (views) turn.views = [...(turn.views ?? []), ...views];
          this.#options.broadcast(
            {
              type: "conversationOutput",
              conversationId: id,
              messageId: turn.id,
              offset,
              text: event.text,
              ...(views && { views }),
            },
            sourceId,
          );
        } else if (event.type === "toolCall") {
          turn.spoken?.onTool(event.name);
        } else if (
          event.type === "toolResult" &&
          ["insert_after_block", "add_margin_note", "show_popover"].includes(event.name)
        ) {
          // These calls are retried by the agent's own tool loop. Stop a run of rejected
          // annotations without charging for another prompt or treating it as reader cancellation.
          if (!event.result.isError) annotationFailures = 0;
          else if (++annotationFailures > MAX_REPAIR_ATTEMPTS) annotationLimit.abort();
          else {
            showProgress(
              readerText(prepared.readerLanguage, "checkingAnnotation", {
                attempt: annotationFailures,
                limit: MAX_REPAIR_ATTEMPTS,
              }),
            );
          }
        } else if (event.type === "compacted") {
          compactions.push({ kind: "compacted", summary: event.summary, keptFrom: event.keptFrom });
        }
      });
      try {
        const newlyReadFrom =
          !fresh && prepared.summary.fiction && prepared.lastReadIndex > live.lastReadIndex
            ? live.lastReadIndex
            : fresh &&
                prepared.summary.fiction &&
                prepared.scope === "passage" &&
                advancedFromIndex !== undefined &&
                prepared.lastReadIndex > advancedFromIndex
              ? advancedFromIndex
              : undefined;
        const turnCtx: ConversationTurnContext = {
          ...(fresh && prepared.anchor !== undefined
            ? {
                anchoredSelection: {
                  blockId: prepared.anchor.blockId,
                  quote: prepared.anchor.quote,
                  ...(prepared.anchor.transformId === undefined
                    ? {}
                    : { transformId: prepared.anchor.transformId }),
                },
              }
            : {}),
          ...(newlyReadFrom !== undefined
            ? {
                newlyRead: renderNewlyRead(
                  prepared.source,
                  newlyReadFrom,
                  prepared.lastReadIndex,
                  newlyReadBudget(
                    prepared.model.contextWindow,
                    prepared.tokenBudget,
                    prepared.model.maxTokens,
                  ),
                  prepared.flagged,
                  prepared.activeBlocks,
                ),
              }
            : {}),
          ...(!fresh &&
          !prepared.summary.fiction &&
          prepared.scope === "global" &&
          !live.bakedFullDocument &&
          prepared.positionBlockId !== undefined &&
          prepared.positionBlockId !== live.lastViewBlockId &&
          !live.bakedIncludedBlockIds.has(prepared.positionBlockId)
            ? {
                currentView: renderViewSlice(
                  prepared.source,
                  prepared.positionBlockId,
                  viewSliceBudget(
                    prepared.model.contextWindow,
                    prepared.tokenBudget,
                    prepared.model.maxTokens,
                  ),
                  prepared.flagged,
                  prepared.activeBlocks,
                ),
              }
            : {}),
        };
        await live.session.prompt(
          conversationPrompt(turn.request.message, {
            ...turnCtx,
            spoken: turn.spoken !== undefined,
          }),
          {
            readerId: turn.readerId,
            agentId: turn.id,
            signal: AbortSignal.any([signal, annotationLimit.signal]),
            thinkingLevel: conversationTurnReasoning(
              prepared.scope,
              turn.request.message,
              prepared.anchoredBlockType,
            ),
          },
        );
        if (prepared.lastReadIndex > live.lastReadIndex) {
          live.lastReadIndex = prepared.lastReadIndex;
          live.lastReadChapterId = prepared.lastReadChapterId;
        }
        if (prepared.positionBlockId !== undefined) {
          live.lastViewBlockId = prepared.positionBlockId;
        }
      } finally {
        unsubscribe();
      }
      signal.throwIfAborted();
      await this.#recheckProfileOrigins(id, live, memoryPrompt.profileOriginSourceIds);
      const draft = live.session.lastAnswer();
      const draftViews = turn.views;
      if (draft.trim() === "") throw new ProviderError("The model returned no text.");
      const text = await repairReadingAnswer(draft, {
        evidence,
        model: prepared.model,
        signal,
        anchorId: prepared.anchor?.blockId,
        complete: (request) => live.session.complete(request),
        recordUsage: (usage) => {
          turn.spoken?.onUsage(usage.cost);
          this.#recordUsage(sourceId, "conversation", usage);
        },
        log: this.#options.log,
        progress: (message) => {
          showProgress(message, draft, draftViews);
        },
      });
      signal.throwIfAborted();
      const wasTainted = live.tainted || live.state.untrusted;
      const answer = answerBlocks(text, prefix, visible, {
        ...evidence,
        requireQuote: !turn.acted && turn.remembered.length === 0,
      });
      let body = await this.#options.gate.apply(answer, this.#gateRun(live.state, live.session));
      if (!wasTainted) {
        await this.#recheckProfileOrigins(id, live, memoryPrompt.profileOriginSourceIds);
        if (live.tainted || live.state.untrusted) {
          body = await this.#options.gate.apply(answer, this.#gateRun(live.state, live.session));
        }
      }
      signal.throwIfAborted();
      const consumed: HistoryEntry[] = [
        ...history,
        { id: turn.readerId, role: "reader", text: turn.request.message },
        { id: turn.id, role: "agent", text },
      ];
      const turnTainted = live.tainted || live.state.untrusted;
      const storedCompactions = applyCompactions(consumed, compactions);
      const provenance: ProvenanceRecord[] = [
        { kind: "provenance", target: "message", targetId: turn.id, untrusted: turnTainted },
        ...storedCompactions.map((entry) => ({
          kind: "provenance" as const,
          target: "compacted" as const,
          targetId: entry.keptFrom,
          untrusted: turnTainted,
        })),
      ];
      // An isolated correction is absent from pi's in-memory transcript. Reopen from the
      // corrected, committed history on the next turn instead of reusing a rejected draft.
      if (text !== draft) this.#dispose(id);
      else live.historyKey = historyKey(consumed);
      return {
        record: { kind: "message", id: turn.id, role: "agent", text, body },
        compactions: storedCompactions,
        provenance,
      };
    } catch (error) {
      if (signal.aborted) return { kind: "cancelled" };
      if (annotationLimit.signal.aborted) {
        this.#options.log("Stopped repeated invalid annotation requests.");
        return { kind: "failed", reason: "annotationRejected" };
      }
      if (error instanceof MissingCredentialError)
        return { kind: "failed", reason: "noCredential" };
      if (error instanceof ProviderError) {
        const message = this.#options.credentials.redact(error.message);
        this.#options.log(`conversation answer failed at the model provider: ${message}`);
        return { kind: "failed", reason: "provider", message };
      }
      this.#options.log(
        `conversation answer failed: ${this.#options.credentials.redact(describeError(error))}`,
      );
      return { kind: "failed", reason: "internal" };
    }
  }

  /**
   * Re-checks retained inferred profile origins before prompting or gating so a source removed or
   * marked untrusted during session startup escalates Gate taint without aborting the turn.
   */
  async #recheckProfileOrigins(
    id: string,
    live: LiveSession,
    turnOrigins: ReadonlySet<string>,
  ): Promise<void> {
    if (live.tainted) return;
    const origins = new Set([...turnOrigins, ...live.bakedProfileOriginSourceIds]);
    if (origins.size === 0) return;
    const { library } = this.#options;
    const trusts = await Promise.all(
      [...origins].map(async (dep) =>
        library.isSourceRemoved(dep) ? undefined : (await library.summary(dep))?.trust,
      ),
    );
    if (
      trusts.some((trust) => trust !== "ownWriting") ||
      [...origins].some((dep) => library.isSourceRemoved(dep))
    ) {
      live.tainted = true;
      live.state.untrusted = true;
      this.#tainted.add(id);
    }
  }

  async #session(
    turnContext: SessionTurn,
    promptContext: SessionPromptContext,
    history: StoredConversation["history"],
    storedTainted: boolean,
  ): Promise<{ live: LiveSession; fresh: boolean; advancedFromIndex?: number }> {
    const { active, prepared, memory } = turnContext;
    const { id, sourceId } = active;
    const { source, model } = prepared;
    const key = historyKey(history);
    const current = this.#sessions.get(id);
    if (
      current?.versionId === source.id &&
      current.memoryPrompt === promptContext.memoryPrompt &&
      current.state.memory.profile === memory.profile &&
      current.historyKey === key &&
      current.model.provider === model.provider &&
      current.model.id === model.id &&
      current.tokenBudget === prepared.tokenBudget &&
      current.readerLanguage === prepared.readerLanguage &&
      current.anchorKey === prepared.anchorKey &&
      current.flaggedKey === prepared.flaggedKey &&
      current.state.prepared.summary.fiction === prepared.summary.fiction &&
      current.state.prepared.summary.trust === prepared.summary.trust &&
      current.state.prepared.summary.title === prepared.summary.title &&
      current.state.prepared.visible.size <= prepared.visible.size &&
      (!prepared.summary.fiction || current.lastReadChapterId === prepared.lastReadChapterId)
    ) {
      current.state.prepared = prepared;
      current.state.active = active;
      current.state.memory = memory;
      for (const dep of promptContext.profileOriginSourceIds) {
        current.bakedProfileOriginSourceIds.add(dep);
      }
      // Latch untrusted taint across every turn of a reused session so it can never downgrade.
      current.tainted =
        current.tainted || turnContext.untrusted || (storedTainted && history.length > 0);
      if (current.tainted) this.#tainted.add(id);
      current.state.untrusted = current.tainted;
      return { live: current, fresh: false };
    }
    const inheritedTaint =
      (current?.tainted === true || this.#tainted.has(id) || storedTainted) && history.length > 0;
    const advancedFromIndex =
      current?.versionId === source.id &&
      current.historyKey === key &&
      current.state.prepared.summary.fiction &&
      prepared.summary.fiction &&
      prepared.lastReadIndex > current.lastReadIndex
        ? current.lastReadIndex
        : undefined;
    this.#dispose(id);
    const { operations, documents, runtime, gate, library } = this.#options;
    const state: SessionTurn = {
      ...turnContext,
      untrusted: turnContext.untrusted || inheritedTaint,
    };
    if (state.untrusted) this.#tainted.add(id);
    const tools = createReadingTools({
      source,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxTokens,
      tokenBudget: prepared.tokenBudget,
      visible: (blockId) => state.prepared.visible.has(blockId),
      readerLanguage: prepared.readerLanguage,
      view: () => {
        const { anchor, positionBlockId } = state.prepared;
        const first = positionBlockId ?? anchor?.blockId;
        return {
          ...(first === undefined ? {} : { firstBlockId: first }),
          ...(anchor === undefined ? {} : { selection: anchor }),
        };
      },
      layer: async () => {
        const current = await documents.current(sourceId);
        if (current?.versionId !== source.id)
          throw new Error("The source version changed. Reopen the conversation to continue.");
        return current.layer;
      },
      commit: async (transaction) => {
        const result = await documents.commit(
          sourceId,
          {
            versionId: source.id,
            transactionId: randomUUID(),
            transaction,
          },
          {
            signal: state.active.turn.controller.signal,
            startPersistence: () => undefined,
          },
        );
        if (result.status === 200) state.active.turn.acted = true;
        return result.status === 200
          ? { ok: true }
          : { ok: false, reason: "The source or the passage changed." };
      },
      gate: (content) => gate.apply(content, this.#gateRun(state, session)),
      showPopover: (anchor, body, text) => {
        const { turn } = state.active;
        turn.controller.signal.throwIfAborted();
        const { clientId } = turn;
        const shown =
          clientId !== undefined &&
          operations.showConversationPopover(
            { sourceId, versionId: source.id, anchor, body, text },
            (event) => this.#options.sendToWindow(clientId, event, turn.deviceId),
          );
        if (shown) turn.acted = true;
        return shown;
      },
      navigate: (kind, blockId) => {
        const { turn } = state.active;
        turn.controller.signal.throwIfAborted();
        const delivered =
          turn.clientId !== undefined &&
          this.#options.sendToWindow(
            turn.clientId,
            {
              type: "navigate",
              sourceId,
              conversationId: id,
              messageId: turn.id,
              kind,
              target: { blockId },
            },
            turn.deviceId,
          );
        if (delivered) turn.acted = true;
        return delivered;
      },
      remember: async (request) => {
        const { turn } = state.active;
        turn.controller.signal.throwIfAborted();
        const result = await library.readerMemory.addEntry(
          request,
          { sourceId, conversationId: id },
          state.untrusted,
        );
        if (result.kind === "profileFull") {
          return {
            isError: true,
            text: `profileFull: The reader profile holds ${String(PROFILE_LIMIT)} entries.`,
          };
        }
        turn.remembered.push(result.entry);
        return { text: result.entry.id };
      },
      ...(hasCodeBlocks(source)
        ? {
            // The output of code the agent checks or runs is content of the conversation's source
            // for the gate, so a conversation about an untrusted source keeps untrusted handling.
            verify: (request) =>
              this.#options.listings.verify(sourceId, {
                ...request,
                signal: state.active.turn.controller.signal,
              }),
          }
        : {}),
      now: Date.now,
    });
    const session = await runtime.startSession({
      model,
      systemPrompt: promptContext.systemPrompt,
      history,
      tools,
      thinkingLevel: conversationBaseReasoning(prepared.scope, prepared.anchoredBlockType),
      onUsage: (usage, operation) => {
        state.active.turn.spoken?.onUsage(usage.cost);
        this.#recordUsage(sourceId, operation, usage);
      },
    });
    const staleSource = [...promptContext.sourceIds].some((dep) => library.isSourceRemoved(dep));
    if (active.turn.controller.signal.aborted || staleSource) {
      if (!active.turn.controller.signal.aborted) active.turn.controller.abort();
      session.dispose();
      active.turn.controller.signal.throwIfAborted();
    }
    const live: LiveSession = {
      session,
      versionId: source.id,
      model,
      tokenBudget: prepared.tokenBudget,
      memoryPrompt: promptContext.memoryPrompt,
      ...(prepared.readerLanguage === undefined ? {} : { readerLanguage: prepared.readerLanguage }),
      anchorKey: prepared.anchorKey,
      flaggedKey: prepared.flaggedKey,
      tainted: state.untrusted,
      bakedSourceIds: promptContext.sourceIds,
      bakedProfileOriginSourceIds: new Set(promptContext.profileOriginSourceIds),
      bakedMemory: memory,
      bakedIncludedBlockIds: prepared.includedBlockIds,
      bakedFullDocument: prepared.fullDocumentIncluded,
      state,
      historyKey: key,
      lastReadIndex: prepared.lastReadIndex,
      lastReadChapterId: prepared.lastReadChapterId,
      ...(prepared.positionBlockId === undefined
        ? {}
        : { lastViewBlockId: prepared.positionBlockId }),
    };
    this.#sessions.set(id, live);
    return {
      live,
      fresh: true,
      ...(advancedFromIndex === undefined ? {} : { advancedFromIndex }),
    };
  }

  #dispose(id: string): void {
    this.#sessions.get(id)?.session.dispose();
    this.#sessions.delete(id);
  }

  #ended(active: Active, outcome: ConversationOutcome, turn = active.turn): void {
    if (turn.finished) return;
    turn.finished = true;
    turn.cancellable = false;
    turn.remembered.length = 0;
    turn.memorySourceIds = new Set();
    const finalOutcome: ConversationOutcome = turn.controller.signal.aborted
      ? { kind: "cancelled" }
      : outcome;
    this.#options.broadcast(
      {
        type: "conversationEnded",
        conversationId: active.id,
        messageId: turn.id,
        outcome: finalOutcome,
      },
      active.sourceId,
    );
    turn.spoken?.finish(active.id, finalOutcome);
  }

  #gateRun({ active, prepared, memory, untrusted }: SessionTurn, session: ReadingSession): GateRun {
    const { request, controller, remembered } = active.turn;
    return {
      sourceId: active.sourceId,
      inContext: new Set([active.sourceId]),
      memory:
        remembered.length === 0
          ? memory
          : { ...memory, profile: [...memory.profile, ...remembered] },
      untrusted,
      request: {
        request: request.message,
        ...(prepared.anchor === undefined ? {} : { subject: prepared.anchor.quote }),
      },
      signal: controller.signal,
      model: prepared.model,
      complete: (request) => session.complete(request),
      onUsage: (usage) => {
        active.turn.spoken?.onUsage(usage.cost);
        this.#recordUsage(active.sourceId, "review", usage);
      },
    };
  }

  #recordUsage(sourceId: string, operation: string, usage: CallUsage): void {
    const write = this.#options.library
      .recordUsage(usage, operation, sourceId)
      .catch((error: unknown) => {
        this.#options.log(
          `conversation usage was not recorded: ${this.#options.credentials.redact(describeError(error))}`,
        );
      })
      .finally(() => {
        this.#usage.delete(write);
      });
    this.#usage.add(write);
  }
}

function versionMismatch(versionId: string) {
  return { status: 409, body: { error: "versionMismatch", versionId } } as const;
}

function newTurn(
  request: SendConversationMessageRequest,
  clientId: string | undefined,
  deviceId: string,
  spoken: SpokenTurn | undefined,
): Turn {
  return {
    spoken,
    id: randomUUID(),
    readerId: randomUUID(),
    request,
    clientId,
    deviceId,
    controller: spoken?.controller ?? new AbortController(),
    remembered: [],
    memorySourceIds: new Set(),
    text: "",
    acted: false,
    cancellable: true,
    finished: false,
  };
}

function readerRecord(turn: Turn): ConversationRecord {
  return {
    kind: "message",
    id: turn.readerId,
    role: "reader",
    text: turn.request.message,
    answerId: turn.id,
  };
}

function passagePatch(
  stored: StoredConversation,
  patches: readonly Patch[] | undefined,
): ConversationPatch | undefined {
  if (stored.summary.passageUnavailable) return;
  return patches?.find(
    (patch): patch is ConversationPatch =>
      patch.operation === "conversation" &&
      patch.id === stored.summary.patchId &&
      patch.conversationId === stored.summary.id,
  );
}

function passageStatus(stored: StoredConversation, patches: readonly Patch[] | undefined) {
  return stored.summary.scope === "passage" && passagePatch(stored, patches) === undefined
    ? { passageUnavailable: true as const }
    : {};
}

function applyCompactions(history: HistoryEntry[], records: readonly CompactionRecord[]) {
  const applied: CompactionRecord[] = [];
  for (const record of records) {
    const index = history.findIndex(
      (entry) => entry.role !== "summary" && entry.id === record.keptFrom,
    );
    if (index === -1) continue;
    const summarizedIds = history.slice(0, index).flatMap((entry) => {
      if (entry.role === "summary") return entry.summarizedIds ?? [];
      return entry.id === undefined ? [] : [entry.id];
    });
    const { summary, keptFrom } = record;
    history.splice(0, index, { role: "summary", text: summary, keptFrom, summarizedIds });
    applied.push({ ...record, summarizedIds });
  }
  return applied;
}

function historyKey(history: StoredConversation["history"]): string {
  return JSON.stringify(history.map((entry) => (entry.role === "summary" ? entry : entry.id)));
}
