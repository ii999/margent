/**
 * The document surface. It renders a document into a host element inside a viewport container,
 * manages that part of the DOM itself, and reports the passage at the top of the view. It has two
 * distinct forms:
 *
 * - Scrolling (`"scroll"`): every chapter of the document flows continuously from top to bottom
 *   in a single vertical scroll. Blocks outside the view are not laid out
 *   (`content-visibility: auto`) and hold their predicted height. When a block above the passage
 *   at the top of the view changes height, the surface corrects the scroll offset so that the
 *   passage stays where it is on screen.
 * - Paginated (`"pages"`): one chapter at a time is laid out into full, non-scrolling pages as
 *   page-view.ts describes. The page begins at the reading position and keeps its start when the
 *   content changes.
 */

import {
  arrangementId,
  chapterTitleLength,
  resolveAnchor,
  toSourcePosition,
  toDisplayPosition,
  type Anchor,
  type Block,
  type Chapter,
  type Selection,
} from "@margent/document";
import katex from "katex";
import type { ArrangementPosition, ExplainedTerm, OutlineChapter } from "@margent/protocol";
import {
  applyTypographyVars,
  resolveTypography,
  typographyKey,
  type TypographyConfig,
} from "../typography.js";
import { TermMarkers, type TermMarker } from "./explained-terms.js";
import { ScrollChapters } from "./scroll-chapters.js";
import { HeightEstimator } from "./estimate.js";
import { lineTopAt, rangeAt, rangeWithinLeaf, selectionOffsets } from "./position.js";
import {
  readBlockedChip,
  renderChapter,
  renderChapters,
  type BlockedChip,
  type RenderContext,
} from "./render.js";
import { decorateChapter, type PatchView } from "./patches.js";
import { firstLeaf, itemKey, PageView, type PageStart, type PageState } from "./page-view.js";
import { PageTransition, type PageSnapshot } from "./page-transition.js";
import type { PageTurnAnimation } from "../shell.js";

/** A location in the source text of a leaf block of the displayed document. */
export interface ViewPosition {
  readonly chapterId?: string;
  readonly arrangement?: ArrangementPosition;
  /** Resolve a reading guide link after its target chapter loads. */
  readonly citation?: Anchor;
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

/** The two forms of the view. */
export type ViewForm = "scroll" | "pages";

/** The current page of the paginated form, with its estimated number. */
export interface PageReport {
  readonly span: 1 | 2;
  readonly number: number;
  /** The estimated number of pages of the document, never less than `number`. */
  readonly count: number;
  /** Whether the page begins at the start of its chapter, or ends at its end. */
  readonly first: boolean;
  readonly last: boolean;
}

/** What a turn did: moved to another page, or found no page there in the chapter. */
export type TurnResult = "moved" | "chapterEnd" | "chapterStart";

interface ScrollTargetOptions {
  readonly flash?: boolean;
  readonly restorePassage?: boolean;
}

export interface SurfaceOptions {
  /** The floating web toolbar, when it overlaps the scroll container. */
  readonly toolbar?: () => HTMLElement | null;
  /** The element that scrolls. */
  readonly container: HTMLElement;
  /** The element inside the container that holds the chapter. */
  readonly host: HTMLElement;
  /** Called after scrolling when the passage at the top of the view has changed. */
  readonly onPosition: (position: ViewPosition) => void;
  /** Called for a link to a block that the displayed chapter does not contain. */
  readonly onNavigate: (blockId: string) => void;
  readonly onChapterNeeded?: (chapterId: string) => void;
  readonly onPreview: (blockId: string, link: HTMLAnchorElement) => void;
  readonly openExternal: (url: string) => void;
  readonly onBlocked?: (blocked: BlockedChip) => void;
  readonly onSelection?: (selection: Selection | undefined, marker?: TermMarker) => void;
  readonly onMarker?: (marker: TermMarker | undefined) => void;
  /** Called when a chapter is shown and when the view settles after scrolling. */
  readonly onReadingView?: (view: ReadingView) => void;
  /**
   * Called with the IDs of the patches within the view whenever the view settles, also when the
   * source range in view is unchanged, such as after a patch arrived or a page turned.
   */
  readonly onPatchesShown?: (patchIds: readonly string[]) => void;
  /** Called in the paginated form when the page or its estimated number changes. */
  readonly onPage?: (page: PageReport) => void;
}

/** Distance in pixels below the top edge of the container at which the top passage is read. */
const TOP_INSET = 4;
/** Extra top clearance for explicit reader jumps (TOC, command palette, links) below the floating toolbar. */
const JUMP_TOP_INSET = 72;
/** How long the view stays still before it counts as settled after scrolling. */
const SETTLE_MS = 150;
/** The shortest interval between two reports of the reading view. */
const READING_VIEW_INTERVAL_MS = 500;
/** How long a selecting drag rests at an edge of the page before the page turns. */
const EDGE_TURN_MS = 400;

export class DocumentSurface {
  readonly #options: SurfaceOptions;
  readonly #markers = new TermMarkers();
  readonly #estimator = new HeightEstimator();
  readonly #pageTransition: PageTransition;
  readonly #resizeObserver: ResizeObserver;
  readonly #mathObserver: IntersectionObserver;
  #chapter: Chapter | undefined;
  #context: RenderContext | undefined;
  #article: HTMLElement | undefined;
  #leafText: ReadonlyMap<string, string> = new Map();
  #typography: TypographyConfig = resolveTypography(undefined);
  #width = 0;
  #containerWidth = 0;
  #estimateFrame = 0;
  /** The block at the top of the view and its distance from the container's top edge. */
  #anchor: { element: Element; top: number } | undefined;
  #lastReported: ViewPosition | undefined;
  #frame = 0;
  #patchView: PatchView | undefined;
  /** The timer that samples the patches in view after a chapter or layer is rendered. */
  #shownTimer = 0;
  #transitionFrame = 0;
  #transitioning = false;
  #focusedBlock: string | undefined;
  /** Chapter pinned by an explicit TOC jump when it sits near the clamped bottom of the document. */
  #pinnedChapter: string | undefined;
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
  #form: ViewForm = "scroll";
  #spread = false;
  #pages: PageView | undefined;
  #page: PageState | undefined;
  /** The source position of the page's start, for a start whose leaf changes. */
  #pageSource: ViewPosition | undefined;
  /** Retain the hidden point for undo, only until the reader navigates away. */
  #hiddenPoint: ViewPosition | undefined;
  /** Pages already turned through, by the key of their start: where the next page begins. */
  #nextPages = new Map<string, PageStart | undefined>();
  #previousPages = new Map<string, PageStart>();
  /** The start of the last page of a chapter that the reader turned forward from, by chapter. */
  #lastPages = new Map<string, PageStart>();
  #pageNumber = 1;
  #chapters: readonly Chapter[] = [];
  #pageEstimates = new WeakMap<Chapter, number>();
  #estimateKey = "";
  #pageFrame = 0;
  #activeView: HTMLElement | undefined;
  #dragging = false;
  #capturingPreview = false;
  #edgeTimer = 0;
  #edgeDirection: 1 | -1 | 0 = 0;

  constructor(options: SurfaceOptions) {
    this.#options = options;
    this.#pageTransition = new PageTransition(options.container, options.host);
    this.#resizeObserver = new ResizeObserver((entries) => {
      if (this.#form === "pages") {
        this.#schedulePageLayout();
        return;
      }
      // Hold the passage before paint when a block above it changes height.
      // Reading unrelated off-screen geometry during delivery can force WebKit
      // to lay out skipped paragraphs and deliver another resize in the same frame.
      const anchor = this.#anchor?.element;
      if (anchor?.isConnected && entries.some(({ target }) => isAbove(target, anchor))) {
        this.#keepAnchor();
      }
      if (this.#estimateFrame) return;
      this.#estimateFrame = requestAnimationFrame(() => {
        this.#estimateFrame = 0;
        if (
          this.#article &&
          (this.#article.clientWidth !== this.#width ||
            options.container.clientWidth !== this.#containerWidth)
        )
          this.#estimate();
        this.#keepAnchor();
      });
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
    options.container.dataset["view"] = this.#form;
    options.container.addEventListener("scroll", this.#onScroll, { passive: true });
    options.host.addEventListener("click", this.#onMarkerClick, true);
    options.host.addEventListener("click", this.#onClick);
    document.addEventListener("selectionchange", this.#onSelection);
    options.host.addEventListener("pointerdown", this.#onFocus);
    window.addEventListener("pointermove", this.#onDrag);
    window.addEventListener("pointerup", this.#onDragEnd);
    window.addEventListener("pointercancel", this.#onDragEnd);
  }

  #scrollChapters: ScrollChapters | undefined;
  #singleChapterScroll = false;
  #outline: readonly OutlineChapter[] = [];
  readonly #measuredChapters = new Map<string, number>();

  setOutline(chapters: readonly OutlineChapter[]): void {
    this.#outline = chapters;
  }

  /**
   * Controls whether scrolling mode renders only the active chapter (`true`, used for multi-file
   * Markdown folders) or concatenates all chapters continuously (`false`).
   */
  setSingleChapterScroll(single: boolean): void {
    this.#singleChapterScroll = single;
  }

  get singleChapterScroll(): boolean {
    return this.#singleChapterScroll;
  }

  #chapterHeight(chapter: OutlineChapter): number {
    const width = Math.max(
      240,
      this.#pages?.columnWidth ?? this.#article?.clientWidth ?? this.#options.host.clientWidth,
    );
    const { textSize, lineHeightRatio, letterSpacingRatio } = this.#typography;
    const lines = (chapter.characters * textSize * (0.53 + letterSpacingRatio)) / width;
    return (
      this.#measuredChapters.get(chapter.id) ??
      Math.max(80, (lines + chapter.blockIds.length) * textSize * lineHeightRatio)
    );
  }

  #readingInset(): number {
    const toolbar = this.#options.toolbar?.();
    if (!toolbar) return TOP_INSET;
    const covered =
      toolbar.getBoundingClientRect().bottom - this.#options.container.getBoundingClientRect().top;
    return Math.max(0, covered) + TOP_INSET;
  }

  /** The unloaded chapter at the viewport's leading edge during a scroll or scrub. */
  #visiblePlaceholder(inset = this.#readingInset()): HTMLElement | undefined {
    if (this.#form !== "scroll" || !this.#article) return undefined;
    const top = this.#options.container.getBoundingClientRect().top + inset;
    const sections = this.#article.querySelectorAll<HTMLElement>(":scope > [data-unloaded]");
    for (const section of sections) {
      const rect = section.getBoundingClientRect();
      if (rect.top <= top && top <= rect.bottom) return section;
    }
    return undefined;
  }

  get form(): ViewForm {
    return this.#form;
  }

  get typography(): TypographyConfig {
    return this.#typography;
  }

  get fontSize(): number {
    return this.#typography.textSize;
  }

  get hasDocument(): boolean {
    return this.#article !== undefined;
  }

  setExplainedTerms(terms: readonly ExplainedTerm[], sourceId: string, versionId: string): void {
    this.#markers.setTerms(terms, sourceId, versionId);
    if (this.#article) this.#markers.render(this.#article, this.#leafText);
    this.#onSelection();
  }

  /** Switches between the scrolling and the paginated form and keeps the passage at the top. */
  setView(form: ViewForm): void {
    if (form === this.#form) return;
    // The displayed passage, not its source position: several places inside inserted content map
    // to the same source position, the block the insertion is anchored to.
    const position = this.#topDisplay(TOP_INSET);
    const activeChapterId = position?.chapterId ?? this.#chapter?.id ?? this.#chapters[0]?.id;
    this.#form = form;
    this.#options.container.dataset["view"] = form;
    const context = this.#context;
    if (this.#article === undefined || context === undefined) return;
    this.#nextPages.clear();
    this.#previousPages.clear();
    this.#lastPages.clear();
    if (form === "pages") {
      const chapter =
        this.#chapters.find((entry) => entry.id === activeChapterId) ??
        this.#chapter ??
        this.#chapters[0];
      if (chapter === undefined) return;
      // Reset scroll before measuring the page's height from the top of the host.
      this.#setScroll(0);
      this.#renderChapter(chapter, context, this.#typography, this.#patchView);
      const pages = this.#pages;
      if (pages === undefined) return;
      if (position !== undefined && this.contains(position.blockId)) {
        this.#goTo(pages, position);
      } else {
        this.#layoutPage(pages, pages.forward(this.#firstStart(pages)), "jump");
        const top = this.topPosition();
        if (top !== undefined) this.#report(top);
      }
      return;
    }
    this.#pages?.destroy();
    this.#pages = undefined;
    this.#page = undefined;
    const chapters =
      this.#chapters.length > 0
        ? this.#chapters
        : this.#chapter === undefined
          ? []
          : [this.#chapter];
    const active = chapters.find((entry) => entry.id === activeChapterId) ?? chapters[0];
    this.#renderScroll(chapters, active, context, this.#typography, this.#patchView);
    if (position !== undefined && this.#scrollToDisplay(position, {}, TOP_INSET)) return;
    if (activeChapterId !== undefined && this.scrollToChapter(activeChapterId)) return;
    this.#setScroll(0);
    this.#captureAnchor();
  }

  setSpread(enabled: boolean): void {
    if (this.#spread === enabled) return;
    this.#spread = enabled;
    if (this.#pages !== undefined) {
      this.#pages.setSpread(enabled);
      this.#relayoutPages();
    }
  }

  /** Continues the page count from a page of another chapter that the reader turned from. */
  setPageNumber(number: number): void {
    if (this.#page === undefined) return;
    this.#pageNumber = Math.max(1, number);
    this.#reportPage();
  }

  /** The chapters of the document, from which page numbers are estimated. */
  setChapters(chapters: readonly Chapter[]): void {
    this.#chapters = chapters;
    if (this.#pages !== undefined && this.#page !== undefined) this.#reportPage();
  }

  /** Sets the optional transition animation played when turning pages in paginated mode. */
  setPageTurnAnimation(animation: PageTurnAnimation): void {
    this.#pageTransition.setStyle(animation);
  }

  /** Whether an interactive page drag or its release spring is currently active. */
  get isPageDragging(): boolean {
    return this.#pageTransition.isDragging;
  }

  /** A touch down in prose is also a potential selection until the swipe locks horizontally. */
  beginTouchPageDrag(onCommit: (direction: 1 | -1) => void, timestampMs: number): boolean {
    if (window.getSelection()?.isCollapsed === false) return false;
    this.#onDragEnd();
    return this.beginPageDrag(onCommit, timestampMs);
  }

  /**
   * Begins (or interrupts mid-spring) a 1:1 finger-tracked page-turn gesture in paginated mode.
   * Returns `false` when paginated mode is inactive, a text-selection drag is underway, or page
   * turn animation is `"none"`.
   */
  beginPageDrag(onCommit: (direction: 1 | -1) => void, timestampMs?: number): boolean {
    if (
      this.#form !== "pages" ||
      this.#dragging ||
      this.#article === undefined ||
      this.#pages === undefined
    ) {
      return false;
    }
    return this.#pageTransition.beginDrag(
      {
        capturePreview: (direction) => this.#capturePreviewPage(direction),
        commit: onCommit,
      },
      timestampMs,
    );
  }

  /** Advances an active 1:1 finger-tracked page drag by `deltaPx` CSS pixels. */
  updatePageDrag(deltaPx: number, timestampMs: number): void {
    this.#pageTransition.updateDrag(deltaPx, timestampMs);
  }

  /** Ends an active 1:1 finger-tracked page drag and releases into the settling spring. */
  endPageDrag(cancelled: boolean, timestampMs: number): void {
    this.#pageTransition.endDrag(cancelled, timestampMs);
  }

  /** Cancels any active page-turn transition or interactive drag immediately. */
  cancelPageDrag(): void {
    this.#pageTransition.cancel();
  }

  /**
   * Captures the current paginated view, applies `apply` synchronously, and plays the configured
   * directional page-turn animation when paginated mode is active and no selection drag is underway.
   */
  animateTurn(direction: 1 | -1, apply: () => void): void {
    const snapshot =
      this.#form === "pages" &&
      !this.#dragging &&
      this.#article !== undefined &&
      this.#pages !== undefined
        ? this.#pageTransition.capture(this.#article, this.#pages.shown, this.#pages.cues)
        : undefined;
    apply();
    if (snapshot !== undefined && this.#form === "pages" && this.#article !== undefined) {
      this.#pageTransition.play(snapshot, direction);
    }
  }

  /** Turns to the next or the previous page of the chapter. */
  turn(direction: 1 | -1, options?: { readonly animate?: boolean }): TurnResult {
    const animate = options?.animate !== false;
    if (animate) {
      this.#pageTransition.flushPendingCommit();
    }
    // A decoded image may already have resized the visible page before the observer's frame.
    this.#syncPageLayout();
    const pages = this.#pages;
    const page = this.#page;
    if (pages === undefined || page === undefined) {
      return direction === 1 ? "chapterEnd" : "chapterStart";
    }
    const run = (apply: () => void): void => {
      if (animate) {
        this.animateTurn(direction, apply);
      } else {
        apply();
      }
    };
    if (direction === 1) {
      if (page.next === undefined) {
        // The reader may turn back into this chapter; its last page is then this one.
        if (this.#chapter !== undefined) this.#lastPages.set(this.#chapter.id, page.start);
        return "chapterEnd";
      }
      const next = page.next;
      run(() => {
        const state = this.#stateFrom(pages, next);
        this.#previousPages.set(startKey(state.start), page.start);
        this.#layoutPage(pages, state, "forward");
      });
      return "moved";
    }
    if (page.first) return "chapterStart";
    run(() => {
      const known = this.#previousPages.get(startKey(page.start));
      let state = known === undefined ? undefined : this.#stateFrom(pages, known);
      // A page turned through before is shown again only while it still ends where this page
      // begins; otherwise the page before is filled upward to end there.
      if (state?.next === undefined || startKey(state.next) !== startKey(page.start)) {
        state = pages.backward(page.start);
        this.#nextPages.set(startKey(state.start), page.start);
      }
      this.#layoutPage(pages, state, "backward");
    });
    return "moved";
  }

  /**
   * Builds a detached visual preview sheet for the adjacent page in `direction` without mutating
   * live pagination state, returning `undefined` at the document's start or end boundary.
   */
  #capturePreviewPage(direction: 1 | -1): PageSnapshot | undefined {
    const page = this.#page;
    if (this.#form !== "pages" || page === undefined) return undefined;
    const sameChapter = direction === 1 ? page.next !== undefined : !page.first;
    return sameChapter
      ? this.#captureSameChapterPreview(direction)
      : this.#captureCrossChapterPreview(direction);
  }

  #captureSameChapterPreview(direction: 1 | -1): PageSnapshot | undefined {
    const article = this.#article;
    const pages = this.#pages;
    const page = this.#page;
    if (article === undefined || pages === undefined || page === undefined) return undefined;
    if (direction === 1 && page.next === undefined) return undefined;
    if (direction === -1 && page.first) return undefined;

    const selection = window.getSelection();
    const savedSelection =
      selection !== null &&
      selection.rangeCount > 0 &&
      selection.anchorNode !== null &&
      selection.focusNode !== null &&
      (article.contains(selection.anchorNode) || article.contains(selection.focusNode))
        ? {
            anchorNode: selection.anchorNode,
            anchorOffset: selection.anchorOffset,
            focusNode: selection.focusNode,
            focusOffset: selection.focusOffset,
          }
        : undefined;
    const activeElement =
      document.activeElement instanceof HTMLElement && article.contains(document.activeElement)
        ? document.activeElement
        : undefined;

    const layoutTarget = (): void => {
      if (direction === 1) {
        if (page.next !== undefined) this.#stateFrom(pages, page.next);
        return;
      }
      const known = this.#previousPages.get(startKey(page.start));
      const state = known === undefined ? undefined : this.#stateFrom(pages, known);
      if (state?.next === undefined || startKey(state.next) !== startKey(page.start)) {
        pages.backward(page.start);
      }
    };

    this.#capturingPreview = true;
    try {
      layoutTarget();
      if (this.#renderPendingMath(pages.shown)) {
        layoutTarget();
      }
      return this.#pageTransition.captureDetached(article, pages.shown, pages.cues);
    } finally {
      this.#stateFrom(pages, page.start);
      if (savedSelection !== undefined) {
        const currentSelection = window.getSelection();
        if (
          currentSelection !== null &&
          savedSelection.anchorNode.isConnected &&
          savedSelection.focusNode.isConnected
        ) {
          try {
            currentSelection.setBaseAndExtent(
              savedSelection.anchorNode,
              savedSelection.anchorOffset,
              savedSelection.focusNode,
              savedSelection.focusOffset,
            );
          } catch {
            // Selection node can no longer hold a range.
          }
        }
      }
      if (
        activeElement !== undefined &&
        activeElement.isConnected &&
        document.activeElement !== activeElement
      ) {
        activeElement.focus({ preventScroll: true });
      }
      this.#capturingPreview = false;
    }
  }

  #captureCrossChapterPreview(direction: 1 | -1): PageSnapshot | undefined {
    const pages = this.#pages;
    const currentId = this.#chapter?.id;
    if (pages === undefined || currentId === undefined) return undefined;
    const index = this.#outline.findIndex((entry) => entry.id === currentId);
    const targetOutline = index === -1 ? undefined : this.#outline[index + direction];
    if (targetOutline === undefined) return undefined;

    const targetChapter = this.#chapters.find((entry) => entry.id === targetOutline.id);
    const context = this.#context;
    if (targetChapter === undefined || context === undefined) {
      return this.#pageTransition.createBlankSnapshot();
    }

    const livePage = this.#options.host.parentElement;
    const tempPage = document.createElement("div");
    if (livePage !== null && livePage !== this.#options.container) {
      tempPage.className = livePage.className;
      tempPage.classList.remove(
        "page-turn-live",
        "page-turn-live-top",
        "page-turn-edge-left",
        "page-turn-edge-right",
        "page-turn-shadow-right",
      );
      const docWidth = livePage.style.getPropertyValue("--doc-width");
      if (docWidth !== "") tempPage.style.setProperty("--doc-width", docWidth);
    } else {
      tempPage.className = "reader-page";
    }
    tempPage.style.position = "absolute";
    tempPage.style.inset = "0";
    tempPage.style.visibility = "hidden";
    tempPage.style.pointerEvents = "none";
    tempPage.setAttribute("aria-hidden", "true");

    const rendered = renderChapter(targetChapter, context);
    const tempArticle = rendered.element;
    let cleanup: (() => void) | undefined;
    let tempPages: PageView | undefined;
    try {
      if (this.#patchView !== undefined) {
        const shadowPatchView: PatchView = {
          ...this.#patchView,
          threads: () => undefined,
          threadHost: () => undefined,
          glosses: { observe: () => () => undefined, opened: () => undefined },
        };
        cleanup = decorateChapter(tempArticle, context, shadowPatchView, rendered.leafText);
      }
      tempArticle.style.setProperty("--fs", `${String(this.#typography.textSize)}px`);
      applyTypographyVars(tempArticle, this.#typography);
      tempPage.append(tempArticle);
      this.#options.container.append(tempPage);
      tempPages = new PageView(
        tempArticle,
        pages.height,
        (id) => rendered.leafText.get(id)?.length ?? 0,
        this.#spread,
      );
      const layoutTarget = (): void => {
        if (tempPages === undefined) return;
        if (direction === 1) {
          tempPages.forward(this.#firstStart(tempPages));
          return;
        }
        const left = this.#lastPages.get(targetChapter.id);
        const state = left === undefined ? undefined : tempPages.forward(left);
        if (state?.next !== undefined || state === undefined) {
          tempPages.backward(undefined);
        }
      };
      layoutTarget();
      if (this.#renderPendingMath(tempPages.shown, false)) {
        layoutTarget();
      }
      return this.#pageTransition.captureDetached(tempArticle, tempPages.shown, tempPages.cues);
    } finally {
      tempPages?.destroy();
      cleanup?.();
      tempPage.remove();
    }
  }

  #renderPendingMath(elements: readonly HTMLElement[], unobserve = true): boolean {
    let rendered = false;
    for (const item of elements) {
      for (const math of item.querySelectorAll<HTMLElement>(".math[data-tex]")) {
        if (math.querySelector(".katex") === null) {
          if (unobserve) this.#mathObserver.unobserve(math);
          renderMath(math);
          rendered = true;
        }
      }
    }
    return rendered;
  }

  /** Shows the last page of the chapter. */
  goToEnd(): void {
    const pages = this.#pages;
    if (pages === undefined) return;
    this.#pageTransition.cancel();
    // The last page the reader left the chapter from, while it still ends the chapter.
    const left = this.#chapter === undefined ? undefined : this.#lastPages.get(this.#chapter.id);
    let state = left === undefined ? undefined : pages.forward(left);
    if (state?.next !== undefined || state === undefined) {
      state = pages.backward(undefined);
      this.#nextPages.set(startKey(state.start), undefined);
    }
    this.#layoutPage(pages, state, "jump");
    const top = this.topPosition();
    if (top !== undefined) this.#report(top);
  }

  /**
   * Show the opening of this window's insertion once. Never follow later tokens
   * or pull a reader back after they moved to a different passage.
   */
  revealBlock(blockId: string, sourceId: string): boolean {
    const pages = this.#pages;
    const source = this.#element(sourceId);
    if (!source || this.#focusedBlock !== sourceId || source.closest(".off-page")) return false;
    const viewport = this.#options.container.getBoundingClientRect();
    const passage = source.getBoundingClientRect();
    if (passage.top >= viewport.bottom || passage.bottom <= viewport.top) return false;
    if (pages === undefined) {
      const target = this.#element(blockId)?.getBoundingClientRect();
      if (!target) return false;
      const inset = viewport.height - Math.min(viewport.height / 4, target.height);
      if (target.top <= viewport.top + inset) return false;
      return this.#scrollToDisplay({ blockId, offset: 0 }, {}, inset);
    }
    return this.#revealOnPage(pages, blockId);
  }

  #revealOnPage(pages: PageView, blockId: string): boolean {
    const isVisibleOnPage = (): boolean => {
      const element = this.#element(blockId);
      if (element === undefined) return false;
      if (element.closest(".off-page") !== null) return false;
      const band = pages.band();
      const rect = element.getBoundingClientRect();
      return rect.height > 0 && rect.top < band.bottom - 8 && rect.bottom > band.top + 8;
    };
    if (isVisibleOnPage()) return false;
    const targetIndex = pages.itemOfBlock(blockId);
    if (targetIndex === -1) return false;
    const currentLast = pages.shown.at(-1);
    const currentLastIndex = currentLast === undefined ? -1 : pages.items.indexOf(currentLast);
    if (targetIndex >= currentLastIndex && this.#page?.next !== undefined) {
      if (this.turn(1) === "moved" && isVisibleOnPage()) return true;
    }
    this.#goTo(pages, { blockId, offset: 0 });
    return true;
  }

  /** Lays out the page that begins at `start`, as it was shown when the reader turned through it. */
  #stateFrom(pages: PageView, start: PageStart): PageState {
    const key = startKey(start);
    return this.#nextPages.has(key)
      ? pages.backward(this.#nextPages.get(key))
      : pages.forward(start);
  }

  #firstStart(pages: PageView): PageStart {
    const first = pages.items[0];
    return { item: (first && itemKey(first)) ?? "" };
  }

  #layoutPage(
    pages: PageView,
    state: PageState,
    how: "forward" | "backward" | "jump" | "refill",
  ): void {
    if (how !== "refill") {
      this.#activeView = undefined;
      this.#hiddenPoint = undefined;
    }
    const previousSpan = this.#page?.span ?? 1;
    this.#page = state;
    this.#width = pages.columnWidth;
    this.#containerWidth = this.#options.container.clientWidth;
    this.#pageSource = this.#pageTopPosition(pages);
    if (how === "forward") this.#pageNumber += previousSpan;
    else if (how === "backward") this.#pageNumber = Math.max(1, this.#pageNumber - state.span);
    else if (how === "jump") this.#pageNumber = this.#estimatePageNumber(pages, state.start);
    this.#reportPage();
    this.#scheduleView();
    if ((how === "forward" || how === "backward") && this.#pageSource !== undefined) {
      this.#report(this.#pageSource);
    }
  }

  /** Shows the page that holds the display position, starting at its line. */
  #goTo(pages: PageView, position: ViewPosition, flash?: HTMLElement): void {
    this.#pageTransition.cancel();
    const start = this.#startFor(pages, position);
    const lead = this.#chapter && chapterTitleLength(this.#chapter);
    const target = this.#element(position.blockId);
    const includeTitle =
      lead &&
      this.#chapter?.blocks[lead]?.id === position.blockId &&
      target?.classList.contains("reading-arrangement");
    this.#nextPages.clear();
    this.#previousPages.clear();
    const state = pages.forward(includeTitle ? this.#firstStart(pages) : start);
    this.#layoutPage(
      pages,
      includeTitle && target?.classList.contains("off-page") ? pages.forward(start) : state,
      "jump",
    );
    const top = this.topPosition();
    if (top !== undefined) this.#report(top);
    if (flash !== undefined) {
      flash.classList.remove("flash");
      flash.getBoundingClientRect();
      flash.classList.add("flash");
    }
  }

  /** Displays a change of the patch layer on the current page, whose start stays where it is. */
  #updatePage(chapter: Chapter, context: RenderContext, patchView: PatchView): void {
    const previous = this.#page;
    const source = this.#pageSource;
    const oldText = this.#leafText;
    const oldLeaf = previous && this.#startLeaf(previous.start);
    const committed =
      previous && this.#patchView?.streaming.get(previous.start.item)?.committedBlockId;
    const oldShown = new Map<string, { element: HTMLElement; height: number }>();
    for (const element of this.#pages?.shown ?? []) {
      const key = itemKey(element);
      if (key !== undefined) {
        oldShown.set(key, { element, height: element.getBoundingClientRect().height });
      }
    }
    this.#renderChapter(chapter, context, this.#typography, patchView);
    const pages = this.#pages;
    if (pages === undefined) return;
    let start = previous && this.#carryStart(pages, previous.start, oldLeaf, oldText, committed);
    if (
      source?.arrangement &&
      patchView.composed.patches.get(source.arrangement.patchId)?.status === "off"
    ) {
      this.#hiddenPoint = source;
    } else if (this.#hiddenPoint?.arrangement) {
      const hidden = this.#hiddenPoint;
      const status = patchView.composed.patches.get(this.#hiddenPoint.arrangement.patchId)?.status;
      if (status !== "off") {
        this.#hiddenPoint = undefined;
        const restored = this.#displayPosition(hidden);
        if (
          restored.blockId !== hidden.blockId &&
          (!hidden.chapterId || hidden.chapterId === chapter.id)
        )
          start = this.#startFor(pages, restored);
      }
    }
    if (start === undefined) {
      // The text before the start changed, as in a rewrite of its block: its source position
      // finds the line again.
      const display = source && this.#displayPosition(source);
      start = display === undefined ? this.#firstStart(pages) : this.#startFor(pages, display);
    }
    const refilled = pages.forward(start);
    // A streaming answer can start the next page under a temporary operation ID.
    // Transfer the return position to its committed block. Back navigation still
    // verifies that the saved page ends at the new start before using it.
    if (previous && previous.start.item !== refilled.start.item) {
      const oldKey = startKey(previous.start);
      const back = this.#previousPages.get(oldKey);
      if (back && committed !== undefined) {
        this.#previousPages.delete(oldKey);
        this.#previousPages.set(startKey(refilled.start), back);
        const backKey = startKey(back);
        const end = this.#nextPages.get(backKey);
        if (end && startKey(end) === oldKey) this.#nextPages.set(backKey, refilled.start);
      }
    }
    this.#layoutPage(pages, refilled, "refill");
    // A guide can appear on the open page without a jump, even at the same source offset.
    if (this.#pageSource && (source?.arrangement || this.#pageSource.arrangement))
      this.#report(this.#pageSource);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const element of pages.shown) {
      const key = itemKey(element);
      const old = key === undefined ? undefined : oldShown.get(key);
      if (old?.element.textContent === element.textContent) continue;
      if (element.classList.contains("streaming") || element.querySelector(".streaming") !== null) {
        continue;
      }
      this.#transition(element, old, false);
    }
  }

  /**
   * The leaf and offset where a page start lies, before the chapter is rendered again. A start at
   * the top of an item lies at the start of the item's first leaf.
   */
  #startLeaf(start: PageStart): { leaf: string; offset: number } | undefined {
    if (start.leaf !== undefined && start.offset !== undefined) {
      return { leaf: start.leaf, offset: start.offset };
    }
    if (start.view !== undefined || start.row !== undefined || start.shift !== undefined)
      return undefined;
    const pages = this.#pages;
    const item = pages?.items[pages.indexOf(start.item)];
    const leaf = item === undefined ? undefined : firstLeaf(item);
    return leaf === undefined ? undefined : { leaf, offset: 0 };
  }

  /**
   * The page start after the chapter was rendered again, while the text before it is unchanged.
   * Streamed text grows after the start, and the answer that ends a stream replaces its
   * provisional blocks with blocks of the same text under other IDs; neither moves the start.
   * Inserted content has no source position of its own, so mapping through the source would
   * move the start to the block the insertion is anchored to.
   */
  #carryStart(
    pages: PageView,
    start: PageStart,
    position: { leaf: string; offset: number } | undefined,
    oldText: ReadonlyMap<string, string>,
    committed: string | undefined,
  ): PageStart | undefined {
    // An empty placeholder has no first leaf. Match it by transaction instead of
    // returning to the source page or picking an unrelated simultaneous insertion.
    const saved = committed && pages.indexOf(committed) !== -1 ? { item: committed } : undefined;
    if (
      (start.leaf === undefined || start.offset === undefined) &&
      pages.indexOf(start.item) !== -1
    ) {
      return start;
    }
    if (position === undefined) return saved;
    const { leaf, offset } = position;
    const text = oldText.get(leaf);
    if (text === undefined) return saved;
    const at = (id: string): PageStart | undefined => {
      const item = pages.items[pages.itemOfBlock(id)];
      const key = item === undefined ? undefined : itemKey(item);
      return key === undefined
        ? undefined
        : { item: key, leaf: id, offset, ...(start.exact === true ? { exact: true } : {}) };
    };
    if (this.#leafText.get(leaf)?.startsWith(text.slice(0, offset)) === true) {
      return at(leaf);
    }
    // The text up to the start, and at least this much of the leaf, identifies the block that
    // took the leaf's place. A block new to this rendering is preferred; the committed answer
    // may also have been shown beside its provisional block before that block was removed.
    const identifying = text.slice(0, Math.max(offset, 40));
    if (identifying.trim() === "") return saved;
    const matching = [...this.#leafText].filter(
      ([id, newText]) => id !== leaf && newText.startsWith(identifying),
    );
    const found = matching.find(([id]) => !oldText.has(id)) ?? matching[0];
    return found === undefined ? saved : at(found[0]);
  }

  #startFor(pages: PageView, position: ViewPosition): PageStart {
    const item = pages.items[pages.itemOfBlock(position.blockId)];
    const key = item === undefined ? undefined : itemKey(item);
    if (key === undefined) return this.#firstStart(pages);
    const target = this.#element(position.blockId);
    // A destination heading immediately above a transferred section is not its source.
    // A direct jump must preserve the moved heading as the saved reading position.
    const moved = target?.dataset["sectionSource"] !== undefined && position.offset === 0;
    return target?.dataset["leaf"] !== undefined
      ? {
          item: key,
          leaf: position.blockId,
          offset: position.offset,
          ...(moved && { exact: true }),
        }
      : { item: key };
  }

  #displayPosition(position: ViewPosition): ViewPosition {
    if (this.#patchView === undefined) return position;
    const { composed } = this.#patchView;
    const at = position.arrangement;
    if (at) {
      const state = composed.patches.get(at.patchId);
      const item = arrangementId(at.patchId);
      const leaf = item + "." + String(at.point);
      const text = this.#leafText.get(leaf);
      if (
        (state?.status === "arranged" || state?.status === "attached") &&
        state.blockId === position.blockId &&
        text !== undefined &&
        at.offset <= text.length
      ) {
        // Include the controls and goal when the saved page started at the first point.
        return { blockId: at.point === 0 && at.offset === 0 ? item : leaf, offset: at.offset };
      }
    }
    if (position.citation) {
      const match = resolveAnchor(this.#patchView.source, this.#patchView.layer, position.citation);
      if (match.ok) position = { blockId: position.blockId, offset: match.value.start };
    }
    const mapped = toDisplayPosition(composed, position);
    return mapped.ok ? mapped.value : position;
  }

  /** Fills the current page again from its start, after the page or the text changed size. */
  #relayoutPages(): void {
    const pages = this.#pages;
    if (pages === undefined) return;
    this.#pageTransition.cancel();
    pages.setHeight(this.#pageHeight());
    this.#nextPages.clear();
    this.#previousPages.clear();
    this.#lastPages.clear();
    this.#layoutPage(pages, pages.forward(this.#page?.start ?? this.#firstStart(pages)), "jump");
  }

  /** Lays the view out again after the space around the text changed without a resize. */
  surroundingsChanged(): void {
    if (this.#form === "pages") {
      this.#schedulePageLayout();
    } else if (this.#options.container.scrollTop === 0) {
      // At the start, let the first line move with the toolbar margin. Compensating for
      // the new margin would scroll it under the toolbar and trigger auto-hide.
      this.#captureAnchor();
    } else {
      this.#keepAnchor();
    }
  }

  #schedulePageLayout(): void {
    if (this.#pageFrame !== 0 || this.#pages === undefined) return;
    this.#pageFrame = requestAnimationFrame(() => {
      this.#pageFrame = 0;
      this.#syncPageLayout();
    });
  }

  #syncPageLayout(): void {
    const pages = this.#pages;
    const article = this.#article;
    if (pages === undefined || article === undefined) return;
    const height = this.#pageHeight();
    if (
      Math.abs(height - pages.height) >= 1 ||
      pages.columnWidth !== this.#width ||
      this.#options.container.clientWidth !== this.#containerWidth
    ) {
      this.#relayoutPages();
    } else if (pages.contentResized) {
      // An explicit action can grow a view enough to move it off the page.
      // Keep that control visible without following unrelated image or font loads.
      const active = this.#activeView;
      const id =
        active?.isConnected && !active.closest(".off-page") ? active.dataset["block"] : undefined;
      this.#nextPages.clear();
      this.#previousPages.clear();
      this.#lastPages.clear();
      this.#layoutPage(
        pages,
        pages.forward(this.#page?.start ?? this.#firstStart(pages)),
        "refill",
      );
      if (id) this.#revealOnPage(pages, id);
    }
  }

  /** Floating controls never take space from the reading area. */
  #pageHeight(): number {
    const container = this.#options.container;
    const top =
      this.#options.host.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop;
    const pad = Number.parseFloat(
      getComputedStyle(this.#options.host.parentElement ?? container).paddingBottom,
    );
    return Math.max(16, Math.floor(container.clientHeight - top - pad));
  }

  #pageTopPosition(pages: PageView): ViewPosition | undefined {
    const display = this.#pageTopDisplay(pages);
    if (display === undefined) return undefined;
    const source = this.#sourcePosition(display.blockId, display.offset);
    return display.chapterId === undefined ? source : { ...source, chapterId: display.chapterId };
  }

  /** The displayed leaf and offset at which the page begins. */
  #pageTopDisplay(pages: PageView): ViewPosition | undefined {
    const chapterId = this.#chapter?.id;
    const withChapter = (blockId: string, offset: number): ViewPosition =>
      chapterId === undefined ? { blockId, offset } : { chapterId, blockId, offset };
    const start = this.#page?.start;
    if (start?.leaf !== undefined && start.offset !== undefined) {
      return withChapter(start.leaf, start.offset);
    }
    // A page that continues a table begins at a row, which the table's text locates.
    const row = start === undefined ? undefined : pages.tablePosition(start);
    if (row !== undefined) return withChapter(row.leaf, row.offset);
    const index = start === undefined ? 0 : Math.max(0, pages.indexOf(start.item));
    for (const item of pages.items.slice(index)) {
      for (const leaf of [
        ...(item.dataset["leaf"] !== undefined ? [item] : []),
        ...item.querySelectorAll<HTMLElement>("[data-leaf]"),
      ]) {
        const id = leaf.dataset["block"];
        if (id !== undefined && (this.#leafText.get(id) ?? "").trim() !== "") {
          return withChapter(id, 0);
        }
      }
    }
    return undefined;
  }

  /** The source leaves on the page, and the one about two pages ahead by predicted heights. */
  #pageReadingView(pages: PageView): ReadingView | undefined {
    const sourceLeaves = this.#patchView?.composed.mappings;
    const isSource = (element: HTMLElement): boolean => {
      const id = element.dataset["block"];
      return (
        id !== undefined &&
        (sourceLeaves === undefined || sourceLeaves.has(id)) &&
        element.closest("[hidden]") === null
      );
    };
    const leavesOf = (item: HTMLElement): HTMLElement[] =>
      [
        ...(item.dataset["leaf"] !== undefined ? [item] : []),
        ...item.querySelectorAll<HTMLElement>("[data-leaf]"),
      ].filter(isSource);
    const visible = pages.shown.flatMap(leavesOf).filter((leaf) => {
      const rect = leaf.getBoundingClientRect();
      const band = pages.band(rect.left);
      return rect.height > 0 && rect.bottom > band.top && rect.top < band.bottom;
    });
    const first = visible[0]?.dataset["block"];
    const last = visible.at(-1)?.dataset["block"];
    if (first === undefined || last === undefined) return undefined;
    const lastItem = pages.shown.at(-1);
    let ahead = last;
    if (lastItem !== undefined && this.#chapter !== undefined) {
      const byId = new Map(this.#chapter.blocks.map((block) => [block.id, block]));
      const width = pages.columnWidth;
      let height = 0;
      for (const item of pages.items.slice(pages.items.indexOf(lastItem) + 1)) {
        const block = byId.get(itemKey(item) ?? "");
        if (block !== undefined) height += this.#estimator.height(block, width, this.#typography);
        const leaf = leavesOf(item).at(-1)?.dataset["block"];
        if (leaf !== undefined) ahead = leaf;
        if (height >= 2 * pages.height) break;
      }
    }
    return { first, last, ahead };
  }

  #reportPage(): void {
    const page = this.#page;
    if (page === undefined) return;
    const count = Math.max(this.#pageNumber + page.span - 1, this.#pageCount());
    this.#options.onPage?.({
      number: this.#pageNumber,
      span: page.span,
      count,
      first: page.first,
      last: page.next === undefined,
    });
  }

  /** The predicted number of the page that begins at `start`. */
  #estimatePageNumber(pages: PageView, start: PageStart): number {
    const chapter = this.#chapter;
    if (chapter === undefined) return 1;
    let before = 0;
    for (const other of this.#outline) {
      if (other.id === chapter.id) break;
      before += this.#estimatedChapterPages(other);
    }
    const index = pages.indexOf(start.item);
    const blocks = new Set(
      pages.items.slice(0, Math.max(0, index)).map((item) => itemKey(item) ?? ""),
    );
    const width = pages.columnWidth;
    const gap = this.#typography.textSize * this.#typography.paragraphSpacingRatio;
    let height = 0;
    for (const block of chapter.blocks) {
      if (block.id === start.leaf && start.offset !== undefined) {
        const length = this.#leafText.get(block.id)?.length;
        if (length)
          height +=
            (this.#estimator.height(block, width, this.#typography) * start.offset) / length;
        break;
      }
      if (blocks.has(block.id))
        height += this.#estimator.height(block, width, this.#typography) + gap;
    }
    return before + Math.floor(height / pages.height) + 1;
  }

  #pageCount(): number {
    return this.#outline.reduce((sum, chapter) => sum + this.#estimatedChapterPages(chapter), 0);
  }

  #estimatedChapterPages(chapter: OutlineChapter): number {
    const loaded = this.#chapters.find((entry) => entry.id === chapter.id);
    return loaded
      ? this.#chapterPages(loaded)
      : Math.max(1, Math.ceil(this.#chapterHeight(chapter) / (this.#pages?.height ?? 800)));
  }

  #chapterPages(chapter: Chapter): number {
    const pages = this.#pages;
    if (pages === undefined) return 1;
    const width = pages.columnWidth;
    const key = `${String(width)} ${typographyKey(this.#typography)} ${String(pages.height)}`;
    if (key !== this.#estimateKey) {
      this.#estimateKey = key;
      this.#pageEstimates = new WeakMap();
    }
    const known = this.#pageEstimates.get(chapter);
    if (known !== undefined) return known;
    const gap = this.#typography.textSize * this.#typography.paragraphSpacingRatio;
    const height = chapter.blocks.reduce(
      (sum, block) => sum + this.#estimator.height(block, width, this.#typography) + gap,
      0,
    );
    const count = Math.max(1, Math.ceil(height / pages.height));
    this.#pageEstimates.set(chapter, count);
    return count;
  }

  /** Turns the page while a selecting drag rests at its bottom or top edge. */
  readonly #onDrag = (event: PointerEvent): void => {
    const pages = this.#pages;
    const selection = window.getSelection();
    if (
      pages === undefined ||
      !this.#dragging ||
      (event.buttons & 1) === 0 ||
      selection === null ||
      selection.isCollapsed
    ) {
      this.#cancelEdgeTurn();
      return;
    }
    const band = pages.band();
    const direction = event.clientY >= band.bottom - 4 ? 1 : event.clientY <= band.top + 4 ? -1 : 0;
    if (direction === this.#edgeDirection) return;
    this.#cancelEdgeTurn();
    this.#edgeDirection = direction;
    if (direction === 0) return;
    this.#edgeTimer = window.setTimeout(() => {
      this.#edgeTimer = 0;
      this.#edgeDirection = 0;
      this.turn(direction);
    }, EDGE_TURN_MS);
  };

  readonly #onDragEnd = (): void => {
    // WebKit can deliver the final selectionchange after pointerup. Finish the drag with
    // both endpoints on the displayed page before another command can read the selection.
    if (this.#dragging && this.#pages !== undefined) {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) this.#clampSelection(selection);
    }
    this.#dragging = false;
    this.#cancelEdgeTurn();
  };

  #cancelEdgeTurn(): void {
    window.clearTimeout(this.#edgeTimer);
    this.#edgeTimer = 0;
    this.#edgeDirection = 0;
  }

  /**
   * Keeps the moving end of a selection on the lines the page shows: a drag below the page's last
   * line would otherwise reach lines that the page clips. Returns whether it moved the end.
   */
  #clampSelection(selection: globalThis.Selection): boolean {
    const pages = this.#pages;
    const focus = selection.focusNode;
    if (pages === undefined || focus === null || selection.anchorNode === null) return false;
    const leaf = (focus instanceof Element ? focus : focus.parentElement)?.closest<HTMLElement>(
      "[data-leaf]",
    );
    const id = leaf?.dataset["block"];
    if (leaf === undefined || leaf === null || id === undefined) return false;
    const point = document.createRange();
    point.setStart(focus, selection.focusOffset);
    const rect = point.getClientRects()[0] ?? point.getBoundingClientRect();
    if (rect.height === 0 && rect.top === 0) return false;
    // A continuing paragraph can have more fragments beyond the two visible
    // columns. Its text offsets stay in document order even where y starts over.
    if (leaf.classList.contains("across-gutter")) {
      const from = this.#page?.start;
      const until = this.#page?.next;
      const start = from?.leaf === id ? (from.offset ?? 0) : 0;
      const end = until?.leaf === id ? until.offset : undefined;
      const { start: offset } = selectionOffsets(leaf, point);
      const clamped = Math.max(start, Math.min(offset, end ?? offset));
      if (clamped === offset) return false;
      const target = rangeAt(leaf, clamped);
      selection.setBaseAndExtent(
        selection.anchorNode,
        selection.anchorOffset,
        target.startContainer,
        target.startOffset,
      );
      return true;
    }
    const band = pages.band(rect.left);
    const below = rect.top >= band.bottom - 0.5;
    const above = rect.bottom <= band.top + 0.5;
    if (!below && !above) return false;
    const length = this.#leafText.get(id)?.length ?? 0;
    // The first character on a line at or below the page's top, or below its bottom.
    const edge = below ? band.bottom : band.top;
    let low = 0;
    let high = length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const top = lineTopAt(leaf, middle);
      if (top === undefined || top < edge - 0.5) low = middle + 1;
      else high = middle;
    }
    // When clamping a downward drag (`below`), `low` is the first character on the hidden line
    // below `band.bottom`; step back by one character so the caret stays on the last visible line.
    const clamped = below ? Math.max(0, low - 1) : Math.min(low, length);
    const target = rangeAt(leaf, clamped);
    selection.setBaseAndExtent(
      selection.anchorNode,
      selection.anchorOffset,
      target.startContainer,
      target.startOffset,
    );
    return true;
  }

  /**
   * Displays the document: in scrolling mode every chapter flows continuously; in paginated mode
   * the active chapter is laid out page by page.
   */
  show(
    chapters: readonly Chapter[],
    activeChapterId: string,
    context: RenderContext,
    typography: TypographyConfig,
    patchView?: PatchView,
  ): void {
    this.#chapters = chapters;
    const active = chapters.find((entry) => entry.id === activeChapterId) ?? chapters[0];
    if (active === undefined) {
      this.#clear();
      return;
    }
    this.#nextPages.clear();
    this.#previousPages.clear();
    this.#setScroll(0);
    if (this.#form === "pages") {
      this.#renderChapter(active, context, typography, patchView);
      if (this.#pages !== undefined) {
        this.#layoutPage(this.#pages, this.#pages.forward(this.#firstStart(this.#pages)), "jump");
      }
    } else {
      this.#renderScroll(chapters, active, context, typography, patchView);
      this.#captureAnchor();
    }
    // A caller that opens the document at a position scrolls there before the frame.
    window.clearTimeout(this.#viewTimer);
    this.#viewTimer = window.setTimeout(() => {
      this.#reportView(true);
    }, 0);
  }

  /**
   * Scrolls to the beginning of a chapter in the continuous scrolling view. Returns false when
   * the view is not scrolling or does not contain the chapter.
   */
  scrollToChapter(chapterId: string): boolean {
    const article = this.#article;
    if (article === undefined || this.#form !== "scroll") return false;
    const section = article.querySelector<HTMLElement>(
      `:scope > .doc-chapter[data-chapter="${CSS.escape(chapterId)}"]`,
    );
    if (section === null) return false;
    const targetChapter = this.#chapters.find((entry) => entry.id === chapterId);
    if (targetChapter !== undefined) this.#chapter = targetChapter;
    const container = this.#options.container;
    this.#pinnedChapter = undefined;
    const inset = this.#readingInset();
    if (
      (this.#singleChapterScroll && this.#chapter?.id === chapterId) ||
      (this.#outline[0]?.id ?? this.#chapters[0]?.id) === chapterId
    ) {
      this.#setScroll(0);
      this.#captureAnchor();
    } else {
      const firstChild = section.firstElementChild;
      if (firstChild instanceof HTMLElement) firstChild.style.contentVisibility = "visible";
      const place = (): void => {
        const top = section.getBoundingClientRect().top;
        this.#setScroll(
          Math.max(0, container.scrollTop + top - container.getBoundingClientRect().top - inset),
        );
      };
      place();
      place();
      if (firstChild instanceof HTMLElement) firstChild.style.contentVisibility = "";
      const clampedAtBottom =
        container.scrollHeight - container.clientHeight - container.scrollTop <= 2 &&
        section.getBoundingClientRect().top > container.getBoundingClientRect().top + inset + 2;
      if (clampedAtBottom) {
        this.#pinnedChapter = chapterId;
        this.#anchor = {
          element: section,
          top: section.getBoundingClientRect().top - container.getBoundingClientRect().top,
        };
      } else {
        this.#captureAnchor();
      }
    }
    for (const leaf of section.querySelectorAll<HTMLElement>("[data-leaf]")) {
      const id = leaf.dataset["block"];
      if (id !== undefined && (this.#leafText.get(id) ?? "").trim() !== "") {
        const source = this.#sourcePosition(id, 0);
        this.#report({ ...source, chapterId });
        break;
      }
    }
    this.#scheduleView();
    return true;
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
    if (this.#pages !== undefined) return this.#pageReadingView(this.#pages);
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
    const blocks = topLevelElements(article).flatMap((block) => {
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

  /**
   * The IDs of the patches shown within the view: their marks, rewritten blocks, inserted blocks,
   * margin notes, and open popovers. In the paginated view, content outside the page's band is
   * clipped and does not count; an open popover lies in the top layer above the page.
   */
  patchesInView(): string[] {
    const article = this.#article;
    if (article === undefined) return [];
    const view = this.#options.container.getBoundingClientRect();
    const band = this.#pages?.band();
    const page =
      band === undefined
        ? view
        : {
            top: Math.max(view.top, band.top),
            bottom: Math.min(view.bottom, band.bottom),
            left: view.left,
            right: view.right,
          };
    const ids = new Set<string>();
    for (const element of article.querySelectorAll<HTMLElement>(
      "[data-patch], [data-shown-patch]",
    )) {
      const id = element.dataset["patch"] ?? element.dataset["shownPatch"];
      if (id === undefined || ids.has(id) || element.closest("[hidden]") !== null) continue;
      const popover = element.popover !== null;
      if (popover && !element.matches(":popover-open")) continue;
      const bounds = popover ? view : page;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (
        rect.bottom > bounds.top &&
        rect.top < bounds.bottom &&
        rect.right > bounds.left &&
        rect.left < bounds.right
      )
        ids.add(id);
    }
    return [...ids];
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
    this.#options.onPatchesShown?.(this.patchesInView());
    if (view === undefined) return;
    const key = JSON.stringify(view);
    if (!always && key === this.#viewReported) return;
    this.#viewReported = key;
    this.#viewReportedAt = performance.now();
    this.#options.onReadingView?.(view);
  }

  /** Replaces the rendered chapter in paginated mode without changing the scroll offset. */
  #renderChapter(
    chapter: Chapter,
    context: RenderContext,
    typography: TypographyConfig,
    patchView?: PatchView,
  ): void {
    this.#clear();
    this.#chapter = chapter;
    this.#context = context;
    this.#patchView = patchView;
    this.#typography = typography;
    const rendered = renderChapter(chapter, context);
    this.#attachArticle(rendered.element, rendered.leafText, context, typography, patchView);
  }

  /** Replaces the rendered document in scrolling mode without changing scroll offset. */
  #renderScroll(
    chapters: readonly Chapter[],
    active: Chapter | undefined,
    context: RenderContext,
    typography: TypographyConfig,
    patchView?: PatchView,
  ): void {
    this.#clear();
    this.#chapters = chapters;
    const current = active ?? chapters[0];
    this.#chapter = current;
    this.#context = context;
    this.#patchView = patchView;
    this.#typography = typography;
    if (this.#singleChapterScroll) {
      if (current === undefined) return;
      const rendered = renderChapters([current], context);
      this.#attachArticle(rendered.element, rendered.leafText, context, typography, patchView);
      return;
    }
    this.#scrollChapters = new ScrollChapters(
      this.#outline,
      this.#measuredChapters,
      (chapter) => this.#chapterHeight(chapter),
      context,
    );
    const text = this.#scrollChapters.update(
      chapters,
      context,
      patchView,
      () => undefined,
      () => undefined,
    );
    this.#attachArticle(this.#scrollChapters.article, text, context, typography, patchView);
  }

  #attachArticle(
    article: HTMLElement,
    leafText: ReadonlyMap<string, string>,
    context: RenderContext,
    typography: TypographyConfig,
    patchView?: PatchView,
  ): void {
    this.#article = article;
    this.#leafText = leafText;
    if (patchView !== undefined && this.#scrollChapters === undefined)
      this.#decorationCleanup = decorateChapter(this.#article, context, patchView, this.#leafText);
    this.#article.style.setProperty("--fs", `${String(typography.textSize)}px`);
    applyTypographyVars(this.#article, typography);
    // The page's height is read before the chapter is attached, so that attaching it lays out no
    // more than the page.
    const pageHeight = this.#form === "pages" ? this.#pageHeight() : 0;
    this.#options.host.replaceChildren(this.#article);
    if (this.#form === "pages") {
      this.#pages = new PageView(
        this.#article,
        pageHeight,
        (id) => this.#leafText.get(id)?.length ?? 0,
        this.#spread,
      );
    }
    this.#markers.render(this.#article, this.#leafText);
    this.#markApplying();
    for (const element of this.#article.querySelectorAll(".math")) {
      this.#mathObserver.observe(element);
    }
    this.#resizeObserver.observe(this.#article);
    for (const block of topLevelElements(this.#article)) {
      this.#resizeObserver.observe(block);
    }
    if (this.#form === "scroll") this.#estimate();
    // A new layer or chapter can show patches although the source range in view stays the same.
    window.clearTimeout(this.#shownTimer);
    this.#shownTimer = window.setTimeout(() => {
      this.#options.onPatchesShown?.(this.patchesInView());
    }, SETTLE_MS);
  }

  /**
   * Displays a change of the patch layer in the displayed document. The focused block, which is the
   * block the reader last acted on while it is in view and otherwise the block at the top of the
   * view, keeps its screen offset: the scroll offset is corrected before the change is painted.
   * Blocks in view that changed cross-fade from their old content, and those below the focused
   * block also grow or shrink to their new height; a block above it takes its new height at once,
   * because animating it would move the focused block.
   */
  update(chapters: readonly Chapter[], context: RenderContext, patchView: PatchView): void {
    this.#chapters = chapters;
    const old = this.#article;
    const activeId = this.#chapter?.id ?? chapters[0]?.id;
    const currentChapter = chapters.find((entry) => entry.id === activeId) ?? chapters[0];
    const placeholder = this.#visiblePlaceholder();
    const viewportTop = this.#options.container.getBoundingClientRect().top;
    const placeholderId = placeholder?.dataset["chapter"];
    const oldRect = placeholder?.getBoundingClientRect();
    const chapterFraction =
      oldRect && oldRect.height > 0 ? (viewportTop - oldRect.top) / oldRect.height : 0;
    if (old === undefined || currentChapter === undefined) {
      if (currentChapter !== undefined) {
        this.show(chapters, currentChapter.id, context, this.#typography, patchView);
      }
      return;
    }
    for (const animation of this.#animations) animation.finish();
    this.#animations = [];
    if (this.#pages !== undefined) {
      this.#updatePage(currentChapter, context, patchView);
      return;
    }
    if (
      this.#singleChapterScroll &&
      this.#scrollChapters === undefined &&
      this.#patchView !== undefined &&
      this.#patchView.source !== patchView.source &&
      this.#patchView.layer === patchView.layer &&
      this.#patchView.streaming === patchView.streaming &&
      this.#patchView.previews === patchView.previews &&
      this.#patchView.flagged === patchView.flagged &&
      this.#patchView.visibleThreads === patchView.visibleThreads &&
      this.#patchView.readOnly === patchView.readOnly &&
      this.#patchView.t === patchView.t &&
      this.#context === context &&
      activeId !== undefined
    ) {
      const previousSourceChapter = this.#patchView.source.chapters.find(
        (entry) => entry.id === activeId,
      );
      const nextSourceChapter = patchView.source.chapters.find((entry) => entry.id === activeId);
      if (previousSourceChapter !== undefined && previousSourceChapter === nextSourceChapter) {
        this.#chapter = currentChapter;
        this.#patchView = patchView;
        return;
      }
    }
    const container = this.#options.container;
    const bounds = container.getBoundingClientRect();
    const focus = placeholder ? undefined : this.#focusElement(bounds);
    const focused = focus?.element;
    const focusId = focused?.dataset["block"];
    const focusSource = focusId && this.#sourcePosition(focusId, 0);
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
    for (const child of topLevelElements(old)) {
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
    const windowChanged =
      this.#scrollChapters &&
      this.#patchView?.source !== patchView.source &&
      this.#patchView?.layer === patchView.layer &&
      this.#context === context;
    if (this.#scrollChapters && windowChanged) {
      this.#chapter = currentChapter;
      this.#patchView = patchView;
      this.#leafText = this.#scrollChapters.update(
        chapters,
        context,
        patchView,
        (section) => {
          for (const block of section.children) this.#resizeObserver.unobserve(block);
          for (const math of section.querySelectorAll(".math")) this.#mathObserver.unobserve(math);
        },
        (section) => {
          for (const block of section.children) this.#resizeObserver.observe(block);
          for (const math of section.querySelectorAll(".math")) this.#mathObserver.observe(math);
        },
      );
      this.#markers.render(old, this.#leafText);
      this.#estimate();
      this.#markApplying();
      this.#scheduleView();
    } else {
      this.#renderScroll(chapters, currentChapter, context, this.#typography, patchView);
    }
    const article = this.#article;
    if (article === undefined) return;
    const nextElements = topLevelElements(article);
    // Blocks that are not laid out keep the height they had, so that the correction below holds
    // until they are laid out, when the resize observer corrects again.
    for (const child of nextElements) {
      const id = blockIdOf(child);
      const previous = id === undefined ? undefined : oldBlocks.get(id);
      if (previous !== undefined) {
        child.style.containIntrinsicSize = `auto ${String(previous.height)}px`;
      }
    }
    const opened =
      placeholderId &&
      article.querySelector<HTMLElement>(`:scope > [data-chapter="${CSS.escape(placeholderId)}"]`);
    if (opened) {
      const rect = opened.getBoundingClientRect();
      this.#setScroll(container.scrollTop + rect.top - viewportTop + chapterFraction * rect.height);
    } else this.#setScroll(scrollTop);
    const projectedFocus = focusSource && this.#displayPosition(focusSource);
    const nextFocus =
      focusId === undefined
        ? undefined
        : (this.#element(focusId) ??
          (projectedFocus ? this.#element(projectedFocus.blockId) : undefined));
    if (nextFocus !== undefined && offset !== undefined) {
      this.#anchor = { element: nextFocus, top: offset };
      this.#keepAnchor();
    } else {
      this.#captureAnchor();
    }
    if (opened && opened.dataset["unloaded"] === undefined) {
      const top = this.topPosition();
      if (top) this.#report(top);
    }
    if (windowChanged || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const view = container.getBoundingClientRect();
    for (const child of nextElements) {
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
      // The activity may mount or expand while its height is still animating. Keep its
      // controls inside the space already reserved above the next paragraph for these frames.
      const clip = child.classList.contains("inserted-block") ? { overflow: "clip" } : {};
      this.#animations.push(
        child.animate(
          [
            { ...clip, height: `${String(previous?.height ?? 0)}px` },
            { ...clip, height: `${String(height)}px` },
          ],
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
    this.setTypography({ ...this.#typography, textSize: fontSize });
  }

  /**
   * Changes the reading typeface, size, spacing, column width, or alignment and keeps the passage
   * at the top of the view in place.
   */
  setTypography(typography: TypographyConfig): void {
    const previous = this.#typography;
    if (typographyKey(typography) === typographyKey(previous)) {
      return;
    }
    if (
      typography.fontFamily !== previous.fontFamily ||
      typography.textSize !== previous.textSize ||
      typography.letterSpacing !== previous.letterSpacing
    ) {
      this.#estimator.clear();
    }
    this.#typography = typography;
    if (this.#article === undefined) {
      return;
    }
    const position = this.topPosition();
    this.#article.style.setProperty("--fs", `${String(typography.textSize)}px`);
    applyTypographyVars(this.#article, typography);
    this.#measuredChapters.clear();
    if (this.#pages !== undefined) {
      this.#relayoutPages();
      return;
    }
    this.#scrollChapters?.resizeUnloaded(this.#outline, (chapter) => this.#chapterHeight(chapter));
    this.#estimate();
    if (position !== undefined) {
      this.scrollTo(position);
    }
  }

  screenOffset(position: ViewPosition): number | undefined {
    position = this.#displayPosition(position);
    const element = this.#element(position.blockId);
    return (
      element &&
      ((position.offset > 0 ? lineTopAt(element, position.offset) : undefined) ??
        element.getBoundingClientRect().top) - this.#options.container.getBoundingClientRect().top
    );
  }

  restoreOffset(position: ViewPosition, offset: number): void {
    if (this.#pages !== undefined) {
      this.scrollTo(position);
      return;
    }
    const current = this.screenOffset(position);
    if (current !== undefined) {
      this.#setScroll(this.#options.container.scrollTop + current - offset);
      this.#captureAnchor();
    }
  }

  clearMatch(): void {
    if (typeof Highlight !== "undefined") CSS.highlights.delete("reading-match");
  }

  /** Highlight the original words only when their entire range survives the displayed rewrites. */
  markMatch(blockId: string, offset: number, match: string): boolean {
    this.clearMatch();
    const view = this.#patchView;
    const leaf = this.#element(blockId);
    if (!view || !leaf || typeof Highlight === "undefined") return false;
    const start = toDisplayPosition(view.composed, { blockId, offset });
    const end = toDisplayPosition(view.composed, { blockId, offset: offset + match.length });
    if (
      !start.ok ||
      !end.ok ||
      this.#leafText.get(blockId)?.slice(start.value.offset, end.value.offset) !== match
    )
      return false;
    const range = rangeAt(leaf, start.value.offset);
    const last = rangeAt(leaf, end.value.offset);
    range.setEnd(last.startContainer, last.startOffset);
    if (!range.toString()) return false;
    CSS.highlights.set("reading-match", new Highlight(range));
    return true;
  }

  /** Whether the displayed chapter contains the block. */
  contains(blockId: string): boolean {
    return this.#element(blockId) !== undefined;
  }

  /** Scrolls so that the position is at the top of the view. Returns false for an unknown block. */
  scrollTo(position: ViewPosition, options: ScrollTargetOptions = {}): boolean {
    return this.#scrollToDisplay(this.#displayPosition(position), options);
  }

  /** Places a displayed leaf and offset at the top of the view. */
  #scrollToDisplay(
    position: ViewPosition,
    options: ScrollTargetOptions = {},
    readingInset = this.#readingInset(),
  ): boolean {
    const element = this.#element(position.blockId);
    if (element === undefined) {
      return false;
    }
    if (this.#pages !== undefined) {
      this.#goTo(this.#pages, position, options.flash === true ? element : undefined);
      return true;
    }
    const container = this.#options.container;
    // The block may be outside the view and not laid out, in which case its text has no boxes to
    // measure. Showing it for the measurement lays it out; once it is in the view it stays so.
    const block = topLevelBlock(element);
    block.style.contentVisibility = "visible";
    const inset = Math.max(readingInset, options.flash === true ? JUMP_TOP_INSET : 0);
    const place = (): void => {
      const bounds = element.getBoundingClientRect();
      const showWholePassage =
        options.restorePassage && bounds.height <= container.clientHeight - inset;
      const top =
        (!showWholePassage && position.offset > 0 && element.dataset["leaf"] !== undefined
          ? lineTopAt(element, position.offset)
          : undefined) ?? bounds.top;
      this.#setScroll(container.scrollTop + top - container.getBoundingClientRect().top - inset);
    };
    // The first placement lays out the blocks around the target; their actual heights may differ
    // from the prediction, so the target is placed again once they are known.
    place();
    place();
    block.style.contentVisibility = "";
    this.#pinnedChapter = undefined;
    this.#captureAnchor();
    // A jump moves the passage at the top without the reader scrolling, so it is reported here;
    // the scroll events it causes then find the position already reported.
    const chapterId =
      element.closest<HTMLElement>("[data-chapter]")?.dataset["chapter"] ??
      position.chapterId ??
      this.#chapter?.id;
    const source = this.#sourcePosition(position.blockId, position.offset);
    this.#report(chapterId === undefined ? source : { ...source, chapterId });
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
    const display = this.#topDisplay();
    if (display === undefined) return undefined;
    const source = this.#sourcePosition(display.blockId, display.offset);
    return display.chapterId === undefined ? source : { ...source, chapterId: display.chapterId };
  }

  /** The displayed leaf and offset of the passage at the top of the view. */
  #topDisplay(inset = this.#readingInset()): ViewPosition | undefined {
    const article = this.#article;
    if (article === undefined) {
      return undefined;
    }
    if (this.#pages !== undefined) return this.#pageTopDisplay(this.#pages);
    if (this.#visiblePlaceholder(inset)) return undefined;
    const containerTop = this.#options.container.getBoundingClientRect().top + inset;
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
      const chapterId =
        leaf.closest<HTMLElement>("[data-chapter]")?.dataset["chapter"] ?? this.#chapter?.id;
      const rect = leaf.getBoundingClientRect();
      const offset =
        index !== first || rect.top >= containerTop - 1 ? 0 : this.#offsetAtTop(leaf, containerTop);
      return chapterId === undefined ? { blockId: id, offset } : { chapterId, blockId: id, offset };
    }
    return undefined;
  }

  destroy(): void {
    this.clearMatch();
    window.clearTimeout(this.#viewTimer);
    window.clearTimeout(this.#shownTimer);
    this.#clear();
    this.#resizeObserver.disconnect();
    this.#mathObserver.disconnect();
    this.#options.container.removeEventListener("scroll", this.#onScroll);
    this.#options.host.removeEventListener("click", this.#onMarkerClick, true);
    this.#options.host.removeEventListener("click", this.#onClick);
    document.removeEventListener("selectionchange", this.#onSelection);
    this.#options.host.removeEventListener("pointerdown", this.#onFocus);
    window.removeEventListener("pointermove", this.#onDrag);
    window.removeEventListener("pointerup", this.#onDragEnd);
    window.removeEventListener("pointercancel", this.#onDragEnd);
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
    if (!mapped.ok) return { blockId, offset };
    if (patchId && inserted.classList.contains("reading-arrangement")) {
      const item = arrangementId(patchId);
      const point = blockId === item ? 0 : Number(blockId.slice(item.length + 1));
      if (
        (blockId === item || blockId.startsWith(item + ".")) &&
        Number.isSafeInteger(point) &&
        point >= 0
      )
        return { ...mapped.value, arrangement: { patchId, point, offset } };
    }
    return mapped.value;
  }

  /** Notes the block the reader presses in, or whose patch controls the reader presses. */
  readonly #onFocus = (event: PointerEvent): void => {
    this.#dragging = event.button === 0;
    const target = event.target instanceof Element ? event.target : null;
    const leaf =
      target?.closest<HTMLElement>("[data-leaf]") ??
      target
        ?.closest(".rewrite-block, .patch-row, .inserted-block")
        ?.querySelector<HTMLElement>("[data-leaf]");
    this.#focusedBlock = leaf?.dataset["block"];
  };

  readonly #onSelection = (): void => {
    if (this.#capturingPreview) return;
    const selection = window.getSelection();
    if (selection === null || selection.isCollapsed || selection.rangeCount === 0) {
      this.#options.onSelection?.(undefined);
      return;
    }
    if (this.#pages !== undefined && this.#clampSelection(selection)) return;
    const range = selection.getRangeAt(0);
    const elementOf = (node: Node): Element | null =>
      node instanceof Element ? node : node.parentElement;
    const start = elementOf(range.startContainer)?.closest<HTMLElement>("[data-leaf]");
    const blockId = start?.dataset["block"];
    const selected = start && rangeWithinLeaf(start, range);
    if (!start || !selected || blockId === undefined || !this.#article?.contains(start)) {
      this.#options.onSelection?.(undefined);
      return;
    }
    const offsets = selectionOffsets(start, selected);
    const marker = this.#markers.selected(start, offsets, this.#leafText.get(blockId));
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
    const threshold =
      containerTop - (this.#typography.textSize * this.#typography.lineHeightRatio) / 2;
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
    if (article === undefined) {
      return;
    }
    const chapters =
      this.#chapters.length > 0
        ? this.#chapters
        : this.#chapter === undefined
          ? []
          : [this.#chapter];
    if (chapters.length === 0) return;
    this.#width = article.clientWidth;
    this.#containerWidth = this.#options.container.clientWidth;
    for (const note of article.querySelectorAll<HTMLDetailsElement>(".margin-note")) {
      const layout = this.#options.container.clientWidth >= 980 ? "wide" : "narrow";
      if (note.dataset["layout"] !== layout) {
        note.open = layout === "wide";
        note.dataset["layout"] = layout;
      }
    }
    const byId = new Map<string, Block>();
    for (const chapter of chapters) {
      for (const block of chapter.blocks) {
        byId.set(block.id, block);
      }
    }
    for (const element of topLevelElements(article)) {
      const id = element.dataset["block"];
      const block = id === undefined ? undefined : byId.get(id);
      if (block !== undefined) {
        const height = this.#estimator.height(block, this.#width, this.#typography);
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
    const blocks = topLevelElements(article);
    const element = this.#visiblePlaceholder() ?? blocks[firstBelow(blocks, containerTop)];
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
    if (this.#form === "pages") {
      // The paginated form does not scroll; focus or a link can still move the offset.
      if (container.scrollTop !== 0) container.scrollTop = 0;
      return;
    }
    const own = this.#ownScroll;
    this.#ownScroll = undefined;
    const userScrolled =
      Math.abs(container.scrollTop - this.#knownScroll) >= 1 &&
      (own === undefined || Math.abs(own - container.scrollTop) >= 1);
    if (this.#pinnedChapter !== undefined) {
      const atBottom = container.scrollHeight - container.clientHeight - container.scrollTop <= 2;
      if (atBottom) {
        this.#knownScroll = container.scrollTop;
        this.#scheduleView();
        return;
      }
      this.#pinnedChapter = undefined;
    }
    if (userScrolled) {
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
    if (!userScrolled || this.#frame !== 0) {
      return;
    }
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      const missing = this.#visiblePlaceholder()?.dataset["chapter"];
      if (missing !== undefined) {
        this.#options.onChapterNeeded?.(missing);
        return;
      }
      const position = this.topPosition();
      if (position !== undefined) {
        this.#report(position);
      }
    });
  };

  /** Reports the passage at the top of the view unless it is the one reported last. */
  #report(position: ViewPosition): void {
    if (position.chapterId !== undefined && position.chapterId !== this.#chapter?.id) {
      const nextChapter = this.#chapters.find((entry) => entry.id === position.chapterId);
      if (nextChapter !== undefined) this.#chapter = nextChapter;
    }
    if (
      this.#lastReported === undefined ||
      position.chapterId !== this.#lastReported.chapterId ||
      position.blockId !== this.#lastReported.blockId ||
      position.offset !== this.#lastReported.offset ||
      position.arrangement?.patchId !== this.#lastReported.arrangement?.patchId ||
      position.arrangement?.point !== this.#lastReported.arrangement?.point ||
      position.arrangement?.offset !== this.#lastReported.arrangement?.offset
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
    const target = event.target instanceof Element ? event.target : undefined;
    const exercise = target
      ?.closest('button[aria-expanded="true"]')
      ?.closest<HTMLElement>(".reading-exercise[data-block]");
    this.#activeView = this.#pages
      ? (exercise ?? target?.closest<HTMLElement>(".view-block[data-block]") ?? undefined)
      : undefined;
    if (exercise && !this.#pages) {
      exercise.scrollIntoView({ block: "nearest" });
      this.#captureAnchor();
    }
    const blocked = target ? readBlockedChip(target) : undefined;
    if (blocked !== undefined) {
      event.preventDefault();
      this.#options.onBlocked?.(blocked);
      return;
    }
    const link = target?.closest("a");
    if (!link) {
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
    this.#pageTransition.cancel();
    this.#markers.clear();
    this.#scrollChapters?.destroy();
    this.#scrollChapters = undefined;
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
    for (const element of this.#article === undefined ? [] : topLevelElements(this.#article)) {
      this.#resizeObserver.unobserve(element);
    }
    if (this.#article !== undefined) {
      this.#resizeObserver.unobserve(this.#article);
    }
    this.#mathObserver.disconnect();
    cancelAnimationFrame(this.#pageFrame);
    this.#pageFrame = 0;
    this.#pages = undefined;
    this.#page = undefined;
    this.#article = undefined;
    this.#chapter = undefined;
    this.#anchor = undefined;
    this.#pinnedChapter = undefined;
    this.#lastReported = undefined;
  }
}

/** The top-level block elements of `article`, flattening `.doc-chapter` wrappers in scroll mode. */
function topLevelElements(article: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = [];
  for (const child of article.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.classList.contains("doc-chapter")) {
      for (const grand of child.children) {
        if (grand instanceof HTMLElement) result.push(grand);
      }
    } else {
      result.push(child);
    }
  }
  return result;
}

/** The top-level block element of the chapter that contains `element`. */
function topLevelBlock(element: HTMLElement): HTMLElement {
  let current = element;
  while (
    current.parentElement !== null &&
    !current.parentElement.classList.contains("doc") &&
    !current.parentElement.classList.contains("doc-chapter")
  ) {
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
function isAbove(element: Element, focus: Element): boolean {
  return (
    !element.contains(focus) &&
    (element.compareDocumentPosition(focus) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  );
}

/** The top-level block element of the article or chapter section that holds `element`. */
function topLevelOf(element: HTMLElement, article: HTMLElement | undefined): HTMLElement {
  let current = element;
  while (
    current.parentElement !== null &&
    current.parentElement !== article &&
    !current.parentElement.classList.contains("doc-chapter")
  ) {
    current = current.parentElement;
  }
  return current;
}

/** A key that identifies a page start. */
function startKey(start: PageStart): string {
  return JSON.stringify([
    start.item,
    start.leaf ?? null,
    start.offset ?? null,
    start.view ?? null,
    start.row ?? null,
    start.shift ?? null,
    start.exact ?? null,
  ]);
}
