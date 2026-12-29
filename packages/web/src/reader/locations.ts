import {
  blockText,
  childBlocks,
  createAnchor,
  isLeafBlock,
  resolveAnchor,
  type Anchor,
  type Block,
  type Chapter,
  type PatchLayer,
  type SourceVersion,
} from "@margent/document";
import type { SourcePosition } from "@margent/protocol";

/** Where a block is in its chapter: its position among the blocks of the same container. */
export interface BlockLocation {
  readonly chapter: Chapter;
  readonly siblings: readonly Block[];
  readonly index: number;
}

export function indexLocations(source: SourceVersion | undefined): Map<string, BlockLocation> {
  const locations = new Map<string, BlockLocation>();
  function visit(chapter: Chapter, siblings: readonly Block[]) {
    for (const [index, block] of siblings.entries()) {
      locations.set(block.id, { chapter, siblings, index });
      if (!isLeafBlock(block)) visit(chapter, childBlocks(block));
    }
  }
  for (const chapter of source?.chapters ?? []) visit(chapter, chapter.blocks);
  return locations;
}

interface Bookmark {
  sourceId: string;
  position: SourcePosition;
  anchor?: Anchor;
  relativeOffset?: number;
  screenOffset?: number;
}
// Each browser window owns its history, including while it displays the library.
let history: Bookmark[] = [];
export const historyFor = (sourceId: string) =>
  history.filter((entry) => entry.sourceId === sourceId);
export function remember(
  sourceId: string,
  position: SourcePosition,
  screenOffset: number | undefined,
  source: SourceVersion,
  layer: PatchLayer,
  block: Block | undefined,
) {
  const entry: Bookmark = {
    sourceId,
    position,
    ...(screenOffset !== undefined && { screenOffset }),
  };
  if (block && isLeafBlock(block)) {
    const text = blockText(block);
    const start = Math.max(0, Math.min(position.offset, text.length - 1));
    const result = createAnchor(source, layer, {
      blockId: block.id,
      start,
      end: Math.min(text.length, start + 32),
    });
    if (result.ok) {
      entry.anchor = result.value.anchor;
      entry.relativeOffset = position.offset - result.value.range.start;
    }
  }
  history = [...history, entry].slice(-50);
  return historyFor(sourceId);
}
export function forgetBookmark(entry: Bookmark): Bookmark[] {
  history = history.filter((item) => item !== entry);
  return historyFor(entry.sourceId);
}
export function bookmarkPosition(entry: Bookmark, source: SourceVersion, layer: PatchLayer) {
  const resolved = entry.anchor && resolveAnchor(source, layer, entry.anchor);
  return resolved?.ok
    ? { ...entry.position, offset: resolved.value.start + (entry.relativeOffset ?? 0) }
    : entry.position;
}
