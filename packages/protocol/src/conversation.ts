import { Type, type Static, type TSchema } from "typebox";
import { SourcePosition } from "./document.js";
import { AnchorSchema, BlockSchema } from "./layer.js";
import { ConversationId, Id, SessionId } from "./library.js";
import { PreviewView } from "./reading-view.js";
import { LanguageTag } from "./rules.js";

function object<Properties extends Record<string, TSchema>>(properties: Properties) {
  return Type.Object(properties, { additionalProperties: false });
}

export const ConversationMessageId = Type.String({ minLength: 1, maxLength: 200 });
const PatchId = Type.String({ minLength: 1, maxLength: 200 });
const ReaderText = Type.String({ minLength: 1, maxLength: 8000 });
const ScopeKind = Type.Union([Type.Literal("passage"), Type.Literal("global")]);

export const ConversationScope = Type.Union([
  object({ kind: Type.Literal("passage"), anchor: AnchorSchema }),
  object({ kind: Type.Literal("global") }),
]);
export type ConversationScope = Static<typeof ConversationScope>;

/** An agent result to include as the first message of a passage conversation. */
export const ConversationSeed = Type.Union([
  object({
    kind: Type.Literal("operation"),
    operationId: Type.String({ minLength: 1, maxLength: 100 }),
  }),
  object({ kind: Type.Literal("patch"), patchId: PatchId }),
]);
export type ConversationSeed = Static<typeof ConversationSeed>;

export const StartConversationRequest = object({
  versionId: Id,
  scope: ConversationScope,
  message: ReaderText,
  seed: Type.Optional(ConversationSeed),
  position: Type.Optional(SourcePosition),
  /** The reader's UI language tag, used when the message language is ambiguous. */
  readerLanguage: Type.Optional(LanguageTag),
  /** The window's reading session, in which the service counts the question for measurement. */
  readingSession: Type.Optional(SessionId),
});
export type StartConversationRequest = Static<typeof StartConversationRequest>;

export const StartConversationResponse = object({
  conversationId: ConversationId,
  messageId: ConversationMessageId,
});
export type StartConversationResponse = Static<typeof StartConversationResponse>;

export const SendConversationMessageRequest = object({
  versionId: Id,
  message: ReaderText,
  position: Type.Optional(SourcePosition),
  /** The reader's UI language tag, used when the message language is ambiguous. */
  readerLanguage: Type.Optional(LanguageTag),
  /** The window's reading session, in which the service counts the question for measurement. */
  readingSession: Type.Optional(SessionId),
});
export type SendConversationMessageRequest = Static<typeof SendConversationMessageRequest>;

export const SendConversationMessageResponse = object({ messageId: ConversationMessageId });
export type SendConversationMessageResponse = Static<typeof SendConversationMessageResponse>;

export const AllowConversationItemRequest = object({
  itemId: Type.String({ minLength: 1, maxLength: 200 }),
});
export type AllowConversationItemRequest = Static<typeof AllowConversationItemRequest>;

export const AllowConversationItemResponse = object({ body: Type.Array(BlockSchema) });
export type AllowConversationItemResponse = Static<typeof AllowConversationItemResponse>;

/** Why a conversation message was refused before any model call. */
export const ConversationRejection = Type.Union([
  object({ error: Type.Literal("noCredential") }),
  object({ error: Type.Literal("versionMismatch"), versionId: Id }),
  object({ error: Type.Literal("anchorUnresolved") }),
  object({ error: Type.Literal("notFound") }),
  object({ error: Type.Literal("busy") }),
]);
export type ConversationRejection = Static<typeof ConversationRejection>;

const conversationHeader = {
  id: ConversationId,
  scope: ScopeKind,
  patchId: Type.Optional(PatchId),
  passageUnavailable: Type.Optional(Type.Literal(true)),
};

export const ConversationSummary = object({
  ...conversationHeader,
  passagePending: Type.Optional(Type.Literal(true)),
  title: Type.String({ maxLength: 80 }),
  createdAt: Type.Number(),
  updatedAt: Type.Number(),
  messageCount: Type.Integer({ minimum: 0 }),
});
export type ConversationSummary = Static<typeof ConversationSummary>;

/** The source's passage and global conversations, newest first. */
export const ListConversationsResponse = object({
  conversations: Type.Array(ConversationSummary),
});
export type ListConversationsResponse = Static<typeof ListConversationsResponse>;

const readerMessage = {
  id: ConversationMessageId,
  role: Type.Literal("reader"),
  text: ReaderText,
  answerId: Type.Optional(ConversationMessageId),
};

const agentMessage = {
  id: ConversationMessageId,
  role: Type.Literal("agent"),
  text: Type.String(),
  body: Type.Array(BlockSchema),
};

const messageMetadata = {
  createdAt: Type.Number(),
  /** The session has summarized this message. It remains visible to the reader. */
  compacted: Type.Optional(Type.Literal(true)),
};

const AgentConversationMessage = object({ ...agentMessage, ...messageMetadata });

export const ConversationMessage = Type.Union([
  object({ ...readerMessage, ...messageMetadata }),
  AgentConversationMessage,
]);
export type ConversationMessage = Static<typeof ConversationMessage>;

export const ConversationResponse = object({
  ...conversationHeader,
  messages: Type.Array(ConversationMessage),
  running: Type.Optional(
    object({
      messageId: ConversationMessageId,
      text: Type.String(),
      views: Type.Optional(Type.Array(PreviewView)),
    }),
  ),
});
export type ConversationResponse = Static<typeof ConversationResponse>;

/** The payload of one record in a writer's conversation log, before clock and writer metadata. */
export const ConversationRecord = Type.Union([
  object({
    kind: Type.Literal("started"),
    scope: ScopeKind,
    patchId: Type.Optional(PatchId),
    pending: Type.Optional(Type.Literal(true)),
  }),
  object({ kind: Type.Literal("anchored") }),
  object({ kind: Type.Literal("message"), ...readerMessage }),
  object({ kind: Type.Literal("message"), ...agentMessage }),
  object({
    kind: Type.Literal("messageChanged"),
    id: ConversationMessageId,
    body: Type.Array(BlockSchema),
  }),
  object({
    kind: Type.Literal("compacted"),
    summary: Type.String(),
    keptFrom: ConversationMessageId,
    summarizedIds: Type.Optional(Type.Array(ConversationMessageId)),
  }),
  /**
   * Trust provenance for an agent message or compaction summary, stored in its own record so
   * older clients with `additionalProperties: false` skip it without dropping answers or summaries.
   */
  object({
    kind: Type.Literal("provenance"),
    target: Type.Union([Type.Literal("message"), Type.Literal("compacted")]),
    targetId: ConversationMessageId,
    untrusted: Type.Boolean(),
  }),
  object({ kind: Type.Literal("deleted") }),
]);
export type ConversationRecord = Static<typeof ConversationRecord>;

export const ConversationOutcome = Type.Union([
  object({ kind: Type.Literal("answered"), message: AgentConversationMessage }),
  object({
    kind: Type.Literal("failed"),
    reason: Type.Union([
      Type.Literal("noCredential"),
      Type.Literal("provider"),
      /** The agent's annotation was refused repeatedly, so its turn was stopped. */
      Type.Literal("annotationRejected"),
      Type.Literal("internal"),
    ]),
    message: Type.Optional(Type.String()),
  }),
  object({ kind: Type.Literal("cancelled") }),
]);
export type ConversationOutcome = Static<typeof ConversationOutcome>;

const answer = {
  conversationId: ConversationId,
  messageId: ConversationMessageId,
};

/** Conversation events carried by the events connection. */
export const ConversationEvent = Type.Union([
  object({
    type: Type.Literal("conversationChanged"),
    sourceId: Id,
    conversationId: ConversationId,
  }),
  object({
    type: Type.Literal("conversationOutput"),
    ...answer,
    offset: Type.Integer({ minimum: 0 }),
    text: Type.String(),
    views: Type.Optional(Type.Array(PreviewView)),
  }),
  object({
    type: Type.Literal("conversationEnded"),
    ...answer,
    outcome: ConversationOutcome,
  }),
  object({
    type: Type.Literal("navigate"),
    sourceId: Id,
    ...answer,
    kind: Type.Union([Type.Literal("preview"), Type.Literal("jump")]),
    target: object({ blockId: Type.String({ minLength: 1 }) }),
  }),
  object({
    type: Type.Literal("conversationPopover"),
    sourceId: Id,
    /** The version whose passage the popover explains. */
    versionId: Id,
    operationId: Type.String({ minLength: 1, maxLength: 100 }),
    anchor: AnchorSchema,
    body: Type.Array(BlockSchema),
  }),
]);
export type ConversationEvent = Static<typeof ConversationEvent>;
