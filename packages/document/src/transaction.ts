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
  /**
   * The anchor names a patch that the layer has but that is not a transform patch on the same
   * block. A transform the layer does not have is accepted: the patch is detached until it exists.
   */
  | { readonly kind: "dependencyNotFound"; readonly patchId: string; readonly transformId: string }
  /** Following the transforms the anchor depends on leads back to the patch. */
  | { readonly kind: "dependencyCycle"; readonly patchId: string }
  /** Another transform already rewrites the same text of the same block. */
  | { readonly kind: "chainConflict"; readonly patchId: string; readonly existingId: string }
  /** The service could not restore an outside image in a patch being added or replaced. */
  | { readonly kind: "fetchedImageUnavailable"; readonly asset: string }
  /** A client transaction tried to create, remove, or edit a conversation patch. */
  | { readonly kind: "conversationPatch"; readonly patchId: string };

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

/**
 * Checks the structure that a patch forms with the rest of a layer: what its anchor depends on, and
 * whether another transform already occupies its place in a chain.
 */
function checkStructure(byId: ReadonlyMap<string, Patch>, patch: Patch): RejectReason | undefined {
  const { transformId, blockId } = patch.anchor;
  if (transformId !== undefined) {
    const dependency = byId.get(transformId);
    if (
      dependency !== undefined &&
      (dependency.id === patch.id ||
        dependency.kind !== "transform" ||
        dependency.anchor.blockId !== blockId)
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
    for (const other of byId.values()) {
      if (
        other.id !== patch.id &&
        other.kind === "transform" &&
        other.anchor.blockId === blockId &&
        other.anchor.transformId === transformId
      ) {
        return { kind: "chainConflict", patchId: patch.id, existingId: other.id };
      }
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

function missingQuote(patch: Patch): boolean {
  if (
    (patch.operation === "layout" ||
      (patch.operation === "reorder" && patch.scope === "chapter")) &&
    patch.anchor.figureAsset &&
    patch.anchor.quote === ""
  )
    return false;
  return normalizedQuoteIsEmpty(patch.anchor.quote);
}

type Step = Result<{ patches: Patch[]; inverse: PatchOperation }, RejectReason>;

function applyOperation(
  patches: Patch[],
  operation: PatchOperation,
  clientSubmission: boolean,
): Step {
  const patchId =
    operation.type === "add" || operation.type === "replace"
      ? operation.patch.id
      : operation.patchId;
  const current = patches.find((patch) => patch.id === patchId);
  if (clientSubmission && operation.type !== "setEnabled") {
    const proposed =
      operation.type === "add" || operation.type === "replace" ? operation.patch : undefined;
    if (
      (current?.operation === "conversation" || proposed?.operation === "conversation") &&
      (operation.type !== "replace" ||
        current?.operation !== "conversation" ||
        !deepEqual(
          { ...current, anchor: operation.patch.anchor, enabled: operation.patch.enabled },
          operation.patch,
        ))
    ) {
      return err({ kind: "conversationPatch", patchId });
    }
  }
  if (operation.type === "add") {
    if (current !== undefined) return err({ kind: "duplicatePatch", patchId });
    if (missingQuote(operation.patch)) {
      return err({ kind: "emptyQuote", patchId });
    }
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
      if (missingQuote(operation.patch)) {
        return err({ kind: "emptyQuote", patchId });
      }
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
 * Applies a transaction to a layer. The operations apply in order, and the structure of the
 * patches that the transaction adds or replaces is checked once, on the layer that results, so a
 * transaction is judged as a whole and the inverse of an accepted transaction is always accepted.
 * The patches anchored to a patch the transaction replaces are checked as well, so a replacement
 * cannot turn their dependency into something other than a transform on their block.
 *
 * The checks need only the layer, so a client that holds part of a source applies the transactions
 * the service broadcasts with the same function. Whether anchors resolve against the source is not
 * checked here: `resolveAnchor` checks one anchor, and composition reports a patch whose anchor
 * does not resolve, or whose transform the layer does not have, as detached.
 */
export function applyTransaction(
  layer: PatchLayer,
  transaction: Transaction,
): Result<AppliedTransaction, TransactionError> {
  return applyLayerTransaction(layer, transaction, false);
}

/** Applies a client submission. The service owns conversation patches and their records. */
export function applyClientTransaction(
  layer: PatchLayer,
  transaction: Transaction,
): Result<AppliedTransaction, TransactionError> {
  return applyLayerTransaction(layer, transaction, true);
}

function applyLayerTransaction(
  layer: PatchLayer,
  transaction: Transaction,
  clientSubmission: boolean,
): Result<AppliedTransaction, TransactionError> {
  let patches = [...layer.patches];
  const inverses: PatchOperation[] = [];
  const touched = new Map<string, number>();
  for (const [operationIndex, operation] of transaction.operations.entries()) {
    const step = applyOperation(patches, operation, clientSubmission);
    if (!step.ok) return err({ operationIndex, reason: step.error });
    patches = step.value.patches;
    inverses.unshift(step.value.inverse);
    if (operation.type === "add" || operation.type === "replace") {
      touched.set(operation.patch.id, operationIndex);
    }
  }
  const byId = new Map(patches.map((patch) => [patch.id, patch]));
  for (const patch of patches) {
    const operationIndex =
      touched.get(patch.id) ??
      (patch.anchor.transformId === undefined ? undefined : touched.get(patch.anchor.transformId));
    if (operationIndex === undefined) continue;
    const reason = checkStructure(byId, patch);
    if (reason !== undefined) return err({ operationIndex, reason });
  }
  return ok({ layer: { patches }, inverse: { operations: inverses } });
}
