import {
  applyTransaction,
  compose,
  emptyLayer,
  indexLeafBlocks,
  resolveAnchor,
  toggleReadingPatch,
  type Block,
  type SourceVersion,
} from "@margent/document";
import { expect, it } from "vitest";
import { readStructure } from "./reading-guide.js";
import { planChange, readingScope } from "./reading-plan.js";

const paragraph = (id: string, text: string): Block => ({
  type: "paragraph",
  id,
  content: [{ type: "text", text }],
});
const heading = (id: string, title: string, level: 1 | 2): Block => ({
  type: "heading",
  id,
  level,
  content: [{ type: "text", text: title }],
});
const source: SourceVersion = {
  id: "enquiry",
  chapters: [
    {
      id: "preface",
      title: "Preface",
      blocks: [paragraph("preface-text", "An introduction to the enquiry.")],
    },
    {
      id: "book",
      title: "Enquiry",
      blocks: [
        heading("title", "Enquiry", 1),
        heading("terms", "Terms", 2),
        paragraph("terminology", "A definition. ".repeat(190)),
        heading("problem", "Doubts", 2),
        paragraph(
          "sun",
          "The contrary is possible. This is not a contradiction. The sun may not rise tomorrow.",
        ),
        paragraph("corollary", "Either event is intelligible."),
        paragraph("context", "An illustration. ".repeat(190)),
        heading("answer", "Solution", 2),
        paragraph("habit", "Experience guides us. This is custom. Experience guides us."),
      ],
    },
    { id: "appendix", title: "Appendix", blocks: [paragraph("index", "A list of topics.")] },
  ],
};
const intent = {
  kind: "guide",
  scope: "document",
  chapterId: "preface",
  goal: "Begin with custom and then explain the doubt.",
} as const;
function scopeOf() {
  const scope = readingScope(source, intent, new Set(indexLeafBlocks(source).keys()), new Set());
  if (!scope) throw new Error("Expected a readable book.");
  return scope;
}
it("brings cited chapters and sibling sections forward across batches, with precise ranges and reversible folds", async () => {
  const scope = scopeOf();
  const scans: string[] = [];
  const number = (sentence: string, last = false) => {
    const lines = scans
      .join("\n")
      .split("\n")
      .filter((line) => line.endsWith(" " + JSON.stringify(sentence)));
    const hit = last ? lines.at(-1) : lines[0];
    if (!hit) throw new Error("Evidence missing from the source.");
    return Number(hit.split(" ")[0]);
  };
  const unit = (title: string) => {
    const line = scans
      .join("\n")
      .split("\n")
      .find((line) => /^[CS]\d+ /u.test(line) && line.endsWith(JSON.stringify(title)));
    if (!line) throw new Error("Expected a complete structural label for " + title);
    return line.slice(0, line.indexOf(" "));
  };
  const draft = await readStructure({
    source,
    intent,
    scope,
    layer: emptyLayer,
    budget: 2440,
    language: "en",
    memory: "",
    progress: () => undefined,
    complete: (prompt) => {
      if (!prompt.includes("Selected paragraphs.")) {
        scans.push(prompt);
        const passages: number[] = [];
        if (prompt.includes("The contrary is possible."))
          passages.push(
            number("The contrary is possible."),
            number("The sun may not rise tomorrow."),
          );
        if (prompt.includes("Either event is intelligible."))
          passages.push(number("Either event is intelligible."));
        if (prompt.includes("Experience guides us."))
          passages.push(number("Experience guides us.", true));
        const fold =
          prompt.includes("A definition.") && prompt.includes('"Terms"')
            ? [{ unit: unit("Terms"), summary: "Definitions." }]
            : [];
        return Promise.resolve(JSON.stringify({ passages, fold }));
      }
      expect(prompt).not.toContain("A definition.");
      expect(prompt).toContain("The sun may not rise tomorrow.");
      expect(prompt).toContain("This is not a contradiction.");
      return Promise.resolve(
        JSON.stringify({
          points: [
            {
              source: number("Experience guides us.", true),
              text: "Custom guides our expectations.",
            },
            {
              source:
                String(number("The contrary is possible.")) +
                " through " +
                String(number("Either event is intelligible.")),
              text: "A contrary event can be imagined.",
            },
          ],
          first: [unit("Enquiry") + " Enquiry", unit("Solution"), unit("Doubts")],
        }),
      );
    },
  });
  expect(scans.length).toBeGreaterThan(1);
  if ("kind" in draft) throw new Error(draft.reason);
  const change = planChange(source, emptyLayer, intent, scope, draft, 7);
  if (change?.patch.operation !== "guide") throw new Error("Expected an applicable guide.");
  const committed = applyTransaction(emptyLayer, change.transaction);
  if (!committed.ok) throw new Error("The reading plan failed.");
  const { layer } = committed.value;
  const view = compose(source, layer);
  expect(view.chapterOrder).toEqual(["book", "preface", "appendix"]);
  expect(view.headingOrder.get("book")).toEqual(["title", "answer", "problem", "terms"]);
  expect([...view.hiddenBy.keys()]).toEqual(["terminology"]);
  const [habit, doubt] = change.patch.points;
  if (!habit || !doubt) throw new Error("Missing guide points.");
  expect(resolveAnchor(source, layer, habit.reference)).toEqual({
    ok: true,
    value: {
      start: "Experience guides us. This is custom. ".length,
      end: "Experience guides us. This is custom. Experience guides us.".length,
    },
  });
  expect(doubt.reference.quote).toBe(
    "The contrary is possible. This is not a contradiction. The sun may not rise tomorrow.",
  );
  expect(doubt.continuation).toEqual([
    { blockId: "corollary", quote: "Either event is intelligible." },
  ]);
  expect(
    layer.patches
      .filter((p) => p.operation === "highlight")
      .map((p) => p.anchor.blockId)
      .sort(),
  ).toEqual(["corollary", "habit", "sun"]);
  const closed = applyTransaction(layer, toggleReadingPatch(layer, change.patch));
  expect(closed.ok && compose(source, closed.value.layer).chapters).toEqual(
    compose(source, emptyLayer).chapters,
  );
});

it("rejects a cross-chapter quotation, a conflicting range, an unrelated move and an invented sentence number", async () => {
  const scope = scopeOf();
  for (const answer of [
    { points: [{ source: 1, through: 2, text: "An unrelated title." }] },
    { points: [{ source: "1 through 3", through: 1, text: "Contradictory evidence range." }] },
    { points: [{ source: 1, text: "An introduction." }], first: ["C2"] },
    { points: [{ source: 9999, text: "Invented." }] },
  ]) {
    const result = await readStructure({
      source,
      intent,
      scope,
      layer: emptyLayer,
      budget: 120_000,
      language: "en",
      memory: "",
      complete: () => Promise.resolve(JSON.stringify(answer)),
      progress: () => undefined,
    });
    expect(result).toEqual({ kind: "failed", reason: "invalidAnswer" });
  }
});

const soldiers =
  "In an army of twenty thousand soldiers, there were not to be found two thousand foot soldiers.";
const prince: SourceVersion = {
  id: "the-prince",
  chapters: [
    { id: "preface", title: "Preface", blocks: [paragraph("intro", "The dedication.")] },
    { id: "xii", title: "XII", blocks: [paragraph("army", soldiers)] },
  ],
};
const numbersGoal = {
  ...intent,
  goal: "How many soldiers were there and how many served on foot?",
};
function readNumbers(complete: (prompt: string) => Promise<string>) {
  const scope = readingScope(prince, numbersGoal, new Set(["intro", "army"]), new Set());
  if (!scope) throw new Error("Expected both chapters.");
  return {
    scope,
    result: readStructure({
      source: prince,
      layer: emptyLayer,
      intent: numbersGoal,
      scope,
      budget: 12000,
      language: "zh-Hans",
      memory: "",
      progress: () => undefined,
      complete,
    }),
  };
}

it("retains distinct claims that share a sentence, with a single source highlight", async () => {
  const count = { source: 2, text: "这支军队共有两万人。" };
  const foot = { source: 2, text: "步兵不足两千人。" };
  const { scope, result } = readNumbers(() =>
    Promise.resolve(
      JSON.stringify({
        points: [count, foot, count],
        first: ["C2"],
      }),
    ),
  );
  const draft = await result;
  if ("kind" in draft) throw new Error(draft.reason);
  expect(draft.points.map((point) => point.text)).toEqual([count.text, foot.text]);
  const change = planChange(prince, emptyLayer, numbersGoal, scope, draft, 1);
  if (!change) throw new Error("Expected an applicable change.");
  const applied = applyTransaction(emptyLayer, change.transaction);
  if (!applied.ok) throw new Error("Expected an applied guide.");
  expect(
    applied.value.layer.patches.filter((patch) => patch.operation === "highlight"),
  ).toHaveLength(1);
  expect(compose(prince, applied.value.layer).chapterOrder).toEqual(["xii", "preface"]);
});

it("repairs a tenfold count error once without giving the correction control of the book", async () => {
  const original = { source: 1, text: "开头是献词。" };
  const corrected = "20000名士兵中，步兵不足2000人。";
  const prompts: string[] = [];
  const { result } = readNumbers((prompt) => {
    prompts.push(prompt);
    return Promise.resolve(
      JSON.stringify(
        prompts.length === 1
          ? {
              points: [{ source: 2, text: "二十万大军中步兵不足两千人。" }, original],
              first: ["C2"],
            }
          : { texts: [corrected], first: ["C1"] },
      ),
    );
  });
  const draft = await result;
  if ("kind" in draft) throw new Error(draft.reason);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain(soldiers);
  expect(prompts[1]).not.toContain("The dedication.");
  expect(draft.points).toMatchObject([
    { text: corrected, reference: { blockId: "army", quote: soldiers } },
    { text: original.text, reference: { blockId: "intro", quote: "The dedication." } },
  ]);
  expect(draft.chapterOrder).toEqual(["army", "intro"]);
});

it("withholds the guide if the corrected sentence still changes the count or drops it", async () => {
  for (const text of ["有200,000名士兵。", "有21000名士兵。", "这是一支大军。"]) {
    let calls = 0;
    const { result } = readNumbers(() =>
      Promise.resolve(
        JSON.stringify(
          ++calls === 1 ? { points: [{ source: 2, text: "全军有20万人。" }] } : { texts: [text] },
        ),
      ),
    );
    expect(await result).toEqual({ kind: "failed", reason: "invalidAnswer" });
    expect(calls).toBe(2);
  }
});

it("follows the first citation in each chapter unless the goal keeps the existing order", async () => {
  const claims = [
    { source: 2, text: "这支军队有两万名士兵。" },
    { source: 1, text: "书的开头是献词。" },
    { source: 2, text: "军队里不到两千人是步兵。" },
  ];
  for (const preserve of [true, false]) {
    const { result } = readNumbers(() =>
      Promise.resolve(
        JSON.stringify({
          points: claims,
          ...(preserve && { first: [] }),
        }),
      ),
    );
    const draft = await result;
    if ("kind" in draft) throw new Error(draft.reason);
    expect(draft.chapterOrder).toEqual(preserve ? undefined : ["army", "intro"]);
  }
});
