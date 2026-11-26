// Context assembly: the text of a document that a model call receives.
//
// The text forms a stable prefix that providers cache between calls: the whole document when it
// fits, otherwise the table of contents and the chapter of the selection. Short operations use the
// chapter of the selection alone, which keeps them fast. For a source marked as fiction, the prefix
// ends at the last chapter boundary before the reading position, so answers reveal nothing from
// later chapters, and the part of the current chapter already read follows outside the prefix, so
// the prefix changes only when the reader finishes a chapter.

import { createHash } from "node:crypto";
import {
  blockText,
  childBlocks,
  isLeafBlock,
  type Block,
  type Chapter,
  type LeafBlock,
  type SourceVersion,
} from "@interleaf/document";

/** The share of the model's context window that the document prefix may take. */
const PREFIX_SHARE = 0.6;
/** The number of blocks before and after the selection's block that are always included. */
const SURROUNDING_BLOCKS = 3;

export interface ContextRequest {
  readonly sourceId: string;
  readonly source: SourceVersion;
  readonly title: string;
  readonly fiction: boolean;
  /** The leaf block of the selection. */
  readonly selectionBlockId: string;
  /** The leaf block of the reader's position, when the client reported one. */
  readonly positionBlockId?: string;
  /** `chapter` for short operations, `document` for those that may need the whole text. */
  readonly scope: "chapter" | "document";
  readonly contextWindow: number;
}

export interface AssembledContext {
  /** The text of the document that forms the cached prefix. */
  readonly prefix: string;
  /** For fiction, the part of the current chapter already read; otherwise empty. */
  readonly readSoFar: string;
  /** The blocks around the selection. */
  readonly surrounding: string;
  /** Identifies calls with the same prefix, for providers that cache by session. */
  readonly cacheKey: string;
}

interface Leaf {
  readonly chapterIndex: number;
  readonly block: LeafBlock;
}

/** A rough count of tokens: a token per four Latin characters and per character of other scripts. */
export function estimateTokens(text: string): number {
  let latin = 0;
  let other = 0;
  for (const character of text) {
    if (character.charCodeAt(0) < 0x2000) latin += 1;
    else other += 1;
  }
  return Math.ceil(latin / 4) + other;
}

export function assembleContext(request: ContextRequest): AssembledContext {
  const { source } = request;
  const leaves = leavesOf(source.chapters);
  const selection = leaves.findIndex((leaf) => leaf.block.id === request.selectionBlockId);
  if (selection === -1) {
    throw new Error(`Block ${request.selectionBlockId} is not a leaf block of the source.`);
  }
  const position =
    request.positionBlockId === undefined
      ? -1
      : leaves.findIndex((leaf) => leaf.block.id === request.positionBlockId);
  // The reader has read at least as far as the selection.
  const lastRead = Math.max(selection, position);
  const selectionChapter = leaves[selection]?.chapterIndex ?? 0;
  const readChapter = leaves[lastRead]?.chapterIndex ?? selectionChapter;

  // The chapters the prefix covers in full, and the leaves of the current chapter that follow it.
  let fullChapters: number[];
  let readSoFar: Leaf[] = [];
  if (request.fiction) {
    const finished = range(readChapter);
    fullChapters =
      request.scope === "chapter"
        ? finished.filter((index) => index === selectionChapter)
        : finished;
    readSoFar = leaves.filter(
      (leaf, index) => leaf.chapterIndex === readChapter && index <= lastRead,
    );
    if (request.scope === "chapter" && selectionChapter !== readChapter) readSoFar = [];
  } else {
    fullChapters = request.scope === "chapter" ? [selectionChapter] : range(source.chapters.length);
  }

  const budget = request.contextWindow * PREFIX_SHARE;
  let prefix = renderChapters(source.chapters, fullChapters);
  let mode = `${request.scope}:${fullChapters.join(",")}`;
  if (estimateTokens(prefix) + estimateTokens(renderLeaves(readSoFar)) > budget) {
    // The text does not fit: the table of contents of the part the reader may see, and the
    // selection's chapter, cut around the selection if even that is too long.
    const contents = request.fiction
      ? renderContents(source.chapters, leaves.slice(0, lastRead + 1), range(readChapter + 1))
      : renderContents(source.chapters, leaves, range(source.chapters.length));
    const chapterLeaves = leaves.filter(
      (leaf, index) =>
        leaf.chapterIndex === selectionChapter && (!request.fiction || index <= lastRead),
    );
    const remaining = budget - estimateTokens(contents);
    prefix = `${contents}\n\n${renderLeaves(fitAround(chapterLeaves, request.selectionBlockId, remaining))}`;
    readSoFar = [];
    mode = `contents:${String(selectionChapter)}`;
  }

  const surrounding = leaves.slice(
    Math.max(0, selection - SURROUNDING_BLOCKS),
    request.fiction
      ? Math.min(lastRead + 1, selection + SURROUNDING_BLOCKS + 1)
      : selection + SURROUNDING_BLOCKS + 1,
  );
  return {
    prefix,
    readSoFar: renderLeaves(readSoFar),
    surrounding: renderLeaves(surrounding),
    cacheKey: createHash("sha256")
      .update(`${request.sourceId}/${source.id}/${mode}`)
      .digest("hex")
      .slice(0, 32),
  };
}

function range(length: number): number[] {
  return Array.from({ length }, (_, index) => index);
}

function leavesOf(chapters: readonly Chapter[]): Leaf[] {
  const leaves: Leaf[] = [];
  const visit = (chapterIndex: number, blocks: readonly Block[]): void => {
    for (const block of blocks) {
      if (isLeafBlock(block)) leaves.push({ chapterIndex, block });
      else visit(chapterIndex, childBlocks(block));
    }
  };
  chapters.forEach((chapter, index) => {
    visit(index, chapter.blocks);
  });
  return leaves;
}

/** The leaves nearest the selection that fit in `budget` tokens, in document order. */
function fitAround(leaves: readonly Leaf[], blockId: string, budget: number): Leaf[] {
  const center = Math.max(
    0,
    leaves.findIndex((leaf) => leaf.block.id === blockId),
  );
  let start = center;
  let end = center + 1;
  let used = estimateTokens(renderLeaves(leaves.slice(start, end)));
  for (let grew = true; grew;) {
    grew = false;
    for (const candidate of [start - 1, end]) {
      const leaf = leaves[candidate];
      if (leaf === undefined) continue;
      const cost = estimateTokens(renderLeaf(leaf.block));
      if (used + cost > budget) continue;
      used += cost;
      if (candidate < start) start = candidate;
      else end = candidate + 1;
      grew = true;
    }
  }
  return leaves.slice(start, end);
}

function renderChapters(chapters: readonly Chapter[], indexes: readonly number[]): string {
  return indexes
    .map((index) => {
      const chapter = chapters[index];
      if (chapter === undefined) return "";
      return `<chapter title="${attribute(chapter.title)}">\n${renderLeaves(
        leavesOf([chapter]),
      )}\n</chapter>`;
    })
    .join("\n\n");
}

/** The titles of the chapters at `indexes` with the headings among `leaves`. */
function renderContents(
  chapters: readonly Chapter[],
  leaves: readonly Leaf[],
  indexes: readonly number[],
): string {
  const lines = indexes.flatMap((index) => {
    const chapter = chapters[index];
    if (chapter === undefined) return [];
    const headings = leaves.flatMap(({ chapterIndex, block }) =>
      chapterIndex === index && block.type === "heading"
        ? [`${"  ".repeat(block.level)}[${block.id}] ${blockText(block)}`]
        : [],
    );
    return [`- ${chapter.title}`, ...headings];
  });
  return `<contents>\n${lines.join("\n")}\n</contents>`;
}

function renderLeaves(leaves: readonly Leaf[]): string {
  return leaves.map((leaf) => renderLeaf(leaf.block)).join("\n");
}

/** One block as the model reads it: its ID in brackets, then its text. */
export function renderLeaf(block: LeafBlock): string {
  const text = blockText(block);
  switch (block.type) {
    case "heading":
      return `[${block.id}] ${"#".repeat(block.level)} ${text}`;
    case "codeListing":
      return `[${block.id}]\n\`\`\`${block.language ?? ""}\n${text}\n\`\`\``;
    case "formula":
      return `[${block.id}] $$${text}$$`;
    default:
      return `[${block.id}] ${text}`;
  }
}

function attribute(text: string): string {
  return text.replaceAll('"', "&quot;");
}
