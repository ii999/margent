/**
 * The kind of a selection, which decides the actions offered for it: code inside a code listing
 * or inline code, a table cell, a formula block or an inline formula, a word, a character's
 * name in a source marked as fiction, or prose. The web core offers actions with it and the
 * service checks a requested action with it, so both decide the same way.
 */

import {
  indexLeafBlocks,
  resolveAnchor,
  type Anchor,
  type Inline,
  type PatchLayer,
  type SourceVersion,
  type TextRange,
} from "@margent/document";
import type { SelectionKind } from "./agent.js";

/** The longest selection, in characters, that counts as a word or a term. */
const WORD_LENGTH = 40;
/** The most words of a selection that counts as one term. */
const TERM_WORDS = 4;
/** The longest selection of Chinese, Japanese, or Korean characters that counts as a word. */
const CJK_WORD_LENGTH = 6;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function selectionKind(
  source: SourceVersion,
  layer: PatchLayer,
  anchor: Anchor,
  fiction: boolean,
): SelectionKind {
  const block = indexLeafBlocks(source).get(anchor.blockId)?.block;
  if (block?.type === "codeListing") return "code";
  if (block?.type === "formula") return "formula";
  if (block?.type === "table") return "table";
  // Inline code and formulas are found by the position of the selection in the block's source
  // text. A selection in the text of a transform is classified by its text alone.
  if (block !== undefined && "content" in block && anchor.transformId === undefined) {
    const range = resolveAnchor(source, layer, anchor);
    const inline = range.ok ? enclosingInline(block.content, range.value) : undefined;
    if (inline === "inlineCode") return "code";
    if (inline === "inlineFormula") return "formula";
  }
  const text = anchor.quote.trim();
  if (fiction && (isSingleWord(text) || isName(text))) return "character";
  return isTerm(text) ? "word" : "prose";
}

const WORD = /^[\p{L}\p{N}'’-]+$/u;

function isSingleWord(text: string): boolean {
  if (CJK.test(text)) {
    const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
    return [...characters].length <= CJK_WORD_LENGTH && !/\s/u.test(text);
  }
  return text.length <= WORD_LENGTH && WORD.test(text);
}

/**
 * A word or a short term of up to `TERM_WORDS` words, such as "idempotency key", which the reader
 * asks the meaning of as one unit.
 */
function isTerm(text: string): boolean {
  if (isSingleWord(text)) return true;
  if (CJK.test(text) || text.length > WORD_LENGTH) return false;
  const words = text.split(/\s+/u);
  return words.length <= TERM_WORDS && words.every((word) => WORD.test(word));
}

/** A short phrase of capitalized words, such as "Elizabeth Bennet" or "Mr. Darcy". */
function isName(text: string): boolean {
  const words = text.split(/\s+/u);
  return words.length <= 4 && words.every((word) => /^\p{Lu}[\p{L}.'’-]*$/u.test(word));
}

/**
 * The inline code or inline formula whose text holds `range` of the plain text of `content`, as
 * `blockText` writes it.
 */
function enclosingInline(
  content: readonly Inline[],
  range: TextRange,
): "inlineCode" | "inlineFormula" | undefined {
  let offset = 0;
  const visit = (nodes: readonly Inline[]): "inlineCode" | "inlineFormula" | undefined => {
    for (const node of nodes) {
      switch (node.type) {
        case "text":
          offset += node.text.length;
          break;
        case "lineBreak":
          offset += 1;
          break;
        case "footnoteReference":
          break;
        case "inlineCode":
        case "inlineFormula": {
          const start = offset;
          offset += node.type === "inlineCode" ? node.text.length : node.tex.length;
          if (range.start >= start && range.end <= offset) return node.type;
          break;
        }
        case "emphasis":
        case "strong":
        case "link": {
          const found = visit(node.children);
          if (found !== undefined) return found;
          break;
        }
      }
    }
    return undefined;
  };
  return visit(content);
}
