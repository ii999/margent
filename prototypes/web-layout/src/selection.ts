/**
 * Maps a DOM selection over rendered pages to block coordinates. Every copy of a
 * block carries the block's whole text, so a boundary point inside any copy maps
 * to the same text offset. A point that falls in a copy's clipped-away text is
 * clamped to the range of lines that copy shows, which is what the reader sees.
 */

import { blockText, type Block } from "./chapter";
import { readLineBoxes, TextIndex } from "./lines";

export interface BlockPoint {
  readonly blockId: string;
  readonly offset: number;
  /** True when the DOM point lay in text the copy clips away. */
  readonly clamped: boolean;
}

export interface MappedSelection {
  readonly start: BlockPoint;
  readonly end: BlockPoint;
  /** Set when both ends lie in one block: the selection as one block range. */
  readonly blockRange: { blockId: string; start: number; end: number } | null;
  /** The selected text assembled from the block model. */
  readonly text: string;
  /** `Selection.toString()`, which includes the clipped-away text of each copy. */
  readonly domText: string;
}

function fragmentPoint(wrapper: HTMLElement, node: Node, offset: number): BlockPoint {
  const blockId = wrapper.dataset["blockId"] ?? "";
  const block = wrapper.firstElementChild;
  if (block === null) throw new Error(`Fragment of ${blockId} has no block element`);
  const range = document.createRange();
  range.setStart(block, 0);
  if (block.contains(node)) range.setEnd(node, offset);
  else range.setEnd(block, offset === 0 ? 0 : block.childNodes.length);
  const raw = range.toString().length;
  const start = Number(wrapper.dataset["textStart"]);
  const end = Number(wrapper.dataset["textEnd"]);
  const clampedOffset = Math.min(Math.max(raw, start), end);
  return { blockId, offset: clampedOffset, clamped: clampedOffset !== raw };
}

/**
 * The block point for a DOM boundary point. A point between fragments resolves to
 * the start of the next fragment (`bias: "start"`) or the end of the previous one.
 */
export function blockPointOf(
  root: HTMLElement,
  node: Node,
  offset: number,
  bias: "start" | "end",
): BlockPoint | null {
  const element = node instanceof Element ? node : node.parentElement;
  const wrapper = element?.closest<HTMLElement>(".fragment");
  if (wrapper !== null && wrapper !== undefined) return fragmentPoint(wrapper, node, offset);

  const point = document.createRange();
  point.setStart(node, offset);
  const fragments = Array.from(root.querySelectorAll<HTMLElement>(".fragment"));
  if (bias === "start") {
    const after = fragments.find((fragment) => point.comparePoint(fragment, 0) >= 0);
    if (after === undefined) return null;
    return {
      blockId: after.dataset["blockId"] ?? "",
      offset: Number(after.dataset["textStart"]),
      clamped: true,
    };
  }
  const before = fragments.findLast(
    (fragment) => point.comparePoint(fragment, fragment.childNodes.length) <= 0,
  );
  if (before === undefined) return null;
  return {
    blockId: before.dataset["blockId"] ?? "",
    offset: Number(before.dataset["textEnd"]),
    clamped: true,
  };
}

function textBetween(blocks: readonly Block[], start: BlockPoint, end: BlockPoint): string {
  const first = blocks.findIndex((block) => block.id === start.blockId);
  const last = blocks.findIndex((block) => block.id === end.blockId);
  const parts: string[] = [];
  for (let i = first; i <= last && i >= 0; i++) {
    const block = blocks[i];
    if (block === undefined) continue;
    const text = blockText(block);
    parts.push(text.slice(i === first ? start.offset : 0, i === last ? end.offset : text.length));
  }
  return parts.join("\n");
}

export function mapSelection(root: HTMLElement, blocks: readonly Block[]): MappedSelection | null {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const start = blockPointOf(root, range.startContainer, range.startOffset, "start");
  const end = blockPointOf(root, range.endContainer, range.endOffset, "end");
  if (start === null || end === null) return null;
  return {
    start,
    end,
    blockRange:
      start.blockId === end.blockId
        ? { blockId: start.blockId, start: start.offset, end: end.offset }
        : null,
    text: textBetween(blocks, start, end),
    domText: selection.toString(),
  };
}

/** The DOM caret position under a viewport point, as hit testing resolves it. */
function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const caret = document.caretPositionFromPoint(x, y);
  return caret === null ? null : { node: caret.offsetNode, offset: caret.offset };
}

/** The block point under a viewport point, as hit testing resolves it. */
export function blockPointAt(root: HTMLElement, x: number, y: number): BlockPoint | null {
  const caret = caretAt(x, y);
  if (caret === null) return null;
  return blockPointOf(root, caret.node, caret.offset, "start");
}

export interface ProbePoint {
  readonly x: number;
  readonly y: number;
  readonly expected: BlockPoint | null;
}

/**
 * A viewport point inside a fully visible line of the copy of `blockId` on page
 * `pageIndex`. `line` counts visible lines from the top; negative values count
 * from the bottom. `fraction` places the point along the line's width.
 */
export function probeLine(
  root: HTMLElement,
  pageIndex: number,
  blockId: string,
  line: number,
  fraction: number,
): ProbePoint {
  const wrapper = root.querySelector<HTMLElement>(
    `.page[data-page-index="${String(pageIndex)}"] .fragment[data-block-id="${blockId}"]`,
  );
  const block = wrapper?.firstElementChild;
  if (wrapper === null || block === null || block === undefined) {
    throw new Error(`Block ${blockId} is not rendered on page ${String(pageIndex + 1)}`);
  }
  const clip = wrapper.getBoundingClientRect();
  const lines = readLineBoxes(block).filter(
    (box) => box.top >= clip.top - 0.5 && box.bottom <= clip.bottom + 0.5,
  );
  const box = lines.at(line);
  if (box === undefined) {
    throw new Error(`Visible line ${String(line)} of ${blockId} does not exist`);
  }
  const x = box.left + (box.right - box.left) * fraction;
  const y = (box.top + box.bottom) / 2;
  return { x, y, expected: blockPointAt(root, x, y) };
}

/** Selects from one viewport point to another through the DOM API. */
export function selectBetweenPoints(
  from: { x: number; y: number },
  to: { x: number; y: number },
): void {
  const start = caretAt(from.x, from.y);
  const end = caretAt(to.x, to.y);
  if (start === null || end === null) throw new Error("No caret position at a probe point");
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const selection = window.getSelection();
  if (selection === null) throw new Error("The document has no selection object");
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Selects from a text offset in the copy of `startBlockId` on `startPage` to an
 * offset in the copy of `endBlockId` on `endPage`, through the DOM API.
 */
export function selectByOffsets(
  root: HTMLElement,
  start: { page: number; blockId: string; offset: number },
  end: { page: number; blockId: string; offset: number },
): void {
  const locate = (spec: { page: number; blockId: string; offset: number }) => {
    const block = root.querySelector(
      `.page[data-page-index="${String(spec.page)}"] .fragment[data-block-id="${spec.blockId}"] > .block`,
    );
    if (block === null) {
      throw new Error(`Block ${spec.blockId} is not rendered on page ${String(spec.page + 1)}`);
    }
    return new TextIndex(block).locate(spec.offset);
  };
  const from = locate(start);
  const to = locate(end);
  const range = document.createRange();
  range.setStart(from.node, from.local);
  range.setEnd(to.node, to.local);
  const selection = window.getSelection();
  if (selection === null) throw new Error("The document has no selection object");
  selection.removeAllRanges();
  selection.addRange(range);
}
