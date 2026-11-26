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
 */

/** A line of text of one leaf block, in the coordinates of the measured run of items. */
export interface LineGeometry {
  readonly top: number;
  readonly bottom: number;
  /** The leaf block the line belongs to. */
  readonly leaf: string;
  readonly heading: boolean;
  /** The line's index among the lines of its leaf, and the number of those lines. */
  readonly index: number;
  readonly count: number;
}

export interface ItemGeometry {
  readonly top: number;
  readonly bottom: number;
  /** The lines of running text in the item, top to bottom. Lines inside tables are left out. */
  readonly lines: readonly LineGeometry[];
  /** The tops of the rows of the item's tables after their first row. */
  readonly rows: readonly number[];
  /** Boxes that no cut may cross. */
  readonly atoms: readonly { readonly top: number; readonly bottom: number }[];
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

/** Every cut of a run of items, ordered by position. */
export function cuts(items: readonly ItemGeometry[]): Cut[] {
  const result: Cut[] = [];
  const atoms = items.flatMap((item) => item.atoms);
  const clean = (y: number): boolean =>
    atoms.every((atom) => atom.bottom <= y + EPSILON || atom.top >= y - EPSILON);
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
