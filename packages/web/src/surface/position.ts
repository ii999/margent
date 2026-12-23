/**
 * Maps offsets in the plain-text projection of a rendered leaf block to places in the view.
 *
 * The text nodes of a leaf block spell out its projection, except inside elements that carry
 * `data-len`: such an element stands for that many characters, and its own text is skipped. See
 * render.ts.
 */

function isMeasured(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.dataset["len"] !== undefined;
}

/** Calls `visit` for each text node and each measured element of `leaf`, in document order. */
function walk(leaf: HTMLElement, visit: (node: Text | HTMLElement) => boolean): boolean {
  const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node !== null) {
    if (isMeasured(node)) {
      if (visit(node)) {
        return true;
      }
      // Skip the measured element's own content.
      let next: Node | null = node.nextSibling;
      let parent: Node | null = node.parentNode;
      while (next === null && parent !== null && parent !== leaf) {
        next = parent.nextSibling;
        parent = parent.parentNode;
      }
      if (next === null) {
        return false;
      }
      walker.currentNode = next;
      node = next;
      continue;
    }
    if (node instanceof Text && visit(node)) {
      return true;
    }
    node = walker.nextNode();
  }
  return false;
}

/** A DOM range that starts at `offset` in the projection of `leaf`. */
export function rangeAt(leaf: HTMLElement, offset: number): Range {
  const range = document.createRange();
  range.setStart(leaf, 0);
  let count = 0;
  const found = walk(leaf, (current) => {
    if (current instanceof Text) {
      if (count + current.length > offset) {
        range.setStart(current, offset - count);
        return true;
      }
      count += current.length;
      return false;
    }
    const length = Number(current.dataset["len"]);
    if (count + length > offset) {
      range.setStartBefore(current);
      return true;
    }
    count += length;
    return false;
  });
  if (!found) range.setStart(leaf, leaf.childNodes.length);
  range.collapse(true);
  return range;
}

/** WebKit includes the paragraph break in a triple-click. The exclusive endpoint can be
 * just inside the next block, even though none of that block's content was selected. */
export function rangeWithinLeaf(leaf: HTMLElement, range: Range): Range | undefined {
  let edge = range.endContainer;
  if (leaf.contains(edge)) return range;
  if (edge === leaf.parentNode) {
    if (edge.childNodes[range.endOffset - 1] !== leaf) return undefined;
  } else {
    if (range.endOffset !== 0) return undefined;
    while (edge.parentNode && !edge.previousSibling) edge = edge.parentNode;
    if (edge.previousSibling !== leaf) return undefined;
  }
  const clipped = range.cloneRange();
  clipped.setEnd(leaf, leaf.childNodes.length);
  return clipped;
}

/** The projected selection includes the full TeX of a formula selected in the view. */
export function selectionOffsets(leaf: HTMLElement, range: Range): { start: number; end: number } {
  return {
    start: offsetAt(leaf, range.startContainer, range.startOffset, "start"),
    end: offsetAt(leaf, range.endContainer, range.endOffset, "end"),
  };
}

function offsetAt(leaf: HTMLElement, node: Node, offset: number, edge: "start" | "end"): number {
  const endpoint = document.createRange();
  endpoint.setStart(node, offset);
  endpoint.collapse(true);
  let count = 0;
  walk(leaf, (current) => {
    if (current === node && current instanceof Text) {
      count += offset;
      return true;
    }
    if (current.contains(node)) {
      if (edge === "end" && current instanceof HTMLElement && current.classList.contains("math")) {
        count += Number(current.dataset["len"]);
      }
      return true;
    }
    const range = document.createRange();
    range.selectNode(current);
    if (range.compareBoundaryPoints(Range.END_TO_START, endpoint) >= 0) return true;
    count += current instanceof Text ? current.length : Number(current.dataset["len"]);
    return false;
  });
  return count;
}

/**
 * The top edge of the line on which `offset` in the projection of `leaf` lies, or undefined when
 * the offset has no box, as in a block that is not displayed.
 */
export function lineTopAt(leaf: HTMLElement, offset: number): number | undefined {
  const range = rangeAt(leaf, offset);
  const { startContainer, startOffset } = range;
  // A collapsed range has no box in some engines, so the range is widened to one character.
  if (startContainer instanceof Text && startOffset < startContainer.length) {
    range.setEnd(startContainer, startOffset + 1);
  } else {
    range.selectNode(startContainer.childNodes[startOffset] ?? startContainer);
  }
  return range.getClientRects()[0]?.top;
}

/**
 * Wraps the part of the projection of `leaf` between `start` and `end` in elements made by
 * `make`, one for each text node and each formula the range covers, and returns them in document
 * order. Each wrapper lies inside the parent of the content it wraps, so a range across cells,
 * rows, or other elements leaves the structure of the block as it was. Separators, line breaks,
 * and controls carry no text in the view and are not wrapped.
 */
export function wrapProjection(
  leaf: HTMLElement,
  start: number,
  end: number,
  make: () => HTMLElement,
): HTMLElement[] {
  // The walk only collects: splitting a text node while the walker is on it would make the walker
  // visit the split-off text as well.
  const parts: { node: Text | HTMLElement; from: number; to: number }[] = [];
  let count = 0;
  walk(leaf, (current) => {
    const length = current instanceof Text ? current.length : Number(current.dataset["len"]);
    const from = Math.max(start, count);
    const to = Math.min(end, count + length);
    if (from < to && (current instanceof Text || current.classList.contains("math")))
      parts.push({ node: current, from: from - count, to: to - count });
    count += length;
    return count >= end;
  });
  const covered = parts.map(({ node, from, to }) => {
    if (!(node instanceof Text)) return node;
    let piece = node;
    if (from > 0) piece = piece.splitText(from);
    if (to - from < piece.length) piece.splitText(to - from);
    return piece;
  });
  return covered.map((node) => {
    const wrapper = make();
    node.replaceWith(wrapper);
    wrapper.append(node);
    return wrapper;
  });
}
