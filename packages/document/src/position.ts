/**
 * Positions in the displayed document and their source locations.
 *
 * The source is the reference for reading positions. A position in the displayed text of a block
 * maps through the block's displayed rewrites: text outside every rewritten passage maps to the
 * same character of the source, and a position inside a rewrite's replacement maps to the start
 * of the passage it replaced. Content that patches add is skipped: a position in inserted blocks
 * maps where the displayed end of the block they follow maps, and a position in a margin note or popover maps to
 * the start of the passage it annotates. A concept trace or argument outline returns to its selection.
 *
 * A later rewrite in a chain may replace text that lies partly in an earlier rewrite's replacement
 * and partly in the source. Mapping through the rewrites one at a time would then map a source
 * location and its displayed position to different places, so the rewrites of a block are first
 * merged into edits of the source text that do not overlap, and positions map through those.
 */

import { arrangementId } from "./arrangement.js";
import { createAnchorIn, type SelectionError } from "./anchor.js";
import { analyzeLayer, resolveInStructure, type AnchorError } from "./chain.js";
import type { BlockMapping, ComposedDocument, TextEdit } from "./compose.js";
import type { SourceVersion } from "./model.js";
import { emptyLayer, type Anchor } from "./patch.js";
import { CONTEXT_LENGTH, trimRange } from "./quote.js";
import { err, ok, type Result } from "./result.js";

/** A position in the source text of a leaf block. */
export interface SourcePosition {
  readonly blockId: string;
  readonly offset: number;
}

/** A position in a composed document. */
export type DisplayPosition =
  /** A position in the displayed text of a leaf block of the source. */
  | { readonly kind: "text"; readonly blockId: string; readonly offset: number }
  /** A position in content that the patch `patchId` added: inserted blocks, a note, a popover. */
  | { readonly kind: "patchContent"; readonly patchId: string };

export type PositionError =
  | { readonly kind: "blockNotFound"; readonly blockId: string }
  | { readonly kind: "offsetOutOfRange" }
  /** The patch has no content in the composed document. */
  | { readonly kind: "patchNotDisplayed"; readonly patchId: string };

function mappingOf(
  composed: ComposedDocument,
  blockId: string,
): Result<BlockMapping, PositionError> {
  const mapping = composed.mappings.get(blockId);
  return mapping === undefined ? err({ kind: "blockNotFound", blockId }) : ok(mapping);
}

/** A replacement of the source text `[sourceStart, sourceEnd)` by displayed text. */
interface NetEdit {
  sourceStart: number;
  sourceEnd: number;
  displayStart: number;
  length: number;
}

/**
 * Merges edits in chain order, each relative to the text the previous one produced, into edits of
 * the source text that do not overlap. They are returned in the same form, ordered by position, so
 * that each one is relative to the text the earlier ones produced.
 */
function netEdits(edits: readonly TextEdit[]): { start: number; end: number; length: number }[] {
  let net: NetEdit[] = [];
  for (const edit of edits) {
    const overlapping = net.filter(
      (other) => other.displayStart < edit.end && edit.start < other.displayStart + other.length,
    );
    const displayStart = Math.min(edit.start, ...overlapping.map((other) => other.displayStart));
    const displayEnd = Math.max(
      edit.end,
      ...overlapping.map((other) => other.displayStart + other.length),
    );
    const before = net.filter(
      (other) => !overlapping.includes(other) && other.displayStart + other.length <= displayStart,
    );
    const sourceStart = before.reduce(
      (offset, other) => offset - other.length + (other.sourceEnd - other.sourceStart),
      displayStart,
    );
    const sourceEnd = overlapping.reduce(
      (offset, other) => offset - other.length + (other.sourceEnd - other.sourceStart),
      sourceStart + (displayEnd - displayStart),
    );
    const shift = edit.length - (edit.end - edit.start);
    net = [
      ...net
        .filter((other) => !overlapping.includes(other))
        .map((other) =>
          other.displayStart >= displayEnd
            ? { ...other, displayStart: other.displayStart + shift }
            : other,
        ),
      { sourceStart, sourceEnd, displayStart, length: displayEnd - displayStart + shift },
    ];
  }
  return net
    .sort((a, b) => a.sourceStart - b.sourceStart)
    .map((edit) => ({
      start: edit.displayStart,
      end: edit.displayStart + (edit.sourceEnd - edit.sourceStart),
      length: edit.length,
    }));
}

/** Maps a position in a composed document to its source location. */
export function toSourcePosition(
  composed: ComposedDocument,
  position: DisplayPosition,
): Result<SourcePosition, PositionError> {
  if (position.kind === "patchContent") {
    const { patchId } = position;
    const state = composed.patches.get(patchId);
    if (state?.status === "arranged") return ok({ blockId: state.blockId, offset: 0 });
    if (state?.status !== "attached") return err({ kind: "patchNotDisplayed", patchId });
    const isDecoration = composed.decorations.some((decoration) => decoration.patchId === patchId);
    if (state.atSelection || isDecoration) {
      return toSourcePosition(composed, {
        kind: "text",
        blockId: state.blockId,
        offset: state.range.start,
      });
    }
    // Inserted blocks follow the displayed end of their block and map where that end maps, which
    // is the start of a rewritten passage when a rewrite ends the block.
    const mapping = mappingOf(composed, state.blockId);
    if (!mapping.ok) return mapping;
    return toSourcePosition(composed, {
      kind: "text",
      blockId: state.blockId,
      offset: mapping.value.displayedLength,
    });
  }
  const mapping = mappingOf(composed, position.blockId);
  if (!mapping.ok) return mapping;
  if (position.offset < 0 || position.offset > mapping.value.displayedLength) {
    return err({ kind: "offsetOutOfRange" });
  }
  let offset = position.offset;
  for (const edit of netEdits(mapping.value.edits).reverse()) {
    if (offset <= edit.start) continue;
    if (offset >= edit.start + edit.length) offset += edit.end - edit.start - edit.length;
    else offset = edit.start;
  }
  return ok({ blockId: position.blockId, offset });
}

/** Maps a source location to the displayed text of its block in a composed document. */
export function toDisplayPosition(
  composed: ComposedDocument,
  position: SourcePosition,
): Result<DisplayPosition & { readonly kind: "text" }, PositionError> {
  const mapping = mappingOf(composed, position.blockId);
  if (!mapping.ok) return mapping;
  if (position.offset < 0 || position.offset > mapping.value.sourceLength) {
    return err({ kind: "offsetOutOfRange" });
  }
  const summary = composed.hiddenBy.get(position.blockId);
  if (summary) return ok({ kind: "text", blockId: arrangementId(summary), offset: 0 });
  let offset = position.offset;
  for (const edit of netEdits(mapping.value.edits)) {
    if (offset <= edit.start) continue;
    if (offset >= edit.end) offset += edit.length - (edit.end - edit.start);
    else offset = edit.start;
  }
  return ok({ kind: "text", blockId: position.blockId, offset });
}

/**
 * A source location expressed as an anchor, so that it can be stored and moved to another source
 * version. `edge` says whether the location is the start or the end of the quoted range.
 */
export interface PositionAnchor {
  readonly anchor: Anchor;
  readonly edge: "start" | "end";
}

export type PositionAnchorError =
  | SelectionError
  /** The block has no text other than whitespace, so no quotation can identify a position. */
  | { readonly kind: "noText" };

/**
 * Creates an anchor for a source location. The anchor quotes up to `CONTEXT_LENGTH` characters
 * that start at the location, or that end at it when only whitespace follows. A location in
 * whitespace therefore resolves to the start of the next word, or to the end of the last word of
 * the block.
 */
export function anchorPosition(
  source: SourceVersion,
  position: SourcePosition,
): Result<PositionAnchor, PositionAnchorError> {
  const structure = analyzeLayer(source, emptyLayer);
  const text = structure.blocks.get(position.blockId)?.text;
  if (text === undefined) return err({ kind: "blockNotFound", blockId: position.blockId });
  if (position.offset < 0 || position.offset > text.length)
    return err({ kind: "rangeOutOfBounds" });
  const start = trimRange(text, { start: position.offset, end: text.length }).start;
  if (start < text.length) {
    const end = Math.min(text.length, start + CONTEXT_LENGTH);
    const created = createAnchorIn(structure, { blockId: position.blockId, start, end });
    return created.ok ? ok({ anchor: created.value.anchor, edge: "start" }) : created;
  }
  const before = trimRange(text, { start: 0, end: position.offset });
  if (before.start === before.end) return err({ kind: "noText" });
  const { end } = before;
  const created = createAnchorIn(structure, {
    blockId: position.blockId,
    start: Math.max(0, end - CONTEXT_LENGTH),
    end,
  });
  return created.ok ? ok({ anchor: created.value.anchor, edge: "end" }) : created;
}

/** Resolves a position anchor to a source location. */
export function resolvePosition(
  source: SourceVersion,
  position: PositionAnchor,
): Result<SourcePosition, AnchorError> {
  const resolved = resolveInStructure(analyzeLayer(source, emptyLayer), position.anchor);
  if (!resolved.ok) return resolved;
  const { range } = resolved.value;
  return ok({
    blockId: position.anchor.blockId,
    offset: position.edge === "start" ? range.start : range.end,
  });
}
