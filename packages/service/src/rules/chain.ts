// The transform chains of blocks as standing rewrite rules see them: the text a rule's result
// applies to, and the changes of a layer that replace or remove rule results while the patches
// that depend on them follow to the new text or to the text below.
//
// When two rules transform the same block, the one created later applies to the result of the
// earlier one, so a block's chain holds the rules' transforms in rule-creation order above the
// transforms of other authors that lie below them.

import {
  applyTransaction,
  blockText,
  compose,
  createAnchor,
  reanchorDependents,
  resolveAnchor,
  type Anchor,
  type LeafBlock,
  type Patch,
  type PatchLayer,
  type PatchOperation,
  type RewritePatch,
  type SourceVersion,
  type Transaction,
} from "@interleaf/document";

/**
 * The transforms of a block in chain order, from the source up. As in composition, the first
 * transform in layer order on each base continues the chain.
 */
export function blockChain(layer: PatchLayer, blockId: string): RewritePatch[] {
  const transforms = layer.patches.filter(
    (patch): patch is RewritePatch =>
      patch.kind === "transform" && patch.anchor.blockId === blockId,
  );
  const chain: RewritePatch[] = [];
  let base: string | undefined;
  for (;;) {
    const next = transforms.find(
      (patch) => patch.anchor.transformId === base && !chain.includes(patch),
    );
    if (next === undefined) return chain;
    chain.push(next);
    base = next.id;
  }
}

/**
 * The version of a leaf block after the transforms of `chain`, a prefix of its chain, or undefined
 * when one of them does not apply.
 */
export function versionAfter(
  sourceId: string,
  block: LeafBlock,
  chain: readonly RewritePatch[],
): LeafBlock | undefined {
  if (chain.length === 0) return block;
  const composed = compose(
    { id: sourceId, chapters: [{ id: "chain", title: "", blocks: [block] }] },
    { patches: chain.map((patch) => ({ ...patch, enabled: true })) },
  );
  if (chain.some((patch) => composed.patches.get(patch.id)?.status !== "active")) return undefined;
  return composed.chapters[0]?.blocks[0] as LeafBlock | undefined;
}

/**
 * The text of the version of a leaf block that ends with the transform `transformId`, or the
 * source text when it is undefined; undefined when the transform is not in the block's chain.
 */
export function versionTextOf(
  sourceId: string,
  layer: PatchLayer,
  block: LeafBlock,
  transformId: string | undefined,
): string | undefined {
  if (transformId === undefined) return blockText(block);
  const chain = blockChain(layer, block.id);
  const end = chain.findIndex((patch) => patch.id === transformId);
  if (end === -1) return undefined;
  const version = versionAfter(sourceId, block, chain.slice(0, end + 1));
  return version === undefined ? undefined : blockText(version);
}

/** The text a rule's result on a block applies to, and the transform its patches anchor to. */
export interface RuleInput {
  /** The top transform below the rule's own, or undefined for the source text. */
  readonly transformId: string | undefined;
  readonly block: LeafBlock;
  readonly text: string;
}

/**
 * The input of the rule at position `position` of the rule-creation order on `block`: the block's
 * chain up to the first transform of this rule or of a rule created after it. `positionOf` gives
 * the position of a rule, or undefined for a rule that is not among the source's rules.
 */
export function ruleInput(
  source: SourceVersion,
  layer: PatchLayer,
  block: LeafBlock,
  position: number,
  positionOf: (ruleId: string) => number | undefined,
): RuleInput {
  const prefix: RewritePatch[] = [];
  for (const transform of blockChain(layer, block.id)) {
    const owner =
      transform.trigger.kind === "rule" ? positionOf(transform.trigger.ruleId) : undefined;
    if (owner !== undefined && owner >= position) break;
    prefix.push(transform);
  }
  for (;;) {
    const version = versionAfter(source.id, block, prefix);
    if (version !== undefined) {
      return { transformId: prefix.at(-1)?.id, block: version, text: blockText(version) };
    }
    prefix.pop();
  }
}

/** An anchor on `range` of the text of `transformId` (or of the source) of a block. */
export function anchorOn(
  source: SourceVersion,
  layer: PatchLayer,
  blockId: string,
  transformId: string | undefined,
  range: { readonly start: number; readonly end: number },
): Anchor | undefined {
  const created = createAnchor(source, layer, {
    blockId,
    ...(transformId === undefined ? {} : { transformId }),
    ...range,
  });
  return created.ok ? created.value.anchor : undefined;
}

/**
 * Moves a patch onto the text of `transformId`, or of the source when it is undefined. The
 * quotation is kept, resolved anew where it occurs in that text; a patch whose quotation is gone
 * keeps it and is detached.
 */
function rebased(
  source: SourceVersion,
  layer: PatchLayer,
  patch: Patch,
  transformId: string | undefined,
): Patch {
  const { blockId, quote, prefix, suffix } = patch.anchor;
  const moved: Anchor = {
    blockId,
    ...(transformId === undefined ? {} : { transformId }),
    quote,
    ...(prefix === undefined ? {} : { prefix }),
    ...(suffix === undefined ? {} : { suffix }),
  };
  const range = resolveAnchor(source, layer, moved);
  const exact = range.ok
    ? anchorOn(source, layer, moved.blockId, transformId, range.value)
    : undefined;
  return { ...patch, anchor: exact ?? moved };
}

export interface LayerChange {
  /** Patches to add, or to replace the patch of the same ID with. */
  readonly put: readonly Patch[];
  readonly remove: readonly Patch[];
}

/**
 * The transaction that puts and removes the patches of `change` and keeps the other patches
 * displayed where they can be: a patch on a removed transform moves to the text below it, a
 * transform that would compete with a new transform for the same text moves on top of the new
 * ones, and the dependents of every replaced or moved transform are re-anchored to its new text
 * with the document package's re-anchoring. A dependent that no longer resolves is detached.
 */
export function changeTransaction(
  source: SourceVersion,
  layer: PatchLayer,
  change: LayerChange,
): Transaction {
  const operations: PatchOperation[] = [];
  let working = layer;
  const apply = (next: readonly PatchOperation[]): void => {
    if (next.length === 0) return;
    const applied = applyTransaction(working, { operations: next });
    if (!applied.ok) {
      throw new Error(`A rule change produced a rejected operation: ${applied.error.reason.kind}.`);
    }
    working = applied.value.layer;
    operations.push(...next);
  };
  const before = new Map(layer.patches.map((patch) => [patch.id, patch]));
  const removed = new Set(change.remove.map((patch) => patch.id));
  const put = new Set(change.put.map((patch) => patch.id));
  apply([
    ...change.put.map((patch): PatchOperation => {
      const current = before.get(patch.id);
      return current === undefined
        ? { type: "add", patch }
        : { type: "replace", patch, expected: current };
    }),
    ...change.remove
      .filter((patch) => before.has(patch.id))
      .map((patch): PatchOperation => ({ type: "remove", patchId: patch.id, expected: patch })),
  ]);

  const below = (transformId: string | undefined): string | undefined => {
    let base = transformId;
    while (base !== undefined && removed.has(base)) base = before.get(base)?.anchor.transformId;
    return base;
  };
  const moved: string[] = [];
  const move = (patch: Patch, transformId: string | undefined): void => {
    const next = rebased(source, working, patch, transformId);
    if (patch.kind === "transform") moved.push(patch.id);
    if (JSON.stringify(next.anchor) !== JSON.stringify(patch.anchor)) {
      apply([{ type: "replace", patch: next, expected: patch }]);
    }
  };

  // Patches anchored to a removed transform move to the text below it.
  for (const patch of [...working.patches]) {
    const base = patch.anchor.transformId;
    if (base !== undefined && removed.has(base) && !put.has(patch.id)) {
      move(patch, below(base));
    }
  }

  // A transform that shares its base with a new transform moves on top of the new ones.
  const newTransforms = change.put.filter((patch) => patch.kind === "transform");
  for (const blockId of new Set(newTransforms.map((patch) => patch.anchor.blockId))) {
    const ours = newTransforms.filter((patch) => patch.anchor.blockId === blockId);
    const bases = new Set(ours.map((patch) => patch.anchor.transformId));
    const top = ours.find((patch) => !ours.some((other) => other.anchor.transformId === patch.id));
    for (const patch of [...working.patches]) {
      if (
        patch.kind === "transform" &&
        patch.anchor.blockId === blockId &&
        !put.has(patch.id) &&
        bases.has(patch.anchor.transformId)
      ) {
        move(working.patches.find((current) => current.id === patch.id) ?? patch, top?.id);
      }
    }
  }

  for (const transformId of [
    ...change.put.filter((patch) => patch.kind === "transform" && before.has(patch.id)),
  ]
    .map((patch) => patch.id)
    .concat(moved)) {
    apply(reanchorDependents(source, working, transformId).transaction.operations);
  }
  return { operations };
}
