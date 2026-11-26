import { describe, expect, it } from "vitest";
import { cuts, pageEnd, pageStart, validStartAt, type ItemGeometry } from "./pagination.js";

const LINE = 20;

/** An item of `count` lines of one leaf, starting at `top`, followed by a gap of `gap`. */
function paragraph(leaf: string, top: number, count: number, heading = false): ItemGeometry {
  return {
    top,
    bottom: top + count * LINE,
    lines: Array.from({ length: count }, (_, index) => ({
      top: top + index * LINE + 2,
      bottom: top + (index + 1) * LINE - 2,
      leaf,
      heading,
      index,
      count,
    })),
    rows: [],
    atoms: [],
  };
}

/** Stacks items with a gap of 10 between them. */
function stack(...items: ((top: number) => ItemGeometry)[]): ItemGeometry[] {
  const result: ItemGeometry[] = [];
  let top = 0;
  for (const make of items) {
    const item = make(top);
    result.push(item);
    top = item.bottom + 10;
  }
  return result;
}

describe("page ends", () => {
  it("ends a page at the lowest valid cut that fits", () => {
    const items = stack(
      (top) => paragraph("a", top, 3),
      (top) => paragraph("b", top, 10),
    );
    // b starts at 70; the page of 150 ends between b's lines 3 and 4 (cut at 70 + 80 = 150).
    expect(pageEnd(cuts(items), 0, 150)).toEqual({ y: 150, forced: false });
  });

  it("keeps two lines of a divided paragraph on each side of the break", () => {
    const items = stack((top) => paragraph("a", top, 5));
    const candidates = cuts(items);
    // One line on the page would be a single line before the break.
    expect(pageEnd(candidates, 0, 30).forced).toBe(true);
    // Four lines would leave one line for the next page, so the page takes three.
    expect(pageEnd(candidates, 0, 85)).toEqual({ y: 60, forced: false });
  });

  it("never ends a page with a heading", () => {
    const items = stack(
      (top) => paragraph("a", top, 2),
      (top) => paragraph("h", top, 1, true),
      (top) => paragraph("b", top, 6),
    );
    // The page could end below the heading (at 80) but not with it: it ends above it (at 50).
    expect(pageEnd(cuts(items), 0, 95)).toEqual({ y: 50, forced: false });
  });

  it("divides a table only between its rows", () => {
    const table: ItemGeometry = {
      top: 0,
      bottom: 300,
      lines: [],
      rows: [50, 100, 150, 200, 250],
      atoms: [],
    };
    expect(pageEnd(cuts([table]), 0, 175)).toEqual({ y: 150, forced: false });
  });

  it("does not cut through an atomic box", () => {
    const item: ItemGeometry = { ...paragraph("a", 0, 10), atoms: [{ top: 45, bottom: 175 }] };
    // The only clean cuts lie above the box or below it.
    expect(pageEnd(cuts([item]), 0, 150)).toEqual({ y: 40, forced: false });
  });

  it("records a forced break when nothing valid fits, and cuts cleanly where it can", () => {
    const items = stack(
      (top) => paragraph("h", top, 3, true),
      (top) => paragraph("b", top, 3),
    );
    // A page of 50 holds two heading lines: the break is forced inside the heading.
    expect(pageEnd(cuts(items), 0, 50)).toEqual({ y: 40, forced: true });
    // A page smaller than one line takes its full height.
    expect(pageEnd(cuts(items), 0, 10)).toEqual({ y: 10, forced: true });
  });
});

describe("page starts", () => {
  it("fills a page upward to end exactly where the next one begins", () => {
    const items = stack(
      (top) => paragraph("a", top, 4),
      (top) => paragraph("b", top, 10),
    );
    const candidates = cuts(items);
    const next = pageEnd(candidates, 0, 150).y;
    const previous = pageStart(candidates, next, 150, 0);
    expect(previous).toEqual({ y: 0, forced: false });
    // From the middle of b, the page before begins at the highest valid cut within its height.
    expect(pageStart(candidates, 270, 150, 0)).toEqual({ y: 130, forced: false });
  });

  it("keeps the break rules when filling upward", () => {
    const items = stack(
      (top) => paragraph("h", top, 1, true),
      (top) => paragraph("b", top, 8),
    );
    const candidates = cuts(items);
    // The cut below the heading is not valid, so a page ending in b reaches up to the heading.
    expect(pageStart(candidates, 110, 120, 0)).toEqual({ y: 0, forced: false });
  });

  it("moves a start that is not valid up to the nearest valid cut", () => {
    const items = stack(
      (top) => paragraph("a", top, 6),
      (top) => paragraph("h", top, 1, true),
      (top) => paragraph("b", top, 4),
    );
    const candidates = cuts(items);
    // The last line of a: the cut above it would leave one line, so the page starts a line higher.
    expect(validStartAt(candidates, 102, 0)).toBe(80);
    // The start of b, right below the heading, moves up to the heading.
    expect(validStartAt(candidates, 160, 0)).toBe(130);
    // A valid cut is kept.
    expect(validStartAt(candidates, 40, 0)).toBe(40);
  });
});
