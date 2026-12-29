/**
 * The patch layer of a document: its schemas, the submission of transactions, and the messages
 * that keep every client's copy of the layer in step with the service.
 *
 * Only the service changes a patch layer. A client submits a transaction; the service applies it,
 * persists it, gives it the next sequence number of the document, and sends it to every client
 * that subscribed to the document, including the one that submitted it. A client applies the
 * transactions it receives in sequence order with the document package's `applyTransaction`, so
 * every client holds the same layer as the service.
 *
 * Sequence numbers count from 1 within an epoch. An epoch begins each time the service loads the
 * layer of a document from the library, so a client that reconnects to a restarted service learns
 * from the epoch that its sequence numbers no longer apply and receives a fresh copy.
 */

import { TRACE_ROLES, ARGUMENT_ROLES, type ArgumentRole, type TraceRole } from "@margent/document";
import type {
  Anchor,
  Block,
  Inline,
  InsertedBlock,
  Patch,
  PatchLayer,
  RejectReason,
  Transaction,
  Verification,
} from "@margent/document";
import { Type, type Static, type TSchema } from "typebox";
import { ReadingViewBlockSchema } from "./reading-view.js";
import { AssetName, ConversationId, Id } from "./library.js";

const STRICT = { additionalProperties: false } as const;

/** A block ID, a patch ID, or a transaction ID. */
const NodeId = Type.String({ minLength: 1, maxLength: 200 });

function object<Properties extends Record<string, TSchema>>(properties: Properties) {
  return Type.Object(properties, STRICT);
}

const inlineChildren = Type.Array(Type.Ref("Inline"));
const blockChildren = Type.Array(Type.Ref("Block"));

const BlockedSchema = object({
  id: NodeId,
  reason: Type.Union([
    object({
      by: Type.Literal("policy"),
      material: Type.Union([
        Type.Literal("notes"),
        Type.Literal("otherDocument"),
        Type.Literal("conversation"),
        Type.Literal("memory"),
      ]),
      encoding: Type.Union([
        Type.Literal("plain"),
        Type.Literal("percent"),
        Type.Literal("base64"),
        Type.Literal("hex"),
      ]),
    }),
    object({ by: Type.Literal("reviewer"), explanation: Type.String({ maxLength: 2000 }) }),
    object({ by: Type.Literal("reviewUnavailable") }),
  ]),
});

/** The definitions of the block model, which refer to one another. */
const modelDefinitions = {
  Inline: Type.Union([
    object({ type: Type.Literal("text"), text: Type.String() }),
    object({ type: Type.Literal("emphasis"), children: inlineChildren }),
    object({ type: Type.Literal("strong"), children: inlineChildren }),
    object({ type: Type.Literal("inlineCode"), text: Type.String() }),
    object({
      type: Type.Literal("link"),
      target: Type.Union([
        object({
          kind: Type.Literal("external"),
          href: Type.String(),
          blocked: Type.Optional(BlockedSchema),
        }),
        object({ kind: Type.Literal("location"), blockId: NodeId }),
      ]),
      children: inlineChildren,
    }),
    object({ type: Type.Literal("footnoteReference"), footnoteId: NodeId }),
    object({ type: Type.Literal("lineBreak") }),
    object({ type: Type.Literal("inlineFormula"), tex: Type.String() }),
  ]),
  Callout: object({ type: Type.Literal("callout"), id: NodeId, blocks: blockChildren }),
  Figure: object({
    type: Type.Literal("figure"),
    id: NodeId,
    asset: Type.String(),
    alt: Type.String(),
    caption: inlineChildren,
    fetchedFrom: Type.Optional(Type.String()),
    blocked: Type.Optional(BlockedSchema),
  }),
  Table: object({
    type: Type.Literal("table"),
    id: NodeId,
    headerRows: Type.Integer({ minimum: 0 }),
    rows: Type.Array(Type.Array(object({ content: inlineChildren }))),
  }),
  CodeListing: object({
    type: Type.Literal("codeListing"),
    id: NodeId,
    language: Type.Optional(Type.String()),
    code: Type.String(),
  }),
  ReadingView: ReadingViewBlockSchema,
  InsertedBlock: Type.Union([
    Type.Ref("ReadingView"),
    Type.Ref("Callout"),
    Type.Ref("Figure"),
    Type.Ref("Table"),
    Type.Ref("CodeListing"),
  ]),
  Block: Type.Union([
    Type.Ref("ReadingView"),
    object({ type: Type.Literal("paragraph"), id: NodeId, content: inlineChildren }),
    object({
      type: Type.Literal("heading"),
      id: NodeId,
      level: Type.Integer({ minimum: 1, maximum: 6 }),
      content: inlineChildren,
    }),
    Type.Ref("CodeListing"),
    Type.Ref("Figure"),
    Type.Ref("Table"),
    object({ type: Type.Literal("formula"), id: NodeId, tex: Type.String() }),
    object({ type: Type.Literal("thematicBreak"), id: NodeId }),
    object({
      type: Type.Literal("list"),
      id: NodeId,
      ordered: Type.Boolean(),
      start: Type.Optional(Type.Integer()),
      items: Type.Array(object({ blocks: blockChildren })),
    }),
    object({ type: Type.Literal("blockQuote"), id: NodeId, blocks: blockChildren }),
    object({ type: Type.Literal("footnote"), id: NodeId, blocks: blockChildren }),
    Type.Ref("Callout"),
  ]),
};

/** Inline content of the block model. The TypeScript type is the document package's `Inline`. */
export const InlineSchema = Type.Unsafe<Inline>(Type.Cyclic(modelDefinitions, "Inline"));
const cyclicBlock = Type.Cyclic(modelDefinitions, "Block");
/** A block of the block model. The TypeScript type is the document package's `Block`. */
export const BlockSchema = Type.Unsafe<Block>(cyclicBlock);
/**
 * The block model's definitions by name, for `Compile(BLOCK_MODEL, schema)`. A schema that holds
 * patches repeats these definitions many times, and without this argument the compiler searches
 * the whole schema for each reference to one of them, which takes over half a second.
 */
export const BLOCK_MODEL: Record<string, TSchema> = cyclicBlock.$defs;
/** A block that a patch inserts. The TypeScript type is the document package's `InsertedBlock`. */
export const InsertedBlockSchema = Type.Unsafe<InsertedBlock>(
  Type.Cyclic(modelDefinitions, "InsertedBlock"),
);

/** An anchor: a leaf block and a quotation of its source text or of a transform patch's text. */
export const AnchorSchema = Type.Unsafe<Anchor>(
  object({
    blockId: NodeId,
    transformId: Type.Optional(NodeId),
    quote: Type.String({ minLength: 1 }),
    prefix: Type.Optional(Type.String()),
    suffix: Type.Optional(Type.String()),
  }),
);

const VerificationLevelSchema = Type.Union([
  Type.Literal("syntax"),
  Type.Literal("compile"),
  Type.Literal("run"),
]);

/** The outcome of verifying a rewritten code listing. The type is the document package's. */
export const VerificationSchema = Type.Unsafe<Verification>(
  Type.Union([
    object({ state: Type.Literal("pending") }),
    object({
      state: Type.Literal("verified"),
      level: VerificationLevelSchema,
      toolchain: Type.String({ maxLength: 200 }),
    }),
    object({
      state: Type.Literal("failed"),
      level: VerificationLevelSchema,
      toolchain: Type.String({ maxLength: 200 }),
      diagnostic: Type.String({ maxLength: 4000 }),
    }),
    object({
      state: Type.Literal("unverified"),
      reason: Type.Union([
        Type.Literal("noToolchain"),
        Type.Literal("noChecker"),
        Type.Literal("packages"),
      ]),
      diagnostic: Type.Optional(Type.String({ maxLength: 4000 })),
    }),
  ]),
);

const TriggerSchema = Type.Union([
  object({ kind: Type.Literal("conversation") }),
  object({ kind: Type.Literal("rule"), ruleId: NodeId }),
  object({ kind: Type.Literal("proactive") }),
  object({ kind: Type.Literal("goal"), goalId: NodeId }),
  object({ kind: Type.Literal("readerAction") }),
]);

const header = {
  id: NodeId,
  anchor: AnchorSchema,
  author: Type.Union([Type.Literal("agent"), Type.Literal("reader")]),
  trigger: TriggerSchema,
  pinned: Type.Boolean(),
  enabled: Type.Boolean(),
  createdAt: Type.Number(),
};

const structuralTarget = object({
  blockId: NodeId,
  quote: Type.String({ minLength: 1 }),
  prefix: Type.Optional(Type.String()),
  suffix: Type.Optional(Type.String()),
});
const orderTarget = Type.Union([
  structuralTarget,
  object({
    blockId: NodeId,
    quote: Type.Literal(""),
    figureAsset: AssetName,
  }),
]);
const layoutName = Type.String({ minLength: 1, maxLength: 200, pattern: "\\S" });
const orderSequence = Type.Union([
  object({
    scope: Type.Literal("section"),
    anchor: structuralTarget,
    following: Type.Array(structuralTarget, { minItems: 1 }),
  }),
  object({
    scope: Type.Literal("chapter"),
    anchor: orderTarget,
    following: Type.Array(orderTarget, { minItems: 1 }),
  }),
]);
export const ArgumentRoleSchema = Type.Unsafe<ArgumentRole>(
  Type.Union(ARGUMENT_ROLES.map((role) => Type.Literal(role))),
);
export const TraceRoleSchema = Type.Unsafe<TraceRole>(
  Type.Union(TRACE_ROLES.map((role) => Type.Literal(role))),
);
const point = {
  text: Type.String({ minLength: 1 }),
  reference: structuralTarget,
  continuation: Type.Optional(Type.Array(structuralTarget, { minItems: 1 })),
};
const points = Type.Array(object(point), { minItems: 1 });
const readingRange = object({
  chapters: Type.Array(orderTarget, { minItems: 1 }),
  transfers: Type.Optional(Type.Array(structuralTarget, { minItems: 1 })),
});
const arrangement = { ...header, anchor: structuralTarget, kind: Type.Literal("arrangement") };

/** A patch of any kind. The TypeScript type is the document package's `Patch`. */
export const PatchSchema = Type.Unsafe<Patch>(
  Type.Union([
    object({
      ...header,
      kind: Type.Literal("transform"),
      operation: Type.Literal("rewrite"),
      replacement: Type.Array(InlineSchema),
      language: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
      verification: Type.Optional(VerificationSchema),
    }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("overview"),
      range: readingRange,
      points,
      previousVersion: Type.Optional(Type.Literal(true)),
    }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("argument"),
      omittedSections: Type.Optional(Type.Array(structuralTarget)),
      range: Type.Optional(readingRange),
      scope: Type.Union([
        Type.Literal("chapter"),
        Type.Literal("section"),
        Type.Literal("selection"),
        Type.Literal("chapters"),
      ]),
      previousVersion: Type.Optional(Type.Literal(true)),
      points: Type.Array(
        object({
          ...point,
          role: ArgumentRoleSchema,
          links: Type.Array(Type.Integer({ minimum: 1 }), { uniqueItems: true }),
        }),
        { minItems: 1 },
      ),
    }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("trace"),
      previousVersion: Type.Optional(Type.Literal(true)),
      points: Type.Array(object({ ...point, role: TraceRoleSchema }), { minItems: 1 }),
    }),
    object({
      ...arrangement,
      operation: Type.Literal("detail"),
      omittedSections: Type.Optional(Type.Array(structuralTarget)),
      range: Type.Optional(readingRange),
      previousVersion: Type.Optional(Type.Literal(true)),
      scope: Type.Union([
        Type.Literal("paragraph"),
        Type.Literal("section"),
        Type.Literal("chapter"),
      ]),
      level: Type.Union([Type.Literal("summary"), Type.Literal("expanded")]),
      points,
    }),
    object({
      ...arrangement,
      operation: Type.Literal("reorder"),
      scope: Type.Literal("chapter"),
      anchor: orderTarget,
      following: Type.Array(orderTarget, { minItems: 1 }),
    }),
    object({
      ...arrangement,
      operation: Type.Literal("reorder"),
      scope: Type.Literal("section"),
      following: Type.Array(structuralTarget, { minItems: 1 }),
    }),
    object({
      ...arrangement,
      operation: Type.Literal("layout"),
      name: Type.Optional(layoutName),
      anchor: orderTarget,
      orders: Type.Array(orderSequence),
      groups: Type.Array(
        object({ name: layoutName, chapters: Type.Array(orderTarget, { minItems: 1 }) }),
      ),
      moves: Type.Array(
        object({
          section: structuralTarget,
          destination: orderTarget,
          before: Type.Optional(structuralTarget),
        }),
      ),
    }),
    object({
      ...arrangement,
      operation: Type.Literal("guide"),
      previousVersion: Type.Optional(Type.Literal(true)),
      scope: Type.Union([
        Type.Literal("chapter"),
        Type.Literal("document"),
        Type.Literal("chapters"),
      ]),
      range: Type.Optional(readingRange),
      goal: Type.String({ minLength: 1 }),
      lensId: Type.Optional(Id),
      path: Type.Optional(
        object({
          minutes: Type.Optional(Type.Integer({ minimum: 1 })),
          omitted: Type.Integer({ minimum: 0 }),
          steps: Type.Array(
            object({
              point: Type.Integer({ minimum: 0 }),
              from: structuralTarget,
              to: structuralTarget,
              seconds: Type.Integer({ minimum: 1 }),
              why: Type.Optional(Type.String({ minLength: 1 })),
              prerequisite: Type.Optional(Type.String({ minLength: 1 })),
            }),
          ),
        }),
      ),
      profileIds: Type.Optional(Type.Array(NodeId, { uniqueItems: true })),
      points,
    }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("exercise"),
      question: Type.String({ minLength: 1 }),
      answer: Type.String({ minLength: 1 }),
      dueAt: Type.Integer({ minimum: 0, maximum: 8640000000000000 }),
      intervalDays: Type.Integer({ minimum: 0 }),
      attempts: Type.Integer({ minimum: 0 }),
    }),
    object({ ...header, kind: Type.Literal("annotation"), operation: Type.Literal("highlight") }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("marginNote"),
      note: Type.Array(BlockSchema),
    }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("insertBlocks"),
      blocks: Type.Array(InsertedBlockSchema),
    }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("popover"),
      body: Type.Array(BlockSchema),
    }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("gloss"),
      compact: Type.Optional(Type.Literal(true)),
      term: Type.String({ minLength: 1, maxLength: 100 }),
      short: Type.String({ minLength: 1, maxLength: 120 }),
      body: Type.Array(BlockSchema),
      outside: Type.Boolean(),
    }),
    object({
      ...header,
      kind: Type.Literal("annotation"),
      operation: Type.Literal("conversation"),
      author: Type.Literal("reader"),
      trigger: object({ kind: Type.Literal("conversation") }),
      conversationId: ConversationId,
    }),
  ]),
);

const PatchOperationSchema = Type.Union([
  object({ type: Type.Literal("add"), patch: PatchSchema }),
  object({
    type: Type.Literal("remove"),
    patchId: NodeId,
    expected: Type.Optional(PatchSchema),
  }),
  object({
    type: Type.Literal("replace"),
    patch: PatchSchema,
    expected: Type.Optional(PatchSchema),
  }),
  object({ type: Type.Literal("setEnabled"), patchId: NodeId, enabled: Type.Boolean() }),
  object({ type: Type.Literal("setPinned"), patchId: NodeId, pinned: Type.Boolean() }),
]);

/** A transaction. The TypeScript type is the document package's `Transaction`. */
export const TransactionSchema = Type.Unsafe<Transaction>(
  object({ operations: Type.Array(PatchOperationSchema, { minItems: 1, maxItems: 1000 }) }),
);

/**
 * A transaction that a client submits for the layer of the source's version `versionId`.
 * `transactionId` is chosen by the client and unique among its transactions; the service sends it
 * back with the numbered transaction, so the client recognizes its own changes, for example to
 * record them in its undo history.
 */
export const SubmitTransactionRequest = Type.Object({
  versionId: Id,
  transactionId: NodeId,
  transaction: TransactionSchema,
});
export type SubmitTransactionRequest = Static<typeof SubmitTransactionRequest>;

/** The number the service gave an accepted transaction. */
export const SubmitTransactionResponse = Type.Object({
  epoch: Type.String(),
  sequence: Type.Integer({ minimum: 1 }),
});
export type SubmitTransactionResponse = Static<typeof SubmitTransactionResponse>;

/**
 * The body of status 409 for a transaction that was not applied. `transactionRejected` carries the
 * document package's reason for the operation at `operationIndex`. `versionMismatch` means that
 * `versionId` is not the source's current version, whose layer the service holds.
 */
export const TransactionRejection = Type.Union([
  Type.Object({
    error: Type.Literal("transactionRejected"),
    operationIndex: Type.Integer({ minimum: 0 }),
    reason: Type.Unsafe<RejectReason>(Type.Object({ kind: Type.String() })),
  }),
  Type.Object({ error: Type.Literal("versionMismatch"), versionId: Id }),
]);
export type TransactionRejection = Static<typeof TransactionRejection>;

/** A transaction as the service applied it, with its number in the document's sequence. */
export const NumberedTransaction = Type.Object({
  sequence: Type.Integer({ minimum: 1 }),
  transactionId: NodeId,
  transaction: TransactionSchema,
});
export type NumberedTransaction = Static<typeof NumberedTransaction>;

/** The layer of a source version as the service holds it after transaction `sequence`. */
export const LayerSnapshot = Type.Object({
  sourceId: Id,
  versionId: Id,
  epoch: Type.String(),
  /** The number of the last transaction the layer contains, or 0 for none in this epoch. */
  sequence: Type.Integer({ minimum: 0 }),
  layer: Type.Unsafe<PatchLayer>(Type.Object({ patches: Type.Array(Type.Unknown()) })),
});
export type LayerSnapshot = Static<typeof LayerSnapshot>;

/** The patch layer of an earlier version of a source, which no client changes. */
export const VersionLayerResponse = Type.Object({
  versionId: Id,
  layer: Type.Unsafe<PatchLayer>(Type.Object({ patches: Type.Array(Type.Unknown()) })),
});
export type VersionLayerResponse = Static<typeof VersionLayerResponse>;

/**
 * The client's request, over the events connection, to receive the layer of a source and every
 * later transaction of it. `after` names the epoch and the number of the last transaction the
 * client applied, when it already holds a copy, such as after reconnecting.
 */
export const SubscribeLayer = Type.Object({
  type: Type.Literal("subscribeLayer"),
  sourceId: Id,
  after: Type.Optional(
    Type.Object({ epoch: Type.String({ maxLength: 100 }), sequence: Type.Integer({ minimum: 0 }) }),
  ),
});
export type SubscribeLayer = Static<typeof SubscribeLayer>;

/** Ends a subscription, when the client closes the document. */
export const UnsubscribeLayer = Type.Object({
  type: Type.Literal("unsubscribeLayer"),
  sourceId: Id,
});
export type UnsubscribeLayer = Static<typeof UnsubscribeLayer>;

/**
 * The service's messages about a subscribed layer.
 *
 * - `layerSnapshot` answers a subscription without `after`, or with an `after` from another epoch
 *   or so far back that the service no longer holds the transactions after it. The client
 *   replaces its copy.
 * - `layerTransactions` answers a subscription whose `after` the service can continue: it carries
 *   every transaction after it, in order, and may be empty.
 * - `layerTransaction` carries each transaction applied after the answer to the subscription.
 */
export const LayerMessage = Type.Union([
  Type.Object({ type: Type.Literal("layerSnapshot"), snapshot: LayerSnapshot }),
  Type.Object({
    type: Type.Literal("layerTransactions"),
    sourceId: Id,
    versionId: Id,
    epoch: Type.String(),
    transactions: Type.Array(NumberedTransaction),
  }),
  Type.Object({
    type: Type.Literal("layerTransaction"),
    sourceId: Id,
    versionId: Id,
    epoch: Type.String(),
    transaction: NumberedTransaction,
  }),
]);
export type LayerMessage = Static<typeof LayerMessage>;
