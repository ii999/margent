import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createAnchor, resolveAnchor } from "./anchor.js";
import { analyzeLayer, versionText } from "./chain.js";
import { indexLeafBlocks } from "./model.js";
import { createLayer, emptyLayer } from "./patch.js";
import { trimRange } from "./quote.js";
import { sourceAndLayerArb } from "./testing/arbitraries.js";
import { rewrite, sourceOf } from "./testing/examples.js";

describe("resolveAnchor", () => {
  const source = sourceOf(
    ["p1", "The cat sat on the mat. The cat slept."],
    ["p2", "He said “it’s 3–4 o’clock” — then left\nquickly."],
  );

  it("reports a quotation that occurs nowhere as not found", () => {
    expect(resolveAnchor(source, emptyLayer, { blockId: "p1", quote: "dog" })).toEqual({
      ok: false,
      error: { kind: "notFound" },
    });
  });

  it("reports a quotation that occurs several times as ambiguous, with each candidate", () => {
    const result = resolveAnchor(source, emptyLayer, { blockId: "p1", quote: "The cat" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("ambiguous");
    if (result.error.kind !== "ambiguous") return;
    expect(result.error.candidates.map(({ start, end }) => [start, end])).toEqual([
      [0, 7],
      [24, 31],
    ]);
    expect(result.error.candidates[1]).toMatchObject({
      blockId: "p1",
      prefix: "The cat sat on the mat. ",
    });
  });

  it("uses the prefix and suffix to choose among occurrences", () => {
    expect(
      resolveAnchor(source, emptyLayer, { blockId: "p1", quote: "The cat", suffix: "slept" }),
    ).toEqual({ ok: true, value: { start: 24, end: 31 } });
    expect(
      resolveAnchor(source, emptyLayer, { blockId: "p1", quote: "the", prefix: "on" }),
    ).toEqual({ ok: true, value: { start: 15, end: 18 } });
  });

  it("keeps a quotation ambiguous when its context agrees with no occurrence", () => {
    const result = resolveAnchor(source, emptyLayer, {
      blockId: "p1",
      quote: "The cat",
      prefix: "zebra",
    });
    expect(result.ok || result.error.kind).toBe("ambiguous");
  });

  it("tolerates differences in whitespace, quotation marks, and dashes", () => {
    const text = indexLeafBlocks(source).get("p2")?.text ?? "";
    const quote = "said \"it's 3-4 o'clock\" - then left quickly";
    const result = resolveAnchor(source, emptyLayer, { blockId: "p2", quote: `  ${quote}\n` });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(text.slice(result.value.start, result.value.end)).toBe(
      "said “it’s 3–4 o’clock” — then left\nquickly",
    );
    const minus = resolveAnchor(sourceOf(["m", "x − 1"]), emptyLayer, {
      blockId: "m",
      quote: "x - 1",
    });
    expect(minus).toEqual({ ok: true, value: { start: 0, end: 5 } });
  });

  it("distinguishes an empty quotation, a missing block, and a missing transform", () => {
    expect(resolveAnchor(source, emptyLayer, { blockId: "p1", quote: " \n" })).toEqual({
      ok: false,
      error: { kind: "emptyQuote" },
    });
    expect(resolveAnchor(source, emptyLayer, { blockId: "nope", quote: "cat" })).toEqual({
      ok: false,
      error: { kind: "blockNotFound", blockId: "nope" },
    });
    expect(
      resolveAnchor(source, emptyLayer, { blockId: "p1", transformId: "t9", quote: "cat" }),
    ).toEqual({ ok: false, error: { kind: "transformNotFound", transformId: "t9" } });
  });

  it("resolves a quotation in the text a transform produces", () => {
    const created = createLayer([rewrite("t1", { blockId: "p1", quote: "sat on" }, "lay upon")]);
    if (!created.ok) throw new Error("layer");
    const layer = created.value;
    expect(
      resolveAnchor(source, layer, { blockId: "p1", transformId: "t1", quote: "lay upon the" }),
    ).toEqual({ ok: true, value: { start: 8, end: 20 } });
    expect(resolveAnchor(source, layer, { blockId: "p1", quote: "lay upon" })).toEqual({
      ok: false,
      error: { kind: "notFound" },
    });
  });
});

describe("createAnchor", () => {
  it("creates an anchor that resolves to the selection without its outer whitespace", () => {
    fc.assert(
      fc.property(
        sourceAndLayerArb,
        fc.nat(),
        fc.nat(),
        fc.nat(),
        ({ source, layer }, pick, a, b) => {
          const structure = analyzeLayer(source, layer);
          const targets = [...structure.blocks.keys()].flatMap((blockId) => [
            { version: 0, target: { blockId } },
            ...(structure.chain(blockId)?.links ?? []).map((link, index) => ({
              version: index + 1,
              target: { blockId, transformId: link.patch.id },
            })),
          ]);
          const picked = targets[pick % targets.length];
          if (picked === undefined) return;
          const { version, target } = picked;
          const text = versionText(structure, target.blockId, version);
          const start = a % (text.length + 1);
          const end = Math.min(text.length, start + (b % 60));
          const created = createAnchor(source, layer, { ...target, start, end });
          const trimmed = trimRange(text, { start, end });
          if (trimmed.start === trimmed.end) {
            expect(created).toEqual({ ok: false, error: { kind: "emptySelection" } });
            return;
          }
          expect(created.ok && created.value.range).toEqual(trimmed);
          if (!created.ok) return;
          expect(created.value.anchor.quote).toBe(text.slice(trimmed.start, trimmed.end));
          expect(resolveAnchor(source, layer, created.value.anchor)).toEqual({
            ok: true,
            value: trimmed,
          });
        },
      ),
    );
  });

  it("adds context until a repeated quotation is unique", () => {
    const text = "one two one two one two one two one two one two one two one two one two END";
    const source = sourceOf(["p", text]);
    const start = text.lastIndexOf("one");
    const created = createAnchor(source, emptyLayer, { blockId: "p", start, end: start + 3 });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.anchor.quote).toBe("one");
    expect(created.value.range).toEqual(trimRange(text, { start, end: start + 3 }));
    expect(resolveAnchor(source, emptyLayer, created.value.anchor)).toEqual({
      ok: true,
      value: { start, end: start + 3 },
    });
  });

  it("rejects a selection of whitespace and a selection outside the text", () => {
    const source = sourceOf(["p", "a  b"]);
    expect(createAnchor(source, emptyLayer, { blockId: "p", start: 1, end: 3 })).toEqual({
      ok: false,
      error: { kind: "emptySelection" },
    });
    expect(createAnchor(source, emptyLayer, { blockId: "p", start: 2, end: 9 })).toEqual({
      ok: false,
      error: { kind: "rangeOutOfBounds" },
    });
  });
});
