/**
 * The kind of a selection, which decides the actions the selection bar offers: code inside a
 * code listing or inline code, a formula inside a formula block or an inline formula, a word, a
 * character's name in a source marked as fiction, or prose.
 */

import { indexLeafBlocks, type Anchor, type Inline, type SourceVersion } from "@interleaf/document";
import type { SelectionKind } from "@interleaf/protocol";

/** The longest selection, in characters, that counts as a word. */
const WORD_LENGTH = 40;
/** The longest selection of Chinese, Japanese, or Korean characters that counts as a word. */
const CJK_WORD_LENGTH = 6;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function selectionKind(
  source: SourceVersion,
  anchor: Anchor,
  fiction: boolean,
): SelectionKind {
  const block = indexLeafBlocks(source).get(anchor.blockId)?.block;
  const text = anchor.quote.trim();
  if (block?.type === "codeListing") return "code";
  if (block?.type === "formula") return "formula";
  if (block !== undefined && "content" in block) {
    if (insideInline(block.content, text, "inlineCode")) return "code";
    if (insideInline(block.content, text, "inlineFormula")) return "formula";
  }
  const word = isWord(text);
  if (fiction && (word || isName(text))) return "character";
  return word ? "word" : "prose";
}

function isWord(text: string): boolean {
  if (CJK.test(text)) {
    const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
    return [...characters].length <= CJK_WORD_LENGTH && !/\s/u.test(text);
  }
  return text.length <= WORD_LENGTH && /^[\p{L}\p{N}'’-]+$/u.test(text);
}

/** A short phrase of capitalized words, such as "Elizabeth Bennet" or "Mr. Darcy". */
function isName(text: string): boolean {
  const words = text.split(/\s+/u);
  return words.length <= 4 && words.every((word) => /^\p{Lu}[\p{L}.'’-]*$/u.test(word));
}

/** Whether `text` lies within an inline node of `type` in `content`. */
function insideInline(
  content: readonly Inline[],
  text: string,
  type: "inlineCode" | "inlineFormula",
): boolean {
  for (const node of content) {
    if (node.type === type) {
      const value = node.type === "inlineCode" ? node.text : node.tex;
      if (value.includes(text)) return true;
    } else if ("children" in node && insideInline(node.children, text, type)) {
      return true;
    }
  }
  return false;
}
