/**
 * Applying a rewrite to a leaf block: the content in a range of the block's plain-text projection
 * is replaced, and the rest keeps its structure and origin.
 */

import {
  inlineLength,
  inlineText,
  TABLE_CELL_SEPARATOR,
  TABLE_ROW_SEPARATOR,
  type Inline,
  type LeafBlock,
  type TableCell,
} from "./model.js";
import type { Composed, Origin } from "./patch.js";
import type { TextRange } from "./quote.js";
import { err, ok, type Result } from "./result.js";

/** Why a rewrite cannot be applied to the range its anchor resolved to. */
export type RewriteError =
  /** The range starts or ends inside an inline formula, whose TeX cannot be divided. */
  | { readonly kind: "rangeSplitsFormula" }
  /** The range of a rewrite of a table extends over more than one cell. */
  | { readonly kind: "rangeSpansCells" }
  /** A code listing or formula block takes only text and line breaks as replacement. */
  | { readonly kind: "replacementNotPlainText" };

type ComposedInline = Inline<Composed>;

/**
 * The part of inline content between two offsets. A node of zero length, such as a footnote
 * reference, is kept when it lies within the closed interval `[from, to]`.
 */
function sliceInlines(
  nodes: readonly ComposedInline[],
  from: number,
  to: number,
): Result<ComposedInline[], RewriteError> {
  const out: ComposedInline[] = [];
  let position = 0;
  for (const node of nodes) {
    const length = inlineLength(node);
    const start = position;
    const end = position + length;
    position = end;
    if (length === 0) {
      if (from <= start && start <= to) out.push(node);
      continue;
    }
    if (end <= from || start >= to) continue;
    if (from <= start && end <= to) {
      out.push(node);
      continue;
    }
    const localFrom = Math.max(from, start) - start;
    const localTo = Math.min(to, end) - start;
    switch (node.type) {
      case "text":
      case "inlineCode":
        out.push({ ...node, text: node.text.slice(localFrom, localTo) });
        break;
      case "emphasis":
      case "strong":
      case "link": {
        const children = sliceInlines(node.children, localFrom, localTo);
        if (!children.ok) return children;
        out.push({ ...node, children: children.value });
        break;
      }
      case "inlineFormula":
      case "lineBreak":
      case "footnoteReference":
        return err({ kind: "rangeSplitsFormula" });
    }
  }
  return ok(out);
}

/**
 * Replaces the content in `[start, end)`. When the range lies inside one emphasis, strong, or
 * link node without covering all of it, the replacement goes inside that node and takes its
 * formatting; otherwise it replaces whole nodes at the level where the range begins and ends.
 */
function spliceInlines(
  nodes: readonly ComposedInline[],
  range: TextRange,
  replacement: readonly ComposedInline[],
): Result<readonly ComposedInline[], RewriteError> {
  let position = 0;
  for (const [index, node] of nodes.entries()) {
    const start = position;
    const end = position + inlineLength(node);
    position = end;
    const isContainer = node.type === "emphasis" || node.type === "strong" || node.type === "link";
    const coversWholeNode = range.start === start && range.end === end;
    if (isContainer && start <= range.start && range.end <= end && !coversWholeNode) {
      const children = spliceInlines(
        node.children,
        { start: range.start - start, end: range.end - start },
        replacement,
      );
      if (!children.ok) return children;
      return ok([
        ...nodes.slice(0, index),
        { ...node, children: children.value },
        ...nodes.slice(index + 1),
      ]);
    }
  }
  const before = sliceInlines(nodes, 0, range.start);
  if (!before.ok) return before;
  const after = sliceInlines(nodes, range.end, position);
  if (!after.ok) return after;
  return ok([...before.value, ...replacement, ...after.value]);
}

function plainReplacement(replacement: readonly ComposedInline[]): Result<string, RewriteError> {
  const isPlain = replacement.every((node) => node.type === "text" || node.type === "lineBreak");
  return isPlain ? ok(inlineText(replacement)) : err({ kind: "replacementNotPlainText" });
}

function spliceString(text: string, range: TextRange, replacement: string): string {
  return text.slice(0, range.start) + replacement + text.slice(range.end);
}

function rewriteTable(
  rows: readonly (readonly TableCell<Composed>[])[],
  range: TextRange,
  replacement: readonly ComposedInline[],
): Result<readonly (readonly TableCell<Composed>[])[], RewriteError> {
  // Offsets follow `blockText`: a row separator between adjacent rows, empty ones included, and a
  // cell separator between adjacent cells of a row.
  let position = 0;
  for (const [rowIndex, row] of rows.entries()) {
    if (rowIndex > 0) position += TABLE_ROW_SEPARATOR.length;
    for (const [cellIndex, cell] of row.entries()) {
      if (cellIndex > 0) position += TABLE_CELL_SEPARATOR.length;
      const start = position;
      const end = start + inlineText(cell.content).length;
      position = end;
      if (start <= range.start && range.end <= end) {
        const content = spliceInlines(
          cell.content,
          { start: range.start - start, end: range.end - start },
          replacement,
        );
        if (!content.ok) return content;
        const newRow = row.map((other, index) =>
          index === cellIndex ? { ...other, content: content.value } : other,
        );
        return ok(rows.map((other, index) => (index === rowIndex ? newRow : other)));
      }
    }
  }
  return err({ kind: "rangeSpansCells" });
}

/**
 * Replaces the content of a leaf block in `range`, which is a non-empty range of the block's
 * plain-text projection. The result names `origin` as the origin of the block, and its replaced
 * content carries the origin the replacement nodes carry.
 *
 * The plain-text projection of the result is the projection of the block with the range replaced
 * by the projection of the replacement.
 */
export function rewriteLeaf(
  block: LeafBlock<Composed>,
  range: TextRange,
  replacement: readonly ComposedInline[],
  origin: Origin,
): Result<LeafBlock<Composed>, RewriteError> {
  switch (block.type) {
    case "paragraph":
    case "heading": {
      const content = spliceInlines(block.content, range, replacement);
      return content.ok ? ok({ ...block, origin, content: content.value }) : content;
    }
    case "figure": {
      const caption = spliceInlines(block.caption, range, replacement);
      return caption.ok ? ok({ ...block, origin, caption: caption.value }) : caption;
    }
    case "table": {
      const rows = rewriteTable(block.rows, range, replacement);
      return rows.ok ? ok({ ...block, origin, rows: rows.value }) : rows;
    }
    case "codeListing": {
      const text = plainReplacement(replacement);
      return text.ok
        ? ok({ ...block, origin, code: spliceString(block.code, range, text.value) })
        : text;
    }
    case "formula": {
      const text = plainReplacement(replacement);
      return text.ok
        ? ok({ ...block, origin, tex: spliceString(block.tex, range, text.value) })
        : text;
    }
    case "readingView": {
      const text = plainReplacement(replacement);
      return text.ok
        ? ok({
            ...block,
            origin,
            view: { ...block.view, title: spliceString(block.view.title, range, text.value) },
          })
        : text;
    }
    case "thematicBreak":
      // A thematic break has no text, so no anchor resolves to a range in it.
      return ok({ ...block, origin });
  }
}
