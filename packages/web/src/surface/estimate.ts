/**
 * Predicted heights of blocks that are not laid out, so that the scrolling view can reserve their
 * place. Text is measured with Pretext in the same fonts, line heights, block gaps, and tracking
 * that styles.css sets for the document surface; other blocks are estimated from their structure.
 */

import { blockText, type Block } from "@margent/document";
import { layout, prepare, type PreparedText } from "@chenglou/pretext";
import { FONT_STACKS, type TypographyConfig } from "../typography.js";

/** Heading proportions from styles.css, relative to the body text size. */
const HEADING_SIZES: Readonly<Record<number, readonly [size: number, lineHeight: number]>> = {
  1: [1.6, 2.1],
  2: [1.3, 1.8],
  3: [1.12, 1.6],
};

export interface EstimateTypography {
  readonly fontStack: string;
  readonly textSize: number;
  readonly lineHeightRatio: number;
  readonly paragraphSpacingRatio: number;
  readonly letterSpacingRatio: number;
}

const DEFAULT_ESTIMATE: EstimateTypography = {
  fontStack: FONT_STACKS.serif,
  textSize: 18,
  lineHeightRatio: 1.6,
  paragraphSpacingRatio: 0.9,
  letterSpacingRatio: 0,
};

export class HeightEstimator {
  readonly #prepared = new Map<string, PreparedText>();

  /** Clears cached Pretext preparations when the active font, size, or tracking changes. */
  clear(): void {
    this.#prepared.clear();
  }

  /** The predicted height of a block's border box at `width` under `typography`. */
  height(block: Block, width: number, typography: EstimateTypography = DEFAULT_ESTIMATE): number {
    const fontSize = typography.textSize;
    const fontStack = typography.fontStack;
    const lineHeight = fontSize * typography.lineHeightRatio;
    const trackingPx = fontSize * typography.letterSpacingRatio;

    switch (block.type) {
      case "paragraph":
        return this.#text(
          blockText(block),
          `${String(fontSize)}px ${fontStack}`,
          width,
          lineHeight,
          trackingPx,
        );
      case "heading": {
        const [size, line] = HEADING_SIZES[block.level] ?? [1, typography.lineHeightRatio];
        return this.#text(
          blockText(block),
          `600 ${String(fontSize * size)}px ${fontStack}`,
          width,
          fontSize * line,
          0,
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
                `${String(fontSize * 0.85)}px ${fontStack}`,
                width,
                lineHeight,
                0,
              );
        return Math.min(width * 0.6, 480) + caption;
      }
      case "table":
        return block.rows.length * (fontSize * 0.85 * 1.45 + 9) + 2;
      case "formula":
        return fontSize * 2.6;
      case "readingView":
        return lineHeight * 12;
      case "thematicBreak":
        return 1;
      case "list":
        return block.items.reduce(
          (sum, item) =>
            sum + this.#children(item.blocks, width - fontSize * 1.5, typography) + fontSize * 0.3,
          0,
        );
      case "blockQuote":
        return this.#children(block.blocks, width - fontSize - 3, typography);
      case "callout":
        return this.#children(block.blocks, width - 30, typography) + 22;
      case "footnote":
        return this.#children(block.blocks, width - fontSize * 2, {
          ...typography,
          textSize: fontSize * 0.85,
        });
    }
  }

  #children(blocks: readonly Block[], width: number, typography: EstimateTypography): number {
    if (blocks.length === 0) {
      return 0;
    }
    const gaps = (blocks.length - 1) * typography.textSize * typography.paragraphSpacingRatio;
    return blocks.reduce((sum, block) => sum + this.height(block, width, typography), gaps);
  }

  #text(
    text: string,
    font: string,
    width: number,
    lineHeight: number,
    letterSpacing: number,
  ): number {
    if (text.trim() === "") {
      return lineHeight;
    }
    const key = `${font}\u0000${String(letterSpacing)}\u0000${text}`;
    let prepared = this.#prepared.get(key);
    if (prepared === undefined) {
      prepared = letterSpacing > 0 ? prepare(text, font, { letterSpacing }) : prepare(text, font);
      this.#prepared.set(key, prepared);
    }
    return layout(prepared, Math.max(width, 1), lineHeight).height;
  }
}

export function estimateTypographyOf(typography: TypographyConfig): EstimateTypography {
  return typography;
}
