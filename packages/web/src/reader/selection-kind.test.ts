import type { SourceVersion } from "@interleaf/document";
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

const kind = (blockId: string, quote: string, fiction = false) =>
  selectionKind(source, { blockId, quote }, fiction);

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
    expect(kind("p", "经济学")).toBe("word");
    expect(kind("p", "经济学的基本问题")).toBe("prose");
  });

  it("offers a character's actions for a name only in fiction", () => {
    expect(kind("p", "Elizabeth Bennet", true)).toBe("character");
    expect(kind("p", "Elizabeth Bennet")).toBe("prose");
    expect(kind("p", "called map() on the list", true)).toBe("prose");
  });
});
