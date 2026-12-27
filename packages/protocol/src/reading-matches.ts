import {
  blockText,
  childBlocks,
  inlineText,
  isLeafBlock,
  type Block,
  type LeafBlock,
  type Patch,
} from "@margent/document";
import type { ReadingSearchHit } from "./search.js";

export interface SearchPassage {
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly text: string;
}

const CONTEXT_CHARS = 65;

/** The same projection is used for both candidate selection and the final literal comparison. */
export function foldSearchText(text: string): string {
  // The round trip unifies case variants including µ/μ and ß/ẞ. Ordinary sigma also matches
  // the word-final spelling. An expanded spelling keeps its original range in the result.
  return text.toLowerCase().toUpperCase().toLowerCase().replaceAll("ς", "σ");
}

export function* searchLeaves(blocks: readonly Block[]): Generator<LeafBlock> {
  for (const block of blocks) {
    if (isLeafBlock(block)) yield block;
    else yield* searchLeaves(childBlocks(block));
  }
}

function blocksText(blocks: readonly Block[]): string {
  return Array.from(searchLeaves(blocks), blockText).join("\n");
}

export function annotationText(patch: Patch): string | undefined {
  if (patch.author === "reader") {
    return patch.operation === "marginNote" ? blocksText(patch.note) : undefined;
  }
  if (!patch.pinned) return undefined;
  switch (patch.operation) {
    case "marginNote":
      return blocksText(patch.note);
    case "insertBlocks":
      return blocksText(patch.blocks);
    case "popover":
      return blocksText(patch.body);
    case "gloss":
      return [patch.term, patch.short, blocksText(patch.body)].join("\n");
    case "rewrite":
      return inlineText(patch.replacement);
    case "exercise":
      return [patch.question, patch.answer].join("\n");
    case "detail":
    case "trace":
    case "overview":
    case "argument":
    case "guide":
      return patch.points.map(({ text }) => text).join("\n");
    case "layout":
      return [patch.name, ...patch.groups.map((group) => group.name)].filter(Boolean).join("\n");
    case "reorder":
      return [patch.anchor, ...patch.following].map(({ quote }) => quote).join("\n");
    case "highlight":
      return undefined;
  }
}

type SearchItem = Pick<
  ReadingSearchHit,
  "kind" | "blockId" | "patchId" | "chapterId" | "chapterTitle"
> & { text: string };

export function* searchableItems<T extends SearchPassage>(
  passages: ReadonlyMap<string, T>,
  patches: readonly Patch[],
  include: (passage: T) => boolean = () => true,
): Generator<SearchItem> {
  const annotations = new Map<string, SearchItem[]>();
  for (const patch of patches) {
    const text = annotationText(patch);
    if (!text) continue;
    const blockId = patch.anchor.blockId;
    const passage = passages.get(blockId);
    const item: SearchItem = {
      kind: patch.author === "reader" ? "note" : "explanation",
      text,
      blockId,
      patchId: patch.id,
      chapterId: passage?.chapterId ?? null,
      chapterTitle: passage?.chapterTitle ?? "",
    };
    const items = annotations.get(blockId);
    if (items === undefined) annotations.set(blockId, [item]);
    else items.push(item);
  }
  for (const [blockId, passage] of passages) {
    if (include(passage)) {
      yield {
        kind: "source",
        blockId,
        text: passage.text,
        chapterId: passage.chapterId,
        chapterTitle: passage.chapterTitle,
      };
    }
    const items = annotations.get(blockId);
    if (items !== undefined) {
      yield* items;
      annotations.delete(blockId);
    }
  }
  for (const items of annotations.values()) yield* items;
}

function* occurrences(text: string, query: string): Generator<{ start: number; end: number }> {
  const folded = foldSearchText(text);
  let raw: Map<number, number> | undefined;
  if (folded.length !== text.length) {
    // Unicode lowercasing can expand a character, for example İ. Navigation and excerpts
    // always use offsets in the original text and never select half an expansion.
    raw = new Map([[0, 0]]);
    let start = 0,
      mapped = 0;
    for (const char of text) {
      start += char.length;
      mapped += foldSearchText(char).length;
      raw.set(mapped, start);
    }
  }
  let from = 0;
  for (;;) {
    const index = folded.indexOf(query, from);
    if (index < 0) return;
    const end = index + query.length;
    const first = raw ? raw.get(index) : index;
    const last = raw ? raw.get(end) : end;
    if (first !== undefined && last !== undefined) {
      yield { start: first, end: last };
      from = end;
    } else {
      from = index + 1;
    }
  }
}

/** Search one ordered set of original passages and their saved annotations. */
export function* readingMatches(
  source: Pick<ReadingSearchHit, "sourceId" | "versionId" | "sourceTitle">,
  items: Iterable<SearchItem>,
  phrase: string,
): Generator<ReadingSearchHit> {
  if (!phrase) return;
  for (const { text, ...location } of items) {
    for (const { start, end } of occurrences(text, phrase)) {
      yield {
        ...location,
        ...source,
        offset: start,
        before:
          (start > CONTEXT_CHARS ? "…" : "") +
          text.slice(Math.max(0, start - CONTEXT_CHARS), start),
        match: text.slice(start, end),
        after:
          text.slice(end, end + CONTEXT_CHARS) + (text.length > end + CONTEXT_CHARS ? "…" : ""),
      };
    }
  }
}
