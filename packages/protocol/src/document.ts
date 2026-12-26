/**
 * Opening a document: its outline, the blocks of its chapters, and the reading position.
 *
 * The block tree is the document package's model. The service produces it and the client renders
 * it, so its schema is not checked at the transport; the TypeScript type is the contract.
 */

import {
  blockText,
  childBlocks,
  isLeafBlock,
  type Block,
  type Chapter,
  type HeadingLevel,
} from "@margent/document";
import { Type, type Static } from "typebox";
import { CODE_LANGUAGES, CodeLanguageSchema, isRuleCandidate, type CodeLanguage } from "./rules.js";
import { AssetName, Id, SourceSummary } from "./library.js";

/** A heading of a chapter, for the table of contents. */
export const OutlineHeading = Type.Object({
  blockId: Type.String(),
  level: Type.Unsafe<HeadingLevel>(Type.Integer({ minimum: 1, maximum: 6 })),
  text: Type.String(),
  /** A nested heading belongs to its container and cannot move separately. */
  nested: Type.Optional(Type.Literal(true)),
});
export type OutlineHeading = Static<typeof OutlineHeading>;

export const OutlineChapter = Type.Object({
  id: Type.String(),
  title: Type.String(),
  /** For a Markdown file set, the file's POSIX path relative to the content root. */
  path: Type.Optional(Type.String()),
  headings: Type.Array(OutlineHeading),
  firstTextBlockId: Type.Optional(Type.String()),
  imageStart: Type.Optional(Type.Object({ blockId: Type.String(), asset: AssetName })),
  /** A reader-defined label on the projected outline. */
  group: Type.Optional(Type.String()),
  showAllHeadings: Type.Optional(Type.Boolean()),
  /** Navigation and size estimates for chapters whose body the client has not requested. */
  blockIds: Type.Array(Type.String()),
  characters: Type.Integer({ minimum: 0 }),
  substitution: Type.Boolean(),
  gloss: Type.Boolean(),
  codeTranslation: Type.Array(CodeLanguageSchema),
});
export type OutlineChapter = Static<typeof OutlineChapter>;

/** The outline contains no body text apart from the headings shown in the contents. */
export function outlineOf(chapter: Chapter): OutlineChapter {
  const headings: OutlineHeading[] = [];
  const blockIds: string[] = [];
  let firstTextBlockId: string | undefined;
  let imageStart: OutlineChapter["imageStart"];
  let characters = 0;
  let substitution = false;
  let gloss = false;
  const languages = new Set<CodeLanguage>();
  const visit = (blocks: readonly Block[], inNote: boolean): void => {
    for (const block of blocks) {
      blockIds.push(block.id);
      if (!isLeafBlock(block)) {
        visit(childBlocks(block), inNote || block.type === "footnote");
        continue;
      }
      if (!imageStart && block.type === "figure" && block.asset)
        imageStart = { blockId: block.id, asset: block.asset };
      const text = blockText(block);
      characters += text.length;
      if (firstTextBlockId === undefined && text.trim()) firstTextBlockId = block.id;
      if (!inNote && block.type === "heading")
        headings.push({
          blockId: block.id,
          level: block.level,
          text,
          ...(blocks !== chapter.blocks && { nested: true as const }),
        });
      substitution ||= isRuleCandidate(block, { kind: "substitution" });
      gloss ||= isRuleCandidate(block, { kind: "gloss", subjects: ["terms"] });
      if (block.type === "codeListing")
        for (const language of Object.keys(CODE_LANGUAGES) as CodeLanguage[])
          if (isRuleCandidate(block, { kind: "codeTranslation", language }))
            languages.add(language);
    }
  };
  visit(chapter.blocks, false);
  return {
    id: chapter.id,
    title: chapter.title,
    ...(chapter.path === undefined ? {} : { path: chapter.path }),
    headings,
    ...(firstTextBlockId && { firstTextBlockId }),
    ...(!firstTextBlockId && imageStart && { imageStart }),
    blockIds,
    characters,
    substitution,
    gloss,
    codeTranslation: [...languages],
  };
}

/** If this addition is still visible, resume there before falling back to the source. */
export const ArrangementPosition = Type.Object(
  {
    patchId: Type.String({ minLength: 1 }),
    point: Type.Integer({ minimum: 0 }),
    offset: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type ArrangementPosition = Static<typeof ArrangementPosition>;

/** A location in the source text of a leaf block. */
export const SourcePosition = Type.Object({
  chapterId: Type.String({ minLength: 1 }),
  blockId: Type.String({ minLength: 1 }),
  offset: Type.Integer({ minimum: 0 }),
  arrangement: Type.Optional(ArrangementPosition),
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
 * The document of a source: a version's outline and the reading position of the device. The
 * document of a source is its latest version; an earlier version is read by its ID and has no
 * position. `position` is absent when the document has not been read on this device, or when the
 * stored position no longer resolves in this version.
 */
export const DocumentResponse = Type.Object({
  source: SourceSummary,
  /** The version the outline belongs to: the latest one, or the earlier one that was asked for. */
  versionId: Id,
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

/**
 * The chapter that holds a block, for following a location link or a footnote reference, and the
 * version it belongs to. A block of an earlier version is found as well, for the passage a
 * detached patch referred to.
 */
export const LocateResponse = Type.Object({ chapterId: Type.String(), versionId: Id });
export type LocateResponse = Static<typeof LocateResponse>;
