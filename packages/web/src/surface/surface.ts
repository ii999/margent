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

import type { Chapter } from "@interleaf/document";
import katex from "katex";
import { HeightEstimator } from "./estimate.js";
import { lineTopAt } from "./position.js";
import { renderChapter, type RenderContext } from "./render.js";

/** A location in the source text of a leaf block of the displayed chapter. */
export interface ViewPosition {
  readonly blockId: string;
  readonly offset: number;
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
  readonly openExternal: (url: string) => void;
}

/** Distance in pixels below the top edge of the container at which the top passage is read. */
const TOP_INSET = 4;

export class DocumentSurface {
  readonly #options: SurfaceOptions;
  readonly #estimator = new HeightEstimator();
  readonly #resizeObserver: ResizeObserver;
  readonly #mathObserver: IntersectionObserver;
  #chapter: Chapter | undefined;
  #article: HTMLElement | undefined;
  #leafText: ReadonlyMap<string, string> = new Map();
  #fontSize = 18;
  #width = 0;
  /** The block at the top of the view and its distance from the container's top edge. */
  #anchor: { element: Element; top: number } | undefined;
  #lastReported: ViewPosition | undefined;
  #frame = 0;

  constructor(options: SurfaceOptions) {
    this.#options = options;
    this.#resizeObserver = new ResizeObserver(() => {
      this.#keepAnchor();
      if (this.#article !== undefined && this.#article.clientWidth !== this.#width) {
        this.#estimate();
      }
    });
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
    options.host.addEventListener("click", this.#onClick);
  }

  get fontSize(): number {
    return this.#fontSize;
  }

  /** Displays a chapter at its start. */
  show(chapter: Chapter, context: RenderContext, fontSize: number): void {
    this.#clear();
    this.#chapter = chapter;
    this.#fontSize = fontSize;
    const rendered = renderChapter(chapter, context);
    this.#article = rendered.element;
    this.#leafText = rendered.leafText;
    this.#article.style.setProperty("--fs", `${String(fontSize)}px`);
    this.#options.host.replaceChildren(this.#article);
    for (const element of this.#article.querySelectorAll(".math")) {
      this.#mathObserver.observe(element);
    }
    this.#resizeObserver.observe(this.#article);
    for (const block of this.#article.children) {
      this.#resizeObserver.observe(block);
    }
    this.#estimate();
    this.#options.container.scrollTop = 0;
    this.#captureAnchor();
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

  /** Whether the displayed chapter contains the block. */
  contains(blockId: string): boolean {
    return this.#element(blockId) !== undefined;
  }

  /** Scrolls so that the position is at the top of the view. Returns false for an unknown block. */
  scrollTo(position: ViewPosition, options: { flash?: boolean } = {}): boolean {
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
      container.scrollTop += top - container.getBoundingClientRect().top - TOP_INSET;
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
        return { blockId: id, offset: 0 };
      }
      return { blockId: id, offset: this.#offsetAtTop(leaf, containerTop) };
    }
    return undefined;
  }

  destroy(): void {
    this.#clear();
    this.#resizeObserver.disconnect();
    this.#mathObserver.disconnect();
    this.#options.container.removeEventListener("scroll", this.#onScroll);
    this.#options.host.removeEventListener("click", this.#onClick);
  }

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
      container.scrollTop += shift;
    }
  }

  readonly #onScroll = (): void => {
    this.#captureAnchor();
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

  readonly #onClick = (event: MouseEvent): void => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (link === null) {
      return;
    }
    event.preventDefault();
    if (link.dataset["external"] !== undefined) {
      this.#options.openExternal(link.href);
      return;
    }
    const target = link.dataset["target"];
    if (target === undefined) {
      return;
    }
    if (!this.scrollTo({ blockId: target, offset: 0 }, { flash: true })) {
      this.#options.onNavigate(target);
    }
  };

  #clear(): void {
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

function renderMath(element: HTMLElement): void {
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
