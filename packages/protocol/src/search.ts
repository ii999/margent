import { Type, type Static } from "typebox";
import { Id } from "./library.js";

/** Searches a literal phrase in the current library, in one source, or in a particular version. */
export const ReadingSearchRequest = Type.Object(
  {
    query: Type.String({ pattern: "\\S", maxLength: 8192 }),
    sourceId: Type.Optional(Id),
    versionId: Type.Optional(Id),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  { additionalProperties: false, dependentRequired: { versionId: ["sourceId"] } },
);
export type ReadingSearchRequest = Static<typeof ReadingSearchRequest>;

export const ReadingSearchHit = Type.Object({
  kind: Type.Union([Type.Literal("source"), Type.Literal("note"), Type.Literal("explanation")]),
  sourceId: Id,
  sourceTitle: Type.String(),
  versionId: Id,
  /** A saved patch can survive the loss of its original passage in a later version. */
  chapterId: Type.Union([Type.String(), Type.Null()]),
  chapterTitle: Type.String(),
  blockId: Type.String(),
  patchId: Type.Optional(Type.String()),
  /** UTF-16 offset of the match in the original block or in the patch's plain text. */
  offset: Type.Integer({ minimum: 0 }),
  before: Type.String(),
  match: Type.String(),
  after: Type.String(),
});
export type ReadingSearchHit = Static<typeof ReadingSearchHit>;

export const ReadingSearchResponse = Type.Object({
  results: Type.Array(ReadingSearchHit),
  nextOffset: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
});
export type ReadingSearchResponse = Static<typeof ReadingSearchResponse>;
