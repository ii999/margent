import type { DetailLevel } from "@margent/document";
import { Type, type Static } from "typebox";
import { AnchorSchema } from "./layer.js";
import { Id, SessionId } from "./library.js";
import { SourcePosition } from "./document.js";

const target = Type.String({ minLength: 1, maxLength: 200 });

const chapterIds = Type.Array(target, { minItems: 1, uniqueItems: true });
const guidance = {
  kind: Type.Literal("guide"),
  lensId: Type.Optional(Id),
  minutes: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  goal: Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" }),
};

export const ReadingIntent = Type.Union([
  Type.Object({ kind: Type.Literal("overview"), chapterIds }),
  Type.Object({ kind: Type.Literal("argument"), scope: Type.Literal("chapters"), chapterIds }),
  Type.Object({ ...guidance, scope: Type.Literal("chapters"), chapterIds }),
  Type.Object({ kind: Type.Literal("trace"), selection: AnchorSchema }),
  Type.Object({
    kind: Type.Literal("argument"),
    scope: Type.Literal("selection"),
    selection: AnchorSchema,
  }),
  Type.Object({
    kind: Type.Literal("argument"),
    scope: Type.Union([Type.Literal("chapter"), Type.Literal("section")]),
    blockId: target,
  }),
  Type.Object({
    kind: Type.Literal("practice"),
    chapterId: target,
    chapterIds: Type.Optional(chapterIds),
    selection: Type.Optional(AnchorSchema),
  }),
  Type.Object({
    kind: Type.Literal("restate"),
    chapterId: target,
    selection: AnchorSchema,
    text: Type.String({ minLength: 1, maxLength: 20000, pattern: "\\S" }),
  }),
  Type.Object({
    kind: Type.Literal("detail"),
    scope: Type.Union([
      Type.Literal("paragraph"),
      Type.Literal("section"),
      Type.Literal("chapter"),
    ]),
    blockId: target,
    level: Type.Union([Type.Literal("summary"), Type.Literal("expanded")]),
  }),
  Type.Object({
    ...guidance,
    scope: Type.Union([Type.Literal("chapter"), Type.Literal("document")]),
    chapterId: target,
  }),
]);
export type ReadingIntent = Static<typeof ReadingIntent>;

export const SuggestionIntent = Type.Object({
  kind: Type.Literal("assist"),
  blockId: target,
  selection: Type.Optional(AnchorSchema),
  reason: Type.Union([
    Type.Literal("pause"),
    Type.Literal("reread"),
    Type.Literal("selection"),
    Type.Literal("skipping"),
  ]),
});
export type SuggestionIntent = Static<typeof SuggestionIntent>;
export const ReadingRequest = Type.Object({
  versionId: Id,
  /** Chosen by the client. It names the task, and the transaction that commits its result. */
  transactionId: target,
  intent: Type.Union([ReadingIntent, SuggestionIntent]),
  readerLanguage: Type.String({ minLength: 2, maxLength: 35 }),
  position: Type.Optional(SourcePosition),
  readingSession: Type.Optional(SessionId),
});
export type ReadingRequest = Static<typeof ReadingRequest>;

export const Suggestion = Type.Object({
  anchor: AnchorSchema,
  explanation: Type.Optional(Type.String()),
});
export type Suggestion = Static<typeof Suggestion>;

export const ReadingResult = Type.Union([
  Type.Object({ kind: Type.Literal("suggestion"), offer: Type.Optional(Suggestion) }),
  Type.Object({ kind: Type.Literal("applied"), patchId: Type.String(), anchor: AnchorSchema }),
  Type.Object({
    kind: Type.Literal("failed"),
    reason: Type.Union([
      Type.Literal("provider"),
      Type.Literal("cutOff"),
      Type.Literal("invalidAnswer"),
      Type.Literal("noEvidence"),
      Type.Literal("scope"),
      Type.Literal("context"),
      Type.Literal("cancelled"),
      Type.Literal("conflict"),
      Type.Literal("limit"),
      /** The service failed. Its log has the details. */
      Type.Literal("internal"),
    ]),
  }),
]);
export type ReadingResult = Static<typeof ReadingResult>;

/** The messages about reading tasks, sent to the windows that subscribe to the source. */
export const ReadingTaskMessage = Type.Union([
  /** Counts validated source batches. No draft or personal goal leaves the requesting operation. */
  Type.Object({
    type: Type.Literal("readingProgress"),
    sourceId: Id,
    versionId: Id,
    transactionId: Type.String(),
    completed: Type.Integer({ minimum: 0 }),
    total: Type.Integer({ minimum: 1 }),
  }),
  /** A reading task ended. A change it committed precedes this message. */
  Type.Object({
    type: Type.Literal("readingEnded"),
    sourceId: Id,
    transactionId: Type.String(),
    result: ReadingResult,
  }),
  /**
   * Sent after the service answers a subscription to the layer, and after the last progress of
   * each running task: the tasks still running and the results of tasks that ended recently. A
   * task in neither list is unknown to the service, as after a restart, and will not end.
   */
  Type.Object({
    type: Type.Literal("readingTasksReplayed"),
    sourceId: Id,
    running: Type.Array(Type.String()),
    ended: Type.Array(Type.Object({ transactionId: Type.String(), result: ReadingResult })),
  }),
]);
export type ReadingTaskMessage = Static<typeof ReadingTaskMessage>;

export type DetailChoice = DetailLevel | "original";
