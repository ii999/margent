import { termKey, termOccurrences, termText, type ExplainedTerm } from "@margent/protocol";
import { rangeAt } from "./position.js";

export interface TermMarker {
  readonly term: string;
  readonly blockId: string;
  readonly range: Range;
  readonly start: number;
  readonly end: number;
}

/** The ranges are anchored to the decorated chapter, including the in-place text of rewrites. */
export class TermMarkers {
  readonly #byLeaf = new Map<HTMLElement, TermMarker[]>();
  #terms: { term: string; key: string; excluded: Set<string> }[] = [];

  setTerms(terms: readonly ExplainedTerm[], sourceId: string, versionId: string): void {
    this.#terms = terms.map(({ term, explanations }) => ({
      term,
      key: termKey(term),
      excluded: new Set(
        explanations
          .filter((item) => item.sourceId === sourceId && item.versionId === versionId)
          .map((item) => item.blockId),
      ),
    }));
  }

  clear(): void {
    this.#byLeaf.clear();
    if (typeof Highlight !== "undefined") CSS.highlights.delete("explained-term");
  }

  render(article: HTMLElement, leafText: ReadonlyMap<string, string>): void {
    this.clear();
    if (!this.#terms.length) return;
    const highlight = typeof Highlight === "undefined" ? undefined : new Highlight();
    for (const leaf of article.querySelectorAll<HTMLElement>("[data-leaf]")) {
      const id = leaf.dataset["block"];
      if (id === undefined) continue;
      const text = leafText.get(id);
      if (!text || leaf.matches(".formula") || leaf.querySelector("pre")) continue;
      const omitted = [...leaf.querySelectorAll(".math, .blocked-chip")];
      const markers: TermMarker[] = [];
      const prepared = termText(text);
      for (const { term, key, excluded } of this.#terms) {
        if (excluded.has(id)) continue;
        for (const { start, end } of termOccurrences(prepared, term)) {
          const range = rangeAt(leaf, start);
          const last = rangeAt(leaf, end - 1);
          if (!(range.startContainer instanceof Text) || !(last.startContainer instanceof Text))
            continue;
          range.setEnd(last.startContainer, last.startOffset + 1);
          if (omitted.some((element) => range.intersectsNode(element))) continue;
          markers.push({ term: key, blockId: id, range, start, end });
          highlight?.add(range);
        }
      }
      if (markers.length) this.#byLeaf.set(leaf, markers);
    }
    if (highlight) CSS.highlights.set("explained-term", highlight);
  }

  atPoint(leaf: HTMLElement, x: number, y: number): TermMarker | undefined {
    return this.#byLeaf
      .get(leaf)
      ?.find(({ range }) =>
        [...range.getClientRects()].some(
          (rect) => rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom,
        ),
      );
  }

  selected(
    leaf: HTMLElement,
    { start, end }: { start: number; end: number },
    text: string | undefined,
  ): TermMarker | undefined {
    const markers = this.#byLeaf.get(leaf);
    if (markers === undefined) return undefined;
    // A native word selection can include the spaces next to the word.
    const selected = text?.slice(start, end) ?? "";
    const first = start + selected.length - selected.trimStart().length;
    const last = end - (selected.length - selected.trimEnd().length);
    return markers.find((marker) => marker.start === first && marker.end === last);
  }
}
