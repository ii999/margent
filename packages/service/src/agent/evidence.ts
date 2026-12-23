// Quotation links in a reading answer refer to immutable, readable source text.
import {
  matchQuote,
  type IndexedBlock,
  type LeafBlock,
  type SourceExcerpt,
} from "@margent/document";
import { element, textContent, type HtmlElement, type HtmlNode } from "../import/html/tree.js";

export interface AnswerEvidence {
  readonly sourceBlock: (blockId: string) => LeafBlock | undefined;
  readonly sourceText: (blockId: string) => string | undefined;
  readonly findQuotation: (quote: string) => string | undefined;
  readonly language: string | undefined;
  readonly requireQuote: boolean;
}

export function answerEvidence(
  leaves: ReadonlyMap<string, Pick<IndexedBlock, "text"> & { readonly block?: LeafBlock }>,
  readable: (blockId: string) => boolean,
  language: string | undefined,
  requireQuote: boolean,
): AnswerEvidence {
  return {
    sourceBlock: (id) => (readable(id) ? leaves.get(id)?.block : undefined),
    sourceText: (id) => (readable(id) ? leaves.get(id)?.text : undefined),
    findQuotation: (quote) => {
      let found: string | undefined;
      for (const [id, leaf] of leaves) {
        if (!readable(id)) continue;
        const offset = leaf.text.indexOf(quote);
        if (offset < 0) continue;
        if (found !== undefined || leaf.text.includes(quote, offset + 1)) return undefined;
        found = id;
      }
      return found;
    },
    language,
    requireQuote,
  };
}

/** Only a unique match in the readable source can be presented as the author's words. */
export function sourceExcerpt(
  evidence: AnswerEvidence,
  blockId: string,
  quote?: string,
): SourceExcerpt | undefined {
  const source = evidence.sourceText(blockId);
  if (!source) return undefined;
  if (quote === undefined) return { blockId, text: source, offset: 0 };
  const match = matchQuote(source, { quote });
  if (match.kind !== "found") return undefined;
  const { start, end } = match.range;
  return { blockId, offset: start, text: source.slice(start, end) };
}

function substantialQuotation(quote: string): boolean {
  return (quote.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 12;
}

/** Retains the original typography of a matching passage, including when Markdown folded spaces. */
export function resolveEvidence(
  body: HtmlElement,
  evidence: AnswerEvidence,
): { body: HtmlElement; notice?: string } {
  const chinese = /^zh(?:-|$)/iu.test(evidence.language ?? "");
  const checks = { matched: false, rejected: false };
  const verified = new WeakMap<HtmlNode, { id: string; quote: string }>();
  const quotedLink = (id: string, quote: string): HtmlElement => {
    const link = element("a", { href: "#" + id }, [{ type: "text", value: "“" + quote + "”" }]);
    checks.matched = true;
    verified.set(link, { id, quote });
    return link;
  };
  // A model may quote a sentence in prose and immediately append a citation repeating part
  // of that sentence. Keep the fuller wording when both resolve to the same source block.
  const combineQuotations = (children: HtmlNode[]): HtmlNode[] => {
    const combined: HtmlNode[] = [];
    for (const child of children) {
      const citation = verified.get(child);
      const last = combined.at(-1);
      const index =
        last?.type === "text" && last.value.trim() === ""
          ? combined.length - 2
          : combined.length - 1;
      const previous = combined[index];
      const earlier = previous && verified.get(previous);
      if (citation && earlier?.id === citation.id) {
        if (earlier.quote.includes(citation.quote)) {
          combined.length = index + 1;
          continue;
        }
        if (citation.quote.includes(earlier.quote)) combined.length = index;
      }
      combined.push(child);
    }
    return combined;
  };
  // When the model uses ordinary quotation marks, a long literal that occurs exactly once in
  // readable source text identifies its own target. Short or ambiguous phrases remain prose.
  const linkQuotations = (value: string): HtmlNode[] => {
    const nodes: HtmlNode[] = [];
    let offset = 0;
    const quotations = /“([^”\n]+)”|"([^"\n]+)"|「([^」\n]+)」/gu;
    for (const match of value.matchAll(quotations)) {
      const quote = match[1] ?? match[2] ?? match[3] ?? "";
      if (!substantialQuotation(quote)) continue;
      const id = evidence.findQuotation(quote);
      if (id === undefined) continue;
      if (match.index > offset)
        nodes.push({ type: "text", value: value.slice(offset, match.index) });
      nodes.push(quotedLink(id, quote));
      offset = match.index + match[0].length;
      const section = /^\s*\[§([a-z0-9.]+)\]/iu.exec(value.slice(offset));
      if (section?.[1] !== undefined && (id === section[1] || id.endsWith("." + section[1])))
        offset += section[0].length;
    }
    if (offset < value.length) nodes.push({ type: "text", value: value.slice(offset) });
    return nodes;
  };
  const visit = (node: HtmlElement): HtmlElement => {
    const href = node.attrs["href"];
    if (node.tag === "a" && href?.startsWith("#quote:")) {
      const id = href.slice("#quote:".length);
      const excerpt = sourceExcerpt(evidence, id, textContent(node));
      if (excerpt) return quotedLink(id, excerpt.text);
      checks.rejected = true;
      return element("em", {}, [
        {
          type: "text",
          value: chinese
            ? "〔引文未能与原文匹配〕"
            : "[Quotation could not be matched to the source]",
        },
      ]);
    }
    if (node.tag === "a") {
      if (href?.startsWith("#")) {
        const id = href.slice(1);
        const label = textContent(node).trim();
        // Navigation links occasionally carry the model's opaque block identifier as their label.
        if (label === id)
          return {
            ...node,
            children: [{ type: "text", value: chinese ? "原文段落" : "Source passage" }],
          };
        // A verbatim local link also supplies evidence when the model used the navigation syntax.
        if (substantialQuotation(label) && evidence.sourceText(id)?.includes(label)) {
          return quotedLink(id, label);
        }
      }
      return node;
    }
    if (["code", "pre", "script", "style"].includes(node.tag)) return node;
    if (node.tag === "aside" && node.attrs["class"]?.split(/\s+/u).includes("outside-context")) {
      const children = node.children.filter(
        (child) =>
          child.type !== "element" ||
          !child.attrs["class"]?.split(/\s+/u).includes("admonition-title"),
      );
      return element("aside", { class: "admonition" }, [
        element("p", {}, [
          element("strong", {}, [
            { type: "text", value: chinese ? "补充背景" : "Outside context" },
          ]),
        ]),
        ...children.map((child) => (child.type === "text" ? child : visit(child))),
      ]);
    }
    return {
      ...node,
      children: combineQuotations(
        node.children.flatMap((child) =>
          child.type === "text" ? linkQuotations(child.value) : [visit(child)],
        ),
      ),
    };
  };
  const resolved = visit(body);
  if (!evidence.requireQuote || checks.matched || checks.rejected) return { body: resolved };
  return {
    body: resolved,
    notice: chinese
      ? "此回答未提供可核对的原文引句。"
      : "This answer includes no source quotation to check.",
  };
}
