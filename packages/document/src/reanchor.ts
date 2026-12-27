/**
 * Re-anchoring: moving a patch layer to another source version, and moving the dependents of a
 * transform patch to its recomputed text. Every patch comes back either re-anchored or detached.
 */

import {
  analyzeLayer,
  candidate,
  resolveInStructure,
  resolveQuote,
  versionText,
  type AnchorError,
  type DetachReason,
  type LayerStructure,
} from "./chain.js";
import { compose } from "./compose.js";
import { deepEqual } from "./equal.js";
import { indexLeafBlocks, type IndexedBlock, type SourceVersion } from "./model.js";
import type { Anchor, OrderTarget, Patch, PatchLayer, ReadingRange } from "./patch.js";
import { decide, findOccurrences, selectorFor, type TextRange } from "./quote.js";
import { err, ok, type Result } from "./result.js";
import { applyTransaction, type PatchOperation, type Transaction } from "./transaction.js";

export type ReanchorOutcome =
  | { readonly outcome: "reanchored"; readonly anchor: Anchor }
  | { readonly outcome: "detached"; readonly reason: DetachReason };

function exactAnchor(
  text: string,
  range: TextRange,
  target: Pick<Anchor, "blockId" | "transformId">,
): Anchor {
  return {
    blockId: target.blockId,
    ...(target.transformId === undefined ? {} : { transformId: target.transformId }),
    ...selectorFor(text, range),
  };
}

interface FoundOccurrence {
  readonly block: IndexedBlock;
  readonly range: TextRange;
  readonly contextMatches: boolean;
}

function relocateIn(
  blocks: ReadonlyMap<string, IndexedBlock>,
  anchor: OrderTarget,
): Result<OrderTarget, AnchorError> {
  if (anchor.figureAsset !== undefined) {
    const matches = [...blocks.values()].filter(
      ({ block }) => block.type === "figure" && block.asset === anchor.figureAsset,
    );
    const found =
      matches.length === 1 ? matches[0] : matches.find(({ block }) => block.id === anchor.blockId);
    if (found) return ok({ ...anchor, blockId: found.block.id });
    if (!matches.length) return err({ kind: "notFound" });
    return err({
      kind: "ambiguous",
      candidates: matches.map(({ block, text }) => candidate(text, block.id, { start: 0, end: 0 })),
    });
  }
  const occurrences: FoundOccurrence[] = [];
  for (const block of blocks.values()) {
    const found = findOccurrences(block.text, anchor);
    if (found === undefined) return err({ kind: "emptyQuote" });
    for (const { range, contextMatches } of found)
      occurrences.push({ block, range, contextMatches });
  }
  const [only] = occurrences;
  if (only !== undefined && occurrences.length === 1) {
    return ok(exactAnchor(only.block.text, only.range, { blockId: only.block.block.id }));
  }
  const sameBlock = blocks.get(anchor.blockId);
  if (sameBlock !== undefined) {
    const range = resolveQuote(sameBlock.text, anchor.blockId, anchor);
    if (range.ok) return ok(exactAnchor(sameBlock.text, range.value, { blockId: anchor.blockId }));
  }
  const decision = decide(occurrences, (occurrence) => occurrence.range);
  switch (decision.kind) {
    case "found": {
      const { block } = decision.occurrence;
      return ok(exactAnchor(block.text, decision.range, { blockId: block.block.id }));
    }
    case "notFound":
      return err({ kind: "notFound" });
    case "ambiguous":
      return err({
        kind: "ambiguous",
        candidates: decision.candidates.map((occurrence) =>
          candidate(occurrence.block.text, occurrence.block.block.id, occurrence.range),
        ),
      });
  }
}

/**
 * Finds the quotation of a source anchor in another source version, whose block IDs may differ.
 * The anchor is ignored if it names a transform. The quotation resolves, in this order:
 *
 * 1. to its only occurrence, when it occurs exactly once in the whole version;
 * 2. within the block with the anchor's block ID, when that block exists and the anchor resolves
 *    there;
 * 3. to the only occurrence in the whole version that agrees with the anchor's prefix and suffix.
 *
 * The returned anchor quotes the matched text exactly, with fresh context.
 */
export function relocateAnchor(target: SourceVersion, anchor: Anchor): Result<Anchor, AnchorError> {
  return relocateIn(indexLeafBlocks(target), anchor);
}

export interface MovedLayer {
  /** Every patch of the original layer, re-anchored where its anchor was found. */
  readonly layer: PatchLayer;
  /** The outcome for every patch, in layer order. */
  readonly results: ReadonlyMap<string, ReanchorOutcome>;
}

/**
 * The outcome of every patch of a moved layer. A patch is detached exactly when composing the new
 * version reports it as detached. The reason is the one relocation gave when the anchor was not
 * found, because it describes the search in the whole version, and otherwise the reason
 * composition gives.
 */
function finalOutcomes(
  target: SourceVersion,
  layer: PatchLayer,
  failures: ReadonlyMap<string, AnchorError>,
): Map<string, ReanchorOutcome> {
  const states = compose(target, layer).patches;
  return new Map(
    layer.patches.map((patch): [string, ReanchorOutcome] => {
      const state = states.get(patch.id);
      if (state?.status !== "detached") {
        return [patch.id, { outcome: "reanchored", anchor: patch.anchor }];
      }
      const failure = failures.get(patch.id);
      const reason: DetachReason =
        failure === undefined ? state.reason : { kind: "unresolved", error: failure };
      return [patch.id, { outcome: "detached", reason }];
    }),
  );
}

/**
 * Moves a patch layer to another source version. Source anchors are relocated with
 * `relocateAnchor`. An anchor on a transform's text moves to the block its transform moved to and
 * resolves against the transform's text in the new version. A patch that is not found keeps its
 * anchor and is reported as detached, together with the reason that composing the new version
 * gives for it.
 */
export function moveLayer(layer: PatchLayer, target: SourceVersion): MovedLayer {
  const blocks = indexLeafBlocks(target);
  const updated = new Map<string, Patch>(layer.patches.map((patch) => [patch.id, patch]));
  const relocated = new Set<string>();
  const handled = new Set<string>();
  const failures = new Map<string, AnchorError>();
  const currentLayer = (): PatchLayer => ({
    patches: layer.patches.map((patch) => updated.get(patch.id) ?? patch),
  });

  const relocateReference = (reference: OrderTarget): OrderTarget => {
    const moved = relocateIn(blocks, reference);
    return moved.ok ? moved.value : reference;
  };
  const relocatePoint = <T extends { reference: Anchor; continuation?: readonly Anchor[] }>(
    point: T,
  ) => ({
    ...point,
    reference: relocateReference(point.reference),
    ...(point.continuation && { continuation: point.continuation.map(relocateReference) }),
  });
  const relocateRange = (range: ReadingRange): ReadingRange => ({
    chapters: range.chapters.map(relocateReference),
    ...(range.transfers && { transfers: range.transfers.map(relocateReference) }),
  });
  const moveAnnotation = (patch: Patch, anchor: Anchor): Patch => {
    if (patch.operation === "overview")
      return {
        ...patch,
        anchor,
        range: relocateRange(patch.range),
        points: patch.points.map(relocatePoint),
      };
    if (patch.operation === "argument")
      return {
        ...patch,
        anchor,
        ...(patch.range && { range: relocateRange(patch.range) }),
        ...(patch.omittedSections && {
          omittedSections: patch.omittedSections.map(relocateReference),
        }),
        points: patch.points.map(relocatePoint),
      };
    if (patch.operation === "trace")
      return { ...patch, anchor, points: patch.points.map(relocatePoint) };
    return { ...patch, anchor };
  };

  for (const patch of layer.patches) {
    if (patch.anchor.transformId !== undefined) continue;
    handled.add(patch.id);
    const anchor = relocateIn(blocks, patch.anchor);
    if (!anchor.ok) {
      failures.set(patch.id, anchor.error);
      continue;
    }
    if (patch.kind !== "arrangement") {
      updated.set(patch.id, moveAnnotation(patch, anchor.value));
    } else if (patch.operation === "layout") {
      updated.set(patch.id, {
        ...patch,
        anchor: anchor.value,
        moves: patch.moves.map(({ section, destination, before }) => ({
          section: relocateReference(section),
          destination: relocateReference(destination),
          ...(before && { before: relocateReference(before) }),
        })),
        groups: patch.groups.map((group) => ({
          ...group,
          chapters: group.chapters.map(relocateReference),
        })),
        orders: patch.orders.map((order) => ({
          ...order,
          anchor: relocateReference(order.anchor),
          following: order.following.map(relocateReference),
        })),
      });
    } else if (patch.operation === "reorder") {
      updated.set(patch.id, {
        ...patch,
        anchor: anchor.value,
        following: patch.following.map(relocateReference),
      });
    } else {
      updated.set(patch.id, {
        ...patch,
        anchor: anchor.value,
        ...(patch.range && { range: relocateRange(patch.range) }),
        ...(patch.operation === "detail" &&
          patch.omittedSections && {
            omittedSections: patch.omittedSections.map(relocateReference),
          }),
        ...(patch.operation === "guide" &&
          patch.path && {
            path: {
              ...patch.path,
              steps: patch.path.steps.map((step) => ({
                ...step,
                from: relocateReference(step.from),
                to: relocateReference(step.to),
              })),
            },
          }),
        points: patch.points.map(relocatePoint),
      });
    }
    relocated.add(patch.id);
  }

  let pending = layer.patches.filter((patch) => patch.anchor.transformId !== undefined);
  for (;;) {
    const ready = pending.filter((patch) => handled.has(patch.anchor.transformId ?? ""));
    if (ready.length === 0) break;
    const structure = analyzeLayer(target, currentLayer());
    for (const patch of ready) {
      handled.add(patch.id);
      const transformId = patch.anchor.transformId ?? "";
      const transform = updated.get(transformId);
      if (transform === undefined || !relocated.has(transformId)) {
        failures.set(patch.id, { kind: "transformDetached", transformId });
        continue;
      }
      const anchor = resolveDependent(structure, {
        ...patch.anchor,
        blockId: transform.anchor.blockId,
      });
      if (!anchor.ok) {
        failures.set(patch.id, anchor.error);
        continue;
      }
      updated.set(patch.id, moveAnnotation(patch, anchor.value));
      relocated.add(patch.id);
    }
    pending = pending.filter((patch) => !handled.has(patch.id));
  }

  const moved = currentLayer();
  return { layer: moved, results: finalOutcomes(target, moved, failures) };
}

function resolveDependent(structure: LayerStructure, anchor: Anchor): Result<Anchor, AnchorError> {
  const resolved = resolveInStructure(structure, anchor);
  if (!resolved.ok) return resolved;
  const text = versionText(structure, anchor.blockId, resolved.value.version);
  return ok(exactAnchor(text, resolved.value.range, anchor));
}

export interface ReanchoredDependents {
  /** Replaces the anchor of every dependent that resolves and whose anchor changes. */
  readonly transaction: Transaction;
  /** The outcome for every direct and indirect dependent of the transform. */
  readonly results: ReadonlyMap<string, ReanchorOutcome>;
}

/**
 * Re-anchors the patches that depend on a transform to its current text, after the transform was
 * recomputed. Dependents of dependent transforms are re-anchored in turn. The returned
 * transaction is applied like any other and has an inverse; a dependent that no longer resolves
 * keeps its anchor and is reported as detached.
 */
export function reanchorDependents(
  source: SourceVersion,
  layer: PatchLayer,
  transformId: string,
): ReanchoredDependents {
  const operations: PatchOperation[] = [];
  const results = new Map<string, ReanchorOutcome>();
  let working = layer;
  let level = [transformId];
  while (level.length > 0) {
    const structure = analyzeLayer(source, working);
    const levelOperations: PatchOperation[] = [];
    const next: string[] = [];
    for (const patch of working.patches) {
      const dependency = patch.anchor.transformId;
      if (dependency === undefined || !level.includes(dependency) || results.has(patch.id))
        continue;
      if (patch.kind === "transform") next.push(patch.id);
      const resolved = resolveInStructure(structure, patch.anchor);
      if (!resolved.ok) {
        results.set(patch.id, {
          outcome: "detached",
          reason: { kind: "unresolved", error: resolved.error },
        });
        continue;
      }
      const text = versionText(structure, patch.anchor.blockId, resolved.value.version);
      const anchor = exactAnchor(text, resolved.value.range, patch.anchor);
      results.set(patch.id, { outcome: "reanchored", anchor });
      if (!deepEqual(anchor, patch.anchor)) {
        levelOperations.push({ type: "replace", patch: { ...patch, anchor }, expected: patch });
      }
    }
    const applied = applyTransaction(working, { operations: levelOperations });
    if (!applied.ok) {
      // A replacement keeps the block and the transform of the anchor, so the checks of the
      // layer hold for it as they held for the patch it replaces.
      throw new Error(`Re-anchoring produced a rejected operation: ${applied.error.reason.kind}.`);
    }
    working = applied.value.layer;
    operations.push(...levelOperations);
    level = next;
  }
  return { transaction: { operations }, results };
}

/**
 * Pairs the leaf blocks of one source version with those of another that have the same type and
 * the same text, from the block ID in `from` to the block ID in `to`. Blocks of equal type and
 * text are paired in document order, and a block without a partner is left out.
 */
export function mapLeafBlocks(from: SourceVersion, to: SourceVersion): Map<string, string> {
  const waiting = new Map<string, string[]>();
  for (const [id, { block, text }] of indexLeafBlocks(to)) {
    const key = `${block.type}\u0000${text}`;
    const list = waiting.get(key) ?? [];
    list.push(id);
    waiting.set(key, list);
  }
  const mapping = new Map<string, string>();
  for (const [id, { block, text }] of indexLeafBlocks(from)) {
    const partner = waiting.get(`${block.type}\u0000${text}`)?.shift();
    if (partner !== undefined) mapping.set(id, partner);
  }
  return mapping;
}
