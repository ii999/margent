/**
 * A paginator that places blocks on fixed-size pages and divides a text block
 * that does not fit at a line boundary. Line boundaries come from the browser's
 * layout of each block in a hidden galley of the page's content width. A divided
 * block is rendered whole on every page it appears on, inside a wrapper that clips
 * it to that page's lines.
 */

import { type Block, type BlockKind, blockText } from "./chapter";
import { lineCuts, lineStartOffsets, readLineBoxes, TextIndex } from "./lines";

export interface PageSpec {
  readonly fontSize: number;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly padding: number;
}

export interface BlockGeometry {
  readonly id: string;
  readonly kind: BlockKind;
  readonly divisible: boolean;
  readonly height: number;
  readonly marginTop: number;
  readonly marginBottom: number;
  readonly lineCount: number;
  /** `lineCount + 1` vertical cuts relative to the block's top. */
  readonly cuts: readonly number[];
  /** `lineCount + 1` text offsets at which each line starts; the last is the text length. */
  readonly lineStarts: readonly number[];
  /** The block's computed line height in px. */
  readonly lineHeight: number;
  /** Largest difference between a cut and the multiple of the line height it should equal. */
  readonly cutDeviation: number;
  /** Smallest vertical gap between the text rectangles of adjacent lines. */
  readonly minLineGap: number;
}

export interface Position {
  readonly blockIndex: number;
  readonly line: number;
}

export interface Fragment {
  readonly blockIndex: number;
  readonly blockId: string;
  readonly firstLine: number;
  /** Exclusive. */
  readonly endLine: number;
  readonly spaceBefore: number;
  readonly clipTop: number;
  readonly height: number;
  readonly textStart: number;
  readonly textEnd: number;
}

export interface PageModel {
  readonly index: number;
  readonly fragments: readonly Fragment[];
  readonly usedHeight: number;
  /** Why the page breaks a rule, when no compliant break existed; otherwise null. */
  readonly forcedReason: string | null;
}

export interface Pagination {
  readonly spec: PageSpec;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly anchor: Position;
  readonly geometry: readonly BlockGeometry[];
  readonly pages: readonly PageModel[];
}

const EPSILON = 0.01;
const MIN_LINES_PER_PART = 2;

export function contentBox(spec: PageSpec): { width: number; height: number } {
  return { width: spec.pageWidth - 2 * spec.padding, height: spec.pageHeight - 2 * spec.padding };
}

/** Applies the page spec to the reader root as CSS custom properties. */
export function applySpec(root: HTMLElement, spec: PageSpec): void {
  const content = contentBox(spec);
  root.style.setProperty("--font-size", `${String(spec.fontSize)}px`);
  root.style.setProperty("--page-width", `${String(spec.pageWidth)}px`);
  root.style.setProperty("--page-height", `${String(spec.pageHeight)}px`);
  root.style.setProperty("--page-padding", `${String(spec.padding)}px`);
  root.style.setProperty("--content-width", `${String(content.width)}px`);
  root.style.setProperty("--content-height", `${String(content.height)}px`);
}

export function renderBlock(block: Block): HTMLElement {
  const tag = block.kind === "heading1" ? "h1" : block.kind === "heading2" ? "h2" : "p";
  const element = document.createElement(tag);
  element.className = `block block-${block.kind}`;
  element.dataset["blockId"] = block.id;
  if (block.lang !== undefined) element.lang = block.lang;
  for (const inline of block.inlines) {
    if (inline.style === undefined) {
      element.append(inline.text);
    } else {
      const span = document.createElement(inline.style);
      span.textContent = inline.text;
      element.append(span);
    }
  }
  return element;
}

/** Lays out every block in the galley and reads its height, margins and lines. */
export function measureGalley(galley: HTMLElement, blocks: readonly Block[]): BlockGeometry[] {
  galley.replaceChildren(...blocks.map(renderBlock));
  const geometry: BlockGeometry[] = [];
  for (const [i, element] of Array.from(galley.children).entries()) {
    const block = blocks[i];
    if (block === undefined) throw new Error(`Galley element ${String(i)} has no block`);
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const lines = readLineBoxes(element);
    const cuts = lineCuts(lines, box.top, box.height);
    const lineStarts = lineStartOffsets(
      new TextIndex(element),
      cuts.map((cut) => cut + box.top),
    );
    const lineHeight = Number.parseFloat(style.lineHeight);
    let cutDeviation = 0;
    for (let line = 1; line < lines.length; line++) {
      cutDeviation = Math.max(cutDeviation, Math.abs((cuts[line] ?? 0) - line * lineHeight));
    }
    let minLineGap = Number.POSITIVE_INFINITY;
    for (let line = 1; line < lines.length; line++) {
      const above = lines[line - 1];
      const below = lines[line];
      if (above !== undefined && below !== undefined) {
        minLineGap = Math.min(minLineGap, below.top - above.bottom);
      }
    }
    if (blockText(block).length !== (lineStarts.at(-1) ?? -1)) {
      throw new Error(`Block ${block.id}: rendered text differs from the model text`);
    }
    geometry.push({
      id: block.id,
      kind: block.kind,
      divisible: block.kind === "paragraph",
      height: box.height,
      marginTop: Number.parseFloat(style.marginTop),
      marginBottom: Number.parseFloat(style.marginBottom),
      lineCount: lines.length,
      cuts,
      lineStarts,
      lineHeight,
      cutDeviation,
      minLineGap: Number.isFinite(minLineGap) ? minLineGap : 0,
    });
  }
  return geometry;
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`Index ${String(index)} is out of range`);
  return item;
}

function makeFragment(
  geometry: readonly BlockGeometry[],
  blockIndex: number,
  firstLine: number,
  endLine: number,
  spaceBefore: number,
): Fragment {
  const block = at(geometry, blockIndex);
  const clipTop = at(block.cuts, firstLine);
  const bottom = at(block.cuts, endLine);
  return {
    blockIndex,
    blockId: block.id,
    firstLine,
    endLine,
    spaceBefore,
    clipTop,
    height: bottom - clipTop,
    textStart: at(block.lineStarts, firstLine),
    textEnd: at(block.lineStarts, endLine),
  };
}

/**
 * Fills one page starting at `start`. Returns the page and the position at which
 * the next page starts, or null at the end of the chapter.
 *
 * Rules: a divided paragraph keeps at least two lines on each side of a break; a
 * heading is not the last block of a page; on an empty page a block is placed even
 * when a rule cannot be met, and the page is marked as forced.
 */
export function fillPage(
  geometry: readonly BlockGeometry[],
  start: Position,
  contentHeight: number,
  index: number,
): { page: PageModel; next: Position | null } {
  const fragments: Fragment[] = [];
  let used = 0;
  let next: Position | null = null;
  let forcedReason: string | null = null;

  for (let blockIndex = start.blockIndex; blockIndex < geometry.length; blockIndex++) {
    const block = at(geometry, blockIndex);
    const firstLine = blockIndex === start.blockIndex ? start.line : 0;
    const previous = blockIndex > 0 ? geometry[blockIndex - 1] : undefined;
    const space =
      fragments.length === 0 || previous === undefined
        ? 0
        : Math.max(previous.marginBottom, block.marginTop);
    const top = at(block.cuts, firstLine);
    const rest = block.height - top;

    if (used + space + rest <= contentHeight + EPSILON) {
      fragments.push(makeFragment(geometry, blockIndex, firstLine, block.lineCount, space));
      used += space + rest;
      continue;
    }

    let take = 0;
    const available = contentHeight - used - space;
    const remaining = block.lineCount - firstLine;
    let fit = 0;
    while (fit < remaining && at(block.cuts, firstLine + fit + 1) - top <= available + EPSILON) {
      fit++;
    }
    if (block.divisible) {
      take = Math.min(fit, remaining - MIN_LINES_PER_PART);
      if (take < MIN_LINES_PER_PART) take = 0;
    }
    if (take === 0 && fragments.length === 0) {
      // Nothing compliant fits on an empty page: place what fits, at least one line.
      take = Math.max(1, Math.min(fit, block.divisible ? remaining - 1 : remaining));
      forcedReason = `Block ${block.id} has no compliant break on an empty page`;
    }
    if (take > 0) {
      fragments.push(makeFragment(geometry, blockIndex, firstLine, firstLine + take, space));
      used += space + at(block.cuts, firstLine + take) - top;
    }
    next =
      firstLine + take < block.lineCount
        ? { blockIndex, line: firstLine + take }
        : blockIndex + 1 < geometry.length
          ? { blockIndex: blockIndex + 1, line: 0 }
          : null;
    break;
  }

  // Keep a heading with the block that follows it.
  if (next !== null) {
    while (fragments.length > 1) {
      const last = at(fragments, fragments.length - 1);
      if (at(geometry, last.blockIndex).kind === "paragraph") break;
      fragments.pop();
      used -= last.spaceBefore + last.height;
      next = { blockIndex: last.blockIndex, line: 0 };
    }
    const only = fragments.length === 1 ? fragments[0] : undefined;
    if (only !== undefined && at(geometry, only.blockIndex).kind !== "paragraph") {
      forcedReason ??= `Heading ${only.blockId} leaves no room for two lines of the next block`;
    }
  }

  return { page: { index, fragments, usedHeight: used, forcedReason }, next };
}

/** Paginates forward from `anchor` to the end of the chapter. */
export function paginate(
  geometry: readonly BlockGeometry[],
  spec: PageSpec,
  anchor: Position,
): Pagination {
  const content = contentBox(spec);
  const pages: PageModel[] = [];
  let position: Position | null = anchor;
  while (position !== null) {
    const { page, next } = fillPage(geometry, position, content.height, pages.length);
    if (page.fragments.length === 0) {
      throw new Error(`Page ${String(pages.length)} received no content`);
    }
    pages.push(page);
    position = next;
  }
  return {
    spec,
    contentWidth: content.width,
    contentHeight: content.height,
    anchor,
    geometry,
    pages,
  };
}

/** Renders the given pages of a pagination into `container`. */
export function renderPages(
  container: HTMLElement,
  pagination: Pagination,
  blocks: readonly Block[],
  pageIndices: readonly number[],
): void {
  const pages = pageIndices.map((pageIndex) => {
    const model = at(pagination.pages, pageIndex);
    const page = document.createElement("section");
    page.className = "page";
    page.dataset["pageIndex"] = String(pageIndex);
    const content = document.createElement("div");
    content.className = "page-content";
    for (const fragment of model.fragments) {
      const wrapper = document.createElement("div");
      const divided =
        fragment.endLine - fragment.firstLine <
        at(pagination.geometry, fragment.blockIndex).lineCount;
      wrapper.className = divided ? "fragment divided" : "fragment";
      wrapper.dataset["blockId"] = fragment.blockId;
      wrapper.dataset["firstLine"] = String(fragment.firstLine);
      wrapper.dataset["endLine"] = String(fragment.endLine);
      wrapper.dataset["textStart"] = String(fragment.textStart);
      wrapper.dataset["textEnd"] = String(fragment.textEnd);
      wrapper.style.height = `${String(fragment.height)}px`;
      wrapper.style.marginTop = `${String(fragment.spaceBefore)}px`;
      const element = renderBlock(at(blocks, fragment.blockIndex));
      // A negative margin moves the block's layout position, not only its painting,
      // so WebKit's selection painting and hit testing agree with what is shown.
      element.style.marginTop = `${String(-fragment.clipTop)}px`;
      wrapper.append(element);
      content.append(wrapper);
    }
    const folio = document.createElement("footer");
    folio.className = "folio";
    folio.textContent = String(pageIndex + 1);
    page.append(content, folio);
    return page;
  });
  container.replaceChildren(...pages);
}

export interface LineViolation {
  readonly page: number;
  readonly blockId: string;
  readonly line: number;
  readonly lineTop: number;
  readonly lineBottom: number;
  readonly clipTop: number;
  readonly clipBottom: number;
}

export interface PageChecks {
  /** Lines that cross a clip edge on some page. */
  readonly partialLines: LineViolation[];
  /** Lines that are fully visible on no page or on more than one. */
  readonly coverageErrors: { blockId: string; line: number; visibleCount: number }[];
  /** Copies whose rendered line count differs from the galley's. */
  readonly lineCountMismatches: {
    page: number;
    blockId: string;
    galleyLines: number;
    pageLines: number;
  }[];
  /** Pages whose fragments are taller than the content box. */
  readonly overfullPages: number[];
  /** Divided parts with fewer than two lines. */
  readonly widowOrphanViolations: { page: number; blockId: string; lines: number }[];
  /** Pages that end with a heading although a compliant break existed. */
  readonly headingAtPageEnd: number[];
  readonly forcedPages: { page: number; reason: string }[];
  readonly anchorRespected: boolean;
}

/**
 * Checks the rendered pages against the browser's layout: every line of every
 * rendered copy is either fully inside or fully outside its clip, and each line of
 * each block is fully visible on exactly one page. A line's extent is the union of
 * its text rectangles, which cover the fonts' full ascent and descent.
 */
export function checkRenderedPages(container: HTMLElement, pagination: Pagination): PageChecks {
  const partialLines: LineViolation[] = [];
  const lineCountMismatches: PageChecks["lineCountMismatches"] = [];
  const visible = new Map<string, number[]>();
  const geometryById = new Map(pagination.geometry.map((block) => [block.id, block]));
  const tolerance = 0.5;

  for (const pageElement of container.querySelectorAll<HTMLElement>(".page")) {
    const pageIndex = Number(pageElement.dataset["pageIndex"]);
    const pageRect = pageElement.getBoundingClientRect();
    for (const wrapper of pageElement.querySelectorAll<HTMLElement>(".fragment")) {
      const blockId = wrapper.dataset["blockId"] ?? "";
      const block = wrapper.firstElementChild;
      const geometry = geometryById.get(blockId);
      if (block === null || geometry === undefined) continue;
      // Only a divided block is clipped; a whole block is bounded by its page.
      const clipRect = wrapper.classList.contains("divided")
        ? wrapper.getBoundingClientRect()
        : pageRect;
      const clipTop = Math.max(clipRect.top, pageRect.top);
      const clipBottom = Math.min(clipRect.bottom, pageRect.bottom);
      const lines = readLineBoxes(block);
      if (lines.length !== geometry.lineCount) {
        lineCountMismatches.push({
          page: pageIndex,
          blockId,
          galleyLines: geometry.lineCount,
          pageLines: lines.length,
        });
      }
      const counts = visible.get(blockId) ?? new Array<number>(geometry.lineCount).fill(0);
      visible.set(blockId, counts);
      for (const [line, box] of lines.entries()) {
        const inside = box.top >= clipTop - tolerance && box.bottom <= clipBottom + tolerance;
        const outside = box.bottom <= clipTop + tolerance || box.top >= clipBottom - tolerance;
        if (inside) {
          counts[line] = (counts[line] ?? 0) + 1;
        } else if (!outside) {
          partialLines.push({
            page: pageIndex,
            blockId,
            line,
            lineTop: box.top,
            lineBottom: box.bottom,
            clipTop,
            clipBottom,
          });
        }
      }
    }
  }

  const coverageErrors: PageChecks["coverageErrors"] = [];
  const firstBlock = pagination.anchor.blockIndex;
  for (const geometry of pagination.geometry.slice(firstBlock)) {
    const counts = visible.get(geometry.id);
    for (let line = 0; line < geometry.lineCount; line++) {
      const count = counts?.[line] ?? 0;
      if (count !== 1) coverageErrors.push({ blockId: geometry.id, line, visibleCount: count });
    }
  }

  const overfullPages: number[] = [];
  const widowOrphanViolations: PageChecks["widowOrphanViolations"] = [];
  const headingAtPageEnd: number[] = [];
  for (const page of pagination.pages) {
    if (page.usedHeight > pagination.contentHeight + EPSILON) overfullPages.push(page.index);
    for (const fragment of page.fragments) {
      const block = at(pagination.geometry, fragment.blockIndex);
      const lines = fragment.endLine - fragment.firstLine;
      const divided = lines < block.lineCount;
      if (divided && lines < MIN_LINES_PER_PART) {
        widowOrphanViolations.push({ page: page.index, blockId: block.id, lines });
      }
    }
    const last = page.fragments.at(-1);
    const isLastPage = page.index === pagination.pages.length - 1;
    if (
      !isLastPage &&
      page.forcedReason === null &&
      last !== undefined &&
      at(pagination.geometry, last.blockIndex).kind !== "paragraph"
    ) {
      headingAtPageEnd.push(page.index);
    }
  }
  const first = pagination.pages[0]?.fragments[0];
  return {
    partialLines,
    coverageErrors,
    lineCountMismatches,
    overfullPages,
    widowOrphanViolations,
    headingAtPageEnd,
    forcedPages: pagination.pages.flatMap((page) =>
      page.forcedReason === null ? [] : [{ page: page.index, reason: page.forcedReason }],
    ),
    anchorRespected:
      first?.blockIndex === pagination.anchor.blockIndex &&
      first.firstLine === pagination.anchor.line,
  };
}
