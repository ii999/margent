/**
 * The rules by which the paginated view ends a page, as a function of the geometry of the content
 * that is displayed. The geometry is read from the browser's layout by page-view.ts; this module
 * touches no DOM, so its rules can be tested on their own.
 *
 * A cut is a vertical position at which one page ends and the next begins. It lies at the top of
 * an item, in the gap between two lines of text, or between two rows of a table. A cut is clean
 * when no atomic box, such as a control or an image, spans it, and valid when it is clean and
 * keeps the break rules: a divided leaf keeps at least two lines on each side, and the content
 * above a cut does not end with a heading.
 *
 * An open comparison shows the original and the rewrite of a block side by side. A cut through it
 * lies in a gap that the lines of both texts share.
 *
 * A generated view is an atomic box that lies between the lines of a note as a block of its own,
 * so a page can also end above it, and below it where the note goes on.
 */

/** A vertical extent, in the coordinates of the measured run of items. */
export interface Extent {
  readonly top: number;
  readonly bottom: number;
}

/** A line of text of one leaf block. */
export interface LineGeometry extends Extent {
  /** The leaf block the line belongs to. */
  readonly leaf: string;
  readonly heading: boolean;
  /** The line's index among the lines of its leaf, and the number of those lines. */
  readonly index: number;
  readonly count: number;
}

/** An open comparison of a rewritten block with its original. */
export interface ComparisonGeometry extends Extent {
  /** The lines or table rows of each text, top to bottom. A comparison in a view has none. */
  readonly texts: readonly (readonly Extent[])[];
  /** The positions after the comparison's top at which its next part begins. */
  readonly parts: readonly number[];
}

export interface ItemGeometry extends Extent {
  /** The lines of running text in the item, top to bottom. Lines inside tables are left out. */
  readonly lines: readonly LineGeometry[];
  /** The tops of the rows of the item's tables after their first row. */
  readonly rows: readonly number[];
  /** Boxes that no cut may cross. */
  readonly atoms: readonly Extent[];
  readonly comparisons: readonly ComparisonGeometry[];
  /** The generated views in the item, top to bottom. Each one is also an atomic box. */
  readonly views: readonly Extent[];
}

export interface Cut {
  readonly y: number;
  /** Whether no atomic box spans the cut. */
  readonly clean: boolean;
  /** Whether the cut is clean and keeps the break rules. */
  readonly valid: boolean;
}

export interface PageEnd {
  readonly y: number;
  /** Whether no valid cut existed and the page breaks a rule. */
  readonly forced: boolean;
}

const MIN_LINES = 2;
/** Distances below this many pixels count as equal, for the rounding of layout units. */
const EPSILON = 0.5;
/**
 * The part of a line's box that a cut beside it may cross. The box reaches past the glyphs, and
 * the boxes of two typefaces on one line differ slightly.
 */
const LINE_SLACK = 0.15;

/** The cuts through a comparison and at its edges. `clean` judges a cut against atomic boxes. */
function comparisonCuts(
  comparison: ComparisonGeometry,
  item: ItemGeometry,
  headingAbove: boolean,
  clean: (y: number) => boolean,
): Cut[] {
  const { top, bottom, texts, parts } = comparison;
  const result: Cut[] = [{ y: top, clean: clean(top), valid: clean(top) && !headingAbove }];
  for (const y of parts) result.push({ y, clean: clean(y), valid: clean(y) });
  for (const text of texts) {
    for (let index = 1; index < text.length; index += 1) {
      const above = text[index - 1];
      const below = text[index];
      if (above === undefined || below === undefined) continue;
      const middle = (above.bottom + below.top) / 2;
      const sides = texts.map((lines) => {
        const split = lines.findIndex((line) => (line.top + line.bottom) / 2 > middle);
        return split === -1 ? lines.length : split;
      });
      // The gap that every text has here.
      const start = Math.max(...texts.map((lines, i) => lines[(sides[i] ?? 0) - 1]?.bottom ?? top));
      const end = Math.min(...texts.map((lines, i) => lines[sides[i] ?? 0]?.top ?? bottom));
      const y = (start + end) / 2;
      const crossed = texts.some((lines) =>
        lines.some((line) => {
          const slack = (line.bottom - line.top) * LINE_SLACK + EPSILON;
          return line.top + slack < y && line.bottom - slack > y;
        }),
      );
      if (crossed) continue;
      const free = clean(y);
      const rules = texts.every((lines, i) => {
        const split = sides[i] ?? 0;
        const rest = lines.length - split;
        return split === 0 || rest === 0 || (split >= MIN_LINES && rest >= MIN_LINES);
      });
      result.push({ y, clean: free, valid: free && rules });
    }
  }
  // The end of a top-level block is the top of the next item.
  if (item.lines.some((line) => line.top >= bottom - EPSILON))
    result.push({ y: bottom, clean: clean(bottom), valid: clean(bottom) });
  return result;
}

/** The cuts above and below the views of an item, except at the item's own edges. */
function viewCuts(item: ItemGeometry, clean: (y: number) => boolean): Cut[] {
  const result: Cut[] = [];
  for (const [index, view] of item.views.entries()) {
    const start = item.views[index - 1]?.bottom ?? item.top;
    const end = item.views[index + 1]?.top ?? item.bottom;
    const above = item.lines.filter(
      (line) => line.top >= start - EPSILON && line.bottom <= view.top + EPSILON,
    );
    if (index > 0 || above.length > 0) {
      const free = clean(view.top);
      result.push({ y: view.top, clean: free, valid: free && above.at(-1)?.heading !== true });
    }
    // The controls of a note that ends with a view stay with it.
    if (item.lines.some((line) => line.top >= view.bottom - EPSILON && line.top < end)) {
      const free = clean(view.bottom);
      result.push({ y: view.bottom, clean: free, valid: free });
    }
  }
  return result;
}

/** Every cut of a run of items, ordered by position. */
export function cuts(items: readonly ItemGeometry[]): Cut[] {
  const result: Cut[] = [];
  const atoms = items.flatMap((item) => item.atoms);
  const comparisons = items.flatMap((item) => item.comparisons);
  const outside = (boxes: readonly Extent[], y: number): boolean =>
    boxes.every((box) => box.bottom <= y + EPSILON || box.top >= y - EPSILON);
  const clean = (y: number): boolean => outside(atoms, y) && outside(comparisons, y);
  let lastLine: LineGeometry | undefined;
  for (const [index, item] of items.entries()) {
    if (index > 0) {
      const free = clean(item.top);
      result.push({ y: item.top, clean: free, valid: free && lastLine?.heading !== true });
    }
    const lines = item.lines;
    for (let line = 1; line < lines.length; line += 1) {
      const above = lines[line - 1];
      const below = lines[line];
      if (above === undefined || below === undefined) continue;
      const y = (above.bottom + below.top) / 2;
      const rules =
        above.leaf === below.leaf
          ? above.index + 1 >= MIN_LINES && below.count - below.index >= MIN_LINES
          : !above.heading;
      const free = clean(y);
      result.push({ y, clean: free, valid: free && rules });
    }
    for (const row of item.rows) {
      const above = lines.filter((line) => line.bottom <= row + EPSILON).at(-1) ?? lastLine;
      const free = clean(row);
      result.push({ y: row, clean: free, valid: free && above?.heading !== true });
    }
    for (const comparison of item.comparisons) {
      const above =
        lines.filter((line) => line.bottom <= comparison.top + EPSILON).at(-1) ?? lastLine;
      result.push(
        ...comparisonCuts(comparison, item, above?.heading === true, (y) => outside(atoms, y)),
      );
    }
    result.push(...viewCuts(item, clean));
    lastLine = lines.at(-1) ?? lastLine;
  }
  return result.sort((a, b) => a.y - b.y);
}

/**
 * The end of a page that begins at `start` and holds at most `height` pixels: the lowest valid cut
 * within the page, else the lowest clean one, else the page's full height.
 */
export function pageEnd(candidates: readonly Cut[], start: number, height: number): PageEnd {
  const limit = start + height + EPSILON;
  const within = candidates.filter((cut) => cut.y > start + EPSILON && cut.y <= limit);
  const valid = within.filter((cut) => cut.valid).at(-1);
  if (valid !== undefined) return { y: valid.y, forced: false };
  const clean = within.filter((cut) => cut.clean).at(-1);
  return { y: clean?.y ?? start + height, forced: true };
}

/**
 * The start of the page that ends at `end` and holds at most `height` pixels: the highest valid
 * cut within it, else the highest clean one, else the page's full height above `end`. The top of
 * the chapter, `first`, is always a valid start; pass `-Infinity` when the run begins later.
 */
export function pageStart(
  candidates: readonly Cut[],
  end: number,
  height: number,
  first: number,
): PageEnd {
  const limit = end - height - EPSILON;
  const within = [{ y: first, clean: true, valid: true }, ...candidates].filter(
    (cut) => cut.y < end - EPSILON && cut.y >= limit,
  );
  const valid = within.find((cut) => cut.valid);
  if (valid !== undefined) return { y: valid.y, forced: false };
  const clean = within.find((cut) => cut.clean);
  return { y: clean?.y ?? Math.max(first, end - height), forced: true };
}

/**
 * The valid cut nearest above or at `y`, where a page that should begin at `y` begins, so that
 * the passage at `y` is on the page: the top of the run when no valid cut lies above it.
 */
export function validStartAt(candidates: readonly Cut[], y: number, first: number): number {
  const above = candidates.filter((cut) => cut.valid && cut.y <= y + EPSILON).at(-1);
  return above?.y ?? first;
}
