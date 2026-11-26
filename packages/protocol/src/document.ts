/**
 * Opening a document: its outline, the blocks of its chapters, and the reading position.
 *
 * The block tree is the document package's model. The service produces it and the client renders
 * it, so its schema is not checked at the transport; the TypeScript type is the contract.
 */

import type { Chapter, HeadingLevel } from "@interleaf/document";
import { Type, type Static } from "typebox";
import { Id, SourceSummary } from "./library.js";

/** A heading of a chapter, for the table of contents. */
export const OutlineHeading = Type.Object({
  blockId: Type.String(),
  level: Type.Unsafe<HeadingLevel>(Type.Integer({ minimum: 1, maximum: 6 })),
  text: Type.String(),
});
export type OutlineHeading = Static<typeof OutlineHeading>;

export const OutlineChapter = Type.Object({
  id: Type.String(),
  title: Type.String(),
  headings: Type.Array(OutlineHeading),
});
export type OutlineChapter = Static<typeof OutlineChapter>;

/** A location in the source text of a leaf block. */
export const SourcePosition = Type.Object({
  chapterId: Type.String({ minLength: 1 }),
  blockId: Type.String({ minLength: 1 }),
  offset: Type.Integer({ minimum: 0 }),
});
export type SourcePosition = Static<typeof SourcePosition>;

/**
 * A passage that the import scan flagged because it addresses an AI agent and asks it to act: a
 * quotation within a leaf block, or the whole block when `quote` is absent.
 */
export const FlaggedPassage = Type.Object({
  blockId: Type.String({ minLength: 1 }),
  quote: Type.Optional(Type.String({ minLength: 1 })),
});
export type FlaggedPassage = Static<typeof FlaggedPassage>;

/**
 * The document of a source: its latest version's outline and the reading position of the device.
 * `position` is absent when the document has not been read on this device, or when the stored
 * position no longer resolves in this version.
 */
export const DocumentResponse = Type.Object({
  source: SourceSummary,
  chapters: Type.Array(OutlineChapter),
  position: Type.Optional(SourcePosition),
  /** The passages of the version that the import scan flagged. */
  flagged: Type.Array(FlaggedPassage),
});
export type DocumentResponse = Static<typeof DocumentResponse>;

export const ChapterResponse = Type.Object({
  versionId: Id,
  chapter: Type.Unsafe<Chapter>(Type.Object({})),
});
export type ChapterResponse = Static<typeof ChapterResponse>;

/** The passage at the top of the view, which the service stores as an anchor. */
export const PositionRequest = Type.Object({ versionId: Id, position: SourcePosition });
export type PositionRequest = Static<typeof PositionRequest>;

/** The chapter that holds a block, for following a location link or a footnote reference. */
export const LocateResponse = Type.Object({ chapterId: Type.String() });
export type LocateResponse = Static<typeof LocateResponse>;
