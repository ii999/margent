/**
 * The structure of a patch layer over a source version: the transform chain of every block and
 * the resolution of anchors against the source text or a transform's text.
 *
 * The structure does not depend on which patches are switched on. A transform that is switched
 * off still has a text, so the patches anchored to it keep resolving while it is off.
 */

import {
  blockText,
  indexLeafBlocks,
  type IndexedBlock,
  type LeafBlock,
  type SourceVersion,
} from "./model.js";
import { inlinesWithOrigin, leafWithOrigin } from "./origin.js";
import {
  patchOrigin,
  SOURCE_ORIGIN,
  type Anchor,
  type Composed,
  type Patch,
  type PatchLayer,
  type RewritePatch,
} from "./patch.js";
import { contextAround, CONTEXT_LENGTH, decide, findOccurrences, type TextRange } from "./quote.js";
import { err, ok, type Result } from "./result.js";
import { rewriteLeaf, type RewriteError } from "./rewrite.js";

/** One place where an ambiguous quotation occurs, with the text around it. */
export interface AnchorCandidate {
  readonly blockId: string;
  readonly start: number;
  readonly end: number;
  readonly prefix: string;
  readonly suffix: string;
}

/** Why an anchor does not resolve to a range. */
export type AnchorError =
  | { readonly kind: "blockNotFound"; readonly blockId: string }
  /** `transformId` names no transform patch on the anchor's block. */
  | { readonly kind: "transformNotFound"; readonly transformId: string }
  /** The transform exists on the block but is itself detached, so it has no text. */
  | { readonly kind: "transformDetached"; readonly transformId: string }
  /** The quotation is empty or consists of whitespace. */
  | { readonly kind: "emptyQuote" }
  /** The quotation occurs nowhere in the text. */
  | { readonly kind: "notFound" }
  /** The quotation occurs several times and the prefix and suffix do not single out one. */
  | { readonly kind: "ambiguous"; readonly candidates: readonly AnchorCandidate[] };

/** Why a patch is detached: kept in the layer, but not displayed. */
export type DetachReason =
  | { readonly kind: "invalidArrangement" }
  | { readonly kind: "unresolved"; readonly error: AnchorError }
  /** Another transform with the same base on the same block comes first in the layer. */
  | { readonly kind: "chainConflict"; readonly patchId: string }
  | { readonly kind: "rewriteFailed"; readonly error: RewriteError };

/** A transform that applies to the version of its block before it. */
export interface ChainLink {
  readonly patch: RewritePatch;
  /** The rewritten range of the previous version's text. */
  readonly range: TextRange;
  /** The length of the replacement's plain text. */
  readonly length: number;
  /** The version of the block after this transform. */
  readonly block: LeafBlock<Composed>;
  readonly text: string;
}

/** The versions of one block: the source, then one version per transform in chain order. */
export interface BlockChain {
  readonly source: LeafBlock<Composed>;
  readonly links: readonly ChainLink[];
}

export interface LayerStructure {
  readonly blocks: ReadonlyMap<string, IndexedBlock>;
  readonly patches: ReadonlyMap<string, Patch>;
  /** The chain of every leaf block, including blocks without transforms. */
  chain(blockId: string): BlockChain | undefined;
  /** The transforms that are detached, with the reason. */
  readonly detachedTransforms: ReadonlyMap<string, DetachReason>;
}

/** An anchor resolved to a range of one version of its block. */
export interface ResolvedAnchor {
  /** 0 for the source text, `k` for the text after the `k`-th transform of the chain. */
  readonly version: number;
  readonly range: TextRange;
}

/** Resolves a quotation within the text of one block version. */
export function resolveQuote(
  text: string,
  blockId: string,
  anchor: Pick<Anchor, "quote" | "prefix" | "suffix">,
): Result<TextRange, AnchorError> {
  const occurrences = findOccurrences(text, anchor);
  if (occurrences === undefined) return err({ kind: "emptyQuote" });
  const decision = decide(occurrences, (occurrence) => occurrence.range);
  switch (decision.kind) {
    case "found":
      return ok(decision.range);
    case "notFound":
      return err({ kind: "notFound" });
    case "ambiguous":
      return err({
        kind: "ambiguous",
        candidates: decision.candidates.map(({ range }) => candidate(text, blockId, range)),
      });
  }
}

export function candidate(text: string, blockId: string, range: TextRange): AnchorCandidate {
  return { blockId, ...range, ...contextAround(text, range, CONTEXT_LENGTH) };
}

function isTransformOn(patch: Patch | undefined, blockId: string): boolean {
  return patch?.kind === "transform" && patch.anchor.blockId === blockId;
}

function buildChain(
  indexed: IndexedBlock,
  transforms: readonly RewritePatch[],
  patches: ReadonlyMap<string, Patch>,
  detached: Map<string, DetachReason>,
): BlockChain {
  const blockId = indexed.block.id;
  const source = leafWithOrigin(indexed.block, SOURCE_ORIGIN);
  const links: ChainLink[] = [];
  let current = source;
  let text = indexed.text;
  let base: string | undefined;
  let remaining = transforms;
  for (;;) {
    const candidates = remaining.filter((patch) => patch.anchor.transformId === base);
    const [winner, ...losers] = candidates;
    if (winner === undefined) break;
    for (const loser of losers)
      detached.set(loser.id, { kind: "chainConflict", patchId: winner.id });
    remaining = remaining.filter((patch) => !candidates.includes(patch));
    const range = resolveQuote(text, blockId, winner.anchor);
    if (!range.ok) {
      detached.set(winner.id, { kind: "unresolved", error: range.error });
      break;
    }
    const origin = patchOrigin(winner);
    const replacement = inlinesWithOrigin(winner.replacement, origin);
    const rewritten = rewriteLeaf(current, range.value, replacement, origin);
    if (!rewritten.ok) {
      detached.set(winner.id, { kind: "rewriteFailed", error: rewritten.error });
      break;
    }
    current =
      winner.language !== undefined && rewritten.value.type === "codeListing"
        ? { ...rewritten.value, language: winner.language }
        : rewritten.value;
    const nextText = blockText(current);
    links.push({
      patch: winner,
      range: range.value,
      length: nextText.length - text.length + (range.value.end - range.value.start),
      block: current,
      text: nextText,
    });
    text = nextText;
    base = winner.id;
  }
  for (const patch of remaining) {
    if (detached.has(patch.id)) continue;
    const transformId = patch.anchor.transformId ?? "";
    const error: AnchorError = isTransformOn(patches.get(transformId), blockId)
      ? { kind: "transformDetached", transformId }
      : { kind: "transformNotFound", transformId };
    detached.set(patch.id, { kind: "unresolved", error });
  }
  return { source, links };
}

/** Computes the transform chains of every block that has transforms. */
export function analyzeLayer(source: SourceVersion, layer: PatchLayer): LayerStructure {
  const blocks = indexLeafBlocks(source);
  const patches = new Map(layer.patches.map((patch) => [patch.id, patch]));
  const transformsByBlock = new Map<string, RewritePatch[]>();
  for (const patch of layer.patches) {
    if (patch.kind !== "transform") continue;
    const list = transformsByBlock.get(patch.anchor.blockId);
    if (list === undefined) transformsByBlock.set(patch.anchor.blockId, [patch]);
    else list.push(patch);
  }
  const detachedTransforms = new Map<string, DetachReason>();
  const chains = new Map<string, BlockChain>();
  for (const [blockId, transforms] of transformsByBlock) {
    const indexed = blocks.get(blockId);
    if (indexed === undefined) {
      for (const patch of transforms) {
        detachedTransforms.set(patch.id, {
          kind: "unresolved",
          error: { kind: "blockNotFound", blockId },
        });
      }
      continue;
    }
    chains.set(blockId, buildChain(indexed, transforms, patches, detachedTransforms));
  }
  return {
    blocks,
    patches,
    detachedTransforms,
    chain(blockId) {
      const existing = chains.get(blockId);
      if (existing !== undefined) return existing;
      const indexed = blocks.get(blockId);
      if (indexed === undefined) return undefined;
      const plain = { source: leafWithOrigin(indexed.block, SOURCE_ORIGIN), links: [] };
      chains.set(blockId, plain);
      return plain;
    },
  };
}

/** The text of one version of a chain. */
export function versionText(structure: LayerStructure, blockId: string, version: number): string {
  if (version === 0) return structure.blocks.get(blockId)?.text ?? "";
  return structure.chain(blockId)?.links[version - 1]?.text ?? "";
}

/** Finds the version of a block that an anchor quotes. */
export function anchorVersion(
  structure: LayerStructure,
  anchor: Pick<Anchor, "blockId" | "transformId">,
): Result<number, AnchorError> {
  const chain = structure.chain(anchor.blockId);
  if (chain === undefined) return err({ kind: "blockNotFound", blockId: anchor.blockId });
  const { transformId } = anchor;
  if (transformId === undefined) return ok(0);
  const index = chain.links.findIndex((link) => link.patch.id === transformId);
  if (index !== -1) return ok(index + 1);
  return err(
    isTransformOn(structure.patches.get(transformId), anchor.blockId)
      ? { kind: "transformDetached", transformId }
      : { kind: "transformNotFound", transformId },
  );
}

/** Resolves an anchor against the source text or the text of the transform it names. */
export function resolveInStructure(
  structure: LayerStructure,
  anchor: Anchor,
): Result<ResolvedAnchor, AnchorError> {
  const version = anchorVersion(structure, anchor);
  if (!version.ok) return version;
  const text = versionText(structure, anchor.blockId, version.value);
  const range = resolveQuote(text, anchor.blockId, anchor);
  return range.ok ? ok({ version: version.value, range: range.value }) : range;
}
