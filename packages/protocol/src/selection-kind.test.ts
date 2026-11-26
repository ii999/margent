import {
  createAnchor,
  createLayer,
  type PatchLayer,
  type SourceVersion,
} from "@interleaf/document";
import { describe, expect, it } from "vitest";
import { selectionKind } from "./selection-kind.js";

const source: SourceVersion = {
  id: "v",
  chapters: [
    {
      id: "c",
      title: "C",
      blocks: [
        {
          type: "paragraph",
          id: "p",
          content: [
            { type: "text", text: "Elizabeth Bennet called map() on the list where " },
            { type: "inlineCode", text: "xs.map(f)" },
            { type: "text", text: " and " },
            { type: "inlineFormula", tex: "e^{i\\pi}" },
            { type: "text", text: " appear. 经济学的基本问题。" },
          ],
        },
        { type: "codeListing", id: "code", code: "let x = 1;" },
        { type: "formula", id: "formula", tex: "a^2 + b^2" },
      ],
    },
  ],
};

const empty = createLayer([]);
if (!empty.ok) throw new Error("An empty layer is valid.");
const layer: PatchLayer = empty.value;

const kind = (blockId: string, quote: string, fiction = false) =>
  selectionKind(source, layer, { blockId, quote }, fiction);

/** The kind of the selection from `start` to `end` of a block's source text. */
const kindAt = (version: SourceVersion, blockId: string, start: number, end: number) => {
  const created = createAnchor(version, layer, { blockId, start, end });
  if (!created.ok) throw new Error(`No anchor for ${String(start)}–${String(end)}.`);
  return selectionKind(version, layer, created.value.anchor, false);
};

describe("selection kinds", () => {
  it("recognizes code and formulas by their block or inline node", () => {
    expect(kind("code", "let x")).toBe("code");
    expect(kind("p", "xs.map")).toBe("code");
    expect(kind("formula", "a^2")).toBe("formula");
    expect(kind("p", "e^{i\\pi}")).toBe("formula");
  });

  it("tells a word from prose, in Latin and in Chinese text", () => {
    expect(kind("p", "called")).toBe("word");
    expect(kind("p", "called map() on the list")).toBe("prose");
    expect(kind("p", "idempotency key")).toBe("word");
    expect(kind("p", "write-ahead log segment")).toBe("word");
    expect(kind("p", "the key of every request")).toBe("prose");
    expect(kind("p", "key, request")).toBe("prose");
    expect(kind("p", "经济学")).toBe("word");
    expect(kind("p", "经济学的基本问题")).toBe("prose");
  });

  it("offers a character's actions for a name only in fiction", () => {
    expect(kind("p", "Elizabeth Bennet", true)).toBe("character");
    expect(kind("p", "Elizabeth Bennet")).toBe("word");
    expect(kind("p", "the door", true)).toBe("word");
    expect(kind("p", "called map() on the list", true)).toBe("prose");
  });

  it("tells inline code from an inline formula with the same text by position", () => {
    const version: SourceVersion = {
      id: "v",
      chapters: [
        {
          id: "c",
          title: "C",
          blocks: [
            {
              type: "paragraph",
              id: "p",
              content: [
                { type: "text", text: "Let " },
                { type: "inlineCode", text: "n" },
                { type: "text", text: " count items, where " },
                { type: "inlineFormula", tex: "n" },
                { type: "text", text: " is large." },
              ],
            },
          ],
        },
      ],
    };
    // "Let n count items, where n is large."
    expect(kindAt(version, "p", 4, 5)).toBe("code");
    expect(kindAt(version, "p", 25, 26)).toBe("formula");
    expect(kindAt(version, "p", 6, 11)).toBe("word");
  });
});
