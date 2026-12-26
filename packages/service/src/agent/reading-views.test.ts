import {
  blockText,
  chartFromTable,
  indexLeafBlocks,
  type Block,
  type Table,
} from "@margent/document";
import { BlockSchema } from "@margent/protocol";
import { Compile } from "typebox/compile";
import { expect, it } from "vitest";
import { answerEvidence } from "./evidence.js";
import { answerBlocks } from "./output.js";
import { createViewPreview } from "./reading-views.js";

const table: Table = {
  type: "table",
  id: "results",
  headerRows: 1,
  rows: [
    ["Sample", "Profit", "Rate"],
    ["First", "−1,203.25", "22%"],
    ["Second", "—", "0%"],
    ["Third", "500", "22%"],
  ].map((row) => row.map((text) => ({ content: [{ type: "text", text }] }))),
};
const blocks: Block[] = [
  table,
  { ...table, id: "hidden" },
  {
    type: "paragraph",
    id: "p",
    content: [{ type: "text", text: "Only the first phase was complete." }],
  },
  { type: "codeListing", id: "before", code: "let n = 1;" },
  { type: "codeListing", id: "after", code: "let n = 2;" },
];
const readable = (id: string) => id !== "hidden";
function evidence() {
  return answerEvidence(
    indexLeafBlocks({ id: "source", chapters: [{ id: "c", title: "", blocks }] }),
    readable,
    "en",
    false,
  );
}
function fence(spec: unknown) {
  return "\n\n```margent\n" + JSON.stringify(spec) + "\n```\n\n";
}
const answer = (text: string) => answerBlocks(text, "reply", readable, evidence());
const schema = Compile(BlockSchema);
const chart = { type: "chart", title: "Change in profit", blockId: "results", valueColumns: [1] };

it("binds a completed view while text streams and saves the same identity and source values", () => {
  const text = "Results" + fence(chart);
  const preview = createViewPreview("reply", evidence())(text, "\n\n");
  const body = answer(text + "More detail.");
  expect(body.map((block) => block.type)).toEqual(["paragraph", "readingView", "paragraph"]);
  expect(preview).toEqual([{ offset: 9, block: body[1] }]);
  const view = preview?.[0]?.block.view;
  if (view?.type !== "chart") throw new Error("Missing chart");
  expect(view.columns).toEqual([{ name: "Profit", unit: "" }]);
  expect(view.rows.map((row) => row.cells[0]?.value)).toEqual([-1203.25, null, 500]);
  for (const row of view.rows) {
    const cell = row.cells[0];
    if (!cell) throw new Error("No cell");
    expect(blockText(table).slice(cell.offset, cell.offset + cell.text.length)).toBe(cell.text);
  }
  expect(schema.Check(body[1])).toBe(true);
});

it.each([
  { ...chart, blockId: "hidden" },
  { ...chart, values: [5000] },
  { ...chart, valueColumns: [77] },
  { ...chart, valueColumns: [0] },
])("does not trust invented values, inaccessible tables or invalid columns", (spec) => {
  const body = answer("A." + fence(spec) + "B.");
  expect(body.map((block) => block.type)).toEqual(["paragraph", "paragraph", "paragraph"]);
  expect(JSON.stringify(body)).not.toContain("−1,203");
  expect(JSON.stringify(body)).not.toContain('"valueColumns"');
});

it("leaves example code inert and never treats an unfinished fence as an interactive result", () => {
  const text = fence(chart);
  expect(answerBlocks(text, "example")[0]?.type).toBe("codeListing");
  expect(answer(text.trim().slice(0, -3))[0]?.type).toBe("paragraph");
  expect(answer("````markdown" + text + "````")[0]?.type).toBe("codeListing");
});

it("matches comparison quotes against readable passages and derives both listings of a diff", () => {
  const compare = {
    type: "compare",
    title: "Conditions",
    passages: [
      { blockId: "p", label: "A", quote: "first phase" },
      { blockId: "before", label: "B" },
    ],
  };
  const diff = { type: "diff", title: "Changes", blockId: "before", otherBlockId: "after" };
  const result = answer(fence(compare) + fence(diff));
  expect(result).toMatchObject([
    {
      type: "readingView",
      view: { passages: [{ text: "first phase", offset: 9 }, { text: "let n = 1;" }] },
    },
    { type: "readingView", view: { original: "let n = 1;", revised: "let n = 2;" } },
  ]);
  expect(result.every((block) => schema.Check(block))).toBe(true);
  expect(answer(fence(compare).replace("first phase", "second phase"))[0]?.type).toBe("paragraph");
  expect(answer(fence({ ...diff, revised: "invented" }))[0]?.type).toBe("paragraph");
});

it("resolves nested panels without permitting invalid child references or unreachable quiz answers", () => {
  const group = {
    type: "steps",
    title: "Learn",
    panels: [
      { label: "Explore", view: chart },
      {
        label: "Check",
        view: {
          type: "quiz",
          title: "What changed?",
          choices: ["Rate", "Profit"],
          answer: 1,
          explanation: "Check the second column.",
        },
      },
    ],
  };
  const result = answer(fence(group));
  expect(result[0]).toMatchObject({
    type: "readingView",
    view: { panels: [{ view: { columns: [{ name: "Profit" }] } }, { view: { answer: 1 } }] },
  });
  expect(schema.Check(result[0])).toBe(true);
  expect(answer(fence(group).replace("results", "hidden"))[0]?.type).toBe("paragraph");
  expect(answer(fence(group).replace('"answer":1', '"answer":2'))[0]?.type).toBe("paragraph");
});

it("rejects JavaScript and invalid parameter ranges in a function plot", () => {
  const plot = {
    type: "plot",
    title: "Curve",
    expression: "a*sin(x)",
    min: -10,
    max: 10,
    parameters: [{ name: "a", min: 0, max: 1, value: 0.5 }],
  };
  expect(answer(fence(plot))[0]?.type).toBe("readingView");
  const focused = {
    ...plot,
    initialX: 1.25,
    parameters: [{ ...plot.parameters[0], label: "Amplitude" }],
  };
  const result = answer(fence(focused));
  expect(result[0]).toMatchObject({ type: "readingView", view: focused });
  expect(schema.Check(result[0])).toBe(true);
  expect(answer(fence({ ...focused, initialX: 11 }))[0]?.type).toBe("paragraph");
  for (const expression of ["x.constructor", "alert(x)", "x + missing", "2 *", "x=1", "a(x)"]) {
    expect(answer(fence({ ...plot, expression }))[0]?.type).toBe("paragraph");
  }
  expect(answer(fence({ ...plot, min: 11 }))[0]?.type).toBe("paragraph");
});

it("keeps the position of a valid chart after an empty fence", () => {
  const result = answer("```margent\n```" + fence(chart));
  expect(result).toMatchObject([
    { type: "paragraph" },
    { type: "readingView", id: "reply.view-1", view: { type: "chart" } },
  ]);
});

it("binds runnable source examples to a readable JavaScript listing and accepts only numeric controls", () => {
  const example = {
    type: "javascript",
    title: "Try a counter",
    blockId: "before",
    parameters: [{ name: "start", min: 1, max: 10, value: 3 }],
  };
  const result = answer(fence(example));
  expect(result[0]).toMatchObject({
    type: "readingView",
    view: { code: "let n = 1;", blockId: "before" },
  });
  expect(schema.Check(result[0])).toBe(true);
  for (const spec of [
    { ...example, code: "n++" },
    { ...example, blockId: "p" },
    { ...example, parameters: [{ name: "start", min: 5, max: 3, value: 4 }] },
    { ...example, parameters: [{ name: "name", min: 0, max: 1, value: "input" }] },
  ])
    expect(answer(fence(spec))[0]?.type).toBe("paragraph");
});

it("streams only newly closed views across split delimiters, blank lines and ordinary code", () => {
  const preview = createViewPreview("reply", evidence());
  let text = "";
  const push = (chunk: string) => {
    text += chunk;
    return preview(text, chunk);
  };
  const first = "📊\n\n~~~margent\n" + JSON.stringify(chart) + "\n~~~" + " ".repeat(23);
  expect(push(first)).toBeUndefined();
  expect(push("\r")).toBeUndefined();
  expect(push("\n")).toMatchObject([{ offset: 4, block: { id: "reply.view-0" } }]);
  expect(push("\n\n")).toBeUndefined();
  expect(push("\n```text\nexample\n```\n")).toBeUndefined();
  const second = push(fence({ type: "checklist", title: "Review", items: ["Check the data"] }));
  expect(second).toMatchObject([{ block: { id: "reply.view-1" } }]);
  expect(second?.[0]?.block).toEqual(answer(text).at(-1));
});

it("keeps later views usable when a short request would expand into an oversized comparison", () => {
  const paragraph = "文".repeat(150_000);
  const passages = Array.from({ length: 20 }, () => ({ label: "Original", blockId: "p" }));
  const input = fence({ type: "compare", title: "Too long", passages }) + fence(chart);
  const source = { ...evidence(), sourceText: () => paragraph, language: "zh-Hans" };
  const streamed = createViewPreview("reply", source)(input, input);
  const saved = answerBlocks(input, "reply", readable, source);
  expect(saved[0]?.type).toBe("paragraph");
  if (saved[0]?.type === "paragraph") expect(blockText(saved[0])).toContain("内容过大");
  expect(saved[1]).toMatchObject({ type: "readingView", id: "reply.view-1" });
  expect(streamed?.map(({ block }) => block)).toEqual(saved.slice(1));
});

it("keeps the previewed exercise inside its outside-context callout on save", () => {
  const quiz = { type: "quiz", title: "Test", choices: ["A", "B"], answer: 1, explanation: "B" };
  const text = ":::outside-context" + fence(quiz) + ":::";
  const preview = createViewPreview("reply", evidence())(text, text);
  const saved = answer(text);
  expect(preview?.[0]?.block.view).toEqual(quiz);
  expect(saved[0]).toMatchObject({ type: "callout" });
  if (saved[0]?.type !== "callout") throw new Error("Missing outside context");
  expect(saved[0].blocks.at(-1)).toEqual(preview?.[0]?.block);
  expect(schema.Check(saved[0])).toBe(true);
});

it("checks the source of quotations and navigation links in study text and quiz answers", () => {
  const linked = "[first phase](#quote:p)";
  const lesson = (text: string, explanation: string) =>
    fence({
      type: "steps",
      title: "Learn",
      panels: [
        {
          label: "Phase",
          text,
          view: { type: "quiz", title: "Test", choices: ["A", "B"], answer: 1, explanation },
        },
      ],
    });
  const valid = lesson("See " + linked + " or [context](#p).", "[first phase][q]\n\n[q]: #quote:p");
  const result = answerBlocks(valid, "reply", readable, { ...evidence(), requireQuote: true });
  const quotation = { blockId: "p", quote: { offset: 9, text: "first phase" } };
  expect(result).toMatchObject([
    {
      type: "readingView",
      view: {
        panels: [
          {
            references: [{ ...quotation, at: 4 }, { blockId: "p" }],
            view: { references: [{ ...quotation, at: 0 }] },
          },
        ],
      },
    },
  ]);
  expect(schema.Check(result[0])).toBe(true);
  for (const invalid of [
    "[second phase](#quote:p)",
    "[invented](#quote:hidden)",
    "[text](#hidden)",
  ]) {
    for (const input of [lesson(invalid, linked), lesson(linked, invalid)]) {
      expect(answer(input)[0]?.type).toBe("paragraph");
      expect(createViewPreview("reply", evidence())(input, input)).toBeUndefined();
    }
  }
});

it("shows a message in place of the JSON of a fence nested in a list or a quotation", () => {
  const spec = JSON.stringify(chart);
  const body = answer(
    `1. Look here\n\n   \`\`\`margent\n   ${spec}\n   \`\`\`\n\n> \`\`\`margent\n> ${spec}\n> \`\`\`\n${fence(chart)}`,
  );
  expect(JSON.stringify(body)).not.toContain("valueColumns");
  expect(JSON.stringify(body).match(/missing data or contains unsupported fields/gu)).toHaveLength(
    2,
  );
  expect(body.at(-1)).toMatchObject({ type: "readingView", id: "reply.view-0" });
});

it("charts negative amounts whether the sign precedes or follows the currency symbol", () => {
  const amounts = ["-$5", "$−6", "−$1,200", "$7"];
  const rows = [["Month", "Balance"], ...amounts.map((amount) => ["May", amount])];
  const balance: Table = {
    ...table,
    rows: rows.map((row) => row.map((text) => ({ content: [{ type: "text", text }] }))),
  };
  const result = chartFromTable(balance, { title: "Balance" });
  if (!result.ok) throw new Error(result.error);
  expect(result.value.columns).toEqual([{ name: "Balance", unit: "$" }]);
  expect(result.value.rows.map((row) => row.cells[0]?.value)).toEqual([-5, -6, -1200, 7]);
});
it("grounds a branching diagram and a return edge without accepting missing nodes or invented evidence", () => {
  const spec = {
    type: "diagram",
    title: "Review process",
    nodes: [
      { id: "phase", label: "Phase 1", blockId: "p", quote: "first phase" },
      { id: "review", label: "Review" },
      { id: "edit", label: "Edit" },
    ],
    edges: [
      { from: "phase", to: "review" },
      { from: "phase", to: "edit", label: "revise" },
      { from: "review", to: "phase", label: "return" },
    ],
  };
  const diagram = answer(fence(spec))[0];
  expect(diagram).toMatchObject({
    type: "readingView",
    view: {
      type: "diagram",
      edges: spec.edges,
      nodes: [
        { source: { blockId: "p", text: "first phase", offset: 9 } },
        spec.nodes[1],
        spec.nodes[2],
      ],
    },
  });
  expect(schema.Check(diagram)).toBe(true);
  for (const invalid of [
    { ...spec, edges: [{ from: "phase", to: "missing" }] },
    { ...spec, nodes: [...spec.nodes, spec.nodes[0]] },
    { ...spec, nodes: [{ ...spec.nodes[0], quote: "second phase" }, ...spec.nodes.slice(1)] },
    {
      ...spec,
      nodes: [{ ...spec.nodes[0], blockId: "hidden", quote: "First" }, ...spec.nodes.slice(1)],
    },
  ])
    expect(answer(fence(invalid))[0]?.type).toBe("paragraph");
});
