import type { Anchor, Inline, LeafBlock, TextRange } from "@margent/document";
import { formula } from "./render.js";

/** Keep the selector with a link even when its chapter hasn't been loaded yet. */
export function citeSource(link: HTMLAnchorElement, reference: Anchor) {
  link.dataset["quote"] = reference.quote;
  if (reference.prefix) link.dataset["prefix"] = reference.prefix;
  if (reference.suffix) link.dataset["suffix"] = reference.suffix;
}

/** Quote the original inline runs, keeping the source offsets and formatting. Links
 * and footnotes must not become interactive inside a citation or a preview. */
export function sourceFragment(block: LeafBlock, text: string, range: TextRange): DocumentFragment {
  const content: readonly Inline[] =
    block.type === "paragraph" || block.type === "heading"
      ? block.content
      : block.type === "figure"
        ? block.caption
        : block.type === "formula"
          ? [{ type: "inlineFormula", tex: block.tex }]
          : [{ type: "text", text }];
  let offset = 0;
  function slice(nodes: readonly Inline[]): DocumentFragment {
    const result = document.createDocumentFragment();
    for (const node of nodes) {
      if (offset >= range.end) break;
      if (node.type === "footnoteReference") continue;
      if ("children" in node) {
        const children = slice(node.children);
        if (!children.hasChildNodes()) continue;
        if (node.type === "link") result.append(children);
        else {
          const style = document.createElement(node.type === "strong" ? "strong" : "em");
          style.append(children);
          result.append(style);
        }
        continue;
      }
      const value =
        node.type === "inlineFormula" ? node.tex : node.type === "lineBreak" ? "\n" : node.text;
      const start = offset;
      offset += value.length;
      if (offset <= range.start) continue;
      const selected = value.slice(Math.max(0, range.start - start), range.end - start);
      if (node.type === "inlineFormula" && selected === value) {
        result.append(formula(value, false));
      } else if (node.type === "inlineCode") {
        const code = document.createElement("code");
        code.textContent = selected;
        result.append(code);
      } else result.append(selected);
    }
    return result;
  }
  return slice(content);
}
