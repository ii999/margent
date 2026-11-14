import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compose, type ComposedDocument } from "./compose.js";
import { indexLeafBlocks } from "./model.js";
import { createLayer, type PatchLayer } from "./patch.js";
import {
  anchorPosition,
  resolvePosition,
  toDisplayPosition,
  toSourcePosition,
  type DisplayPosition,
  type SourcePosition,
} from "./position.js";
import { sourceAndLayerArb, sourceArb } from "./testing/arbitraries.js";
import { insertBlocks, marginNote, rewrite, sourceOf } from "./testing/examples.js";

function layerOf(...patches: Parameters<typeof createLayer>[0]): PatchLayer {
  const created = createLayer(patches);
  if (!created.ok) throw new Error("duplicate");
  return created.value;
}

/** Every position of a composed document: each offset of each block, and each patch's content. */
function displayPositions(composed: ComposedDocument): DisplayPosition[] {
  const positions: DisplayPosition[] = [];
  for (const [blockId, mapping] of composed.mappings) {
    for (let offset = 0; offset <= mapping.displayedLength; offset++) {
      positions.push({ kind: "text", blockId, offset });
    }
  }
  for (const [patchId, state] of composed.patches) {
    if (state.status === "attached") positions.push({ kind: "patchContent", patchId });
  }
  return positions;
}

function sourcePosition(composed: ComposedDocument, position: DisplayPosition): SourcePosition {
  const mapped = toSourcePosition(composed, position);
  if (!mapped.ok) throw new Error(`Unmapped position: ${mapped.error.kind}`);
  return mapped.value;
}

describe("position mapping", () => {
  it("resolves a position in a patched view to the same source location with all patches off", () => {
    fc.assert(
      fc.property(sourceAndLayerArb, ({ source, layer }) => {
        const view = compose(source, layer);
        const plain = compose(source, layer, {
          enabled: new Map(layer.patches.map((patch) => [patch.id, false])),
        });
        const lengths = new Map(
          [...indexLeafBlocks(source)].map(([id, block]) => [id, block.text.length]),
        );
        const hasTransforms = layer.patches.some((patch) => patch.kind === "transform");
        for (const position of displayPositions(view)) {
          const location = sourcePosition(view, position);
          expect(location.offset).toBeGreaterThanOrEqual(0);
          expect(location.offset).toBeLessThanOrEqual(lengths.get(location.blockId) ?? -1);
          if (position.kind === "text" && !hasTransforms) {
            expect(location).toEqual({ blockId: position.blockId, offset: position.offset });
          }
          const inPlain = toDisplayPosition(plain, location);
          expect(inPlain.ok && sourcePosition(plain, inPlain.value)).toEqual(location);
          // A source location maps to the view and back to itself.
          const inView = toDisplayPosition(view, location);
          expect(inView.ok && sourcePosition(view, inView.value)).toEqual(location);
        }
      }),
    );
  });

  it("maps through a later rewrite that overlaps an earlier one's text consistently", () => {
    // "gamma": t0 rewrites "a" to "alpha", and t1 rewrites "ga" of that text, which takes the "g"
    // from the source and the first letter of t0's replacement.
    const source = sourceOf(["b", "gamma"]);
    const view = compose(
      source,
      layerOf(
        rewrite("t0", { blockId: "b", quote: "a", prefix: "g", suffix: "mma" }, "alpha"),
        rewrite("t1", { blockId: "b", transformId: "t0", quote: "ga", suffix: "lphamma" }, "alpha"),
      ),
    );
    for (const position of displayPositions(view)) {
      const location = sourcePosition(view, position);
      const inView = toDisplayPosition(view, location);
      expect(inView.ok && sourcePosition(view, inView.value)).toEqual(location);
    }
  });

  it("maps blocks inserted after a block that a rewrite ends to where the block's end maps", () => {
    // The rewrite replaces the end of the block with no text, so the end of the source text has
    // no displayed position of its own; the inserted blocks map to the start of the passage.
    const source = sourceOf(["p", "One two three."]);
    const view = compose(
      source,
      layerOf(
        { ...rewrite("t", { blockId: "p", quote: "three." }, ""), replacement: [] },
        insertBlocks("i", { blockId: "p", quote: "One" }, "Inserted."),
      ),
    );
    const location = sourcePosition(view, { kind: "patchContent", patchId: "i" });
    expect(location).toEqual({ blockId: "p", offset: 8 });
    const inView = toDisplayPosition(view, location);
    expect(inView.ok && sourcePosition(view, inView.value)).toEqual(location);
  });

  it("skips inserted content and maps rewritten text to the start of the passage it replaced", () => {
    const source = sourceOf(["p1", "One two three four."], ["p2", "Next."]);
    const view = compose(
      source,
      layerOf(
        rewrite("t", { blockId: "p1", quote: "two three" }, "2 and 3 together"),
        insertBlocks("i", { blockId: "p1", quote: "four" }, "Inserted."),
        marginNote("n", { blockId: "p1", quote: "four" }, "Note."),
      ),
    );
    expect(toSourcePosition(view, { kind: "patchContent", patchId: "i" })).toEqual({
      ok: true,
      value: { blockId: "p1", offset: 19 },
    });
    expect(toSourcePosition(view, { kind: "patchContent", patchId: "n" })).toEqual({
      ok: true,
      value: { blockId: "p1", offset: 14 },
    });
    expect(toSourcePosition(view, { kind: "text", blockId: "p1", offset: 10 })).toEqual({
      ok: true,
      value: { blockId: "p1", offset: 4 },
    });
    expect(toSourcePosition(view, { kind: "text", blockId: "p1", offset: 21 })).toEqual({
      ok: true,
      value: { blockId: "p1", offset: 14 },
    });
    expect(toDisplayPosition(view, { blockId: "p1", offset: 14 })).toEqual({
      ok: true,
      value: { kind: "text", blockId: "p1", offset: 21 },
    });
    expect(toDisplayPosition(view, { blockId: "p1", offset: 99 })).toEqual({
      ok: false,
      error: { kind: "offsetOutOfRange" },
    });
  });
});

describe("position anchors", () => {
  it("store a source location as an anchor that resolves back to it", () => {
    fc.assert(
      fc.property(sourceArb, fc.nat(), fc.nat(), (source, pick, at) => {
        const blocks = [...indexLeafBlocks(source).values()];
        const block = blocks[pick % blocks.length];
        if (block === undefined) return;
        const offset = at % (block.text.length + 1);
        const anchored = anchorPosition(source, { blockId: block.block.id, offset });
        if (!anchored.ok) {
          expect(anchored.error.kind).toBe("noText");
          expect(block.text.trim()).toBe("");
          return;
        }
        const resolved = resolvePosition(source, anchored.value);
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;
        const between = block.text.slice(
          Math.min(offset, resolved.value.offset),
          Math.max(offset, resolved.value.offset),
        );
        // Only whitespace separates the location from the one the anchor resolves to.
        expect(between.trim()).toBe("");
        if (/\S/u.test(block.text.charAt(offset))) expect(resolved.value.offset).toBe(offset);
      }),
    );
  });
});
