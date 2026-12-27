import {
  blockText,
  childBlocks,
  isLeafBlock,
  type Block,
  type Chapter,
  type Heading,
  type LeafBlock,
} from "./model.js";
import type { Anchor, DetailScope, OrderTarget, OrderSequence } from "./patch.js";
import { selectorFor, trimRange } from "./quote.js";

/** Half-open top-level block ranges. Headings inside lists, notes and quotations stay with them. */
export interface Section {
  readonly heading: Heading;
  readonly start: number;
  readonly end: number;
  readonly children: readonly Section[];
}

export interface ChapterStructure {
  readonly roots: readonly Section[];
  readonly byHeading: ReadonlyMap<string, Section>;
  readonly siblings: ReadonlyMap<string, readonly Section[]>;
}

export function sectionsOf(chapter: Chapter): ChapterStructure {
  interface OpenSection {
    heading: Heading;
    start: number;
    end: number;
    children: Section[];
  }
  const roots: Section[] = [];
  const stack: OpenSection[] = [];
  const byHeading = new Map<string, Section>();
  const siblings = new Map<string, Section[]>();
  for (const [start, heading] of chapter.blocks.entries()) {
    if (heading.type !== "heading") continue;
    while (stack.length) {
      const previous = stack.at(-1);
      if (!previous || previous.heading.level < heading.level) break;
      previous.end = start;
      stack.pop();
    }
    const peers = stack.at(-1)?.children ?? roots;
    const section: OpenSection = { heading, start, end: chapter.blocks.length, children: [] };
    peers.push(section);
    stack.push(section);
    byHeading.set(heading.id, section);
    siblings.set(heading.id, peers);
  }
  return { roots, byHeading, siblings };
}

export function* leavesOf(blocks: readonly Block[]): IterableIterator<LeafBlock> {
  for (const block of blocks) {
    if (isLeafBlock(block)) yield block;
    else yield* leavesOf(childBlocks(block));
  }
}

/** Structural targets always refer to the source, independently of any active text rewrite. */
export function blockAnchor(block: LeafBlock): Anchor | undefined {
  const text = blockText(block);
  const range = trimRange(text, { start: 0, end: text.length });
  return range.end === range.start ? undefined : { blockId: block.id, ...selectorFor(text, range) };
}

export function chapterAnchor(chapter: Chapter): Anchor | undefined {
  for (const block of leavesOf(chapter.blocks)) {
    const anchor = blockAnchor(block);
    if (anchor) return anchor;
  }
  return undefined;
}

/** EPUBs may split a single contents title such as "V: Applications" across two blocks. */
export function chapterTitleLength(chapter: Pick<Chapter, "title" | "blocks">): number {
  const [lead, subtitle] = chapter.blocks;
  if (lead?.type !== "heading") return 0;
  const heading = blockText(lead);
  if (heading === chapter.title) return 1;
  return subtitle?.type === "paragraph" && heading + ": " + blockText(subtitle) === chapter.title
    ? 2
    : 0;
}

/** Moving a cover must not require invented text or make its image a reading citation. */
export function chapterOrderAnchor(chapter: Chapter): OrderTarget | undefined {
  const text = chapterAnchor(chapter);
  if (text) return text;
  for (const block of leavesOf(chapter.blocks)) {
    if (block.type === "figure" && block.asset)
      return { blockId: block.id, quote: "", figureAsset: block.asset };
  }
  return undefined;
}

/** A moved descendant starts its own section, even when it has the same destination. */
export function sectionBody(
  blocks: readonly Block[],
  { start, end }: Pick<Section, "start" | "end">,
  omitted?: ReadonlySet<string>,
): readonly Block[] {
  const body = blocks.slice(start, end);
  if (!omitted?.size) return body;
  let skip: number | undefined;
  return body.filter((block, i) => {
    if (i > 0 && block.type === "heading" && (skip === undefined || block.level <= skip))
      skip = omitted.has(block.id) ? block.level : undefined;
    return skip === undefined;
  });
}

/** Returns the actual source range for a structurally valid target. */
export function unitBlocks(
  chapter: Chapter,
  scope: DetailScope,
  blockId: string,
): readonly Block[] | undefined {
  if (scope === "chapter")
    return chapterAnchor(chapter)?.blockId === blockId ? chapter.blocks : undefined;
  if (scope === "section") {
    const section = sectionsOf(chapter).byHeading.get(blockId);
    return section && chapter.blocks.slice(section.start, section.end);
  }
  for (const block of leavesOf(chapter.blocks)) {
    if (block.id === blockId) return block.type === "paragraph" ? [block] : undefined;
  }
  return undefined;
}

/**
 * A partial permutation names the slots that participate. Items it does not name, including
 * sections added in a later edition, retain their slots. Invalid permutations move nothing.
 */
export function permute<T>(siblings: readonly T[], order: readonly T[]): readonly T[] | undefined {
  if (order.length < 2) return undefined;
  const selected = new Set(order);
  if (selected.size !== order.length) return undefined;
  let index = 0;
  const result = siblings.map((item) => (selected.has(item) ? (order[index++] ?? item) : item));
  return index === order.length ? result : undefined;
}

export function reorderTargets(patch: OrderSequence): readonly OrderTarget[] {
  return [patch.anchor, ...patch.following];
}
