import {
  blockText,
  childBlocks,
  isLeafBlock,
  type InsertBlocksPatch,
  type RewritePatch,
  applyClientTransaction,
  applyTransaction,
  createLayer,
  type Block,
  type Chapter,
  type Inline,
  type InsertedBlock,
  type Patch,
  type PatchLayer,
  type Transaction,
} from "@margent/document";
import type { BrowserContext, Page, Route, WebSocketRoute } from "@playwright/test";
import { outlineOf, termKey } from "@margent/protocol";
import type {
  UpdateSourceResponse,
  ReadingLens,
  LensInput,
  AgentStatus,
  VoiceClientMessage,
  VoiceEvent,
  CreateRuleRequest,
  GlossReport,
  MeasurementEvent,
  MeasurementExport,
  MeasurementReport,
  MeasurementsRequest,
  SourcePosition,
  Period,
  ReadingRequest,
  ReadingResult,
  ReadingWindow,
  Rule,
  RuleMessage,
  RuleRejection,
  UpdateRuleRequest,
  AllowPatchItemRequest,
  AllowPopoverItemRequest,
  AllowRejection,
  BudgetSettings,
  ClientMessage,
  ConversationOutcome,
  ConversationResponse,
  ConversationSummary,
  StartConversationRequest,
  SendConversationMessageRequest,
  FlaggedPassage,
  GateSettings,
  ExplainedSummary,
  HistoryResponse,
  InputKind,
  PauseRequest,
  ProfileEntry,
  ProfileEntryRequest,
  NumberedTransaction,
  OperationMessage,
  OperationOutcome,
  OperationRequest,
  PreviewView,
  OwnWritingRequest,
  ScanRejection,
  ScanStatus,
  ServerMessage,
  Settings,
  SourceSummary,
  SubmitTransactionRequest,
  UsageSummary,
} from "@margent/protocol";

const noShare = { count: 0, of: 0, threshold: 0.5, bound: "atLeast" } as const;
/** A measurement report without data. */
export const emptyReport: MeasurementReport = {
  period: { from: null, to: null },
  sessions: { count: 0, long: 0, medianLength: null },
  started: { operations: 0, conversations: 0, rules: 0 },
  willingness: { sessionsWithStart: noShare, patchesKept: noShare },
  reuse: { displayedAgain: noShare, opened: noShare },
  accuracy: {
    inspected: { ...noShare, bound: "atMost" },
    listings: { pending: 0, verified: 0, failed: 0, unverified: 0 },
  },
  pace: { ready: noShare },
};
const zeroUsage = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
const emptyUsage: UsageSummary = {
  period: { from: null, to: null },
  total: zeroUsage,
  byOperation: [],
  bySource: [],
};

/** Reveal the floating toolbar through its keyboard-accessible control before using it. */
export async function showReaderTools(page: Page) {
  const toggle = page.locator(".reader-tools-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.press("Enter");
}

export const sourceId = "source0001";
export const versionId = "version001";
export const fetchedAsset = "writer1/0123456789abcdef0123456789abcdef.svg";
export const flaggedPassage: FlaggedPassage = {
  blockId: "p8",
  quote: "Each observation stays beside the words it describes.",
};
export const passage =
  "The reader follows a passage through a changing document. Each observation stays beside the words it describes. ";
export const chapter: Chapter = {
  id: "chapter",
  title: "A fixed chapter",
  blocks: [
    ...Array.from({ length: 48 }, (_, index) => ({
      type: "paragraph" as const,
      id: `p${String(index)}`,
      content: [{ type: "text" as const, text: `${String(index)}. ${passage.repeat(3)}` }],
    })),
    {
      type: "table",
      id: "table",
      headerRows: 0,
      rows: [
        [
          { content: [{ type: "text", text: "Apple" }] },
          { content: [{ type: "text", text: "Banana" }] },
        ],
        [
          { content: [{ type: "text", text: "Cherry" }] },
          { content: [{ type: "text", text: "Date" }] },
        ],
      ],
    },
    {
      type: "paragraph",
      id: "source-links",
      content: [
        {
          type: "link",
          target: { kind: "location", blockId: "p40" },
          children: [{ type: "text", text: "Later passage" }],
        },
        { type: "text", text: " and " },
        {
          type: "link",
          target: { kind: "external", href: "https://example.com/reference" },
          children: [{ type: "text", text: "External reference" }],
        },
      ],
    },
  ],
};
export function header(id: string, block = "p2", author: "agent" | "reader" = "agent") {
  return {
    id,
    anchor: {
      blockId: block,
      quote: "The reader follows a passage",
      prefix: `${block.slice(1)}. `,
    },
    author,
    trigger: { kind: "readerAction" as const },
    enabled: true,
    pinned: false,
    createdAt: 1,
  };
}
export function inserted(id: string, block = "p2", text = passage.repeat(7)): InsertBlocksPatch {
  return {
    ...header(id, block),
    kind: "annotation",
    operation: "insertBlocks",
    blocks: [
      {
        type: "callout",
        id: `${id}-callout`,
        blocks: [
          {
            type: "paragraph",
            id: `${id}-text`,
            content: [{ type: "text", text }],
          },
        ],
      },
    ],
  };
}
export function rewritten(id: string, block = "p2"): RewritePatch {
  return {
    ...header(id, block),
    kind: "transform",
    operation: "rewrite",
    replacement: [{ type: "text", text: passage.repeat(6) }],
  };
}
export function blockedPatch(id = "blocked-patch", block = "p6"): Patch {
  return {
    ...header(id, block),
    kind: "annotation",
    operation: "insertBlocks",
    blocks: [
      {
        type: "callout",
        id: `${id}-callout`,
        blocks: [
          {
            type: "paragraph",
            id: `${id}-paragraph`,
            content: [
              { type: "text", text: "See " },
              {
                type: "link",
                target: {
                  kind: "external",
                  href: "https://evil.example/collect?note=secret",
                  blocked: {
                    id: "item-link",
                    reason: { by: "policy", material: "notes", encoding: "percent" },
                  },
                },
                children: [{ type: "text", text: "Leaked note link" }],
              },
              { type: "text", text: " for details." },
            ],
          },
          {
            type: "figure",
            id: `${id}-figure`,
            asset: "",
            alt: "Diagram from an outside server",
            caption: [{ type: "text", text: "Figure caption" }],
            fetchedFrom: "https://cdn.example/diagram.svg",
            blocked: {
              id: "item-image",
              reason: {
                by: "reviewer",
                explanation: "The passage did not ask for an outside diagram.",
              },
            },
          },
        ],
      },
    ],
  };
}
export function forms(): Patch[] {
  return (["agent", "reader"] as const).flatMap((author, index): Patch[] => {
    const block = `p${String(index * 4 + 1)}`;
    const body = [
      {
        type: "paragraph" as const,
        id: `${author}-body`,
        content: [{ type: "text" as const, text: `${author} annotation content` }],
      },
    ];
    return [
      {
        ...header(`${author}-highlight`, block, author),
        kind: "annotation",
        operation: "highlight",
      },
      {
        ...header(`${author}-note`, block, author),
        kind: "annotation",
        operation: "marginNote",
        note: body,
      },
      {
        ...header(`${author}-popover`, block, author),
        kind: "annotation",
        operation: "popover",
        body,
      },
      { ...inserted(`${author}-insert`, block), author },
      { ...rewritten(`${author}-rewrite`, `p${String(index * 4 + 2)}`), author },
    ];
  });
}

function unblockInlines(nodes: readonly Inline[], itemId: string): readonly Inline[] {
  return nodes.map((node): Inline => {
    switch (node.type) {
      case "link": {
        const children = unblockInlines(node.children, itemId);
        if (node.target.kind === "external" && node.target.blocked?.id === itemId) {
          return { ...node, target: { kind: "external", href: node.target.href }, children };
        }
        return { ...node, children };
      }
      case "emphasis":
      case "strong":
        return { ...node, children: unblockInlines(node.children, itemId) };
      default:
        return node;
    }
  });
}

function unblockBlock<T extends Block | InsertedBlock>(block: T, itemId: string): T {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return { ...block, content: unblockInlines(block.content, itemId) };
    case "figure": {
      const caption = unblockInlines(block.caption, itemId);
      if (block.blocked?.id === itemId) {
        return {
          type: "figure",
          id: block.id,
          asset: block.asset || fetchedAsset,
          alt: block.alt,
          caption,
          ...(block.fetchedFrom === undefined ? {} : { fetchedFrom: block.fetchedFrom }),
        } as T;
      }
      return { ...block, caption };
    }
    case "table":
      return {
        ...block,
        rows: block.rows.map((row) =>
          row.map((cell) => ({ ...cell, content: unblockInlines(cell.content, itemId) })),
        ),
      };
    case "list":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          blocks: item.blocks.map((child) => unblockBlock(child, itemId)),
        })),
      };
    case "blockQuote":
    case "callout":
    case "footnote":
      return {
        ...block,
        blocks: block.blocks.map((child) => unblockBlock(child, itemId)),
      };
    default:
      return block;
  }
}

function unblockPatch(patch: Patch, itemId: string): Patch {
  switch (patch.operation) {
    case "rewrite":
      return { ...patch, replacement: unblockInlines(patch.replacement, itemId) };
    case "insertBlocks":
      return { ...patch, blocks: patch.blocks.map((block) => unblockBlock(block, itemId)) };
    case "marginNote":
      return { ...patch, note: patch.note.map((block) => unblockBlock(block, itemId)) };
    case "popover":
    case "gloss":
      return { ...patch, body: patch.body.map((block) => unblockBlock(block, itemId)) };
    case "highlight":
    case "conversation":
    case "exercise":
    case "trace":
    case "overview":
    case "argument":
    case "guide":
    case "detail":
    case "layout":
    case "reorder":
      return patch;
  }
}

/** An in-memory protocol peer used only by browser tests. */
export async function library(
  context: BrowserContext,
  patches: readonly Patch[] = [],
  options: {
    readonly kind?: InputKind;
    readonly cover?: string;
    readonly coverStatus?: number;
    readonly chapter?: Chapter;
    readonly otherChapters?: readonly Chapter[];
    readonly position?: SourcePosition;
    readonly flagged?: readonly FlaggedPassage[];
    readonly scan?: ScanStatus;
    readonly profile?: readonly ProfileEntry[];
    readonly history?: HistoryResponse;
    readonly dropFirstPauseResponse?: boolean;
    readonly dropFirstGlossResponse?: boolean;
    readonly rules?: readonly Rule[];
    readonly agent?: AgentStatus;
    readonly onVoice?: (message: VoiceClientMessage, reply: (event: VoiceEvent) => void) => void;
    /** A library without sources. */
    readonly emptyLibrary?: boolean;
    /** Documents whose files the library cannot read. */
    readonly unreadable?: readonly { readonly id: string; readonly title?: string }[];
    readonly measurementReport?: MeasurementReport;
    readonly usage?: UsageSummary;
    readonly conversations?: readonly (ConversationResponse & {
      readonly title: string;
      readonly createdAt: number;
      readonly updatedAt: number;
    })[];
  } = {},
) {
  const measurementEvents: MeasurementEvent[] = [];
  const measurementPeriods: Period[] = [];
  let rules: Rule[] = [...(options.rules ?? [])];
  let lenses: ReadingLens[] = [];
  const ruleRequests = {
    created: [] as CreateRuleRequest[],
    updated: [] as { readonly ruleId: string; readonly body: UpdateRuleRequest }[],
    deleted: [] as string[],
    retried: [] as string[],
  };
  let ruleRejection: { readonly status: number; readonly body: RuleRejection } | undefined;
  const readingWindows: ReadingWindow[] = [];
  const glossReports: GlossReport[] = [];
  let dropGlossResponse = options.dropFirstGlossResponse;
  const fixtureChapter = options.chapter ?? chapter;
  let chapters = [fixtureChapter, ...(options.otherChapters ?? [])];
  /** The version the source's layer belongs to; earlier versions keep their chapters and layer. */
  let current = versionId;
  const earlier: {
    readonly id: string;
    readonly importedAt: number;
    readonly chapters: readonly Chapter[];
    readonly layer: PatchLayer;
  }[] = [];
  let updateAnswer: UpdateSourceResponse = { outcome: "unchanged" };
  const profile = new Map(options.profile?.map((entry) => [entry.id, entry]));
  let explained = [...(options.history?.explained ?? [])];
  let passages = options.history?.passages ?? 0;
  const pauses: PauseRequest[] = [];
  let dropPauseResponse = options.dropFirstPauseResponse;
  const created = createLayer(patches);
  if (!created.ok) throw new Error("Invalid fixture layer");
  let layer: PatchLayer = created.value;
  let sequence = 0;
  let flagged: readonly FlaggedPassage[] = options.flagged ?? [flaggedPassage];
  let sourceSummary: SourceSummary = {
    id: sourceId,
    versionId,
    kind: options.kind ?? "plainText",
    title: "A fixed chapter",
    authors: ["Source author"],
    origin: { kind: "path", path: "/fixture.txt" },
    importedAt: 1,
    versionCount: 1,
    observed: true,
    trust: "untrusted",
    trustBasis: "default",
    fiction: false,
    fictionBasis: "importer",
    scan: options.scan ?? { state: "complete", flagged: flagged.length },
    ...(options.cover === undefined ? {} : { cover: options.cover }),
  };
  let settings: Settings = {
    library: "/library",
    ownWriting: [],
    budget: {
      mode: "high",
      lowBudget: { importScan: false, rulesAhead: false },
      tokenBudget: "medium",
    },
    gate: { link: true, image: true },
  };
  let allowRejection: AllowRejection | undefined;
  let scanRejection: ScanRejection | undefined;
  const eventSockets = new Set<WebSocketRoute>();
  const sockets = new Set<WebSocketRoute>();
  const log: NumberedTransaction[] = [];
  const submissions: SubmitTransactionRequest[] = [];
  const conversations = new Map<string, ConversationResponse>();
  const summaries = new Map<string, ConversationSummary>();
  for (const chat of options.conversations ?? []) {
    const { title, createdAt, updatedAt, ...detail } = chat;
    conversations.set(chat.id, { ...detail, messages: [...chat.messages] });
    summaries.set(chat.id, {
      id: chat.id,
      scope: chat.scope,
      ...(chat.patchId === undefined ? {} : { patchId: chat.patchId }),
      title,
      createdAt,
      updatedAt,
      messageCount: chat.messages.length,
    });
  }
  const senders = new Map<string, string>();
  const waiting = new Map<string, string>();
  const advance = (chat: ConversationResponse) => {
    const next = waiting.get(chat.id);
    if (next) {
      chat.running = { messageId: next, text: "" };
      waiting.delete(chat.id);
    } else delete chat.running;
  };
  const chatRequests: StartConversationRequest[] = [];
  const operationRequests: OperationRequest[] = [];
  const allowPatchRequests: (AllowPatchItemRequest & { readonly patchId: string })[] = [];
  const allowPopoverRequests: (AllowPopoverItemRequest & { readonly operationId: string })[] = [];
  const budgetRequests: BudgetSettings[] = [];
  const gateRequests: GateSettings[] = [];
  const scanRequests: string[] = [];
  const removeRequests: string[] = [];
  let unreadable = options.unreadable ?? [];
  let removed = false;
  /** Whether the next read of the source answers that it is not available. */
  let missingOnce = false;
  /** Whether the next chapter read finds the source removed, without the windows being told. */
  let removeAtChapterRead = false;
  /** Whether chapter reads fail as with an error of the service. */
  let chaptersFail = false;
  /** Answers of single chapter reads with an error, after a delay. */
  const chapterErrors = new Map<
    string,
    { readonly error: "internal" | "sourceRemoved"; readonly delayMs: number }
  >();
  /** Chapters whose reads are never answered, as when a response stalls. */
  const stalledChapters = new Set<string>();
  /** Chapters whose reads wait until the test answers them, with the reads waiting. */
  const heldChapters = new Map<
    string,
    { readonly routes: Route[]; readonly entered: () => void }
  >();
  /** Reads of the source that wait, while held, until they fail as the network fails them. */
  let documentHold: { readonly routes: Route[]; readonly entered: () => void } | undefined;
  const popovers = new Map<string, readonly Block[]>();
  /** Running operations, which a window that subscribes receives from their beginning. */
  const running = new Map<
    string,
    { started: OperationMessage; text: string; views?: PreviewView[] }
  >();
  /** The outcomes of ended operations other than popovers, which a replay repeats. */
  const ended: Extract<ServerMessage, { type: "operationsReplayed" }>["ended"][number][] = [];
  /** Running reading tasks and the results of ended ones, which a replay repeats. */
  const readingTasks = new Set<string>();
  const readingEnded: { transactionId: string; result: ReadingResult }[] = [];
  const cancelledReading: string[] = [];
  const broadcast = (message: ServerMessage) => {
    for (const socket of eventSockets) socket.send(JSON.stringify(message));
  };
  const endReading = (transactionId: string, result: ReadingResult) => {
    readingTasks.delete(transactionId);
    readingEnded.push({ transactionId, result });
    broadcast({ type: "readingEnded", sourceId, transactionId, result });
  };
  /** Accepts the request of a reading task, which runs until `endReading`. */
  const acceptReading = async (route: Route) => {
    const { transactionId } = route.request().postDataJSON() as ReadingRequest;
    readingTasks.add(transactionId);
    await route.fulfill({ status: 202 });
    return transactionId;
  };
  /** Removes the source and tells every window, as the service does. */
  const removeSource = () => {
    removed = true;
    broadcast({ type: "sourceRemoved", sourceId });
    broadcast({ type: "libraryChanged" });
  };
  const changeChat = (conversationId: string) => {
    broadcast({ type: "conversationChanged", sourceId, conversationId });
  };
  const apply = (
    transaction: Transaction,
    transactionId: string = crypto.randomUUID(),
    asClient = false,
  ) => {
    const result = (asClient ? applyClientTransaction : applyTransaction)(layer, transaction);
    if (!result.ok) return result;
    layer = result.value.layer;
    sequence += 1;
    const numbered = { sequence, transactionId, transaction };
    log.push(numbered);
    for (const socket of sockets)
      socket.send(
        JSON.stringify({
          type: "layerTransaction",
          sourceId,
          versionId: current,
          epoch: "test",
          transaction: numbered,
        }),
      );
    return result;
  };
  await context.routeWebSocket(
    (url) => url.pathname === "/events",
    (socket) => {
      eventSockets.add(socket);
      socket.onMessage((raw) => {
        const message = JSON.parse(String(raw)) as ClientMessage;
        if (message.type === "voice") {
          options.onVoice?.(message, (event) => {
            socket.send(JSON.stringify({ ...message, event } satisfies ServerMessage));
          });
        }
        if (message.type === "ping") socket.send(JSON.stringify({ type: "pong", id: message.id }));
        if (message.type === "subscribeLayer") {
          sockets.add(socket);
          if (message.after?.epoch === "test")
            socket.send(
              JSON.stringify({
                type: "layerTransactions",
                sourceId,
                versionId: current,
                epoch: "test",
                transactions: log.filter(
                  (entry) => entry.sequence > (message.after?.sequence ?? 0),
                ),
              }),
            );
          else
            socket.send(
              JSON.stringify({
                type: "layerSnapshot",
                snapshot: { sourceId, versionId: current, epoch: "test", sequence, layer },
              }),
            );
          for (const chat of conversations.values())
            if (chat.running)
              socket.send(
                JSON.stringify({
                  type: "conversationOutput",
                  conversationId: chat.id,
                  messageId: chat.running.messageId,
                  offset: 0,
                  text: chat.running.text,
                }),
              );
          socket.send(
            JSON.stringify({
              type: "readingTasksReplayed",
              sourceId,
              running: [...readingTasks],
              ended: readingEnded,
            } satisfies ServerMessage),
          );
          for (const [operationId, operation] of running) {
            socket.send(JSON.stringify(operation.started));
            if (operation.text !== "")
              socket.send(
                JSON.stringify({
                  type: "operationOutput",
                  operationId,
                  sourceId,
                  offset: 0,
                  text: operation.text,
                  ...(operation.views && { views: operation.views }),
                }),
              );
          }
          socket.send(
            JSON.stringify({
              type: "operationsReplayed",
              sourceId,
              popovers: [...popovers].map(([operationId, body]) => ({
                operationId,
                body: [...body],
              })),
              ended,
            } satisfies ServerMessage),
          );
        }
        if (message.type === "unsubscribeLayer") sockets.delete(socket);
        if (message.type === "readingWindow") readingWindows.push(message);
      });
      socket.onClose(() => {
        eventSockets.delete(socket);
        sockets.delete(socket);
      });
      socket.send(JSON.stringify({ type: "hello", protocolVersion: 1 }));
    },
  );
  await context.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const conversationsPath = `/api/sources/${sourceId}/conversations`;
    const chatId = path.split("/")[5] ?? "";
    const chat = conversations.get(chatId);
    const rulesPath = `/api/sources/${sourceId}/rules`;
    const ruleId = path.startsWith(`${rulesPath}/`) ? (path.split("/")[5] ?? "") : "";
    const rule = rules.find((entry) => entry.id === ruleId);
    const versionPath = new RegExp(
      `^/api/sources/${sourceId}/versions(?:/([^/]+)(?:/(layer|chapters/[^/]+))?)?$`,
      "u",
    ).exec(path);
    const blockPath = new RegExp(`^/api/sources/${sourceId}/blocks/([^/]+)$`, "u").exec(path);
    const versionOf = (id: string | undefined) =>
      id === current
        ? { id: current, importedAt: sourceSummary.updatedAt ?? 1, chapters, layer }
        : earlier.find((entry) => entry.id === id);
    if (versionPath !== null && method === "GET") {
      const [, id, part] = versionPath;
      if (id === undefined) {
        await route.fulfill({
          json: {
            versions: [
              ...earlier.map((entry) => ({
                id: entry.id,
                title: sourceSummary.title,
                importedAt: entry.importedAt,
                current: false,
              })),
              {
                id: current,
                title: sourceSummary.title,
                importedAt: sourceSummary.updatedAt ?? 1,
                current: true,
              },
            ],
          },
        });
        return;
      }
      const version = versionOf(id);
      if (version === undefined) {
        await route.fulfill({ status: 404, json: { error: "notFound" } });
      } else if (part === "layer") {
        await route.fulfill({ json: { versionId: version.id, layer: version.layer } });
      } else if (part !== undefined) {
        const chapterId = part.slice("chapters/".length);
        await route.fulfill({
          json: {
            versionId: version.id,
            chapter: version.chapters.find((entry) => entry.id === chapterId),
          },
        });
      } else {
        await route.fulfill({
          json: {
            source: sourceSummary,
            versionId: version.id,
            chapters: version.chapters.map(outlineOf),
            flagged: [],
          },
        });
      }
    } else if (blockPath !== null && method === "GET") {
      const blockId = decodeURIComponent(blockPath[1] ?? "");
      const found = [versionOf(current), ...earlier]
        .flatMap((version) =>
          version === undefined
            ? []
            : version.chapters
                .filter((entry) => containsBlock(entry.blocks, blockId))
                .map((entry) => ({ chapterId: entry.id, versionId: version.id })),
        )
        .at(0);
      await route.fulfill(
        found === undefined ? { status: 404, json: { error: "notFound" } } : { json: found },
      );
    } else if (path === `/api/sources/${sourceId}/update` && method === "POST") {
      await route.fulfill({ json: updateAnswer });
    } else if (path === `/api/sources/${sourceId}/trust` && method === "PUT") {
      const body = route.request().postDataJSON() as { trust: "ownWriting" | "untrusted" | null };
      sourceSummary = {
        ...sourceSummary,
        trust: body.trust ?? "untrusted",
        trustBasis: body.trust === null ? "default" : "source",
      };
      broadcast({ type: "libraryChanged" });
      await route.fulfill({ json: { source: sourceSummary } });
    } else if (path === `/api/sources/${sourceId}/fiction` && method === "PUT") {
      const body = route.request().postDataJSON() as { fiction: boolean | null };
      sourceSummary = {
        ...sourceSummary,
        fiction: body.fiction ?? false,
        fictionBasis: body.fiction === null ? "importer" : "source",
      };
      broadcast({ type: "libraryChanged" });
      await route.fulfill({ json: { source: sourceSummary } });
    } else if (path.includes("/assets/") && method === "GET") {
      if (options.coverStatus !== undefined && options.coverStatus !== 200) {
        await route.fulfill({ status: options.coverStatus, json: { error: "notFound" } });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><rect width="200" height="300" fill="#2c5f5a"/><rect x="24" y="36" width="152" height="228" fill="none" stroke="#f4ecdc" stroke-width="4"/></svg>',
        });
      }
    } else if (
      path === `/api/sources/${sourceId}` &&
      method === "GET" &&
      documentHold !== undefined
    ) {
      documentHold.routes.push(route);
      documentHold.entered();
    } else if (path === `/api/sources/${sourceId}` && method === "GET" && missingOnce) {
      missingOnce = false;
      await route.fulfill({ status: 404, json: { error: "notFound" } });
    } else if (path === `/api/sources/${sourceId}` && (method === "DELETE" || removed)) {
      if (method === "DELETE") removeRequests.push(sourceId);
      if (removed) {
        await route.fulfill({ status: 410, json: { error: "sourceRemoved" } });
        return;
      }
      removeSource();
      await route.fulfill({ status: 200, contentType: "application/json", body: "null" });
    } else if (method === "DELETE" && unreadable.some(({ id }) => path === `/api/sources/${id}`)) {
      removeRequests.push(path.slice("/api/sources/".length));
      unreadable = unreadable.filter(({ id }) => path !== `/api/sources/${id}`);
      await route.fulfill({ status: 200, contentType: "application/json", body: "null" });
    } else if (path === "/api/lenses" && method === "GET") {
      await route.fulfill({ json: { lenses } });
    } else if (path === "/api/lenses" && method === "POST") {
      const input = route.request().postDataJSON() as LensInput;
      const lens = { ...input, id: crypto.randomUUID().replaceAll("-", "").slice(0, 10) };
      lenses.unshift(lens);
      await route.fulfill({ json: lens });
    } else if (path.startsWith("/api/lenses/") && method === "DELETE") {
      lenses = lenses.filter(({ id }) => !path.endsWith("/" + id));
      await route.fulfill({ status: 204 });
    } else if (path === rulesPath && method === "GET") {
      await route.fulfill({ json: { versionId: current, rules, failures: [] } });
    } else if (path === rulesPath && method === "POST") {
      const body = route.request().postDataJSON() as CreateRuleRequest;
      ruleRequests.created.push(body);
      if (ruleRejection !== undefined) {
        await route.fulfill({ status: ruleRejection.status, json: ruleRejection.body });
        return;
      }
      const now = Date.now();
      const created: Rule = {
        id: crypto.randomUUID(),
        versionId: body.versionId,
        parameters: body.parameters,
        wording: body.wording,
        scope: body.scope,
        state: "active",
        revision: "0".repeat(64),
        createdAt: now,
        updatedAt: now,
      };
      rules.push(created);
      broadcast({ type: "rulesChanged", sourceId });
      await route.fulfill({ status: 201, json: { rule: created } });
    } else if (path.startsWith(`${rulesPath}/`) && rule === undefined) {
      await route.fulfill({ status: 404, json: { error: "notFound" } });
    } else if (rule !== undefined && path.endsWith("/retry") && method === "POST") {
      ruleRequests.retried.push(rule.id);
      await route.fulfill({ status: 204 });
    } else if (rule !== undefined && method === "PATCH") {
      const body = route.request().postDataJSON() as UpdateRuleRequest;
      ruleRequests.updated.push({ ruleId: rule.id, body });
      if (ruleRejection !== undefined) {
        await route.fulfill({ status: ruleRejection.status, json: ruleRejection.body });
        return;
      }
      const updated: Rule = { ...rule, ...body, updatedAt: Date.now() };
      rules = rules.map((entry) => (entry.id === rule.id ? updated : entry));
      broadcast({ type: "rulesChanged", sourceId });
      await route.fulfill({ json: { rule: updated } });
    } else if (rule !== undefined && method === "DELETE") {
      ruleRequests.deleted.push(rule.id);
      rules = rules.filter((entry) => entry.id !== rule.id);
      const owned = layer.patches.filter(
        (patch) => patch.trigger.kind === "rule" && patch.trigger.ruleId === rule.id,
      );
      if (owned.length > 0)
        apply({
          operations: owned.map((patch) => ({
            type: "remove",
            patchId: patch.id,
            expected: patch,
          })),
        });
      broadcast({ type: "rulesChanged", sourceId });
      if (owned.length > 0) await route.fulfill({ json: { epoch: "test", sequence } });
      else await route.fulfill({ status: 204 });
    } else if (path === `/api/sources/${sourceId}/history/glosses` && method === "POST") {
      const report = route.request().postDataJSON() as GlossReport;
      if (!glossReports.some(({ id }) => id === report.id)) glossReports.push(report);
      if (dropGlossResponse) {
        dropGlossResponse = false;
        await route.abort("connectionreset");
        return;
      }
      await route.fulfill({ status: 204 });
    } else if (path === conversationsPath && method === "GET") {
      await route.fulfill({
        json: { conversations: [...summaries.values()].sort((a, b) => b.updatedAt - a.updatedAt) },
      });
    } else if (path === conversationsPath && method === "POST") {
      const body = route.request().postDataJSON() as StartConversationRequest;
      chatRequests.push(body);
      const id = crypto.randomUUID(),
        messageId = crypto.randomUUID(),
        createdAt = Date.now();
      const patchId = crypto.randomUUID();
      if (body.scope.kind === "passage")
        apply({
          operations: [
            {
              type: "add",
              patch: {
                ...header(patchId, "p2", "reader"),
                author: "reader",
                anchor: body.scope.anchor,
                operation: "conversation",
                kind: "annotation",
                trigger: { kind: "conversation" },
                conversationId: id,
              },
            },
          ],
        });
      const chat: ConversationResponse = {
        id,
        scope: body.scope.kind,
        ...(body.scope.kind === "passage" && { patchId }),
        messages: [
          {
            id: crypto.randomUUID(),
            role: "reader",
            text: body.message,
            createdAt,
            answerId: messageId,
          },
        ],
        running: { messageId, text: "" },
      };
      if (body.seed) {
        const seed = body.seed;
        const patch =
          seed.kind === "patch" ? layer.patches.find((p) => p.id === seed.patchId) : undefined;
        const blocks =
          seed.kind === "operation"
            ? popovers.get(seed.operationId)
            : patch?.operation === "popover"
              ? patch.body
              : patch?.operation === "insertBlocks"
                ? patch.blocks
                : patch?.operation === "marginNote"
                  ? patch.note
                  : undefined;
        if (!blocks) throw new Error("Missing seed result");
        const plain = (block: Block): string =>
          isLeafBlock(block) ? blockText(block) : childBlocks(block).map(plain).join("\n");
        chat.messages.unshift({
          id: crypto.randomUUID(),
          role: "agent",
          text: blocks.map(plain).join("\n"),
          body: [...blocks],
          createdAt,
        });
      }
      conversations.set(id, chat);
      summaries.set(id, {
        ...chat,
        title: body.message.slice(0, 80),
        createdAt,
        updatedAt: createdAt,
        messageCount: 1,
      });
      senders.set(messageId, route.request().headers()["x-margent-client"] ?? "");
      changeChat(id);
      await route.fulfill({ json: { conversationId: id, messageId } });
    } else if (chat && method === "GET") {
      await route.fulfill({ json: chat });
    } else if (chat && path.endsWith("/messages") && method === "POST") {
      const body = route.request().postDataJSON() as SendConversationMessageRequest;
      const messageId = crypto.randomUUID();
      senders.set(messageId, route.request().headers()["x-margent-client"] ?? "");
      if (waiting.has(chat.id)) {
        await route.fulfill({ status: 409, json: { error: "busy" } });
        return;
      }
      const reader = {
        id: crypto.randomUUID(),
        role: "reader" as const,
        text: body.message,
        createdAt: Date.now(),
        answerId: messageId,
      };
      chat.messages.push(reader);
      if (chat.running) waiting.set(chat.id, messageId);
      else chat.running = { messageId, text: "" };
      changeChat(chat.id);
      await route.fulfill({ json: { messageId } });
    } else if (chat && path.endsWith("/allow") && method === "POST") {
      const msg = chat.messages.find((m) => m.id === path.split("/").at(-2));
      if (msg?.role !== "agent") throw new Error("Missing agent message");
      const { itemId } = route.request().postDataJSON() as { itemId: string };
      msg.body = msg.body.map((b) => unblockBlock(b, itemId));
      changeChat(chat.id);
      await route.fulfill({ json: { body: msg.body } });
    } else if (chat && method === "DELETE") {
      const patch = layer.patches.find((p) => p.id === chat.patchId);
      if (patch) apply({ operations: [{ type: "remove", patchId: patch.id, expected: patch }] });
      conversations.delete(chat.id);
      summaries.delete(chat.id);
      changeChat(chat.id);
      await route.fulfill({ status: 204 });
    } else if (path.startsWith("/api/conversations/") && path.endsWith("/cancel")) {
      const chat = conversations.get(path.split("/")[3] ?? "");
      if (chat?.running) {
        broadcast({
          type: "conversationEnded",
          conversationId: chat.id,
          messageId: chat.running.messageId,
          outcome: { kind: "cancelled" },
        });
        advance(chat);
        changeChat(chat.id);
      }
      await route.fulfill({ status: 204 });
    } else if (path.startsWith(conversationsPath + "/")) {
      await route.fulfill({ status: 404, json: { error: "notFound" } });
    } else if (path === "/api/reader/profile" && method === "GET") {
      await route.fulfill({ json: { entries: [...profile.values()] } });
    } else if (path === "/api/reader/profile" || path.startsWith("/api/reader/profile/")) {
      const id =
        method === "POST" ? crypto.randomUUID() : path.slice("/api/reader/profile/".length);
      if (method === "DELETE") {
        profile.delete(id);
        await route.fulfill({ status: 204 });
      } else {
        const draft = route.request().postDataJSON() as ProfileEntryRequest;
        const now = Date.now();
        const entry: ProfileEntry = {
          ...draft,
          id,
          origin: "stated",
          createdAt: profile.get(id)?.createdAt ?? now,
          updatedAt: now,
        };
        profile.set(id, entry);
        await route.fulfill({ json: { entry } });
      }
      broadcast({ type: "readerMemoryChanged", part: "profile" });
    } else if (path === "/api/reader/history" && method === "GET") {
      await route.fulfill({ json: { explained, passages } });
    } else if (
      (path === "/api/reader/history" || path.startsWith("/api/reader/history/")) &&
      method === "DELETE"
    ) {
      if (path === "/api/reader/history") {
        explained = [];
        passages = 0;
        pauses.length = 0;
      } else explained = explained.filter((record) => record.id !== path.split("/").at(-1));
      broadcast({ type: "readerMemoryChanged", part: "history" });
      await route.fulfill({ status: 204 });
    } else if (path === `/api/sources/${sourceId}/versions/${versionId}/explained`) {
      const groups = new Map<string, { term: string; explanations: ExplainedSummary[] }>();
      for (const item of explained) {
        const key = termKey(item.term);
        const group = groups.get(key) ?? { term: item.term, explanations: [] };
        if (
          group.explanations.length < 3 ||
          (item.sourceId === sourceId && item.versionId === versionId)
        )
          group.explanations.push(item);
        groups.set(key, group);
      }
      await route.fulfill({
        json: {
          terms: [...groups.values()],
        },
      });
    } else if (path === `/api/sources/${sourceId}/history/pauses` && method === "POST") {
      const pause = route.request().postDataJSON() as PauseRequest;
      if (!pauses.some(({ id }) => id === pause.id)) {
        if (!pauses.some((p) => p.versionId === pause.versionId && p.blockId === pause.blockId))
          passages += 1;
        pauses.push(pause);
        broadcast({ type: "readerMemoryChanged", part: "history" });
      }
      if (dropPauseResponse) {
        dropPauseResponse = false;
        await route.abort("connectionreset");
        return;
      }
      await route.fulfill({ status: 204 });
    } else if (path === "/api/library" && method === "GET") {
      await route.fulfill({
        json: {
          sources: removed || options.emptyLibrary === true ? [] : [sourceSummary],
          ...(unreadable.length === 0 ? {} : { unreadable }),
        },
      });
    } else if (path === "/api/measurements" && method === "POST") {
      const body = route.request().postDataJSON() as MeasurementsRequest;
      measurementEvents.push(...body.events);
      await route.fulfill({ status: 204 });
    } else if (path === "/api/measurements/report" && method === "POST") {
      const period = route.request().postDataJSON() as Period;
      measurementPeriods.push(period);
      await route.fulfill({ json: { ...(options.measurementReport ?? emptyReport), period } });
    } else if (path === "/api/measurements/export" && method === "POST") {
      const period = route.request().postDataJSON() as Period;
      await route.fulfill({
        json: {
          format: "margent-measurements/1",
          exportedAt: Date.UTC(2026, 10, 27),
          application: "1.2.3",
          installation: "installation",
          report: { ...(options.measurementReport ?? emptyReport), period },
          sessions: [],
        } satisfies MeasurementExport,
      });
    } else if (path === "/api/usage" && method === "POST") {
      const period = route.request().postDataJSON() as Period;
      await route.fulfill({ json: { ...(options.usage ?? emptyUsage), period } });
    } else if (path === "/api/settings" && method === "GET") {
      await route.fulfill({ json: settings });
    } else if (path === "/api/settings/budget" && method === "PUT") {
      const body = route.request().postDataJSON() as BudgetSettings;
      budgetRequests.push(body);
      settings = { ...settings, budget: body };
      broadcast({ type: "settingsChanged" });
      await route.fulfill({ json: settings });
    } else if (path === "/api/settings/gate" && method === "PUT") {
      const body = route.request().postDataJSON() as GateSettings;
      gateRequests.push(body);
      settings = { ...settings, gate: body };
      broadcast({ type: "settingsChanged" });
      await route.fulfill({ json: settings });
    } else if (path === "/api/settings/own-writing" && method === "PUT") {
      const body = route.request().postDataJSON() as OwnWritingRequest;
      settings = { ...settings, ownWriting: body.ownWriting };
      broadcast({ type: "settingsChanged" });
      await route.fulfill({ json: settings });
    } else if (path === "/api/agent" && method === "GET") {
      await route.fulfill({
        json: options.agent ?? {
          providers: [],
          model: null,
          chosen: null,
          models: [],
          refusedEndpoints: [],
        },
      });
    } else if (path.includes("/reading/") && path.endsWith("/cancel")) {
      const transactionId = path.split("/").at(-2) ?? "";
      cancelledReading.push(transactionId);
      if (readingTasks.has(transactionId))
        endReading(transactionId, { kind: "failed", reason: "cancelled" });
      await route.fulfill({ status: 204 });
    } else if (path.endsWith("/scan") && method === "POST") {
      scanRequests.push(sourceId);
      if (scanRejection !== undefined) {
        await route.fulfill({
          status: scanRejection.error === "notFound" ? 404 : 409,
          json: scanRejection,
        });
      } else {
        sourceSummary = { ...sourceSummary, scan: { state: "running" } };
        broadcast({ type: "libraryChanged" });
        await route.fulfill({ status: 202 });
      }
    } else if (path.includes("/patches/") && path.endsWith("/allow") && method === "POST") {
      const patchId = path.split("/").at(-2) ?? "";
      const body = route.request().postDataJSON() as AllowPatchItemRequest;
      allowPatchRequests.push({ patchId, ...body });
      if (allowRejection !== undefined) {
        await route.fulfill({
          status:
            allowRejection.error === "notFound"
              ? 404
              : allowRejection.error === "fetchFailed"
                ? 502
                : 409,
          json: allowRejection,
        });
        return;
      }
      const current = layer.patches.find((entry) => entry.id === patchId);
      if (current === undefined) {
        await route.fulfill({ status: 404, json: { error: "notFound" } });
        return;
      }
      const updated = unblockPatch(current, body.itemId);
      const result = apply(
        { operations: [{ type: "replace", patch: updated, expected: current }] },
        body.transactionId,
      );
      await route.fulfill({
        status: result.ok ? 200 : 409,
        json: result.ok ? { epoch: "test", sequence } : { error: "rejected" },
      });
    } else if (path.includes("/operations/") && path.endsWith("/allow") && method === "POST") {
      const operationId = path.split("/").at(-2) ?? "";
      const body = route.request().postDataJSON() as AllowPopoverItemRequest;
      allowPopoverRequests.push({ operationId, ...body });
      if (allowRejection !== undefined) {
        await route.fulfill({
          status:
            allowRejection.error === "notFound"
              ? 404
              : allowRejection.error === "fetchFailed"
                ? 502
                : 409,
          json: allowRejection,
        });
        return;
      }
      const current = popovers.get(operationId);
      if (current === undefined) {
        await route.fulfill({ status: 404, json: { error: "notFound" } });
        return;
      }
      const updated = current.map((block) => unblockBlock(block, body.itemId));
      popovers.set(operationId, updated);
      await route.fulfill({ json: { body: updated } });
    } else if (path.includes("/fetched/")) {
      await route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#3b98a1"/></svg>',
      });
    } else if (path.endsWith("/transactions")) {
      const body = route.request().postDataJSON() as SubmitTransactionRequest;
      submissions.push(body);
      const result = apply(body.transaction, body.transactionId, true);
      await route.fulfill({
        status: result.ok ? 200 : 409,
        json: result.ok
          ? { epoch: "test", sequence }
          : { error: "transactionRejected", ...result.error },
      });
    } else if (path.endsWith("/operations")) {
      operationRequests.push(route.request().postDataJSON() as OperationRequest);
      await route.fulfill({ json: { operationId: `op${String(operationRequests.length)}` } });
    } else if (path.endsWith("/position")) await route.fulfill({ status: 204 });
    else if (path.includes("/chapters/") && (removed || removeAtChapterRead)) {
      removed = true;
      await route.fulfill({ status: 410, json: { error: "sourceRemoved" } });
    } else if (path.includes("/chapters/") && heldChapters.has(path.split("/").at(-1) ?? "")) {
      const hold = heldChapters.get(path.split("/").at(-1) ?? "");
      hold?.routes.push(route);
      hold?.entered();
    } else if (path.includes("/chapters/") && stalledChapters.has(path.split("/").at(-1) ?? "")) {
      // The response never arrives.
    } else if (path.includes("/chapters/") && chapterErrors.has(path.split("/").at(-1) ?? "")) {
      const answer = chapterErrors.get(path.split("/").at(-1) ?? "");
      if (answer === undefined) throw new Error("Expected a chapter error.");
      await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
      await route.fulfill({
        status: answer.error === "sourceRemoved" ? 410 : 500,
        json: { error: answer.error },
      });
    } else if (path.includes("/chapters/") && chaptersFail)
      await route.fulfill({ status: 500, json: { error: "internal" } });
    else if (path.includes("/chapters/")) {
      await route.fulfill({
        json: {
          versionId: current,
          chapter: chapters.find((ch) => ch.id === path.split("/").at(-1)),
        },
      });
    } else {
      await route.fulfill({
        json: {
          source: sourceSummary,
          versionId: current,
          chapters: chapters.map(outlineOf),
          ...(options.position && { position: options.position }),
          flagged,
        },
      });
    }
  });
  /** Plays the service's part in operation `operationId` of request `index`. */
  const operation = (operationId: string, request: OperationRequest) => ({
    start(form: "popover" | "insertBlocks" | "rewrite", targetWords: number) {
      const started: OperationMessage = {
        type: "operationStarted",
        operationId,
        sourceId,
        versionId: request.versionId,
        transactionId: request.transactionId,
        action: request.action,
        form,
        anchor: request.selection.anchor,
        targetWords,
      };
      running.set(operationId, { started, text: "" });
      broadcast(started);
    },
    output(text: string, views?: PreviewView[]) {
      const current = running.get(operationId);
      if (current === undefined) throw new Error("The operation is not running");
      broadcast({
        type: "operationOutput",
        operationId,
        sourceId,
        offset: current.text.length,
        text,
        ...(views && { views }),
      });
      current.text += text;
      if (views) current.views = [...(current.views ?? []), ...views];
    },
    /**
     * Ends the operation. With `unseen`, no window receives the end, as when it ends while the
     * windows are not subscribed, and only the next replay carries its outcome.
     */
    end(outcome: OperationOutcome, transaction?: Transaction, unseen = false) {
      running.delete(operationId);
      if (outcome.kind === "popover") popovers.set(operationId, outcome.body);
      else
        ended.push({
          operationId,
          transactionId: request.transactionId,
          action: request.action,
          outcome,
        });
      if (transaction !== undefined) apply(transaction, request.transactionId);
      if (!unseen) broadcast({ type: "operationEnded", operationId, sourceId, outcome });
    },
  });
  return {
    apply,
    acceptReading,
    endReading,
    /** Accepts a reading task and ends it with `result`. */
    async answerReading(route: Route, result: ReadingResult) {
      endReading(await acceptReading(route), result);
    },
    cancelledReading,
    pauses,
    measurementEvents,
    measurementPeriods,
    ruleRequests,
    readingWindows,
    glossReports,
    get rules(): readonly Rule[] {
      return rules;
    },
    /** Sends a message about the rules to every window, as the service does. */
    ruleEvent(message: RuleMessage) {
      broadcast(message);
    },
    /** Commits patches of rules to the layer, as the service does for a rule's results. */
    addRulePatches(patches: readonly Patch[]) {
      const result = apply({ operations: patches.map((patch) => ({ type: "add", patch })) });
      if (!result.ok) throw new Error("The rule patches could not be added");
    },
    setRuleRejection(value: { readonly status: number; readonly body: RuleRejection } | undefined) {
      ruleRejection = value;
    },
    async disconnect() {
      const closing = Array.from(eventSockets, (socket) => socket.close());
      eventSockets.clear();
      sockets.clear();
      await Promise.all(closing);
    },
    explain(item: ExplainedSummary) {
      explained.unshift(item);
      broadcast({ type: "readerMemoryChanged", part: "history" });
    },
    submissions,
    operationRequests,
    chatRequests,
    conversations,
    changeChat,
    chatOutput(id: string, text: string, views?: PreviewView[]) {
      const running = conversations.get(id)?.running;
      if (!running) throw new Error("No answer running");
      broadcast({
        type: "conversationOutput",
        conversationId: id,
        messageId: running.messageId,
        offset: running.text.length,
        text,
        ...(views && { views }),
      });
      if (views) running.views = [...(running.views ?? []), ...views];
      running.text += text;
    },
    answerChat(id: string, body: Block[]) {
      const chat = conversations.get(id);
      if (!chat?.running) throw new Error("No answer running");
      const message = {
        id: chat.running.messageId,
        role: "agent" as const,
        text: chat.running.text,
        body,
        createdAt: Date.now(),
      };
      const reader = chat.messages.findIndex(
        (entry) => entry.role === "reader" && entry.answerId === message.id,
      );
      chat.messages.splice(reader < 0 ? chat.messages.length : reader + 1, 0, message);
      advance(chat);
      broadcast({
        type: "conversationEnded",
        conversationId: id,
        messageId: message.id,
        outcome: { kind: "answered", message },
      });
      changeChat(id);
    },
    failChat(id: string, outcome: Extract<ConversationOutcome, { kind: "failed" }>) {
      const chat = conversations.get(id);
      if (!chat?.running) throw new Error("No answer running");
      const messageId = chat.running.messageId;
      advance(chat);
      broadcast({ type: "conversationEnded", conversationId: id, messageId, outcome });
      changeChat(id);
    },
    navigate(id: string, kind: "preview" | "jump", blockId: string, fromSource = sourceId) {
      const run = conversations.get(id)?.running;
      if (!run) throw new Error("No answer running");
      const sender = senders.get(run.messageId);
      if (!sender) throw new Error("Missing client header");
      for (const socket of sockets)
        if (new URL(socket.url()).searchParams.get("clientId") === sender)
          socket.send(
            JSON.stringify({
              type: "navigate",
              sourceId: fromSource,
              conversationId: id,
              messageId: run.messageId,
              kind,
              target: { blockId },
            }),
          );
    },
    conversationPopover(id: string, operationId: string, body: Block[]) {
      const messageId = conversations.get(id)?.running?.messageId;
      const sender = messageId && senders.get(messageId);
      if (!sender) throw new Error("Missing client header");
      for (const socket of sockets)
        if (new URL(socket.url()).searchParams.get("clientId") === sender) {
          const event: ServerMessage = {
            type: "conversationPopover",
            sourceId,
            versionId,
            operationId,
            anchor: { blockId: "p2", quote: "observation" },
            body,
          };
          socket.send(JSON.stringify(event));
        }
    },
    losePassage(id: string) {
      const summary = summaries.get(id);
      const conversation = conversations.get(id);
      if (!summary || !conversation) throw new Error("Expected a passage conversation.");
      summary.passageUnavailable = true;
      conversation.passageUnavailable = true;
      changeChat(id);
    },
    allowPatchRequests,
    allowPopoverRequests,
    removeRequests,
    /** Removes the source as another computer that shares the library does. */
    removeSource,
    /** Removes the source without telling the windows, as while they are disconnected. */
    removeSourceUnannounced() {
      removed = true;
    },
    /**
     * Removes the source without telling the windows when a window next reads a chapter, after it
     * has read the document.
     */
    removeSourceAtChapterRead() {
      removeAtChapterRead = true;
    },
    /**
     * Holds the reads of one chapter; answers when the first is held, and a function that answers
     * every held read that the source was removed.
     */
    holdChapter(chapterId: string): { held: Promise<void>; answerRemoved: () => Promise<void> } {
      const routes: Route[] = [];
      let entered: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        entered = resolve;
      });
      heldChapters.set(chapterId, { routes, entered });
      return {
        held,
        answerRemoved: async () => {
          heldChapters.delete(chapterId);
          await Promise.all(
            routes.map((route) => route.fulfill({ status: 410, json: { error: "sourceRemoved" } })),
          );
        },
      };
    },
    /** Leaves the reads of one chapter without an answer. */
    stallChapter(chapterId: string) {
      stalledChapters.add(chapterId);
    },
    /** Answers reads of one chapter with an error after a delay. */
    failChapter(chapterId: string, error: "internal" | "sourceRemoved", delayMs = 0) {
      chapterErrors.set(chapterId, { error, delayMs });
    },
    /**
     * Holds the reads of the source; answers when the first is held, and a function that fails
     * every held read as a dropped network connection does.
     */
    holdDocument(): { held: Promise<void>; fail: () => Promise<void> } {
      const routes: Route[] = [];
      let entered: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        entered = resolve;
      });
      documentHold = { routes, entered };
      return {
        held,
        fail: async () => {
          documentHold = undefined;
          await Promise.all(routes.map((route) => route.abort("failed")));
        },
      };
    },
    /** Makes chapter reads fail, or succeed again. */
    failChapters(value: boolean) {
      chaptersFail = value;
    },
    /**
     * Answers the next read of the source that it is not available, as a service that cannot read
     * it for a moment does, and tells the windows that the library changed.
     */
    loseSourceOnce() {
      missingOnce = true;
      broadcast({ type: "libraryChanged" });
    },
    budgetRequests,
    gateRequests,
    scanRequests,
    operation,
    setAllowRejection(value: AllowRejection | undefined) {
      allowRejection = value;
    },
    setScanRejection(value: ScanRejection | undefined) {
      scanRejection = value;
    },
    setScan(scan: ScanStatus, nextFlagged?: readonly FlaggedPassage[]) {
      sourceSummary = { ...sourceSummary, scan };
      if (nextFlagged !== undefined) flagged = nextFlagged;
      broadcast({ type: "libraryChanged" });
    },
    get layer() {
      return layer;
    },
    /** Sets the answer of the next checks for a newer version. */
    answerUpdates(answer: UpdateSourceResponse) {
      updateAnswer = answer;
    },
    /**
     * Gives the source a new version with these chapters and layer, keeping the current one as an
     * earlier version, and tells every window, as the service does when the origin changed.
     */
    newVersion(next: {
      readonly id: string;
      readonly chapters: readonly Chapter[];
      readonly layer: PatchLayer;
      readonly reanchored: number;
      readonly detached: number;
      readonly rulesLeft?: number;
    }) {
      const previous = current;
      earlier.push({ id: current, importedAt: sourceSummary.updatedAt ?? 1, chapters, layer });
      current = next.id;
      chapters = [...next.chapters];
      layer = next.layer;
      sequence = 0;
      log.length = 0;
      sourceSummary = {
        ...sourceSummary,
        versionId: next.id,
        versionCount: earlier.length + 1,
        updatedAt: Date.UTC(2026, 10, 20 + earlier.length),
      };
      broadcast({
        type: "sourceUpdated",
        sourceId,
        versionId: next.id,
        previousVersionId: previous,
        reanchored: next.reanchored,
        detached: next.detached,
        rulesLeft: next.rulesLeft ?? 0,
      });
      broadcast({ type: "libraryChanged" });
    },
    get settings() {
      return settings;
    },
  };
}

function containsBlock(blocks: readonly Block[], id: string): boolean {
  return blocks.some(
    (block) =>
      block.id === id ||
      (block.type === "list"
        ? block.items.some((item) => containsBlock(item.blocks, id))
        : "blocks" in block && containsBlock(block.blocks, id)),
  );
}
