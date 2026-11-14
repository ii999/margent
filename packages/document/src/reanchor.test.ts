import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resolveAnchor } from "./anchor.js";
import { compose } from "./compose.js";
import { indexLeafBlocks } from "./model.js";
import { createLayer, type PatchLayer } from "./patch.js";
import { findOccurrences } from "./quote.js";
import { moveLayer, reanchorDependents } from "./reanchor.js";
import { nextVersionArb, sourceAndLayerArb, withBrokenPatches } from "./testing/arbitraries.js";
import { highlight, marginNote, rewrite, sourceOf } from "./testing/examples.js";
import { applyTransaction } from "./transaction.js";

function layerOf(...patches: Parameters<typeof createLayer>[0]): PatchLayer {
  const created = createLayer(patches);
  if (!created.ok) throw new Error("duplicate");
  return created.value;
}

describe("moveLayer", () => {
  const arb = sourceAndLayerArb.chain(({ source, layer }) =>
    nextVersionArb(source).map((target) => ({
      layer: withBrokenPatches(source, layer),
      target,
    })),
  );

  it("returns every patch, re-anchored or detached, in agreement with composition", () => {
    fc.assert(
      fc.property(arb, ({ layer, target }) => {
        const moved = moveLayer(layer, target);
        const ids = layer.patches.map((patch) => patch.id);
        expect(moved.layer.patches.map((patch) => patch.id)).toEqual(ids);
        expect([...moved.results.keys()]).toEqual(ids);
        const states = compose(target, moved.layer).patches;
        for (const patch of moved.layer.patches) {
          const result = moved.results.get(patch.id);
          const state = states.get(patch.id);
          expect(result?.outcome === "detached").toBe(state?.status === "detached");
          if (result?.outcome === "reanchored") {
            expect(result.anchor).toEqual(patch.anchor);
            const original = layer.patches.find((other) => other.id === patch.id);
            expect({ ...patch, anchor: original?.anchor }).toEqual(original);
          }
        }
      }),
    );
  });

  it("re-anchors a source quotation that occurs exactly once in the new version to it", () => {
    fc.assert(
      fc.property(arb, ({ layer, target }) => {
        const moved = moveLayer(layer, target);
        const blocks = [...indexLeafBlocks(target).values()];
        for (const patch of layer.patches) {
          if (patch.anchor.transformId !== undefined) continue;
          const places = blocks.flatMap((block) =>
            (findOccurrences(block.text, patch.anchor) ?? []).map(({ range }) => ({
              blockId: block.block.id,
              range,
            })),
          );
          const [only] = places;
          if (only === undefined || places.length !== 1) continue;
          const anchor = moved.layer.patches.find((other) => other.id === patch.id)?.anchor;
          expect(anchor?.blockId).toBe(only.blockId);
          if (anchor === undefined) continue;
          expect(resolveAnchor(target, { patches: [] }, anchor)).toEqual({
            ok: true,
            value: only.range,
          });
        }
      }),
    );
  });

  it("moves patches to new block IDs, detaching those whose quotation is gone or ambiguous", () => {
    const after = sourceOf(
      ["n1", "An inserted paragraph."],
      ["n2", "First  paragraph about\u00a0cats."],
      ["n3", "Second paragraph."],
      ["n4", "Second paragraph."],
    );
    const layer = layerOf(
      rewrite("t", { blockId: "a1", quote: "about cats" }, "on felines"),
      highlight("h", { blockId: "a1", transformId: "t", quote: "felines" }),
      highlight("gone", { blockId: "a1", quote: "dogs" }),
      highlight("twice", { blockId: "a2", quote: "Second" }),
    );
    const moved = moveLayer(layer, after);
    expect(moved.results.get("t")).toEqual({
      outcome: "reanchored",
      anchor: { blockId: "n2", quote: "about\u00a0cats", prefix: "First  paragraph ", suffix: "." },
    });
    expect(moved.results.get("h")).toMatchObject({
      outcome: "reanchored",
      anchor: { blockId: "n2", transformId: "t", quote: "felines" },
    });
    expect(moved.results.get("gone")).toEqual({
      outcome: "detached",
      reason: { kind: "unresolved", error: { kind: "notFound" } },
    });
    const twice = moved.results.get("twice");
    expect(twice?.outcome === "detached" && twice.reason).toEqual({
      kind: "unresolved",
      error: {
        kind: "ambiguous",
        candidates: [
          { blockId: "n3", start: 0, end: 6, prefix: "", suffix: " paragraph." },
          { blockId: "n4", start: 0, end: 6, prefix: "", suffix: " paragraph." },
        ],
      },
    });
    expect(moved.layer.patches.find((patch) => patch.id === "twice")?.anchor.blockId).toBe("a2");
    expect(compose(after, moved.layer).patches.get("h")?.status).toBe("attached");
  });
});

describe("reanchorDependents", () => {
  it("moves the dependents of a recomputed transform to its new text", () => {
    const source = sourceOf(["p", "The original sentence is long."]);
    const t1 = rewrite(
      "t1",
      { blockId: "p", quote: "original sentence is long" },
      "first version, short",
    );
    const layer = layerOf(
      t1,
      rewrite("t2", { blockId: "p", transformId: "t1", quote: "short" }, "brief"),
      highlight("h1", { blockId: "p", transformId: "t1", quote: "version" }),
      marginNote("n2", { blockId: "p", transformId: "t2", quote: "brief" }, "Note"),
      highlight("lost", { blockId: "p", transformId: "t1", quote: "first" }),
    );
    const recomputed = applyTransaction(layer, {
      operations: [
        {
          type: "replace",
          patch: { ...t1, replacement: [{ type: "text", text: "second version, still short" }] },
        },
      ],
    });
    if (!recomputed.ok) throw new Error("rejected");
    const { transaction, results } = reanchorDependents(source, recomputed.value.layer, "t1");
    expect(results.get("h1")).toMatchObject({ outcome: "reanchored" });
    expect(results.get("t2")).toMatchObject({ outcome: "reanchored" });
    expect(results.get("n2")).toMatchObject({ outcome: "reanchored" });
    expect(results.get("lost")).toEqual({
      outcome: "detached",
      reason: { kind: "unresolved", error: { kind: "notFound" } },
    });
    const applied = applyTransaction(recomputed.value.layer, transaction);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const states = compose(source, applied.value.layer).patches;
    expect(states.get("t2")?.status).toBe("active");
    expect(states.get("n2")?.status).toBe("attached");
    expect(states.get("lost")?.status).toBe("detached");
    const undone = applyTransaction(applied.value.layer, applied.value.inverse);
    expect(undone.ok && undone.value.layer).toEqual(recomputed.value.layer);
  });
});
