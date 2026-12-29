import type { Patch } from "@margent/document";
import fc from "fast-check";
import { Compile } from "typebox/compile";
import { describe, expect, it } from "vitest";
import { sourceAndLayerArb, sourceArb } from "../../document/src/testing/arbitraries.js";
import { BLOCK_MODEL, BlockSchema, PatchSchema, SubmitTransactionRequest } from "./layer.js";

const block = Compile(BLOCK_MODEL, BlockSchema);
const patch = Compile(BLOCK_MODEL, PatchSchema);
const submission = Compile(BLOCK_MODEL, SubmitTransactionRequest);

const highlight: Patch = {
  id: "p1",
  kind: "annotation",
  operation: "highlight",
  anchor: { blockId: "b1", quote: "alpha" },
  author: "reader",
  trigger: { kind: "readerAction" },
  pinned: false,
  enabled: true,
  createdAt: 1,
};

describe("layer schemas", () => {
  it("accept every block of the model", () => {
    fc.assert(
      fc.property(sourceArb, (source) =>
        source.chapters.every((chapter) => chapter.blocks.every((value) => block.Check(value))),
      ),
    );
  });

  it("accept every patch of a layer", () => {
    fc.assert(
      fc.property(sourceAndLayerArb, ({ layer }) =>
        layer.patches.every((value) => patch.Check(value)),
      ),
    );
  });

  it("refuse a patch with a field the model does not have", () => {
    expect(patch.Check(highlight)).toBe(true);
    expect(patch.Check({ ...highlight, note: [] })).toBe(false);
    expect(patch.Check({ ...highlight, author: "source" })).toBe(false);
    expect(patch.Check({ ...highlight, anchor: { blockId: "b1", quote: "" } })).toBe(false);
  });

  it("accepts an image as a chapter move target only", () => {
    const image = { blockId: "image", quote: "", figureAsset: "a".repeat(32) + ".png" };
    const move = {
      ...highlight,
      kind: "arrangement",
      operation: "reorder",
      scope: "chapter",
      anchor: image,
      following: [highlight.anchor],
    };
    expect(patch.Check(move)).toBe(true);
    expect(patch.Check({ ...move, scope: "section" })).toBe(false);
    expect(patch.Check({ ...move, anchor: { ...image, figureAsset: "../cover.jpg" } })).toBe(false);
    expect(patch.Check({ ...highlight, anchor: image })).toBe(false);
  });

  it("refuse an empty transaction", () => {
    const request = { versionId: "abcdefghij", transactionId: "t1" };
    expect(
      submission.Check({
        ...request,
        transaction: { operations: [{ type: "add", patch: highlight }] },
      }),
    ).toBe(true);
    expect(submission.Check({ ...request, transaction: { operations: [] } })).toBe(false);
  });
});
