import { Compile } from "typebox/compile";
import { describe, expect, it } from "vitest";
import {
  BLOCK_MODEL,
  ErrorResponse,
  HistoryRecord,
  PauseRequest,
  ProfileEntryRequest,
  ProfileRecord,
  ServerMessage,
  pathOf,
  routes,
  termKey,
  termOccurrences,
  termText,
} from "./index.js";

const entryId = "0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b";
const sourceId = "abcdefghij";
const versionId = "jihgfedcba";
const conversationId = "89f3fb49-365e-4c2d-8309-93b1cefe4b63";

function occurrences(text: string, term: string): string[] {
  return termOccurrences(text, term).map(({ start, end }) => text.slice(start, end));
}

describe("reader memory protocol", () => {
  it("validates profile records and refuses entries outside the limits", () => {
    const schema = Compile(ProfileRecord);
    const entry = {
      id: entryId,
      category: "environment",
      text: "Package manager: pnpm",
      origin: "inferred",
      from: { sourceId, conversationId },
      createdAt: 1,
      updatedAt: 1,
    };
    expect(schema.Check({ kind: "entry", entry })).toBe(true);
    expect(schema.Check({ kind: "entryRemoved", id: entryId })).toBe(true);
    expect(schema.Check({ kind: "entry", entry: { ...entry, category: "mood" } })).toBe(false);
    expect(schema.Check({ kind: "entry", entry: { ...entry, id: entryId.toUpperCase() } })).toBe(
      false,
    );
    expect(schema.Check({ kind: "entryRemoved", id: entryId, text: "pnpm" })).toBe(false);
    const request = Compile(ProfileEntryRequest);
    expect(request.Check({ category: "style", text: "x".repeat(500) })).toBe(true);
    expect(request.Check({ category: "style", text: "x".repeat(501) })).toBe(false);
    expect(request.Check({ category: "style", text: "" })).toBe(false);
  });

  it("validates history records", () => {
    const schema = Compile(HistoryRecord);
    const passage = { id: entryId, sourceId, versionId, blockId: "c1.p3" };
    expect(
      schema.Check({
        kind: "explained",
        ...passage,
        term: "monad",
        action: "meaning",
        text: "A monad is …",
        body: [{ type: "paragraph", id: "a1", content: [{ type: "text", text: "A monad is …" }] }],
      }),
    ).toBe(true);
    expect(schema.Check({ kind: "asked", ...passage, via: "conversation" })).toBe(true);
    expect(schema.Check({ kind: "asked", ...passage, via: "paraphrase" })).toBe(true);
    expect(schema.Check({ kind: "paused", ...passage })).toBe(true);
    expect(schema.Check({ kind: "removed", id: entryId })).toBe(true);
    expect(schema.Check({ kind: "cleared" })).toBe(true);
    expect(Compile(PauseRequest).Check({ id: entryId, versionId, blockId: "c1.p3" })).toBe(true);
    expect(Compile(PauseRequest).Check({ versionId, blockId: "c1.p3" })).toBe(false);
    expect(
      schema.Check({
        kind: "explained",
        ...passage,
        term: "x".repeat(101),
        action: "meaning",
        text: "",
        body: [],
      }),
    ).toBe(false);
  });

  it("carries the memory event and rejections", () => {
    expect(
      Compile(BLOCK_MODEL, ServerMessage).Check({ type: "readerMemoryChanged", part: "history" }),
    ).toBe(true);
    expect(Compile(ErrorResponse).Check({ error: "profileFull" })).toBe(true);
    expect(Compile(ErrorResponse).Check({ error: "blockNotFound" })).toBe(true);
    expect(pathOf(routes.deleteProfileEntry.path, { entryId })).toBe(
      `/api/reader/profile/${entryId}`,
    );
    expect(pathOf(routes.explainedTerms.path, { sourceId, versionId })).toBe(
      `/api/sources/${sourceId}/versions/${versionId}/explained`,
    );
  });
});

describe("term matching", () => {
  it("matches many terms against one prepared text", () => {
    const prepared = termText("Monads and the borrow checker, café and ABC.");
    expect(termOccurrences(prepared, "monad")).toEqual([]);
    expect(termOccurrences(prepared, "monads")).toEqual([{ start: 0, end: 6 }]);
    expect(termOccurrences(prepared, "borrow checker")).toEqual([{ start: 15, end: 29 }]);
    expect(termOccurrences(prepared, "abc")).toEqual([{ start: 40, end: 43 }]);
  });

  it("compares terms by their key", () => {
    expect(termKey("  Borrow  Checker ")).toBe("borrow checker");
    expect(termKey("ＡＰＩ")).toBe("api");
  });

  it("finds whole words without regard to case", () => {
    expect(occurrences("A Monad, monads, and the monad.", "monad")).toEqual(["Monad", "monad"]);
    expect(occurrences("The borrow\nchecker rejects it.", "borrow checker")).toEqual([
      "borrow\nchecker",
    ]);
    expect(occurrences("café and cafés", "café")).toEqual(["café"]);
    expect(occurrences("C++ and C", "C++")).toEqual(["C++"]);
    expect(occurrences("anything", "   ")).toEqual([]);
  });

  it("matches precomposed and decomposed letters and full-width forms as the same term", () => {
    const decomposed = "cafe\u0301";
    expect(occurrences(`A ${decomposed} opens.`, "caf\u00e9")).toEqual([decomposed]);
    expect(occurrences("A caf\u00e9 opens.", decomposed)).toEqual(["caf\u00e9"]);
    expect(occurrences("The \uff21\uff22\uff23 key", "ABC")).toEqual(["\uff21\uff22\uff23"]);
    expect(occurrences("ABC", "\uff21\uff22\uff23")).toEqual(["ABC"]);
    expect(occurrences(`${decomposed}s`, "caf\u00e9")).toEqual([]);
    expect(occurrences("\u3131\u314f", "\uac00")).toEqual(["\u3131\u314f"]);
    expect(occurrences("\uac00", "\u3131\u314f")).toEqual(["\uac00"]);
    expect(occurrences("An i\u0307 here", "\u0130")).toEqual(["i\u0307"]);
    expect(termKey("\u3131\u314f")).toBe(termKey("\uac00"));
  });

  it("matches a word ending in capital sigma, in any case, as the same term", () => {
    expect(occurrences("\u039f\u03a3", "\u039f\u03a3")).toEqual(["\u039f\u03a3"]);
    expect(
      occurrences(
        "\u0397 \u039f\u0394\u039f\u03a3 \u03b5\u03af\u03bd\u03b1\u03b9",
        "\u03bf\u03b4\u03bf\u03c2",
      ),
    ).toEqual(["\u039f\u0394\u039f\u03a3"]);
    expect(occurrences("\u03bf\u03b4\u03bf\u03c2", "\u039f\u0394\u039f\u03a3")).toEqual([
      "\u03bf\u03b4\u03bf\u03c2",
    ]);
    expect(termKey("\u039f\u03a3")).toBe(termKey("\u03bf\u03c3"));
  });

  it("chooses segment matching from the term's compatibility form", () => {
    const text = "\u65c5\u682a\u5f0f\u4f1a\u793e\u5916";
    expect(termOccurrences(text, "\u682a\u5f0f\u4f1a\u793e")).toEqual([{ start: 1, end: 5 }]);
    expect(termOccurrences(text, "\u337f")).toEqual([{ start: 1, end: 5 }]);
    expect(occurrences("\u65c5\u337f\u5916", "\u682a\u5f0f\u4f1a\u793e")).toEqual(["\u337f"]);
  });

  it("finds terms of scripts without spaces at word segment boundaries", () => {
    const text = "函数式编程里，单子是一种结构。单子律有三条。";
    const found = termOccurrences(text, "单子");
    expect(found.length).toBeGreaterThanOrEqual(1);
    for (const { start, end } of found) expect(text.slice(start, end)).toBe("单子");
    expect(occurrences("編程", "编")).toEqual([]);
  });
});
