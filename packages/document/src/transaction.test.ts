import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { emptyLayer, type ConversationPatch, type Patch, type PatchLayer } from "./patch.js";
import { sourceAndLayerArb } from "./testing/arbitraries.js";
import { highlight, rewrite } from "./testing/examples.js";
import {
  applyClientTransaction,
  applyTransaction,
  type PatchOperation,
  type Transaction,
} from "./transaction.js";

describe("client transactions", () => {
  it("allows switching conversation patches on or off and reserves other edits for the service", () => {
    const anchor = { blockId: "b0", quote: "alpha" };
    const patch: ConversationPatch = {
      ...highlight("thread", anchor),
      operation: "conversation",
      author: "reader",
      trigger: { kind: "conversation" },
      conversationId: "chat",
    };
    const add: PatchOperation = { type: "add", patch };
    const remove: PatchOperation = { type: "remove", patchId: patch.id };
    const rejected = {
      ok: false,
      error: { operationIndex: 0, reason: { kind: "conversationPatch", patchId: patch.id } },
    };
    expect(applyClientTransaction(emptyLayer, { operations: [add] })).toEqual(rejected);
    const layer = apply(emptyLayer, add);
    const edits: PatchOperation[] = [
      remove,
      { type: "setPinned", patchId: patch.id, pinned: true },
      { type: "replace", patch: { ...patch, conversationId: "other" } },
      { type: "replace", patch: highlight(patch.id, anchor) },
    ];
    for (const operation of edits) {
      expect(applyClientTransaction(layer, { operations: [operation] })).toEqual(rejected);
    }
    const highlightLayer = apply(emptyLayer, { type: "add", patch: highlight(patch.id, anchor) });
    expect(
      applyClientTransaction(highlightLayer, { operations: [{ type: "replace", patch }] }),
    ).toEqual(rejected);
    const off = { ...patch, enabled: false };
    const toggles: PatchOperation[] = [
      { type: "setEnabled", patchId: patch.id, enabled: false },
      { type: "replace", patch: off },
    ];
    for (const operation of toggles) {
      const result = applyClientTransaction(layer, { operations: [operation] });
      expect(result).toMatchObject({ ok: true, value: { layer: { patches: [off] } } });
    }
    const reanchored: ConversationPatch = { ...patch, anchor: { blockId: "b1", quote: "beta" } };
    const moved = applyClientTransaction(layer, {
      operations: [{ type: "replace", expected: patch, patch: reanchored }],
    });
    expect(moved).toMatchObject({ ok: true, value: { layer: { patches: [reanchored] } } });
    if (moved.ok) {
      expect(applyClientTransaction(moved.value.layer, moved.value.inverse)).toMatchObject({
        ok: true,
        value: { layer },
      });
    }
    expect(apply(layer, remove)).toEqual(emptyLayer);
  });
});

function apply(layer: PatchLayer, ...operations: PatchOperation[]): PatchLayer {
  const applied = applyTransaction(layer, { operations });
  if (!applied.ok) throw new Error(`Rejected: ${applied.error.reason.kind}`);
  return applied.value.layer;
}

/** Operations over the patches of a layer and a pool of new patches, valid or not. */
function operationArb(layer: PatchLayer): fc.Arbitrary<PatchOperation> {
  const ids = [...layer.patches.map((patch) => patch.id), "unknown"];
  const fresh: Patch[] = [
    highlight("new-h", { blockId: "b0", quote: "alpha" }),
    rewrite("new-t", { blockId: "b0", quote: "alpha" }, "ALPHA"),
    highlight("new-dangling", { blockId: "b0", transformId: "unknown", quote: "x" }),
  ];
  const existing = layer.patches;
  return fc.oneof(
    fc.constantFrom(...fresh, ...existing).map((patch): PatchOperation => ({ type: "add", patch })),
    fc.constantFrom(...ids).map((patchId): PatchOperation => ({ type: "remove", patchId })),
    fc
      .tuple(fc.constantFrom(...ids), fc.boolean())
      .map(([patchId, enabled]): PatchOperation => ({ type: "setEnabled", patchId, enabled })),
    fc
      .tuple(fc.constantFrom(...ids), fc.boolean())
      .map(([patchId, pinned]): PatchOperation => ({ type: "setPinned", patchId, pinned })),
    ...(existing.length === 0
      ? []
      : [
          fc
            .tuple(
              fc.constantFrom(...existing),
              fc.integer({ min: -2000, max: 2000 }),
              fc.constantFrom(...existing),
            )
            .map(([patch, shift, other]): PatchOperation => ({
              type: "replace",
              patch: {
                ...patch,
                createdAt: patch.createdAt + shift,
                anchor: other.anchor,
              },
            })),
        ]),
  );
}

describe("applyTransaction", () => {
  it("restores the previous layer exactly when the inverse is applied", () => {
    const arb = sourceAndLayerArb.chain(({ layer }) =>
      fc.tuple(fc.constant(layer), fc.array(operationArb(layer), { maxLength: 6 })),
    );
    let accepted = 0;
    fc.assert(
      fc.property(arb, ([layer, operations]) => {
        const applied = applyTransaction(layer, { operations });
        if (!applied.ok) return;
        accepted++;
        const undone = applyTransaction(applied.value.layer, applied.value.inverse);
        expect(undone.ok && undone.value.layer).toEqual(layer);
        if (!undone.ok) return;
        const redone = applyTransaction(layer, undone.value.inverse);
        expect(redone.ok && redone.value.layer).toEqual(applied.value.layer);
      }),
      { numRuns: 300 },
    );
    expect(accepted).toBeGreaterThan(50);
  });

  it("keeps the layer ordered by creation time and ID whatever the order of additions", () => {
    const a = highlight("a", { blockId: "b", quote: "x" });
    const b = { ...highlight("b", { blockId: "b", quote: "y" }), createdAt: a.createdAt };
    const forward = apply(emptyLayer, { type: "add", patch: a }, { type: "add", patch: b });
    const backward = apply(emptyLayer, { type: "add", patch: b }, { type: "add", patch: a });
    expect(backward).toEqual(forward);
    expect(forward.patches.map((patch) => patch.id)).toEqual(["a", "b"]);
  });

  it("rejects the whole transaction and names the operation at fault", () => {
    const h = highlight("h", { blockId: "b", quote: "x" });
    const result = applyTransaction(emptyLayer, {
      operations: [
        { type: "add", patch: h },
        { type: "add", patch: h },
      ],
    });
    expect(result).toEqual({
      ok: false,
      error: { operationIndex: 1, reason: { kind: "duplicatePatch", patchId: "h" } },
    });
  });

  it("rejects operations that would break the structure of the layer", () => {
    const t1 = rewrite("t1", { blockId: "b", quote: "x" }, "y");
    const t2 = rewrite("t2", { blockId: "b", transformId: "t1", quote: "y" }, "z");
    const layer = apply(emptyLayer, { type: "add", patch: t1 }, { type: "add", patch: t2 });
    const reason = (transaction: Transaction): unknown => {
      const result = applyTransaction(layer, transaction);
      return result.ok ? "accepted" : result.error.reason;
    };
    expect(reason({ operations: [{ type: "remove", patchId: "nope" }] })).toEqual({
      kind: "patchNotFound",
      patchId: "nope",
    });
    expect(reason({ operations: [{ type: "setEnabled", patchId: "t1", enabled: true }] })).toEqual({
      kind: "unchanged",
      patchId: "t1",
    });
    expect(
      reason({
        operations: [{ type: "add", patch: rewrite("t3", { blockId: "b", quote: "x" }, "w") }],
      }),
    ).toEqual({ kind: "chainConflict", patchId: "t3", existingId: "t1" });
    expect(
      reason({
        operations: [
          {
            type: "add",
            patch: highlight("h", { blockId: "other", transformId: "t1", quote: "y" }),
          },
        ],
      }),
    ).toEqual({ kind: "dependencyNotFound", patchId: "h", transformId: "t1" });
    expect(
      reason({
        operations: [
          {
            type: "replace",
            patch: { ...t1, anchor: { blockId: "b", transformId: "t2", quote: "z" } },
          },
        ],
      }),
    ).toEqual({ kind: "dependencyCycle", patchId: "t1" });
    expect(
      reason({
        operations: [{ type: "add", patch: highlight("e", { blockId: "b", quote: "  " }) }],
      }),
    ).toEqual({ kind: "emptyQuote", patchId: "e" });
  });

  it("rejects an inverse whose patch was changed by another transaction since", () => {
    const h = highlight("h", { blockId: "b", quote: "x" });
    const added = applyTransaction(emptyLayer, { operations: [{ type: "add", patch: h }] });
    if (!added.ok) throw new Error("rejected");
    const changedElsewhere = apply(added.value.layer, {
      type: "setPinned",
      patchId: "h",
      pinned: true,
    });
    expect(applyTransaction(changedElsewhere, added.value.inverse)).toEqual({
      ok: false,
      error: { operationIndex: 0, reason: { kind: "conflict", patchId: "h" } },
    });
  });

  it("leaves the dependents of a removed transform in the layer", () => {
    const t1 = rewrite("t1", { blockId: "b", quote: "x" }, "y");
    const h = highlight("h", { blockId: "b", transformId: "t1", quote: "y" });
    const layer = apply(emptyLayer, { type: "add", patch: t1 }, { type: "add", patch: h });
    expect(apply(layer, { type: "remove", patchId: "t1" }).patches).toEqual([h]);
  });

  it("judges a transaction by the layer it produces, so its inverse is accepted", () => {
    const t1 = rewrite("t1", { blockId: "b", quote: "x" }, "y");
    const note = highlight("h", { blockId: "b", transformId: "t1", quote: "y" });
    const layer = apply(emptyLayer, { type: "add", patch: t1 }, { type: "add", patch: note });
    const applied = applyTransaction(layer, {
      operations: [
        { type: "remove", patchId: "t1" },
        { type: "replace", patch: highlight("h", { blockId: "b", quote: "x" }) },
      ],
    });
    if (!applied.ok) throw new Error(`Rejected: ${applied.error.reason.kind}`);
    const restored = applyTransaction(applied.value.layer, applied.value.inverse);
    expect(restored.ok && restored.value.layer).toEqual(layer);

    const dangling = highlight("d", { blockId: "b", transformId: "missing", quote: "y" });
    expect(applyTransaction(layer, { operations: [{ type: "add", patch: dangling }] }).ok).toBe(
      true,
    );
  });
});
