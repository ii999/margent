/**
 * The paginated form of the document surface. The chapter is rendered once, as for the scrolling
 * view, and the article element becomes a page of fixed height. Every top-level element of the
 * chapter that is not on the current page has `display: none`, so only the page takes part in
 * layout. An element that the page divides is shown whole and clipped: the first one is moved up
 * by a negative top margin, and the page clips below the cut that ends it.
 *
 * A page is laid out from the browser's own layout of the elements it holds. The rules for where
 * a page may end are in pagination.ts.
 */

import { lineTopAt, selectionOffsets } from "./position.js";
import {
  cuts,
  pageEnd,
  pageStart,
  validStartAt,
  type ComparisonGeometry,
  type Cut,
  type Extent,
  type ItemGeometry,
  type LineGeometry,
} from "./pagination.js";

/**
 * Where a page begins: the top of an item, a line of a leaf in it, a row of its table, or, after
 * a forced break where no line or row begins, a distance below the item's top. A page can also
 * begin at a generated view in an item.
 */
export interface PageStart {
  /** The key of the top-level element, see `itemKey`. */
  readonly item: string;
  /** The leaf and the text offset of the first line of the page, for a page that divides a leaf. */
  readonly leaf?: string;
  readonly offset?: number;
  /** The block of the view at whose top the page begins. */
  readonly view?: string;
  /** The index of the first row of the page, for a page that divides a table. */
  readonly row?: number;
  /**
   * The distance in pixels from the item's top, for a page that a forced break begins inside a
   * line, a table row, or an atomic box taller than the page. The page begins exactly there, so
   * that every turn moves on.
   */
  readonly shift?: number;
  /**
   * Whether the page begins here although this is no valid start, because the page before ended
   * here with a forced break. Such a start is not moved up to a valid cut, which would show the
   * page before it again. A start with `shift` is always exact.
   */
  readonly exact?: true;
}

/** The current page. */
export interface PageState {
  readonly start: PageStart;
  /** Where the next page begins, or undefined on the last page of the chapter. */
  readonly next: PageStart | undefined;
  /** Whether the page begins at the start of the chapter. */
  readonly first: boolean;
  readonly forced: boolean;
  readonly span: 1 | 2;
}

/** Elements that a cut may not cross and whose text is not running text. */
const ATOMS = [
  "button",
  "img",
  "svg",
  "video",
  "iframe",
  "input",
  "textarea",
  "select",
  "hr",
  "figure",
  ".math",
  ".code-language",
  ".rewrite-header",
  ".inserted-block-actions",
  "margent-reading-view",
  ".blocked-chip",
  "details[open]",
  "summary",
  "[role='toolbar']",
  "[popover]",
].join(", ");

/** Content that lies beside the text column, or is not displayed in place. */
const OUTSIDE = ".patch-margin, .patch-ghost, [popover]";

/** The part of a page that the opening of a note takes at most, which is kept together. */
const OPENING = 1 / 4;

/** The part of a page that a view taller than a page needs at least to begin on that page. */
const VIEW_ROOM = 2 / 5;

const FOCUSABLE = "a[href], button, summary, input, textarea, select, [tabindex]";

const COMPARISON = ".patch-comparison";

/** The block of a generated view. */
const VIEW = ".view-block[data-block]";

/** Notes and rewritten blocks, which a cue marks where a page divides them. */
const ADDED = ".inserted-block, .rewrite-block";

const OFF_PAGE = "off-page";

/** The key of a top-level element that holds a block, or undefined for other elements. */
export function itemKey(element: Element): string | undefined {
  if (!(element instanceof HTMLElement)) return undefined;
  if (element.classList.contains("chapter-title")) return "title";
  return (
    element.dataset["block"] ?? element.querySelector<HTMLElement>("[data-block]")?.dataset["block"]
  );
}

export class PageView {
  readonly #article: HTMLElement;
  #height: number;
  #spread = false;
  #rightHeight: number | undefined;
  readonly #textLength: (leafId: string) => number;
  readonly #items: HTMLElement[];
  readonly #keys: string[];
  #shown: HTMLElement[] = [];
  /** The heights of the shown items when the page was laid out. */
  #heights: number[] = [];
  #inert: HTMLElement[] = [];
  #margins: HTMLElement[] = [];
  readonly #startCue: HTMLElement;
  readonly #endCue: HTMLElement;

  /**
   * Prepares `article` for pages of `height` pixels. Every item is hidden until a page is laid
   * out, so that no layout of the whole chapter takes place. The page clips the article, so the
   * cues that mark a divided note are placed after it, in the space around the page.
   */
  constructor(
    article: HTMLElement,
    height: number,
    textLength: (leafId: string) => number,
    spread = false,
  ) {
    this.#article = article;
    this.#textLength = textLength;
    this.#height = Math.max(height, 1);
    this.#items = [];
    this.#keys = [];
    for (const child of article.children) {
      const key = itemKey(child);
      if (key === undefined || !(child instanceof HTMLElement)) continue;
      this.#items.push(child);
      this.#keys.push(key);
      child.classList.add(OFF_PAGE);
    }
    article.dataset["view"] = "pages";
    this.setSpread(spread);
    article.style.setProperty("--page-height", `${String(this.#height)}px`);
    this.#startCue = pageCue("start");
    this.#endCue = pageCue("end");
    article.after(this.#startCue, this.#endCue);
  }

  setSpread(spread: boolean): void {
    this.#spread = spread;
    this.#article.toggleAttribute("data-spread", spread);
  }

  get columnWidth(): number {
    if (!this.#spread) return this.#article.clientWidth;
    const gap = Number.parseFloat(getComputedStyle(this.#article).columnGap);
    return (this.#article.clientWidth - gap) / 2;
  }

  get height(): number {
    return this.#height;
  }

  /** Changes the height of the pages that are laid out from here on. */
  setHeight(height: number): void {
    this.#height = Math.max(height, 1);
    this.#article.style.setProperty("--page-height", `${String(this.#height)}px`);
  }

  /** The items of the chapter, in order, with their keys. */
  get items(): readonly HTMLElement[] {
    return this.#items;
  }

  indexOf(key: string): number {
    return this.#keys.indexOf(key);
  }

  /** The item that holds the block with this ID, by its index. */
  itemOfBlock(blockId: string): number {
    const element = this.#article.querySelector(`[data-block="${CSS.escape(blockId)}"]`);
    if (element === null) return -1;
    return this.#items.findIndex((item) => item.contains(element));
  }

  /** The items of the current page. */
  get shown(): readonly HTMLElement[] {
    return this.#shown;
  }

  /** The cues beside the current page: at its start, its end, both, or neither. */
  get cues(): readonly HTMLElement[] {
    return [this.#startCue, this.#endCue].filter((cue) => !cue.hidden);
  }

  /**
   * Whether an item of the page changed its height since the page was laid out, as when an image
   * or a formula on it finished loading. The page's own styles change no item's height.
   */
  get contentResized(): boolean {
    return this.#shown.some(
      (item, index) =>
        Math.abs(item.getBoundingClientRect().height - (this.#heights[index] ?? 0)) >= 1,
    );
  }

  /** Lays out the page that begins at `start`, moved up to a valid start when needed. */
  forward(start: PageStart): PageState {
    const index = Math.max(0, this.indexOf(start.item));
    // The item before is measured too, so that a start below a heading moves up to it.
    const from = Math.max(0, index - 1);
    let to = index;
    let run = this.#displayRange(from, to);
    let begin: number;
    for (;;) {
      const candidates = cuts(run.geometry);
      const wanted = this.#position(start, run, candidates);
      // A start that a forced break made lies where no valid cut is; moving it up to one would
      // show the page before it again.
      begin =
        start.shift === undefined && start.exact !== true
          ? validStartAt(candidates, wanted, 0)
          : wanted;
      const bottom = run.geometry.at(-1)?.bottom ?? 0;
      // One item beyond the page is measured, so that the cut at its top can be judged.
      if (bottom > begin + this.#height * (this.#spread ? 2 : 1) || to >= this.#items.length - 1)
        break;
      to += 1;
      run = this.#displayRange(from, to);
    }
    let candidates = cuts(run.geometry);
    const height = this.#height - this.#headroom(run, begin);
    let bottom = run.geometry.at(-1)?.bottom ?? 0;
    // The rest of the chapter fits on the page, or no cut is left before its end.
    const middle =
      this.#spread && bottom > begin + height + 0.5
        ? this.#spine(run, candidates, begin, height, 1)
        : undefined;
    const lastStart = middle ?? begin;
    const lastHeight = middle === undefined ? height : this.#height - this.#headroom(run, middle);
    let end = pageEnd(candidates, lastStart, lastHeight);
    if (
      bottom > lastStart + lastHeight + 0.5 &&
      this.#fitTallView(run, end.y, lastStart + lastHeight)
    ) {
      // The item after the view's is measured too, so that the page can end between them.
      to = Math.min(to + 1, this.#items.length - 1);
      this.#items[to]?.classList.remove(OFF_PAGE);
      run = this.#measure(from, this.#items.slice(from, to + 1));
      candidates = cuts(run.geometry);
      bottom = run.geometry.at(-1)?.bottom ?? 0;
      end = pageEnd(candidates, lastStart, lastHeight);
    }
    const atEnd =
      to >= this.#items.length - 1 &&
      (bottom <= lastStart + lastHeight + 0.5 || end.y >= bottom - 0.5);
    const state: PageState = {
      start: this.#startAt(begin, run, start.exact === true),
      next: atEnd ? undefined : this.#startAt(end.y, run, end.forced),
      first: from === 0 && begin <= 0.5,
      forced: end.forced && !atEnd,
      span: middle === undefined ? 1 : 2,
    };
    this.#apply(run, begin, atEnd ? bottom : end.y, middle);
    this.#placeCues();
    return state;
  }

  /**
   * Lays out the page that ends where `end` begins, or the chapter's last page when `end` is
   * undefined. The page ends exactly there, so that it and the page after it share no content.
   */
  backward(end: PageStart | undefined): PageState {
    const last = this.#items.length - 1;
    const to = end === undefined ? last : Math.max(0, this.indexOf(end.item));
    let from = to;
    let run = this.#displayRange(from, to);
    const endOf = (current: Run): number =>
      end === undefined
        ? (current.geometry.at(-1)?.bottom ?? 0)
        : this.#position(end, current, cuts(current.geometry));
    let endY = endOf(run);
    // Items are added upward until they reach a page height above the end, and one more, so that
    // the cut at the top of the page can be judged.
    while (from > 0 && endY - (run.geometry[0]?.top ?? 0) < this.#height * (this.#spread ? 2 : 1)) {
      from -= 1;
      run = this.#displayRange(from, to);
      endY = endOf(run);
    }
    if (from > 0) {
      from -= 1;
      run = this.#displayRange(from, to);
      endY = endOf(run);
    }
    const candidates = cuts(run.geometry);
    const first = from === 0 ? 0 : -Infinity;
    const middle =
      this.#spread && (from > 0 || endY > this.#height)
        ? this.#spine(run, candidates, endY, this.#height, -1)
        : undefined;
    const leftEnd = middle ?? endY;
    let begin = pageStart(candidates, leftEnd, this.#height, first);
    const headroom = this.#headroom(run, begin.y);
    if (headroom > 0 && leftEnd - begin.y > this.#height - headroom) {
      begin = pageStart(candidates, leftEnd, this.#height - headroom, first);
    }
    const state: PageState = {
      start: this.#startAt(begin.y, run, begin.forced),
      next: end,
      first: from === 0 && begin.y <= 0.5,
      forced: begin.forced,
      span: middle === undefined ? 1 : 2,
    };
    this.#apply(run, begin.y, endY, middle);
    this.#placeCues();
    return state;
  }

  /** Shows every item again and removes the page's styles. */
  destroy(): void {
    this.#reset();
    for (const item of this.#items) item.classList.remove(OFF_PAGE);
    delete this.#article.dataset["view"];
    this.setSpread(false);
    this.#article.style.removeProperty("--page-height");
    this.#article.style.height = "";
    this.#startCue.remove();
    this.#endCue.remove();
  }

  /** The vertical extent of the page on screen. */
  band(x?: number): { top: number; bottom: number } {
    const rect = this.#article.getBoundingClientRect();
    const right = this.#rightHeight;
    const bottom =
      x !== undefined && right !== undefined && x > rect.left + rect.width / 2
        ? Math.min(rect.top + right, rect.bottom)
        : rect.bottom;
    return { top: rect.top, bottom };
  }

  /** The y of a page start in the coordinates of `run`. */
  #position(start: PageStart, run: Run, candidates: readonly Cut[]): number {
    const index = this.indexOf(start.item) - run.from;
    const item = run.items[index];
    const geometry = run.geometry[index];
    if (item === undefined || geometry === undefined) return 0;
    if (start.shift !== undefined) return Math.min(geometry.top + start.shift, geometry.bottom);
    if (start.view !== undefined) {
      const view = blockIn(item, start.view);
      if (view !== undefined) return view.getBoundingClientRect().top - run.origin;
    }
    if (start.row !== undefined) {
      const row = item.querySelectorAll("tr")[start.row];
      if (row !== undefined) return row.getBoundingClientRect().top - run.origin;
    }
    if (start.leaf !== undefined && start.offset !== undefined) {
      const leaf = blockIn(item, start.leaf);
      const top = leaf === undefined ? undefined : lineTopAt(leaf, start.offset);
      if (top !== undefined) {
        // The cut above the line, which lies in the gap between it and the line before.
        const line = top - run.origin;
        const above = candidates.filter((cut) => cut.y <= line + 0.5).at(-1);
        return above !== undefined && above.y >= geometry.top - 0.5 ? above.y : line;
      }
    }
    return geometry.top;
  }

  /** The page start at the cut `y` of `run`, exact when a forced break made it. */
  #startAt(y: number, run: Run, exact: boolean): PageStart {
    const start = this.#cutStart(y, run);
    return exact && start.shift === undefined ? { ...start, exact: true } : start;
  }

  #cutStart(y: number, run: Run): PageStart {
    let index = run.geometry.findIndex((item) => item.bottom > y + 0.5);
    if (index === -1) index = run.geometry.length - 1;
    const geometry = run.geometry[index];
    const item = run.items[index];
    const key = this.#keys[run.from + index] ?? "";
    if (geometry === undefined || item === undefined || y <= geometry.top + 0.5)
      return { item: key };
    const rows = geometry.rows.findIndex((row) => Math.abs(row - y) <= 0.5);
    if (rows !== -1) return { item: key, row: rows + 1 };
    const view = geometry.views.findIndex((box) => Math.abs(box.top - y) <= 0.5);
    const viewId = view === -1 ? undefined : viewBlocks(item)[view]?.dataset["block"];
    if (viewId !== undefined) return { item: key, view: viewId };
    const forced = { item: key, shift: y - geometry.top };
    // A cut between lines begins the page at the line below it. A forced break may lie inside a
    // line, a table row, or an atomic box, and the page then begins at the break itself.
    const spans = (box: { readonly top: number; readonly bottom: number }): boolean =>
      box.top < y - 0.5 && box.bottom > y + 0.5;
    const tables = [...item.querySelectorAll("table")].map((table) => {
      const rect = table.getBoundingClientRect();
      return { top: rect.top - run.origin, bottom: rect.bottom - run.origin };
    });
    if ([...geometry.lines, ...geometry.atoms, ...tables].some(spans)) return forced;
    // The texts of a comparison are copies without positions of their own.
    if (geometry.comparisons.some((box) => box.top <= y + 0.5 && box.bottom > y + 0.5))
      return forced;
    const line = geometry.lines.find((entry) => entry.top >= y - 0.5);
    if (line === undefined) return forced;
    const leaf = blockIn(item, line.leaf);
    if (leaf === undefined) return forced;
    const offset = firstOffsetOnLine(leaf, this.#textLength(line.leaf), line.top + run.origin);
    return { item: key, leaf: line.leaf, offset };
  }

  /**
   * The leaf and text offset of a page start in a table: the start of its row, or of the row in
   * which a forced break lies. Undefined for other starts, and while the item is not displayed.
   */
  tablePosition(start: PageStart): { leaf: string; offset: number } | undefined {
    if (start.row === undefined && start.shift === undefined) return undefined;
    const item = this.#items[this.indexOf(start.item)];
    if (item === undefined || item.getClientRects().length === 0) return undefined;
    const rows = [...item.querySelectorAll("tr")];
    let row: HTMLTableRowElement | undefined;
    if (start.row !== undefined) row = rows[start.row];
    else {
      const y = item.getBoundingClientRect().top + (start.shift ?? 0);
      row = rows.filter((candidate) => candidate.getBoundingClientRect().top <= y + 0.5).at(-1);
    }
    const leaf = row?.closest<HTMLElement>("[data-leaf]");
    const id = leaf?.dataset["block"];
    if (row === undefined || leaf === null || leaf === undefined || id === undefined)
      return undefined;
    // The row's first character: a separator before it may be rendered at the row's start.
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text !== null && (text.textContent ?? "").trim() === "") text = walker.nextNode();
    const range = document.createRange();
    if (text === null) range.setStart(row, 0);
    else range.setStart(text, (text.textContent ?? "").search(/\S/u));
    range.collapse(true);
    return { leaf: id, offset: selectionOffsets(leaf, range).start };
  }

  /** Displays items from `from` on until `enough` holds for the displayed run, and measures it. */
  #displayRange(from: number, to: number): Run {
    this.#reset();
    const items = this.#items.slice(from, to + 1);
    for (const item of items) item.classList.remove(OFF_PAGE);
    for (const item of items) this.#fitViews(item);
    return this.#measure(from, items);
  }

  /**
   * Limits the height of the views in a displayed item to what the page has left beside the
   * content that stays with them: a short opening above a view, and controls below the last one.
   * A taller view scrolls.
   */
  #fitViews(item: HTMLElement): void {
    for (const block of item.matches(VIEW) ? [item] : viewBlocks(item)) {
      const view = block.querySelector<HTMLElement>(".reading-view");
      if (view === null) continue;
      const top = view.getBoundingClientRect().top;
      const opening = top - item.getBoundingClientRect().top;
      const above =
        opening <= this.#height * OPENING ? opening : top - block.getBoundingClientRect().top;
      const room = this.#height - this.#headroomHeight() - above - spaceBelow(item, block, view);
      setRoom(block, room);
    }
  }

  /**
   * Lets the view that would begin the next page use the rest of this one, up to `limit`, when it
   * scrolls on a page of its own as well. Moving it would leave a blank and still not show it
   * whole. Reports whether the view's height changed.
   */
  #fitTallView(run: Run, end: number, limit: number): boolean {
    const index = run.geometry.findIndex((item) => item.bottom > end + 0.5);
    const item = run.items[index];
    const geometry = run.geometry[index];
    if (item === undefined || geometry === undefined) return false;
    const blocks = item.matches(VIEW) ? [item] : viewBlocks(item);
    for (const block of blocks) {
      const view = block.querySelector<HTMLElement>(".reading-view");
      if (view === null) continue;
      const blockTop = block.getBoundingClientRect().top - run.origin;
      if (blockTop < end - 0.5) continue;
      const opens =
        blockTop <= end + 0.5 ||
        (geometry.top >= end - 0.5 && blockTop - geometry.top <= this.#height * OPENING);
      if (!opens || view.scrollHeight <= view.clientHeight + 1) return false;
      const top = view.getBoundingClientRect().top - run.origin;
      const room = limit - top - spaceBelow(item, block, view);
      if (room < this.#height * VIEW_ROOM) return false;
      setRoom(block, room);
      return true;
    }
    return false;
  }

  #measure(from: number, items: HTMLElement[]): Run {
    this.#shown = items;
    const origin = items[0]?.getBoundingClientRect().top ?? 0;
    return {
      from,
      items,
      origin,
      geometry: items.map((item) => measureItem(item, origin, this.#height)),
    };
  }

  /**
   * A spread keeps one live element per block. At the gutter a paragraph can flow into
   * the other column. Keep compound blocks together there so their controls and nested
   * scrollers stay intact. They can still split at the outer edge of a turn.
   */
  #spine(
    run: Run,
    candidates: readonly Cut[],
    edge: number,
    height: number,
    direction: 1 | -1,
  ): number | undefined {
    const available = candidates.filter(({ y, clean }) => {
      const distance = (y - edge) * direction;
      if (!clean || distance <= 0.5 || distance > height + 0.5 || y <= 0.5) return false;
      const index = run.geometry.findIndex((g) => g.bottom > y + 0.5);
      const geometry = run.geometry[index];
      const item = run.items[index];
      if (index < 0 || !geometry || !item) return false;
      if (y <= geometry.top + 0.5)
        return direction === 1 || distance + this.#headroom(run, y) <= height + 0.5;
      return item.matches("p[data-leaf]") && !item.querySelector("img, .math, button, [popover]");
    });
    if (direction === 1) available.reverse();
    return (available.find((cut) => cut.valid) ?? available[0])?.y;
  }

  /** Hides the items outside `[start, end]` of `run` and clips the page to that range. */
  #apply(run: Run, start: number, end: number, middle?: number): void {
    const shown: HTMLElement[] = [];
    for (const [index, item] of run.items.entries()) {
      const geometry = run.geometry[index];
      if (geometry === undefined) continue;
      const on = geometry.bottom > start + 0.5 && geometry.top < end - 0.5;
      item.classList.toggle(OFF_PAGE, !on);
      if (on) shown.push(item);
    }
    this.#shown = shown;
    const first = shown[0];
    const firstGeometry = first === undefined ? undefined : run.geometry[run.items.indexOf(first)];
    const clip = firstGeometry === undefined ? 0 : start - firstGeometry.top;
    const headroom = clip > 0.5 ? 0 : this.#headroom(run, start);
    if (first !== undefined) {
      first.style.marginTop = `${String(headroom - clip)}px`;
    }
    if (middle !== undefined) this.#placeSpread(run, start - headroom, middle, end);
    else this.#article.style.height = `${String(end - start + headroom)}px`;
    // The layout of the page is final from here on; the rest only reads it.
    const bounds = this.#article.getBoundingClientRect();
    for (const item of shown) {
      for (const margin of item.querySelectorAll<HTMLElement>(":scope .patch-margin")) {
        const rect = margin.getBoundingClientRect();
        const band = this.band(rect.left);
        const shift = Math.max(0, band.top - rect.top);
        margin.style.position = "relative";
        margin.style.top = `${String(shift)}px`;
        margin.style.maxHeight = `${String(Math.max(0, band.bottom - rect.top - shift))}px`;
        margin.style.overflowY = "auto";
        this.#margins.push(margin);
      }
    }
    for (const item of new Set([
      shown[0],
      shown.at(-1),
      shown.find((el) => el.classList.contains("across-gutter")),
    ])) {
      if (item === undefined) continue;
      for (const control of item.querySelectorAll<HTMLElement>(FOCUSABLE)) {
        if (control.closest(OUTSIDE) !== null || control.inert) continue;
        // Controls below a view's own scroll fold remain reachable as long as its host is on the page.
        const target = control.closest("margent-reading-view") ?? control;
        const boxes = [...target.getClientRects()].filter((rect) => rect.height > 0);
        if (boxes.length === 0) continue;
        const visible = boxes.some((rect) => {
          const band = this.band(rect.left);
          return (
            rect.bottom > band.top + 0.5 &&
            rect.top < band.bottom - 0.5 &&
            (!this.#spread || (rect.left < bounds.right && rect.right > bounds.left))
          );
        });
        if (!visible) {
          control.inert = true;
          this.#inert.push(control);
        }
      }
    }
    this.#heights = shown.map((item) => item.getBoundingClientRect().height);
  }

  /** Shows a cue at each outer edge of the page that divides a note or a rewritten block. */
  #placeCues(): void {
    const article = this.#article.getBoundingClientRect();
    const end = article.top + (this.#rightHeight ?? article.height);
    this.#placeCue(this.#startCue, this.#shown[0], article.top);
    this.#placeCue(this.#endCue, this.#shown.at(-1), end);
  }

  #placeCue(cue: HTMLElement, item: HTMLElement | undefined, edge: number): void {
    const divided = item && addedBlocks(item).find((block) => crosses(block, edge));
    cue.hidden = divided === undefined;
    if (divided === undefined) return;
    cue.dataset["around"] = divided.matches(".rewrite-block") ? "rewrite" : "note";
    const author = divided.dataset["author"];
    if (author === undefined) delete cue.dataset["author"];
    else cue.dataset["author"] = author;
    const origin = cue.offsetParent?.getBoundingClientRect();
    if (origin === undefined) return;
    const box = divided.getBoundingClientRect();
    cue.style.left = `${String(box.left - origin.left)}px`;
    cue.style.top = `${String(edge - origin.top)}px`;
    cue.style.width = `${String(box.width)}px`;
  }

  #placeSpread(run: Run, top: number, middle: number, end: number): void {
    const index = run.geometry.findIndex((g) => g.bottom > middle + 0.5);
    const split = run.items[index];
    const geometry = run.geometry[index];
    if (!geometry || !split) return;
    let rightTop = middle - this.#headroom(run, middle);
    const betweenLines = middle > geometry.top + 0.5;
    if (betweenLines) {
      // Only the paragraph across the gutter fragments. Its first line keeps its measured
      // offset (possibly above the page), and the second column starts at a line box.
      // Empty lines have no glyphs. Locate the first line on the right by its measured
      // center, using the block height to account for subpixel rounding of the line box.
      const lineHeight = Number.parseFloat(getComputedStyle(split).lineHeight);
      const blockHeight = geometry.bottom - geometry.top;
      const leading = blockHeight / Math.max(1, Math.round(blockHeight / lineHeight));
      const row = (line: LineGeometry) =>
        Math.floor(((line.top + line.bottom) / 2 - geometry.top) / leading);
      const first = geometry.lines.find((line) => line.top >= middle - 0.5);
      const last = geometry.lines.findLast((line) => line.top < end - 0.5);
      if (first === undefined || last === undefined) throw new Error("Missing lines at page break");
      rightTop = geometry.top + row(first) * leading;
      // A trailing blank line belongs to the space between turns. Counting it here
      // would push the left column down and repeat a line from the previous page.
      const height = Math.max(rightTop - top, (row(last) - row(first) + 1) * leading);
      split.classList.add("across-gutter");
      split.style.setProperty("--flow-start", `${String(height - (rightTop - geometry.top))}px`);
      split.style.setProperty("--flow-height", `${String(height + 0.5)}px`);
      split.style.marginTop = "0";
    }
    const leftHeight = middle - top;
    const rightHeight = end - rightTop;
    this.#article.style.height = `${String(Math.min(this.#height, Math.max(leftHeight, rightHeight)))}px`;
    this.#rightHeight = rightHeight;
    this.#article.style.setProperty("--right-bottom", `${String(rightHeight)}px`);
    const firstRight = index + (betweenLines ? 1 : 0);
    const right = run.items[firstRight];
    const target = run.geometry[firstRight];
    if (right && target && target.top < end - 0.5) {
      const shift =
        this.#article.getBoundingClientRect().top +
        target.top -
        rightTop -
        right.getBoundingClientRect().top;
      this.#article.style.setProperty("--right-shift", `${String(shift)}px`);
      for (const item of run.items.slice(firstRight)) {
        if (!item.classList.contains(OFF_PAGE)) item.classList.add("on-right-page");
      }
    }
  }

  /**
   * The space kept above a page that begins at the top of an item. The glyphs of a heading can
   * reach above its line box, and the page clips at its top edge.
   */
  #headroom(run: Run, start: number): number {
    const atTop = run.geometry.some((item) => Math.abs(item.top - start) <= 0.5);
    return atTop ? this.#headroomHeight() : 0;
  }

  #headroomHeight(): number {
    return Math.round(Number.parseFloat(getComputedStyle(this.#article).fontSize) * 0.3);
  }

  #reset(): void {
    for (const item of this.#shown) item.style.marginTop = "";
    if (this.#rightHeight !== undefined) {
      this.#rightHeight = undefined;
      for (const item of this.#shown) {
        item.classList.remove("on-right-page", "across-gutter");
        item.style.removeProperty("--flow-start");
        item.style.removeProperty("--flow-height");
      }
      this.#article.style.removeProperty("--right-bottom");
      this.#article.style.removeProperty("--right-shift");
    }
    for (const control of this.#inert) control.inert = false;
    for (const margin of this.#margins) {
      for (const property of ["position", "top", "max-height", "overflow-y"])
        margin.style.removeProperty(property);
    }
    this.#inert = [];
    this.#margins = [];
    for (const item of this.#shown) item.classList.add(OFF_PAGE);
    this.#article.style.height = "";
    this.#shown = [];
    this.#heights = [];
  }
}

interface Run {
  /** The index of the first item of the run. */
  readonly from: number;
  readonly items: readonly HTMLElement[];
  /** The viewport y of the top of the run's first item. */
  readonly origin: number;
  readonly geometry: readonly ItemGeometry[];
}

function pageCue(edge: "start" | "end"): HTMLElement {
  const cue = document.createElement("div");
  cue.className = "page-cue";
  cue.dataset["edge"] = edge;
  // Assistive technology reads a divided block whole.
  cue.setAttribute("aria-hidden", "true");
  cue.hidden = true;
  return cue;
}

function addedBlocks(item: HTMLElement): HTMLElement[] {
  return item.matches(ADDED) ? [item] : [...item.querySelectorAll<HTMLElement>(ADDED)];
}

/** Whether `element` lies on both sides of the viewport position `y`. */
function crosses(element: HTMLElement, y: number): boolean {
  const box = element.getBoundingClientRect();
  return box.top < y - 1 && box.bottom > y + 1;
}

/** The space that stays with a view below it: its block's edge, or all that ends its note. */
function spaceBelow(item: HTMLElement, block: HTMLElement, view: HTMLElement): number {
  const bottom = view.getBoundingClientRect().bottom;
  const next = block.nextElementSibling;
  const goesOn = block !== item && next !== null && !next.matches(".inserted-block-actions");
  if (goesOn) return block.getBoundingClientRect().bottom - bottom;
  // The page ends at the top of the next item, so the gap before it counts.
  const after = item.nextElementSibling;
  const gap = Math.max(
    Number.parseFloat(getComputedStyle(item).marginBottom) || 0,
    after === null ? 0 : Number.parseFloat(getComputedStyle(after).marginTop) || 0,
  );
  return item.getBoundingClientRect().bottom - bottom + gap;
}

function setRoom(block: HTMLElement, room: number): void {
  block.style.setProperty("--view-room", `${String(Math.floor(room))}px`);
}

/** The blocks of the views that lie in the flow of `item`, top to bottom. */
function viewBlocks(item: HTMLElement): HTMLElement[] {
  return [...item.querySelectorAll<HTMLElement>(VIEW)].filter(
    (block) => block.closest(`${OUTSIDE}, ${COMPARISON}`) === null && isDisplayed(block),
  );
}

/** The element of the block `id` in `item`, which may be the item itself. */
function blockIn(item: HTMLElement, id: string): HTMLElement | undefined {
  if (item.dataset["block"] === id) return item;
  return item.querySelector<HTMLElement>(`[data-block="${CSS.escape(id)}"]`) ?? undefined;
}

/** The ID of the first leaf in `item`, which may be the item itself, outside its margin content. */
export function firstLeaf(item: HTMLElement): string | undefined {
  if (item.dataset["leaf"] !== undefined) return item.dataset["block"];
  for (const leaf of item.querySelectorAll<HTMLElement>("[data-leaf]")) {
    if (leaf.closest(OUTSIDE) === null) return leaf.dataset["block"];
  }
  return undefined;
}

/** Reads the lines, rows, and atomic boxes of a displayed item, relative to `origin`. */
export function measureItem(item: HTMLElement, origin: number, pageHeight: number): ItemGeometry {
  const rect = item.getBoundingClientRect();
  const atoms = [...item.querySelectorAll<HTMLElement>(ATOMS)]
    .filter(
      (atom) =>
        atom.closest(OUTSIDE) === null && !atom.parentElement?.closest("margent-reading-view"),
    )
    .map((atom) => atom.getBoundingClientRect())
    .filter((box) => box.height > 0)
    .map((box) => ({ top: box.top - origin, bottom: box.bottom - origin }));
  // Keep a compact note together and avoid stranding a couple of lines of a longer
  // explanation below the selected passage. Larger notes still flow across pages.
  if (item.classList.contains("inserted-block")) {
    const top = rect.top - origin;
    // Keep a question with its revealed answer and rating controls whenever the page can fit them.
    const opening =
      item.classList.contains("reading-exercise") && rect.height <= pageHeight
        ? rect.height
        : Math.min(rect.height, pageHeight * OPENING);
    atoms.push({ top, bottom: top + opening });
  }
  const rows = [...item.querySelectorAll("table")]
    .filter((table) => table.closest(`${OUTSIDE}, ${COMPARISON}, margent-reading-view`) === null)
    .flatMap((table) =>
      [...table.rows].slice(1).map((row) => row.getBoundingClientRect().top - origin),
    );
  return {
    top: rect.top - origin,
    bottom: rect.bottom - origin,
    lines: readLines(item, origin),
    rows,
    atoms,
    comparisons: [...item.querySelectorAll<HTMLElement>(COMPARISON)]
      .filter((comparison) => comparison.closest(OUTSIDE) === null && isDisplayed(comparison))
      .map((comparison) => measureComparison(comparison, origin)),
    views: viewBlocks(item).map((block) => {
      const box = block.getBoundingClientRect();
      return { top: box.top - origin, bottom: box.bottom - origin };
    }),
  };
}

function isDisplayed(element: Element): boolean {
  return element.getClientRects().length > 0;
}

function measureComparison(comparison: HTMLElement, origin: number): ComparisonGeometry {
  const extent = (box: Extent): Extent => ({ top: box.top - origin, bottom: box.bottom - origin });
  const { top, bottom } = extent(comparison.getBoundingClientRect());
  const texts = [
    ...comparison.querySelectorAll<HTMLElement>(
      ":scope > .comparison-source, :scope > .comparison-rewrite",
    ),
  ].map((text) => readTextLines(text).map(extent));
  // A narrow window stacks the texts, and the second begins with its label. A view is followed
  // by the comparison's controls.
  const above = texts.length === 0 ? "margent-reading-view" : ".comparison-source";
  const end = comparison.querySelector(`:scope > ${above}`)?.getBoundingClientRect().bottom;
  const below = [...comparison.children]
    .map((child) => child.getBoundingClientRect().top)
    .filter((y) => end !== undefined && y >= end - 0.5)
    .sort((a, b) => a - b)[0];
  const stacked =
    texts.length === 0 || (texts[1]?.[0]?.top ?? 0) >= (texts[0]?.at(-1)?.bottom ?? 0);
  return {
    top,
    bottom,
    texts,
    parts: stacked && end !== undefined && below !== undefined ? [(end + below) / 2 - origin] : [],
  };
}

/** The lines of a comparison's text, and the rows of its tables, from top to bottom. */
function readTextLines(text: HTMLElement): Extent[] {
  const rows = [...text.querySelectorAll("tr")].map((row) => row.getBoundingClientRect());
  const lines: { top: number; bottom: number }[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.parentElement?.closest(`${ATOMS}, table`) !== null) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) addToLine(lines, box);
  }
  return [...rows, ...lines].sort((a, b) => a.top - b.top);
}

/** Adds the box of a run of text to the line it lies on, or begins a line with it. */
function addToLine(lines: { top: number; bottom: number }[], box: DOMRect): void {
  if (box.width === 0 || box.height === 0) return;
  const center = (box.top + box.bottom) / 2;
  const line = lines.find((entry) => center >= entry.top && center <= entry.bottom);
  if (line === undefined) {
    lines.push({ top: box.top, bottom: box.bottom });
  } else {
    line.top = Math.min(line.top, box.top);
    line.bottom = Math.max(line.bottom, box.bottom);
  }
}

/** The lines of running text of `item`, grouped by leaf and by vertical position. */
function readLines(item: HTMLElement, origin: number): LineGeometry[] {
  const byLeaf = new Map<HTMLElement, { top: number; bottom: number }[]>();
  const range = document.createRange();
  const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent === null) continue;
    if (parent.closest(`${ATOMS}, ${OUTSIDE}, ${COMPARISON}, table`) !== null) continue;
    const leaf =
      parent.closest<HTMLElement>("[data-leaf]") ?? parent.closest<HTMLElement>(".chapter-title");
    if (leaf === null || !item.contains(leaf)) continue;
    range.selectNodeContents(node);
    const lines = byLeaf.get(leaf) ?? [];
    byLeaf.set(leaf, lines);
    for (const box of range.getClientRects()) addToLine(lines, box);
  }
  const result: LineGeometry[] = [];
  for (const [leaf, lines] of byLeaf) {
    const id = leaf.dataset["block"] ?? "title";
    const heading = /^H[1-6]$/.test(leaf.tagName);
    lines.sort((a, b) => a.top - b.top);
    for (const [index, line] of lines.entries()) {
      result.push({
        top: line.top - origin,
        bottom: line.bottom - origin,
        leaf: id,
        heading,
        index,
        count: lines.length,
      });
    }
  }
  return result.sort((a, b) => a.top - b.top);
}

/** The text offset of the first character of `leaf` whose line begins at or below `y`. */
function firstOffsetOnLine(leaf: HTMLElement, length: number, y: number): number {
  let low = 0;
  let high = length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const top = lineTopAt(leaf, middle);
    if (top === undefined || top < y - 0.5) low = middle + 1;
    else high = middle;
  }
  return low;
}
