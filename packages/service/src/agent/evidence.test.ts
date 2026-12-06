import { describe, expect, it } from "vitest";
import { answerEvidence } from "./evidence.js";
import { answerBlocks } from "./output.js";
import { blockText, isLeafBlock, type Block } from "@margent/document";

const text = new Map([
  ["early", "Trade became possible only when prices fell. It didn’t guarantee gains."],
  ["other", "Trade became possible for an entirely different reason."],
  ["later", "A later chapter reveals the outcome."],
]);
const visible = (id: string) => id !== "later" && text.has(id);
const parse = (answer: string): Block[] =>
  answerBlocks(
    answer,
    "a",
    visible,
    answerEvidence(
      new Map([...text].map(([id, source]) => [id, { text: source }])),
      visible,
      "zh-Hans",
      true,
    ),
  );

describe("source evidence in finished reading answers", () => {
  it("retains the original characters, with a local link beside the answer", () => {
    const answer = parse(
      "这里有两个条件。[only when prices fell](#quote:early) [It didn't guarantee gains](#quote:early)",
    );
    expect(answer).toHaveLength(1);
    expect(answer[0]).toMatchObject({
      type: "paragraph",
      content: [
        { type: "text" },
        {
          type: "link",
          target: { kind: "location", blockId: "early" },
          children: [{ type: "text", text: "“only when prices fell”" }],
        },
        { type: "text" },
        {
          type: "link",
          target: { kind: "location", blockId: "early" },
          children: [{ type: "text", text: "“It didn’t guarantee gains”" }],
        },
      ],
    });
  });

  it("recovers only unique verbatim source quotations in prose, without promoting code or matching later chapters", () => {
    const result = parse(
      'A condition is “only when prices fell”. “Trade became possible” is shared. “A later chapter reveals the outcome.” is beyond the cutoff. `"only when prices fell"` is code.',
    );
    expect(JSON.stringify(result).match(/"kind":"location"/gu)).toHaveLength(1);
    expect(result[0]).toMatchObject({ type: "paragraph" });
    expect(result[0] && isLeafBlock(result[0]) && blockText(result[0])).toContain(
      "“Trade became possible” is shared",
    );
  });

  it("recognizes exact labelled navigation links while preserving ordinary labels", () => {
    const result = parse("[only when prices fell](#early) · [overview](#other) · [early](#early)");
    expect(result).toHaveLength(1);
    expect(result[0] && isLeafBlock(result[0]) && blockText(result[0])).toBe(
      "“only when prices fell” · overview · 原文段落",
    );
  });

  it("shows a quotation once when a neighboring citation to the same block repeats its words", () => {
    const result = parse(
      "The condition is “only when prices fell” [prices fell](#quote:early). [only when](#quote:early) [only when prices fell](#quote:early).",
    );
    expect(JSON.stringify(result).match(/"kind":"location"/gu)).toHaveLength(2);
    expect(result[0] && isLeafBlock(result[0]) && blockText(result[0])).toBe(
      "The condition is “only when prices fell”. “only when prices fell”.",
    );
  });

  it.each(["other", "missing", "later"])(
    "reports a mismatched or unreadable citation to %s without displaying its purported quote",
    (id) => {
      const quote =
        id === "later" ? "A later chapter reveals the outcome." : "only when prices fell";
      const result = parse(`[${quote}](#quote:${id})`);
      expect(JSON.stringify(result)).not.toContain(quote);
      expect(JSON.stringify(result)).not.toContain('"type":"link"');
      expect(result[0] && isLeafBlock(result[0]) && blockText(result[0])).toContain(
        "引文未能与原文匹配",
      );
    },
  );

  it("distinguishes an ordinary navigation link from checked evidence and labels outside context", () => {
    const blocks = parse(
      "See [the discussion](#early).\n\n:::outside-context\nA modern economist might ask about subsidies.\n:::",
    );
    expect(blocks[0]).toMatchObject({ type: "paragraph" });
    expect(blocks[1]).toMatchObject({
      type: "callout",
      blocks: [
        {
          type: "paragraph",
          content: [{ type: "strong", children: [{ type: "text", text: "补充背景" }] }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "A modern economist might ask about subsidies." }],
        },
      ],
    });
    expect(blocks.at(-1)).toMatchObject({
      type: "paragraph",
      content: [{ type: "emphasis", children: [{ text: "此回答未提供可核对的原文引句。" }] }],
    });
  });
});
