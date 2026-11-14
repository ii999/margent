/**
 * The sample chapter the paginator lays out. Each block carries a stable id, and
 * its text is the concatenation of its inline runs, so a text offset into a block
 * is independent of how the block is styled or divided across pages.
 */

export type BlockKind = "heading1" | "heading2" | "paragraph";

export interface Inline {
  readonly text: string;
  readonly style?: "em" | "code";
}

export interface Block {
  readonly id: string;
  readonly kind: BlockKind;
  readonly lang?: string;
  readonly inlines: readonly Inline[];
}

export function blockText(block: Block): string {
  return block.inlines.map((inline) => inline.text).join("");
}

function paragraph(id: string, text: string, lang?: string): Block {
  return lang === undefined
    ? { id, kind: "paragraph", inlines: [{ text }] }
    : { id, kind: "paragraph", lang, inlines: [{ text }] };
}

export const sampleChapter: readonly Block[] = [
  {
    id: "b01",
    kind: "heading1",
    inlines: [{ text: "Chapter Three: The Margins of the Page" }],
  },
  paragraph(
    "b02",
    "Every printed book is a negotiation between the text and the page. The writer supplies a stream of words with no edges, and the compositor decides where each line ends, where each page turns, and which sentence the reader will carry across the gap while turning the leaf.",
  ),
  paragraph(
    "b03",
    "Early printers solved the problem by hand. A compositor who saw a single line of a paragraph stranded at the top of a page would tighten the spacing of the previous lines, or loosen it, until the stray line moved back or brought a companion with it. Readers rarely noticed the work; they noticed only when it had not been done.",
  ),
  { id: "b04", kind: "heading2", inlines: [{ text: "Lines that travel alone" }] },
  paragraph(
    "b05",
    "Typographers call the first line of a paragraph left at the foot of a page an orphan, and the last line carried over to the head of the next page a widow. The names are old and a little unkind, but the rule they describe is practical: a reader who meets a lone line out of context must hold it in memory across the turn, and the paragraph loses its shape.",
  ),
  {
    id: "b06",
    kind: "paragraph",
    inlines: [
      {
        text: "A digital reader faces the same choices at a different speed. When the reader enlarges the type, every line breaks in a new place, and a page that held ten paragraphs now holds three. The layout engine reports where each line falls, for instance through ",
      },
      { text: "Range.getClientRects()", style: "code" },
      {
        text: ", and the paginator decides which lines belong to which page without ",
      },
      { text: "copying", style: "em" },
      { text: " the text into a second element." },
    ],
  },
  paragraph(
    "b07",
    "中文排版的分页规则与西文不同。汉字之间没有空格，几乎每两个字之间都可以断行，但句号、逗号和右括号不能出现在行首，左括号和引号也不能留在行尾，这些规则合称避头尾。读者把字号调大以后，一页能容纳的行数随之减少，原本落在页面中部的句子可能被分到两页。分页程序必须从浏览器的排版结果中读取每一行的位置，再决定在哪一行之后翻页，而不是自己估算每个字的宽度。",
    "zh-Hans",
  ),
  { id: "b08", kind: "heading2", inlines: [{ text: "The long paragraph" }] },
  paragraph(
    "b09",
    "Some authors write paragraphs that refuse to end. A long paragraph is a test of the paginator because it cannot be placed whole on most pages, and at large text sizes it may span three or four of them. The paginator measures the paragraph once in a column of the same width as the page, reads the vertical position of every line from that layout, and records the boundaries between lines. When the paragraph reaches the bottom of a page, the paginator counts how many complete lines fit in the remaining space, keeps at least two of them on the page, leaves at least two for the next one, and renders the whole paragraph again on the following page, shifted upward so that the first line not yet shown sits at the top edge. Nothing about the paragraph changes between the two copies: the same words, the same spacing, the same line breaks, because both copies are laid out at the same width by the same engine. A reader who turns the page sees the sentence continue exactly where it stopped, and a selection or an annotation that refers to a character offset inside the paragraph means the same thing on either page. The cost is that a divided paragraph is laid out more than once, which is negligible for prose and stays bounded because only the pages near the reader exist at any time.",
  ),
  paragraph(
    "b10",
    "Shorter paragraphs follow, and most of them fit on a single page without any division at all.",
  ),
  {
    id: "b11",
    kind: "heading2",
    inlines: [{ text: "Selections that cross the turn" }],
  },
  paragraph(
    "b12",
    "A reader who selects a sentence that begins at the bottom of one page and ends at the top of the next expects one selection, not two. Because the divided paragraph exists as two copies of the same block, both ends of the selection resolve to the same block identifier and to offsets in the same text, and the application can treat the selection as a single range.",
  ),
  paragraph(
    "b13",
    "The final paragraph of the chapter closes the sample. It is long enough to wrap over several lines at every text size the prototype tests, so that the last page also exercises the rule against a single stranded line.",
  ),
];
