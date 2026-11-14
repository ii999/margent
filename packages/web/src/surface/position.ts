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
function walk(leaf: HTMLElement, visit: (node: Text | HTMLElement) => boolean): void {
  const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node !== null) {
    if (isMeasured(node)) {
      if (visit(node)) {
        return;
      }
      // Skip the measured element's own content.
      let next: Node | null = node.nextSibling;
      let parent: Node | null = node.parentNode;
      while (next === null && parent !== null && parent !== leaf) {
        next = parent.nextSibling;
        parent = parent.parentNode;
      }
      if (next === null) {
        return;
      }
      walker.currentNode = next;
      node = next;
      continue;
    }
    if (node instanceof Text && visit(node)) {
      return;
    }
    node = walker.nextNode();
  }
}

/** A DOM range that starts at `offset` in the projection of `leaf`. */
export function rangeAt(leaf: HTMLElement, offset: number): Range {
  const range = document.createRange();
  range.setStart(leaf, 0);
  let count = 0;
  walk(leaf, (current) => {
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
  range.collapse(true);
  return range;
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
