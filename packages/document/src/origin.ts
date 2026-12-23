import type { Block, Inline, LeafBlock } from "./model.js";
import type { Composed, Origin } from "./patch.js";

/** Copies inline content, giving every node the same origin. */
export function inlinesWithOrigin(
  nodes: readonly Inline[],
  origin: Origin,
): readonly Inline<Composed>[] {
  return nodes.map((node): Inline<Composed> => {
    switch (node.type) {
      case "emphasis":
      case "strong":
      case "link":
        return { ...node, origin, children: inlinesWithOrigin(node.children, origin) };
      default:
        return { ...node, origin };
    }
  });
}

/** Copies a leaf block, giving every node the same origin. */
export function leafWithOrigin(block: LeafBlock, origin: Origin): LeafBlock<Composed> {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return { ...block, origin, content: inlinesWithOrigin(block.content, origin) };
    case "figure":
      return { ...block, origin, caption: inlinesWithOrigin(block.caption, origin) };
    case "table":
      return {
        ...block,
        origin,
        rows: block.rows.map((row) =>
          row.map((cell) => ({
            ...cell,
            origin,
            content: inlinesWithOrigin(cell.content, origin),
          })),
        ),
      };
    case "codeListing":
    case "formula":
    case "readingView":
    case "thematicBreak":
      return { ...block, origin };
  }
}

/** Copies a block and its descendants, giving every node the same origin. */
export function blockWithOrigin(block: Block, origin: Origin): Block<Composed> {
  switch (block.type) {
    case "list":
      return {
        ...block,
        origin,
        items: block.items.map((item) => ({
          ...item,
          origin,
          blocks: blocksWithOrigin(item.blocks, origin),
        })),
      };
    case "blockQuote":
    case "footnote":
    case "callout":
      return { ...block, origin, blocks: blocksWithOrigin(block.blocks, origin) };
    default:
      return leafWithOrigin(block, origin);
  }
}

export function blocksWithOrigin(
  blocks: readonly Block[],
  origin: Origin,
): readonly Block<Composed>[] {
  return blocks.map((block) => blockWithOrigin(block, origin));
}
