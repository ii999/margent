import type { Anchor, DetailLevel } from "@margent/document";
import { Type, type Static } from "typebox";
import { AnchorSchema } from "./layer.js";
import { Id, SessionId } from "./library.js";
import { SourcePosition } from "./document.js";

const target = Type.String({ minLength: 1, maxLength: 200 });

export const ReadingIntent = Type.Union([
  Type.Object({
    kind: Type.Literal("practice"),
    chapterId: target,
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
    kind: Type.Literal("guide"),
    scope: Type.Union([Type.Literal("chapter"), Type.Literal("document")]),
    chapterId: target,
    lensId: Type.Optional(Id),
    goal: Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" }),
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
  transactionId: target,
  intent: Type.Union([ReadingIntent, SuggestionIntent]),
  readerLanguage: Type.String({ minLength: 2, maxLength: 35 }),
  position: Type.Optional(SourcePosition),
  readingSession: Type.Optional(SessionId),
});
export type ReadingRequest = Static<typeof ReadingRequest>;

export interface Suggestion {
  readonly anchor: Anchor;
  readonly explanation?: string;
}
export type ReadingResult =
  | { readonly kind: "suggestion"; readonly offer?: Suggestion }
  | { readonly kind: "applied"; readonly patchId: string; readonly anchor: Anchor }
  | {
      readonly kind: "failed";
      readonly reason:
        | "provider"
        | "cutOff"
        | "invalidAnswer"
        | "noEvidence"
        | "scope"
        | "context"
        | "cancelled"
        | "conflict"
        | "limit";
    };

export type DetailChoice = DetailLevel | "original";
