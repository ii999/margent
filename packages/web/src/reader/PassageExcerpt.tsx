import type { LeafBlock, TextRange } from "@margent/document";
import { useLayoutEffect, useRef } from "react";
import { sourceFragment } from "../surface/excerpt.js";
import { renderMath } from "../surface/surface.js";
import { useT } from "../i18n/i18n.js";

interface Excerpt {
  readonly block: LeafBlock;
  readonly text: string;
  readonly selection: TextRange;
}

/** Keep the selected characters exact. Shorten only their surroundings, at a line
 * boundary for listings or a word boundary in running text. */
function surroundingText({ block, text, selection }: Excerpt): TextRange {
  let start = Math.max(0, selection.start - 160);
  let end = Math.min(text.length, selection.end + 160);
  if (block.type === "codeListing") {
    const before = text.slice(start, selection.start).split("\n").slice(-4).join("\n");
    const after = text.slice(selection.end, end).split("\n", 4).join("\n");
    return { start: selection.start - before.length, end: selection.end + after.length };
  }
  if (start > 0) {
    const prefix = text.slice(start, selection.start);
    const cut = prefix.search(/\s|[，。！？]/u);
    if (cut >= 0) start += cut + 1;
    else if (/[\uDC00-\uDFFF]/u.test(prefix[0] ?? "")) start++;
  }
  if (end < text.length) {
    const suffix = text.slice(selection.end, end);
    const cut = suffix.search(/\s\S*$|(?<=[，。！？])[^，。！？]*$/u);
    if (cut >= 0) end = selection.end + cut;
    else if (/[\uD800-\uDBFF]/u.test(suffix.at(-1) ?? "")) end--;
  }
  return { start, end };
}

export function PassageExcerpt({ block, text, selection }: Excerpt) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const { start, end } = selection;
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const bounds = surroundingText({ block, text, selection: { start, end } });
    const quote = document.createElement("mark");
    quote.append(sourceFragment(block, text, { start, end }));
    const listing = block.type === "codeListing";
    host.replaceChildren(
      bounds.start ? (listing ? "…\n" : "… ") : "",
      sourceFragment(block, text, { start: bounds.start, end: start }),
      quote,
      sourceFragment(block, text, { start: end, end: bounds.end }),
      bounds.end < text.length ? (listing ? "\n…" : " …") : "",
    );
    for (const math of host.querySelectorAll<HTMLElement>(".math")) renderMath(math);
  }, [block, text, start, end]);
  return (
    <div className="passage-excerpt">
      <strong>{t("find.kind.source")}</strong>
      {block.type === "codeListing" ? (
        <pre>
          <code ref={ref} />
        </pre>
      ) : (
        <p>
          <span ref={ref} />
        </p>
      )}
    </div>
  );
}
