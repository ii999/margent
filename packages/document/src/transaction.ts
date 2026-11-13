import { deepEqual } from "./equal.js";
import { comparePatches, type Patch, type PatchLayer } from "./patch.js";
import { normalizedQuoteIsEmpty } from "./quote.js";
import { err, ok, type Result } from "./result.js";

/**
 * One change to a patch layer.
 *
 * - `add` records a new patch.
 * - `remove` deletes a patch. Patches anchored to it stay in the layer and become detached.
 * - `replace` swaps a patch for a new value with the same ID. It carries a recomputed transform,
 *   the re-anchored dependents of a transform, and edits of a note.
 * - `setEnabled` switches a patch on or off in the shared layer.
 * - `setPinned` pins or unpins a patch.
 *
 * Switching and pinning are separate from `replace` so that a frequent reader action never
 * carries, and so never overwrites, content that another client changed in the meantime.
 *
 * `expected` makes `remove` and `replace` conditional: the operation is rejected unless the patch
 * currently equals `expected`. The inverses that `applyTransaction` returns always set it, so an
 * undo whose patch another client has since changed is rejected.
 */
export type PatchOperation =
  | { readonly type: "add"; readonly patch: Patch }
  | { readonly type: "remove"; readonly patchId: string; readonly expected?: Patch }
  | { readonly type: "replace"; readonly patch: Patch; readonly expected?: Patch }
  | { readonly type: "setEnabled"; readonly patchId: string; readonly enabled: boolean }
  | { readonly type: "setPinned"; readonly patchId: string; readonly pinned: boolean };

/** Operations that apply together or not at all, in order. */
export interface Transaction {
  readonly operations: readonly PatchOperation[];
}

export type RejectReason =
  /** `add` names a patch ID the layer already has. */
  | { readonly kind: "duplicatePatch"; readonly patchId: string }
  /** The operation names a patch the layer does not have. */
  | { readonly kind: "patchNotFound"; readonly patchId: string }
  /** The patch differs from the operation's `expected` value. */
  | { readonly kind: "conflict"; readonly patchId: string }
  /** `setEnabled` or `setPinned` would set the value the patch already has. */
  | { readonly kind: "unchanged"; readonly patchId: string }
  /** The anchor's quotation is empty or consists of whitespace. */
  | { readonly kind: "emptyQuote"; readonly patchId: string }
  /** The anchor names a transform that is not a transform patch on the same block. */
  | { readonly kind: "dependencyNotFound"; readonly patchId: string; readonly transformId: string }
  /** Following the transforms the anchor depends on leads back to the patch. */
  | { readonly kind: "dependencyCycle"; readonly patchId: string }
  /** Another transform already rewrites the same text of the same block. */
  | { readonly kind: "chainConflict"; readonly patchId: string; readonly existingId: string };

export interface TransactionError {
  /** The index of the operation that was rejected. */
  readonly operationIndex: number;
  readonly reason: RejectReason;
}

export interface AppliedTransaction {
  readonly layer: PatchLayer;
  /** The transaction that restores the previous layer when applied to `layer`. */
  readonly inverse: Transaction;
}

function checkPatch(patches: readonly Patch[], patch: Patch): RejectReason | undefined {
  if (normalizedQuoteIsEmpty(patch.anchor.quote)) return { kind: "emptyQuote", patchId: patch.id };
  const byId = new Map(patches.map((other) => [other.id, other]));
  const { transformId, blockId } = patch.anchor;
  if (transformId !== undefined) {
    const dependency = byId.get(transformId);
    if (
      dependency === undefined ||
      dependency.id === patch.id ||
      dependency.kind !== "transform" ||
      dependency.anchor.blockId !== blockId
    ) {
      return { kind: "dependencyNotFound", patchId: patch.id, transformId };
    }
    const visited = new Set<string>();
    let next: Patch | undefined = dependency;
    while (next?.anchor.transformId !== undefined && !visited.has(next.id)) {
      visited.add(next.id);
      if (next.anchor.transformId === patch.id)
        return { kind: "dependencyCycle", patchId: patch.id };
      next = byId.get(next.anchor.transformId);
    }
  }
  if (patch.kind === "transform") {
    const existing = patches.find(
      (other) =>
        other.id !== patch.id &&
        other.kind === "transform" &&
        other.anchor.blockId === blockId &&
        other.anchor.transformId === transformId,
    );
    if (existing !== undefined) {
      return { kind: "chainConflict", patchId: patch.id, existingId: existing.id };
    }
  }
  return undefined;
}

function insertSorted(patches: readonly Patch[], patch: Patch): Patch[] {
  const index = patches.findIndex((other) => comparePatches(patch, other) < 0);
  return index === -1
    ? [...patches, patch]
    : [...patches.slice(0, index), patch, ...patches.slice(index)];
}

type Step = Result<{ patches: Patch[]; inverse: PatchOperation }, RejectReason>;

function applyOperation(patches: Patch[], operation: PatchOperation): Step {
  const patchId =
    operation.type === "add" || operation.type === "replace"
      ? operation.patch.id
      : operation.patchId;
  const current = patches.find((patch) => patch.id === patchId);
  if (operation.type === "add") {
    if (current !== undefined) return err({ kind: "duplicatePatch", patchId });
    const rejection = checkPatch(patches, operation.patch);
    if (rejection !== undefined) return err(rejection);
    return ok({
      patches: insertSorted(patches, operation.patch),
      inverse: { type: "remove", patchId, expected: operation.patch },
    });
  }
  if (current === undefined) return err({ kind: "patchNotFound", patchId });
  const others = patches.filter((patch) => patch !== current);
  switch (operation.type) {
    case "remove":
      if (operation.expected !== undefined && !deepEqual(operation.expected, current)) {
        return err({ kind: "conflict", patchId });
      }
      return ok({ patches: others, inverse: { type: "add", patch: current } });
    case "replace": {
      if (operation.expected !== undefined && !deepEqual(operation.expected, current)) {
        return err({ kind: "conflict", patchId });
      }
      const rejection = checkPatch(patches, operation.patch);
      if (rejection !== undefined) return err(rejection);
      return ok({
        patches: insertSorted(others, operation.patch),
        inverse: { type: "replace", patch: current, expected: operation.patch },
      });
    }
    case "setEnabled":
      if (current.enabled === operation.enabled) return err({ kind: "unchanged", patchId });
      return ok({
        patches: insertSorted(others, { ...current, enabled: operation.enabled }),
        inverse: { type: "setEnabled", patchId, enabled: current.enabled },
      });
    case "setPinned":
      if (current.pinned === operation.pinned) return err({ kind: "unchanged", patchId });
      return ok({
        patches: insertSorted(others, { ...current, pinned: operation.pinned }),
        inverse: { type: "setPinned", patchId, pinned: current.pinned },
      });
  }
}

/**
 * Applies a transaction to a layer. The checks need only the layer, so a client that holds part
 * of a source applies the transactions the service broadcasts with the same function. Whether
 * anchors resolve against the source is not checked here: `resolveAnchor` checks one anchor, and
 * composition reports a patch whose anchor does not resolve as detached.
 */
export function applyTransaction(
  layer: PatchLayer,
  transaction: Transaction,
): Result<AppliedTransaction, TransactionError> {
  let patches = [...layer.patches];
  const inverses: PatchOperation[] = [];
  for (const [operationIndex, operation] of transaction.operations.entries()) {
    const step = applyOperation(patches, operation);
    if (!step.ok) return err({ operationIndex, reason: step.error });
    patches = step.value.patches;
    inverses.unshift(step.value.inverse);
  }
  return ok({ layer: { patches }, inverse: { operations: inverses } });
}
