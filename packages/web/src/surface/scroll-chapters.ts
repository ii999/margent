import type { Chapter } from "@margent/document";
import type { OutlineChapter } from "@margent/protocol";
import { decorateChapter, type PatchView } from "./patches.js";
import { renderChapters, type RenderContext } from "./render.js";

interface MountedChapter {
  readonly section: HTMLElement;
  readonly text: ReadonlyMap<string, string>;
  readonly threads: ReadonlyMap<string, HTMLElement>;
  readonly cleanup?: () => void;
}

/** Offscreen chapters reserve space. Loading a neighbor preserves the DOM of the passage in hand. */
export class ScrollChapters {
  readonly article = document.createElement("article");
  readonly #mounted = new Map<string, MountedChapter>();
  readonly #sections = new Map<string, HTMLElement>();

  constructor(
    outline: readonly OutlineChapter[],
    private readonly heights: Map<string, number>,
    heightOf: (chapter: OutlineChapter) => number,
    context: RenderContext,
  ) {
    this.article.className = "doc";
    this.article.dataset["view"] = "scroll";
    if (context.language !== undefined) this.article.lang = context.language;
    for (const chapter of outline) {
      const section = document.createElement("section");
      section.className = "doc-chapter";
      section.dataset["chapter"] = chapter.id;
      section.dataset["unloaded"] = "";
      section.style.height = `${String(Math.round(heightOf(chapter)))}px`;
      if (chapter.title) section.setAttribute("aria-label", chapter.title);
      this.#sections.set(chapter.id, section);
      this.article.append(section);
    }
  }

  update(
    chapters: readonly Chapter[],
    context: RenderContext,
    view: PatchView | undefined,
    unobserve: (section: HTMLElement) => void,
    observe: (section: HTMLElement) => void,
  ): ReadonlyMap<string, string> {
    const keep = new Set(chapters.map((chapter) => chapter.id));
    for (const [id, entry] of this.#mounted) {
      if (keep.has(id)) continue;
      const height = entry.section.getBoundingClientRect().height;
      this.heights.set(id, height);
      unobserve(entry.section);
      entry.cleanup?.();
      const placeholder = this.#sections.get(id);
      if (placeholder) {
        placeholder.style.height = `${String(height)}px`;
        entry.section.replaceWith(placeholder);
      }
      this.#mounted.delete(id);
    }
    for (const chapter of chapters) {
      if (this.#mounted.has(chapter.id)) continue;
      const { element, leafText } = renderChapters([chapter], context);
      const section = element.firstElementChild;
      const placeholder = this.#sections.get(chapter.id);
      if (!(section instanceof HTMLElement) || !placeholder) continue;
      let hosts: ReadonlyMap<string, HTMLElement> = new Map();
      const cleanup =
        view &&
        decorateChapter(
          section,
          context,
          {
            ...view,
            threads: (next) => {
              hosts = next;
            },
          },
          leafText,
        );
      this.#mounted.set(chapter.id, {
        section,
        text: leafText,
        threads: hosts,
        ...(cleanup && { cleanup }),
      });
      placeholder.replaceWith(section);
      observe(section);
    }
    const text = new Map<string, string>();
    const hosts = new Map<string, HTMLElement>();
    for (const entry of this.#mounted.values()) {
      for (const [id, value] of entry.text) text.set(id, value);
      for (const [id, host] of entry.threads) hosts.set(id, host);
    }
    view?.threads(hosts);
    return text;
  }

  resizeUnloaded(
    outline: readonly OutlineChapter[],
    heightOf: (chapter: OutlineChapter) => number,
  ): void {
    for (const chapter of outline) {
      if (this.#mounted.has(chapter.id)) continue;
      const section = this.#sections.get(chapter.id);
      if (section !== undefined) {
        section.style.height = `${String(Math.round(heightOf(chapter)))}px`;
      }
    }
  }

  destroy(): void {
    for (const entry of this.#mounted.values()) entry.cleanup?.();
  }
}
