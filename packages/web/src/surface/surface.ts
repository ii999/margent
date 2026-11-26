/**
 * The document surface in its scrolling form. It renders one chapter into a host element inside a
 * scroll container, manages that part of the DOM itself, and reports the passage at the top of the
 * view.
 *
 * Blocks outside the view are not laid out (`content-visibility: auto`) and hold their predicted
 * height. When a block above the passage at the top of the view changes height, for example when
 * it is laid out for the first time or an image loads, the surface corrects the scroll offset so
 * that the passage stays where it is on screen.
 */

import {
  toSourcePosition,
  toDisplayPosition,
  type Chapter,
  type Selection,
} from "@interleaf/document";
import katex from "katex";
import type { ExplainedTerm } from "@interleaf/protocol";
import { TermMarkers, type TermMarker } from "./explained-terms.js";
import { HeightEstimator } from "./estimate.js";
import { lineTopAt, selectionOffsets } from "./position.js";
import { readBlockedChip, renderChapter, type BlockedChip, type RenderContext } from "./render.js";
import { decorateChapter, type PatchView } from "./patches.js";

/** A location in the source text of a leaf block of the displayed chapter. */
export interface ViewPosition {
  readonly blockId: string;
  readonly offset: number;
}

/**
 * The leaf blocks of the source in the view: the first and last in the viewport, and the last
 * one within two viewport heights below it, as the predicted heights of blocks place them.
 */
export interface ReadingView {
  readonly first: string;
  readonly last: string;
  readonly ahead: string;
}

export interface SurfaceOptions {
  /** The element that scrolls. */
  readonly container: HTMLElement;
  /** The element inside the container that holds the chapter. */
  readonly host: HTMLElement;
  /** Called after scrolling when the passage at the top of the view has changed. */
  readonly onPosition: (position: ViewPosition) => void;
  /** Called for a link to a block that the displayed chapter does not contain. */
  readonly onNavigate: (blockId: string) => void;
  readonly onPreview: (blockId: string, link: HTMLAnchorElement) => void;
  readonly openExternal: (url: string) => void;
  readonly onBlocked?: (blocked: BlockedChip) => void;
  readonly onSelection?: (selection: Selection | undefined, marker?: TermMarker) => void;
  readonly onMarker?: (marker: TermMarker | undefined) => void;
  /** Called when a chapter is shown and when the view settles after scrolling. */
  readonly onReadingView?: (view: ReadingView) => void;
}

/** Distance in pixels below the top edge of the container at which the top passage is read. */
const TOP_INSET = 4;
/** How long the view stays still before it counts as settled after scrolling. */
const SETTLE_MS = 150;
/** The shortest interval between two reports of the reading view. */
const READING_VIEW_INTERVAL_MS = 500;

export class DocumentSurface {
  readonly #options: SurfaceOptions;
  readonly #markers = new TermMarkers();
  readonly #estimator = new HeightEstimator();
  readonly #resizeObserver: ResizeObserver;
  readonly #mathObserver: IntersectionObserver;
  #chapter: Chapter | undefined;
  #article: HTMLElement | undefined;
  #leafText: ReadonlyMap<string, string> = new Map();
  #fontSize = 18;
  #width = 0;
  #containerWidth = 0;
  #estimateFrame = 0;
  /** The block at the top of the view and its distance from the container's top edge. */
  #anchor: { element: Element; top: number } | undefined;
  #lastReported: ViewPosition | undefined;
  #frame = 0;
  #patchView: PatchView | undefined;
  #transitionFrame = 0;
  #transitioning = false;
  #focusedBlock: string | undefined;
  /** The scroll offset the surface itself set last, whose scroll event keeps the anchor. */
  #ownScroll: number | undefined;
  /** The scroll offset after the last scroll the surface set or observed. */
  #knownScroll = 0;
  #animations: Animation[] = [];
  #decorationCleanup: (() => void) | undefined;
  #viewTimer = 0;
  #viewReportedAt = -Infinity;
  #viewReported: string | undefined;
  /** Blocks that a standing rewrite rule is being applied to. */
  #applying: ReadonlySet<string> = new Set();

  constructor(options: SurfaceOptions) {
    this.#options = options;
    this.#resizeObserver = new ResizeObserver(() => {
      this.#keepAnchor();
      if (
        this.#article &&
        !this.#estimateFrame &&
        (this.#article.clientWidth !== this.#width ||
          options.container.clientWidth !== this.#containerWidth)
      ) {
        // Changing a margin disclosure resizes the observed chapter.
        this.#estimateFrame = requestAnimationFrame(() => {
          this.#estimateFrame = 0;
          this.#estimate();
        });
      }
    });
    this.#resizeObserver.observe(options.container);
    this.#mathObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.target instanceof HTMLElement) {
            this.#mathObserver.unobserve(entry.target);
            renderMath(entry.target);
          }
        }
      },
      { root: options.container, rootMargin: "1500px 0px" },
    );
    options.container.addEventListener("scroll", this.#onScroll, { passive: true });
    options.host.addEventListener("click", this.#onMarkerClick, true);
    options.host.addEventListener("click", this.#onClick);
    document.addEventListener("selectionchange", this.#onSelection);
    options.host.addEventListener("pointerdown", this.#onFocus);
  }

  get fontSize(): number {
    return this.#fontSize;
  }

  setExplainedTerms(terms: readonly ExplainedTerm[], sourceId: string, versionId: string): void {
    this.#markers.setTerms(terms, sourceId, versionId);
    if (this.#article) this.#markers.render(this.#article, this.#leafText);
    this.#onSelection();
  }

  /** Displays a chapter at its start. */
  show(chapter: Chapter, context: RenderContext, fontSize: number, patchView?: PatchView): void {
    this.#render(chapter, context, fontSize, patchView);
    this.#setScroll(0);
    this.#captureAnchor();
    // A caller that opens the chapter at a position scrolls there before the frame.
    window.clearTimeout(this.#viewTimer);
    this.#viewTimer = window.setTimeout(() => {
      this.#reportView(true);
    }, 0);
  }

  /** Marks the blocks that a standing rewrite rule is being applied to. */
  setApplying(blockIds: ReadonlySet<string>): void {
    this.#applying = blockIds;
    this.#markApplying();
  }

  #markApplying(): void {
    const article = this.#article;
    if (article === undefined) return;
    for (const element of article.querySelectorAll<HTMLElement>(".rule-applying")) {
      if (!this.#applying.has(element.dataset["block"] ?? "")) {
        element.classList.remove("rule-applying");
        element.removeAttribute("aria-busy");
      }
    }
    for (const id of this.#applying) {
      const element = this.#element(id);
      if (element?.dataset["leaf"] === undefined) continue;
      element.classList.add("rule-applying");
      element.setAttribute("aria-busy", "true");
    }
  }

  /** The leaf blocks of the source in the view, or undefined before a chapter is displayed. */
  readingView(): ReadingView | undefined {
    const article = this.#article;
    if (article === undefined) return undefined;
    const sourceLeaves = this.#patchView?.composed.mappings;
    // A hidden leaf, such as a rewrite while its source is shown, has no place in the view.
    const isSource = (element: HTMLElement): boolean => {
      const id = element.dataset["block"];
      return (
        id !== undefined &&
        (sourceLeaves === undefined || sourceLeaves.has(id)) &&
        element.closest("[hidden]") === null
      );
    };
    const leaves = [...article.querySelectorAll<HTMLElement>("[data-leaf]")].filter(isSource);
    const bounds = this.#options.container.getBoundingClientRect();
    const firstIndex = Math.min(firstBelow(leaves, bounds.top), leaves.length - 1);
    const lastIndex = Math.max(firstIndex, lastAbove(leaves, bounds.bottom));
    const first = leaves[firstIndex];
    const last = leaves[lastIndex];
    if (first === undefined || last === undefined) return undefined;
    // Blocks below the view are not laid out and hold their predicted height, so the top-level
    // blocks place the limit; the last source leaf of the last one that starts above it is ahead.
    // Popovers and other controls appended to the chapter hold no source leaf.
    const limit = bounds.bottom + 2 * bounds.height;
    const blocks = [...article.children].flatMap((block) => {
      if (!(block instanceof HTMLElement)) return [];
      const inner = [
        ...(block.dataset["leaf"] !== undefined ? [block] : []),
        ...block.querySelectorAll<HTMLElement>("[data-leaf]"),
      ].filter(isSource);
      const lastLeaf = inner.at(-1);
      return lastLeaf === undefined ? [] : [{ block, lastLeaf }];
    });
    const reached =
      blocks[
        lastAbove(
          blocks.map(({ block }) => block),
          limit,
        )
      ];
    const ahead =
      reached !== undefined && leaves.indexOf(reached.lastLeaf) > lastIndex
        ? reached.lastLeaf
        : last;
    const id = (element: HTMLElement): string => element.dataset["block"] ?? "";
    return { first: id(first), last: id(last), ahead: id(ahead) };
  }

  /** Reports the reading view after the view settles, at most once per interval. */
  #scheduleView(): void {
    window.clearTimeout(this.#viewTimer);
    const wait = Math.max(
      SETTLE_MS,
      this.#viewReportedAt + READING_VIEW_INTERVAL_MS - performance.now(),
    );
    this.#viewTimer = window.setTimeout(() => {
      this.#reportView(false);
    }, wait);
  }

  #reportView(always: boolean): void {
    const view = this.readingView();
    if (view === undefined) return;
    const key = JSON.stringify(view);
    if (!always && key === this.#viewReported) return;
    this.#viewReported = key;
    this.#viewReportedAt = performance.now();
    this.#options.onReadingView?.(view);
  }

  /** Replaces the rendered chapter without changing the scroll offset. */
  #render(chapter: Chapter, context: RenderContext, fontSize: number, patchView?: PatchView): void {
    this.#clear();
    this.#chapter = chapter;
    this.#patchView = patchView;
    this.#fontSize = fontSize;
    const rendered = renderChapter(chapter, context);
    this.#article = rendered.element;
    this.#leafText = rendered.leafText;
    if (patchView !== undefined)
      this.#decorationCleanup = decorateChapter(this.#article, context, patchView, this.#leafText);
    this.#article.style.setProperty("--fs", `${String(fontSize)}px`);
    this.#options.host.replaceChildren(this.#article);
    this.#markers.render(this.#article, this.#leafText);
    this.#markApplying();
    for (const element of this.#article.querySelectorAll(".math")) {
      this.#mathObserver.observe(element);
    }
    this.#resizeObserver.observe(this.#article);
    for (const block of this.#article.children) {
      this.#resizeObserver.observe(block);
    }
    this.#estimate();
  }

  /**
   * Displays a change of the patch layer in the displayed chapter. The focused block, which is the
   * block the reader last acted on while it is in view and otherwise the block at the top of the
   * view, keeps its screen offset: the scroll offset is corrected before the change is painted.
   * Blocks in view that changed cross-fade from their old content, and those below the focused
   * block also grow or shrink to their new height; a block above it takes its new height at once,
   * because animating it would move the focused block.
   */
  update(chapter: Chapter, context: RenderContext, patchView: PatchView): void {
    const old = this.#article;
    if (old === undefined || this.#chapter?.id !== chapter.id) {
      this.show(chapter, context, this.#fontSize, patchView);
      return;
    }
    for (const animation of this.#animations) animation.finish();
    this.#animations = [];
    const container = this.#options.container;
    const bounds = container.getBoundingClientRect();
    const focus = this.#focusElement(bounds);
    const focused = focus?.element;
    const focusId = focused?.dataset["block"];
    // The offset the focused block is held at. When it is already the anchor, its target offset is
    // kept rather than measured again, because the scroll offset moves in whole pixels and errors
    // of successive corrections would add up.
    const offset =
      focused === undefined
        ? undefined
        : this.#anchor?.element === focused
          ? this.#anchor.top
          : focus?.acted === true
            ? // A block the reader acts on whose start lies above the view shows its start.
              Math.max(0, focused.getBoundingClientRect().top - bounds.top)
            : focused.getBoundingClientRect().top - bounds.top;
    const oldBlocks = new Map<string, { element: HTMLElement; height: number; visible: boolean }>();
    for (const child of old.children) {
      if (!(child instanceof HTMLElement)) continue;
      const id = blockIdOf(child);
      if (id === undefined) continue;
      const rect = child.getBoundingClientRect();
      oldBlocks.set(id, {
        element: child,
        height: rect.height,
        visible: rect.bottom > bounds.top && rect.top < bounds.bottom,
      });
    }
    const scrollTop = container.scrollTop;
    this.#render(chapter, context, this.#fontSize, patchView);
    const article = this.#article;
    if (article === undefined) return;
    // Blocks that are not laid out keep the height they had, so that the correction below holds
    // until they are laid out, when the resize observer corrects again.
    for (const child of article.children) {
      if (!(child instanceof HTMLElement)) continue;
      const id = blockIdOf(child);
      const previous = id === undefined ? undefined : oldBlocks.get(id);
      if (previous !== undefined) {
        child.style.containIntrinsicSize = `auto ${String(previous.height)}px`;
      }
    }
    this.#setScroll(scrollTop);
    const nextFocus = focusId === undefined ? undefined : this.#element(focusId);
    if (nextFocus !== undefined && offset !== undefined) {
      this.#anchor = { element: nextFocus, top: offset };
      this.#keepAnchor();
    } else {
      this.#captureAnchor();
    }
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const view = container.getBoundingClientRect();
    for (const child of article.children) {
      if (!(child instanceof HTMLElement)) continue;
      const id = blockIdOf(child);
      const previous = id === undefined ? undefined : oldBlocks.get(id);
      const rect = child.getBoundingClientRect();
      const visible = rect.bottom > view.top && rect.top < view.bottom;
      if (previous?.visible !== true && !visible) continue;
      if (
        previous?.element.textContent === child.textContent &&
        Math.abs(previous.height - rect.height) < 0.5
      ) {
        continue;
      }
      // Streamed text grows in place with every portion; the focused block is held by the
      // correction above, and a cross-fade per portion would flicker.
      if (child.classList.contains("streaming") || child.querySelector(".streaming") !== null) {
        continue;
      }
      this.#transition(child, previous, nextFocus === undefined || !isAbove(child, nextFocus));
    }
    if (this.#animations.length === 0) return;
    // A block in transition is laid out at once, which can change its height from the one it was
    // given above; the focused block is corrected again before the frame is painted.
    this.#keepAnchor();
    this.#transitioning = true;
    const keep = (): void => {
      this.#keepAnchor();
      if (this.#animations.some((animation) => animation.playState === "running")) {
        this.#transitionFrame = requestAnimationFrame(keep);
      } else {
        this.#transitioning = false;
        this.#transitionFrame = 0;
        this.#animations = [];
      }
    };
    this.#transitionFrame = requestAnimationFrame(keep);
  }

  /** Cross-fades `child` from its previous content and, when `resize` is set, its height. */
  #transition(
    child: HTMLElement,
    previous: { element: HTMLElement; height: number } | undefined,
    resize: boolean,
  ): void {
    const duration = 180;
    const easing = "cubic-bezier(0.23, 1, 0.32, 1)";
    child.style.contentVisibility = "visible";
    if (resize) {
      const height = child.getBoundingClientRect().height;
      this.#animations.push(
        child.animate(
          [{ height: `${String(previous?.height ?? 0)}px` }, { height: `${String(height)}px` }],
          { duration, easing },
        ),
      );
    }
    const contents = child.children.length === 0 ? [child] : [...child.children];
    for (const content of contents) {
      this.#animations.push(
        content.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing }),
      );
    }
    if (previous === undefined) return;
    const ghost = previous.element.cloneNode(true) as HTMLElement;
    ghost.classList.add("patch-ghost");
    ghost.inert = true;
    ghost.setAttribute("aria-hidden", "true");
    ghost.dataset["len"] = "0";
    for (const node of [
      ghost,
      ...ghost.querySelectorAll<HTMLElement>("[data-block], [data-leaf]"),
    ]) {
      node.removeAttribute("data-block");
      node.removeAttribute("data-leaf");
    }
    child.style.position = "relative";
    child.append(ghost);
    const fade = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing });
    fade.addEventListener("finish", () => {
      ghost.remove();
    });
    this.#animations.push(fade);
  }

  /**
   * The leaf the reader last pressed or selected in when it is still in view, and otherwise the
   * leaf at the top of the view.
   */
  #focusElement(bounds: DOMRect): { element: HTMLElement; acted: boolean } | undefined {
    const focused =
      this.#focusedBlock === undefined ? undefined : this.#element(this.#focusedBlock);
    if (focused !== undefined) {
      // The block together with its controls and comparison, which the reader may be looking at.
      const extent = topLevelOf(focused, this.#article).getBoundingClientRect();
      if (extent.bottom > bounds.top && extent.top < bounds.bottom) {
        return { element: focused, acted: true };
      }
    }
    const top = this.topPosition();
    const element = top === undefined ? undefined : this.#element(top.blockId);
    return element === undefined ? undefined : { element, acted: false };
  }

  /** Sets the scroll offset; the scroll event it causes does not move the anchor. */
  #setScroll(value: number): void {
    const container = this.#options.container;
    container.scrollTop = value;
    this.#ownScroll = container.scrollTop;
    this.#knownScroll = container.scrollTop;
  }

  /** Changes the text size and keeps the passage at the top of the view in place. */
  setFontSize(fontSize: number): void {
    if (this.#article === undefined || fontSize === this.#fontSize) {
      this.#fontSize = fontSize;
      return;
    }
    const position = this.topPosition();
    this.#fontSize = fontSize;
    this.#article.style.setProperty("--fs", `${String(fontSize)}px`);
    this.#estimate();
    if (position !== undefined) {
      this.scrollTo(position);
    }
  }

  screenOffset(position: ViewPosition): number | undefined {
    const mapped = this.#patchView && toDisplayPosition(this.#patchView.composed, position);
    if (mapped?.ok) position = mapped.value;
    const element = this.#element(position.blockId);
    return (
      element &&
      ((position.offset > 0 ? lineTopAt(element, position.offset) : undefined) ??
        element.getBoundingClientRect().top) - this.#options.container.getBoundingClientRect().top
    );
  }

  restoreOffset(position: ViewPosition, offset: number): void {
    const current = this.screenOffset(position);
    if (current !== undefined) {
      this.#setScroll(this.#options.container.scrollTop + current - offset);
      this.#captureAnchor();
    }
  }

  /** Whether the displayed chapter contains the block. */
  contains(blockId: string): boolean {
    return this.#element(blockId) !== undefined;
  }

  /** Scrolls so that the position is at the top of the view. Returns false for an unknown block. */
  scrollTo(position: ViewPosition, options: { flash?: boolean } = {}): boolean {
    if (this.#patchView !== undefined) {
      const mapped = toDisplayPosition(this.#patchView.composed, position);
      if (mapped.ok) position = mapped.value;
    }
    const element = this.#element(position.blockId);
    if (element === undefined) {
      return false;
    }
    const container = this.#options.container;
    // The block may be outside the view and not laid out, in which case its text has no boxes to
    // measure. Showing it for the measurement lays it out; once it is in the view it stays so.
    const block = topLevelBlock(element);
    block.style.contentVisibility = "visible";
    const place = (): void => {
      const top =
        (position.offset > 0 && element.dataset["leaf"] !== undefined
          ? lineTopAt(element, position.offset)
          : undefined) ?? element.getBoundingClientRect().top;
      this.#setScroll(
        container.scrollTop + top - container.getBoundingClientRect().top - TOP_INSET,
      );
    };
    // The first placement lays out the blocks around the target; their actual heights may differ
    // from the prediction, so the target is placed again once they are known.
    place();
    place();
    block.style.contentVisibility = "";
    this.#captureAnchor();
    // A jump moves the passage at the top without the reader scrolling, so it is reported here;
    // the scroll events it causes then find the position already reported.
    this.#report(position);
    if (options.flash === true) {
      // Restarting the animation needs a style recalculation between removing and adding the class.
      element.classList.remove("flash");
      element.getBoundingClientRect();
      element.classList.add("flash");
    }
    return true;
  }

  /** The source position of the passage at the top of the view. */
  topPosition(): ViewPosition | undefined {
    const article = this.#article;
    if (article === undefined) {
      return undefined;
    }
    const containerTop = this.#options.container.getBoundingClientRect().top + TOP_INSET;
    const leaves = [...article.querySelectorAll<HTMLElement>("[data-leaf]")];
    const first = firstBelow(leaves, containerTop);
    for (let index = first; index < leaves.length; index += 1) {
      const leaf = leaves[index];
      const id = leaf?.dataset["block"];
      // A block without text, such as an image without a caption, cannot be quoted, so the
      // position is taken from the next block that has text.
      if (leaf === undefined || id === undefined || (this.#leafText.get(id) ?? "").trim() === "") {
        continue;
      }
      const rect = leaf.getBoundingClientRect();
      if (index !== first || rect.top >= containerTop - 1) {
        return this.#sourcePosition(id, 0);
      }
      return this.#sourcePosition(id, this.#offsetAtTop(leaf, containerTop));
    }
    return undefined;
  }

  destroy(): void {
    window.clearTimeout(this.#viewTimer);
    this.#clear();
    this.#resizeObserver.disconnect();
    this.#mathObserver.disconnect();
    this.#options.container.removeEventListener("scroll", this.#onScroll);
    this.#options.host.removeEventListener("click", this.#onMarkerClick, true);
    this.#options.host.removeEventListener("click", this.#onClick);
    document.removeEventListener("selectionchange", this.#onSelection);
    this.#options.host.removeEventListener("pointerdown", this.#onFocus);
  }

  #sourcePosition(blockId: string, offset: number): ViewPosition {
    const view = this.#patchView;
    if (view === undefined) return { blockId, offset };
    const element = this.#element(blockId);
    const inserted = element?.closest<HTMLElement>(".inserted-block");
    const patchId = inserted?.dataset["patch"];
    const mapped = toSourcePosition(
      view.composed,
      patchId === undefined ? { kind: "text", blockId, offset } : { kind: "patchContent", patchId },
    );
    return mapped.ok ? mapped.value : { blockId, offset };
  }

  /** Notes the block the reader presses in, or whose patch controls the reader presses. */
  readonly #onFocus = (event: PointerEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    const leaf =
      target?.closest<HTMLElement>("[data-leaf]") ??
      target
        ?.closest(".rewrite-block, .patch-row, .inserted-block")
        ?.querySelector<HTMLElement>("[data-leaf]");
    this.#focusedBlock = leaf?.dataset["block"];
  };

  readonly #onSelection = (): void => {
    const selection = window.getSelection();
    if (selection === null || selection.isCollapsed || selection.rangeCount === 0) {
      this.#options.onSelection?.(undefined);
      return;
    }
    const range = selection.getRangeAt(0);
    const elementOf = (node: Node): Element | null =>
      node instanceof Element ? node : node.parentElement;
    const start = elementOf(range.startContainer)?.closest<HTMLElement>("[data-leaf]");
    const end = elementOf(range.endContainer)?.closest<HTMLElement>("[data-leaf]");
    const blockId = start?.dataset["block"];
    if (
      start === undefined ||
      start === null ||
      start !== end ||
      blockId === undefined ||
      !this.#article?.contains(start)
    ) {
      this.#options.onSelection?.(undefined);
      return;
    }
    const offsets = selectionOffsets(start, range);
    const marker = this.#markers.selected(start, offsets.start, offsets.end);
    if (!this.#patchView?.composed.mappings.has(blockId)) {
      this.#options.onSelection?.(undefined, marker);
      return;
    }
    const transformId = this.#patchView.composed.mappings.get(blockId)?.edits.at(-1)?.patchId;
    this.#focusedBlock = blockId;
    this.#options.onSelection?.(
      {
        blockId,
        ...offsets,
        ...(transformId === undefined ? {} : { transformId }),
      },
      marker,
    );
  };

  /**
   * The offset of the first character of the first line of `leaf` that is at least half visible
   * below `containerTop`, found by a binary search over the line positions of its characters.
   */
  #offsetAtTop(leaf: HTMLElement, containerTop: number): number {
    const length = this.#leafText.get(leaf.dataset["block"] ?? "")?.length ?? 0;
    const threshold = containerTop - (this.#fontSize * 1.6) / 2;
    let low = 0;
    let high = length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const top = lineTopAt(leaf, middle);
      if (top === undefined || top < threshold) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low < length ? low : 0;
  }

  #element(blockId: string): HTMLElement | undefined {
    return (
      this.#article?.querySelector<HTMLElement>(`[data-block="${CSS.escape(blockId)}"]`) ??
      undefined
    );
  }

  #estimate(): void {
    const article = this.#article;
    const chapter = this.#chapter;
    if (article === undefined || chapter === undefined) {
      return;
    }
    this.#width = article.clientWidth;
    this.#containerWidth = this.#options.container.clientWidth;
    for (const note of article.querySelectorAll<HTMLDetailsElement>(".margin-note")) {
      const layout = this.#options.container.clientWidth >= 980 ? "wide" : "narrow";
      if (note.dataset["layout"] !== layout) {
        note.open = layout === "wide";
        note.dataset["layout"] = layout;
      }
    }
    const byId = new Map(chapter.blocks.map((block) => [block.id, block]));
    for (const element of article.children) {
      const id = element instanceof HTMLElement ? element.dataset["block"] : undefined;
      const block = id === undefined ? undefined : byId.get(id);
      if (block !== undefined && element instanceof HTMLElement) {
        const height = this.#estimator.height(block, this.#width, this.#fontSize);
        element.style.containIntrinsicSize = `auto ${String(Math.round(height))}px`;
      }
    }
  }

  #captureAnchor(): void {
    const article = this.#article;
    if (article === undefined) {
      this.#anchor = undefined;
      return;
    }
    const containerTop = this.#options.container.getBoundingClientRect().top;
    const blocks = [...article.children];
    const element = blocks[firstBelow(blocks, containerTop)];
    this.#anchor =
      element === undefined
        ? undefined
        : { element, top: element.getBoundingClientRect().top - containerTop };
  }

  #keepAnchor(): void {
    const anchor = this.#anchor;
    if (!anchor?.element.isConnected) {
      return;
    }
    const container = this.#options.container;
    const top = anchor.element.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const shift = top - anchor.top;
    if (Math.abs(shift) >= 0.5) {
      this.#setScroll(Math.round(container.scrollTop + shift));
    }
  }

  readonly #onScroll = (): void => {
    const container = this.#options.container;
    const own = this.#ownScroll;
    this.#ownScroll = undefined;
    if (own === undefined || Math.abs(own - container.scrollTop) >= 1) {
      if (!this.#transitioning) {
        this.#captureAnchor();
      } else if (
        this.#anchor !== undefined &&
        container.scrollTop < container.scrollHeight - container.clientHeight - 1
      ) {
        // The reader scrolled while blocks change height: the held passage moves with the
        // scroll. A scroll at the end of the content is the browser clamping it to a shorter
        // chapter, which the correction of the next frame undoes.
        const moved = container.scrollTop - this.#knownScroll;
        this.#anchor = { element: this.#anchor.element, top: this.#anchor.top - moved };
      }
    }
    this.#knownScroll = container.scrollTop;
    this.#scheduleView();
    if (this.#frame !== 0) {
      return;
    }
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      const position = this.topPosition();
      if (position !== undefined) {
        this.#report(position);
      }
    });
  };

  /** Reports the passage at the top of the view unless it is the one reported last. */
  #report(position: ViewPosition): void {
    if (
      position.blockId !== this.#lastReported?.blockId ||
      position.offset !== this.#lastReported.offset
    ) {
      this.#lastReported = position;
      this.#options.onPosition(position);
    }
  }

  // Handle a marked term before a patch or link over the same characters handles the click.
  readonly #onMarkerClick = (event: MouseEvent): void => {
    const leaf =
      event.target instanceof Element && event.target.closest<HTMLElement>("[data-leaf]");
    if (!leaf || event.detail === 0) return;
    const marker = this.#markers.atPoint(leaf, event.clientX, event.clientY);
    if (marker) {
      event.preventDefault();
      event.stopPropagation();
      // The first click of a double-click opened the card. A word selection uses the toolbar.
      this.#options.onMarker?.(window.getSelection()?.isCollapsed ? marker : undefined);
    }
  };

  readonly #onClick = (event: MouseEvent): void => {
    const blocked = event.target instanceof Element ? readBlockedChip(event.target) : undefined;
    if (blocked !== undefined) {
      event.preventDefault();
      this.#options.onBlocked?.(blocked);
      return;
    }
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (link === null) {
      return;
    }
    event.preventDefault();
    this.followLink(link);
  };

  /**
   * Follows a link that the renderer produced, wherever it is displayed: an outside address opens
   * in the browser, and a link into the document goes to its block.
   */
  followLink(link: HTMLAnchorElement, preview = true): void {
    if (link.dataset["external"] !== undefined) {
      this.#options.openExternal(link.href);
      return;
    }
    const target = link.dataset["target"];
    if (target === undefined) {
      return;
    }
    if (preview && link.hasAttribute("data-location")) {
      this.#options.onPreview(target, link);
      return;
    }
    if (!this.scrollTo({ blockId: target, offset: 0 }, { flash: true })) {
      this.#options.onNavigate(target);
    }
  }

  #clear(): void {
    this.#markers.clear();
    this.#decorationCleanup?.();
    this.#decorationCleanup = undefined;
    cancelAnimationFrame(this.#transitionFrame);
    cancelAnimationFrame(this.#estimateFrame);
    this.#estimateFrame = 0;
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    for (const animation of this.#animations) animation.finish();
    this.#animations = [];
    this.#transitioning = false;
    for (const element of this.#article?.children ?? []) {
      this.#resizeObserver.unobserve(element);
    }
    if (this.#article !== undefined) {
      this.#resizeObserver.unobserve(this.#article);
    }
    this.#mathObserver.disconnect();
    this.#article = undefined;
    this.#chapter = undefined;
    this.#anchor = undefined;
    this.#lastReported = undefined;
  }
}

/** The child of the chapter element that contains `element`. */
function topLevelBlock(element: HTMLElement): HTMLElement {
  let current = element;
  while (current.parentElement !== null && !current.parentElement.classList.contains("doc")) {
    current = current.parentElement;
  }
  return current;
}

/** The index of the last element, in document order, whose top edge lies above `y`, or -1. */
function lastAbove(elements: readonly Element[], y: number): number {
  let low = 0;
  let high = elements.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const element = elements[middle];
    if (element !== undefined && element.getBoundingClientRect().top < y) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low - 1;
}

/** The index of the first element, in document order, whose bottom edge lies below `y`. */
function firstBelow(elements: readonly Element[], y: number): number {
  let low = 0;
  let high = elements.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const element = elements[middle];
    if (element !== undefined && element.getBoundingClientRect().bottom <= y) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

export function renderMath(element: HTMLElement): void {
  const tex = element.dataset["tex"];
  if (tex === undefined) {
    return;
  }
  try {
    katex.render(tex, element, {
      displayMode: element.dataset["display"] !== undefined,
      throwOnError: false,
      output: "html",
    });
  } catch {
    element.textContent = tex;
  }
}

/** The ID of the block a top-level element of the article displays. */
function blockIdOf(element: HTMLElement): string | undefined {
  return (
    element.dataset["block"] ?? element.querySelector<HTMLElement>("[data-block]")?.dataset["block"]
  );
}

/** Whether `element` lies entirely above `focus` in document order. */
function isAbove(element: HTMLElement, focus: HTMLElement): boolean {
  return (
    !element.contains(focus) &&
    (element.compareDocumentPosition(focus) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  );
}

/** The element of the article that holds `element`. */
function topLevelOf(element: HTMLElement, article: HTMLElement | undefined): HTMLElement {
  let current = element;
  while (current.parentElement !== null && current.parentElement !== article) {
    current = current.parentElement;
  }
  return current;
}
