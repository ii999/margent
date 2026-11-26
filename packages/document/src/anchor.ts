import {
  analyzeLayer,
  anchorVersion,
  resolveInStructure,
  versionText,
  type AnchorError,
  type LayerStructure,
} from "./chain.js";
import type { SourceVersion } from "./model.js";
import type { Anchor, PatchLayer } from "./patch.js";
import { selectorFor, trimRange, type TextRange } from "./quote.js";
import { err, ok, type Result } from "./result.js";

/**
 * Resolves an anchor to an exact range of the text it quotes: the source text of its block, or
 * the text that the transform patch `anchor.transformId` of `layer` produces for the block.
 */
export function resolveAnchor(
  source: SourceVersion,
  layer: PatchLayer,
  anchor: Anchor,
): Result<TextRange, AnchorError> {
  const resolved = resolveInStructure(analyzeLayer(source, layer), anchor);
  return resolved.ok ? ok(resolved.value.range) : resolved;
}

/**
 * The text an anchor quotes from: the source text of its block, or the text that the transform
 * patch `anchor.transformId` of `layer` produces for the block.
 */
export function anchorText(
  source: SourceVersion,
  layer: PatchLayer,
  anchor: Pick<Anchor, "blockId" | "transformId">,
): Result<string, AnchorError> {
  const structure = analyzeLayer(source, layer);
  const version = anchorVersion(structure, anchor);
  return version.ok ? ok(versionText(structure, anchor.blockId, version.value)) : version;
}

/** A selected range of the source text of a block, or of the text of one of its transforms. */
export interface Selection {
  readonly blockId: string;
  readonly transformId?: string;
  readonly start: number;
  readonly end: number;
}

export type SelectionError =
  | Extract<AnchorError, { kind: "blockNotFound" | "transformNotFound" | "transformDetached" }>
  /** The selection lies outside the text. */
  | { readonly kind: "rangeOutOfBounds" }
  /** The selection is empty or contains only whitespace. */
  | { readonly kind: "emptySelection" };

/** An anchor created from a selection, and the range it resolves to. */
export interface CreatedAnchor {
  readonly anchor: Anchor;
  readonly range: TextRange;
}

export function createAnchorIn(
  structure: LayerStructure,
  selection: Selection,
): Result<CreatedAnchor, SelectionError> {
  const version = anchorVersion(structure, selection);
  if (!version.ok) {
    const error = version.error;
    // anchorVersion reports only missing blocks and transforms.
    return err(error as Extract<AnchorError, SelectionError>);
  }
  const text = versionText(structure, selection.blockId, version.value);
  if (selection.start < 0 || selection.start > selection.end || selection.end > text.length) {
    return err({ kind: "rangeOutOfBounds" });
  }
  const range = trimRange(text, selection);
  if (range.start === range.end) return err({ kind: "emptySelection" });
  const selector = selectorFor(text, range);
  const anchor: Anchor = {
    blockId: selection.blockId,
    ...(selection.transformId === undefined ? {} : { transformId: selection.transformId }),
    ...selector,
  };
  return ok({ anchor, range });
}

/**
 * Creates an anchor that quotes a selection, with enough text before and after the quotation to
 * single it out. Whitespace at either end of the selection is left out of the quotation, so the
 * returned range may be narrower than the selection.
 */
export function createAnchor(
  source: SourceVersion,
  layer: PatchLayer,
  selection: Selection,
): Result<CreatedAnchor, SelectionError> {
  return createAnchorIn(analyzeLayer(source, layer), selection);
}
