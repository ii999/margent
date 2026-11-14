/**
 * Predicted heights of blocks that are not laid out, so that the scrolling view can reserve their
 * place. Text is measured with Pretext in the same fonts and line heights as styles.css sets for
 * the document surface; other blocks are estimated from their structure.
 */

import { blockText, type Block } from "@interleaf/document";
import { layout, prepare, type PreparedText } from "@chenglou/pretext";

const SERIF = '"Iowan Old Style", "Songti SC"';

/** The proportions of styles.css, relative to the text size. */
const LINE_HEIGHT = 1.6;
const BLOCK_GAP = 0.9;
const HEADING_SIZES: Readonly<Record<number, readonly [size: number, lineHeight: number]>> = {
  1: [1.6, 2.1],
  2: [1.3, 1.8],
  3: [1.12, 1.6],
};

export class HeightEstimator {
  readonly #prepared = new Map<string, PreparedText>();

  /** The predicted height of a block's border box at `width` and text size `fontSize`. */
  height(block: Block, width: number, fontSize: number): number {
    const lineHeight = fontSize * LINE_HEIGHT;
    switch (block.type) {
      case "paragraph":
        return this.#text(blockText(block), `${String(fontSize)}px ${SERIF}`, width, lineHeight);
      case "heading": {
        const [size, line] = HEADING_SIZES[block.level] ?? [1, LINE_HEIGHT];
        return this.#text(
          blockText(block),
          `600 ${String(fontSize * size)}px ${SERIF}`,
          width,
          fontSize * line,
        );
      }
      case "codeListing": {
        const lines = block.code.split("\n").length;
        const label = block.language === undefined ? 0 : 19;
        return label + 24 + lines * fontSize * 1.2;
      }
      case "figure": {
        const caption =
          block.caption.length === 0
            ? 0
            : 6 +
              this.#text(
                blockText(block),
                `${String(fontSize * 0.85)}px ${SERIF}`,
                width,
                lineHeight,
              );
        return Math.min(width * 0.6, 480) + caption;
      }
      case "table":
        return block.rows.length * (fontSize * 0.85 * 1.45 + 9) + 2;
      case "formula":
        return fontSize * 2.6;
      case "thematicBreak":
        return 1;
      case "list":
        return block.items.reduce(
          (sum, item) =>
            sum + this.#children(item.blocks, width - fontSize * 1.5, fontSize) + fontSize * 0.3,
          0,
        );
      case "blockQuote":
        return this.#children(block.blocks, width - fontSize - 3, fontSize);
      case "callout":
        return this.#children(block.blocks, width - 30, fontSize) + 22;
      case "footnote":
        return this.#children(block.blocks, width - fontSize * 2, fontSize * 0.85);
    }
  }

  #children(blocks: readonly Block[], width: number, fontSize: number): number {
    if (blocks.length === 0) {
      return 0;
    }
    const gaps = (blocks.length - 1) * fontSize * BLOCK_GAP;
    return blocks.reduce((sum, block) => sum + this.height(block, width, fontSize), gaps);
  }

  #text(text: string, font: string, width: number, lineHeight: number): number {
    if (text.trim() === "") {
      return lineHeight;
    }
    const key = `${font}\u0000${text}`;
    let prepared = this.#prepared.get(key);
    if (prepared === undefined) {
      prepared = prepare(text, font);
      this.#prepared.set(key, prepared);
    }
    return layout(prepared, Math.max(width, 1), lineHeight).height;
  }
}
