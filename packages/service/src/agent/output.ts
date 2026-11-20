// The conversion of a model's answer into the content of a patch.
//
// An answer is Markdown. It passes through the importer's converter, which drops scripts and
// styles. Links to `http` and `https` addresses stay links, and images at such addresses become
// figures whose asset names the address after `OUTSIDE_IMAGE`; the gate decides on both before the
// content is committed or shown. Links and images of other kinds become their text.

import type { Block, Inline, InsertedBlock, LeafBlock } from "@interleaf/document";
import { convertDocuments } from "../import/html/convert.js";
import { IdAllocator } from "../import/ids.js";
import { parseMarkdown } from "../import/markdown.js";
import { OUTSIDE_IMAGE } from "../gate/gate.js";
import { canonicalAddress } from "../gate/material.js";

/** The blocks of an answer. Block IDs are derived from `idPrefix`, which is unique per patch. */
export function answerBlocks(
  markdown: string,
  idPrefix: string,
  hasLocation: (id: string) => boolean = () => false,
): Block[] {
  const conversion = convertDocuments(
    [
      {
        key: "answer",
        body: parseMarkdown(markdown).body,
        resolveLink: (href) => {
          if (href.startsWith("#")) {
            const blockId = href.slice(1);
            return hasLocation(blockId) ? { kind: "location", blockId } : { kind: "unresolved" };
          }
          const address = canonicalAddress(href);
          return address === undefined
            ? { kind: "unresolved" }
            : { kind: "external", href: address };
        },
        image: (src) => {
          const address = canonicalAddress(src);
          return address === undefined
            ? { ok: false, reason: "Agent output shows only images at http and https addresses." }
            : { ok: true, asset: `${OUTSIDE_IMAGE}${address}` };
        },
      },
    ],
    new IdAllocator(idPrefix),
  );
  return conversion.chapters.flatMap((chapter) => chapter.blocks);
}

/** An answer as blocks inserted after the selection's block: one callout that holds it. */
export function insertedAnswer(
  markdown: string,
  idPrefix: string,
  hasLocation?: (id: string) => boolean,
): InsertedBlock[] {
  return [
    {
      type: "callout",
      id: `${idPrefix}.answer`,
      blocks: answerBlocks(markdown, idPrefix, hasLocation),
    },
  ];
}

/**
 * An answer as the replacement of a passage. A code listing or a formula takes plain text; other
 * blocks take the inline content of the answer's paragraphs, joined by spaces.
 */
export function replacementOf(
  markdown: string,
  target: LeafBlock,
  hasLocation?: (id: string) => boolean,
): Inline[] {
  if (target.type === "codeListing" || target.type === "formula") {
    return [{ type: "text", text: withoutFence(markdown) }];
  }
  const inlines: Inline[] = [];
  for (const block of answerBlocks(markdown, "replacement", hasLocation)) {
    const content = inlineContent(block);
    if (content.length === 0) continue;
    if (inlines.length > 0) inlines.push({ type: "text", text: " " });
    inlines.push(...content);
  }
  return inlines.length > 0 ? inlines : [{ type: "text", text: markdown.trim() }];
}

function inlineContent(block: Block): readonly Inline[] {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return block.content;
    case "blockQuote":
    case "callout":
      return block.blocks.flatMap((child) => inlineContent(child));
    case "list":
      return block.items.flatMap((item) => item.blocks.flatMap((child) => inlineContent(child)));
    case "codeListing":
      return [{ type: "inlineCode", text: block.code }];
    default:
      return [];
  }
}

/** The text of an answer without the code fence a model may put around code. */
function withoutFence(text: string): string {
  const fenced = /^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\s*\1\s*$/u.exec(text);
  return (fenced?.[2] ?? text).replace(/^\n+|\s+$/gu, "");
}
