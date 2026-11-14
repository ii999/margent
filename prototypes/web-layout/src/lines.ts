/**
 * Reading line boxes from the browser's own layout of a block.
 *
 * `Range.getClientRects()` on a text node returns one rectangle per line fragment
 * of that node. The rectangles cover the font's content area (ascent plus
 * descent), not the full line box, so adjacent lines are separated by the
 * half-leading of each. Grouping the rectangles by vertical position yields the
 * lines; the midpoint of the gap between two lines is the line-box boundary when
 * both lines use the same font metrics, and in every case lies between the glyphs
 * of the two lines.
 */

export interface LineBox {
  /** Top of the union of the line's text rectangles. */
  readonly top: number;
  /** Bottom of the union of the line's text rectangles. */
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** Maps text offsets of an element to its text nodes, in document order. */
export class TextIndex {
  readonly nodes: Text[] = [];
  readonly starts: number[] = [];
  readonly length: number;

  constructor(root: Element) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = 0;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!(node instanceof Text)) continue;
      this.nodes.push(node);
      this.starts.push(offset);
      offset += node.data.length;
    }
    this.length = offset;
  }

  /** The text node holding the character at `offset` and the offset inside it. */
  locate(offset: number): { node: Text; local: number } {
    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const start = this.starts[i];
      const node = this.nodes[i];
      if (start !== undefined && node !== undefined && start <= offset) {
        return { node, local: Math.min(offset - start, node.data.length) };
      }
    }
    throw new RangeError(`Text offset ${String(offset)} lies outside the element's text`);
  }

  /** The viewport rectangle of the character at `offset`, or null when it is collapsed. */
  charRect(offset: number, range: Range = document.createRange()): DOMRect | null {
    const { node, local } = this.locate(offset);
    if (local >= node.data.length) return null;
    range.setStart(node, local);
    range.setEnd(node, local + 1);
    for (const rect of range.getClientRects()) {
      if (rect.height > 0) return rect;
    }
    return null;
  }
}

/** Line boxes of `element` in viewport coordinates, top to bottom. */
export function readLineBoxes(element: Element): LineBox[] {
  const rects: DOMRect[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width > 0 && rect.height > 0) rects.push(rect);
    }
  }
  rects.sort((a, b) => a.top - b.top || a.left - b.left);

  const lines: { top: number; bottom: number; left: number; right: number }[] = [];
  for (const rect of rects) {
    const center = (rect.top + rect.bottom) / 2;
    const current = lines.at(-1);
    if (current !== undefined && center >= current.top && center <= current.bottom) {
      current.top = Math.min(current.top, rect.top);
      current.bottom = Math.max(current.bottom, rect.bottom);
      current.left = Math.min(current.left, rect.left);
      current.right = Math.max(current.right, rect.right);
    } else {
      lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
    }
  }
  return lines;
}

/**
 * Vertical cut positions between lines, relative to `origin`: `cuts[0]` is the
 * block's top, `cuts[n]` its bottom, and `cuts[i]` the boundary between line
 * `i - 1` and line `i`.
 */
export function lineCuts(lines: readonly LineBox[], origin: number, height: number): number[] {
  const cuts = [0];
  for (let i = 1; i < lines.length; i++) {
    const above = lines[i - 1];
    const below = lines[i];
    if (above === undefined || below === undefined) continue;
    cuts.push((above.bottom + below.top) / 2 - origin);
  }
  cuts.push(height);
  return cuts;
}

/**
 * Text offset at which each line starts, found by binary search over character
 * rectangles: the first character whose vertical center lies below the cut.
 * Spaces collapsed at a line end have no rectangle and belong to the line above.
 * Returns `lines + 1` offsets; the last one is the text length.
 */
export function lineStartOffsets(index: TextIndex, cutsInViewport: readonly number[]): number[] {
  const range = document.createRange();
  const below = (offset: number, cut: number): boolean => {
    const rect = index.charRect(offset, range);
    return rect !== null && (rect.top + rect.bottom) / 2 > cut;
  };
  const starts = [0];
  for (let line = 1; line < cutsInViewport.length - 1; line++) {
    const cut = cutsInViewport[line];
    if (cut === undefined) continue;
    let lo = starts[line - 1] ?? 0;
    let hi = index.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (below(mid, cut)) hi = mid;
      else lo = mid + 1;
    }
    starts.push(lo);
  }
  starts.push(index.length);
  return starts;
}
