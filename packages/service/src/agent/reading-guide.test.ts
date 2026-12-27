import {
  applyTransaction,
  compose,
  emptyLayer,
  indexLeafBlocks,
  resolveAnchor,
  toggleReadingPatch,
  toSourcePosition,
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

it("budgets the original excerpts around each claim without crossing another heading", async () => {
  const filler = "Evidence ".repeat(68);
  const section: SourceVersion = {
    id: "route",
    chapters: [
      {
        id: "preface",
        title: "Custom",
        blocks: [
          heading("intro", "A digression", 1),
          paragraph("first", "Excluded introduction."),
          heading("solution", "The solution", 1),
          paragraph("before", filler + "once."),
          paragraph("key", "Custom explains the expectation."),
          paragraph("after", filler + "twice."),
          paragraph("later", filler + "thrice."),
          heading("question", "The question", 1),
          paragraph("sun", "Tomorrow the sun may not rise."),
        ],
      },
    ],
  };
  const read = async (minutes: number) => {
    const goal = { ...intent, minutes };
    const scope = readingScope(section, goal, new Set(indexLeafBlocks(section).keys()), new Set());
    if (!scope) throw new Error("Expected a readable route.");
    const draft = await readStructure({
      source: section,
      intent: goal,
      scope,
      layer: emptyLayer,
      budget: 18000,
      language: "en",
      memory: "",
      progress: () => undefined,
      complete: () =>
        Promise.resolve(
          JSON.stringify({
            points: [
              {
                source: 5,
                text: "Expectations come from custom.",
                why: "Start with the answer.",
                prerequisite: "Recall what custom means.",
              },
              {
                source: 9,
                text: "The contrary is possible.",
                why: "Return to the original puzzle.",
              },
            ],
          }),
        ),
    });
    if ("kind" in draft || !draft.path) throw new Error("Expected a plan with source excerpts.");
    return draft.path;
  };
  const short = await read(1);
  expect(short.steps).toHaveLength(2);
  expect(short.steps.reduce((sum, item) => sum + item.seconds, 0)).toBeLessThanOrEqual(60);
  expect(short.steps[0]).toMatchObject({
    point: 0,
    from: { blockId: "before" },
    to: { blockId: "after" },
    prerequisite: "Recall what custom means.",
  });
  const full = await read(10);
  expect(full.steps[0]).toMatchObject({ from: { blockId: "before" }, to: { blockId: "later" } });
  expect(full.steps[1]).toMatchObject({ from: { blockId: "sun" }, to: { blockId: "sun" } });
});

it("anchors the concept in a later occurrence, orders checked passages by source and never folds another chapter", async () => {
  const early =
    "Such is the influence of custom, that, where it is strongest, it not only covers our natural ignorance, but even conceals itself.";
  const definition = "This principle is Custom or Habit.";
  const selected = "Custom, then, is the great guide of human life.";
  const book: SourceVersion = {
    id: "enquiry",
    chapters: [
      { id: "iv", title: "Doubts", blocks: [paragraph("early", early)] },
      {
        id: "v",
        title: "Solution",
        blocks: [paragraph("definition", definition), paragraph("use", selected)],
      },
      { id: "vi", title: "Later", blocks: [paragraph("spoiler", "Unreached passage.")] },
    ],
  };
  const intent = {
    kind: "trace",
    selection: { blockId: "use", quote: "Custom", suffix: ", then" },
  } as const;
  const scope = readingScope(book, intent, new Set(["early", "definition", "use"]), new Set());
  if (!scope) throw new Error("Missing source.");
  const draft = await readStructure({
    source: book,
    layer: emptyLayer,
    intent,
    scope,
    language: "en",
    budget: 6000,
    memory: "",
    progress: () => undefined,
    complete: (prompt) => {
      expect(prompt).not.toContain("Unreached passage.");
      if (prompt.includes("Review each numbered point"))
        return Promise.resolve(
          JSON.stringify({
            texts: [
              { number: 3, text: "Custom guides human life." },
              { number: 1, text: "The influence is strongest when unseen." },
              { number: 2, text: "Hume names the principle custom or habit." },
            ],
            first: ["C2"],
          }),
        );
      return Promise.resolve(
        JSON.stringify({
          points: [
            { source: 3, text: "Custom guides humans and animals.", role: "use" },
            { source: 1, text: "Custom can conceal itself.", role: "introduction" },
            { source: 2, text: "Custom or habit.", role: "definition" },
          ],
        }),
      );
    },
  });
  if ("kind" in draft) throw new Error(draft.reason);
  const change = planChange(book, emptyLayer, intent, scope, draft, 10);
  if (change?.patch.operation !== "trace") throw new Error("Missing trace.");
  expect(change.patch.anchor).toEqual(intent.selection);
  expect(change.patch.points.map((p) => [p.role, p.reference.quote, p.text])).toEqual([
    ["introduction", early, "The influence is strongest when unseen."],
    ["definition", definition, "Hume names the principle custom or habit."],
    ["use", selected, "Custom guides human life."],
  ]);
  const committed = applyTransaction(emptyLayer, change.transaction);
  if (!committed.ok) throw new Error("Missing annotation.");
  const { layer } = committed.value;
  const view = compose(book, layer);
  expect(view.chapterOrder).toEqual(["iv", "v", "vi"]);
  expect(toSourcePosition(view, { kind: "patchContent", patchId: change.patch.id })).toEqual({
    ok: true,
    value: { blockId: "use", offset: 0 },
  });
  expect(view.hiddenBy.size).toBe(0);
  const window = { ...book, chapters: book.chapters.slice(1) };
  const state = compose(window, layer, {
    outline: book.chapters.map((c) => ({ id: c.id, blockIds: c.blocks.map((b) => b.id) })),
  });
  expect(state.patches.get(change.patch.id)?.status).toBe("attached");
  expect(compose(window, layer).patches.get(change.patch.id)?.status).toBe("detached");
});

it("keeps grain quarters distinct from liquid quarts and rejects a failed unit correction", async () => {
  const book: SourceVersion = {
    id: "corn",
    chapters: [
      {
        id: "c",
        title: "Rent",
        blocks: [paragraph("grain", "The same million quarters of corn as before.")],
      },
    ],
  };
  const goal = { ...intent, chapterId: "c" };
  const scope = readingScope(book, goal, new Set(["grain"]), new Set());
  if (!scope) throw new Error("Missing grain example.");
  for (const text of ["仍是 1000000 quarters 谷物。", "仍是100万夸脱谷物。"]) {
    const result = await readStructure({
      source: book,
      layer: emptyLayer,
      intent: goal,
      scope,
      language: "zh-Hans",
      budget: 6000,
      memory: "",
      progress: () => undefined,
      complete: (prompt) =>
        Promise.resolve(
          JSON.stringify(
            prompt.includes("The following explanations")
              ? { texts: [text] }
              : { points: [{ source: 1, text: "谷物仍为一百万夸脱。" }] },
          ),
        ),
    });
    if (text.includes("quarters"))
      expect(result).toMatchObject({ points: [{ text, reference: { blockId: "grain" } }] });
    else expect(result).toEqual({ kind: "failed", reason: "invalidAnswer" });
  }
});

it("links a counterexample to the claim, replaces the analysis in one undo step and rejects circular links", async () => {
  const blue: SourceVersion = {
    id: "blue",
    chapters: [
      {
        id: "c",
        title: "Of the origin of ideas",
        blocks: [
          paragraph("premise", "All our ideas are copies of our impressions."),
          paragraph("exception", "There is, however, one contradictory phenomenon."),
          paragraph(
            "limit",
            "The instance is so singular that it need not alter the general maxim.",
          ),
        ],
      },
    ],
  };
  const chapter = { kind: "argument", scope: "chapter", blockId: "premise" } as const;
  const scope = readingScope(blue, chapter, new Set(indexLeafBlocks(blue).keys()), new Set());
  if (!scope) throw new Error("Missing analysis target.");
  const texts = [
    "Ideas copy impressions.",
    "There appears to be an exception.",
    "The exception leaves the maxim in place.",
  ];
  const draft = await readStructure({
    source: blue,
    scope,
    intent: chapter,
    layer: emptyLayer,
    budget: 7200,
    language: "en",
    memory: "",
    progress: () => undefined,
    complete: (prompt) =>
      Promise.resolve(
        JSON.stringify(
          prompt.includes("Review each numbered point")
            ? { texts: texts.map((text, index) => ({ number: index + 1, text, links: [100] })) }
            : {
                points: [
                  { source: 1, text: texts[0], role: "claim", links: [] },
                  { source: 2, text: texts[1], role: "counterexample", links: [1] },
                  { source: 3, text: texts[2], role: "conclusion", links: [1, 2] },
                ],
              },
        ),
      ),
  });
  if ("kind" in draft) throw new Error(draft.reason);
  const change = planChange(blue, emptyLayer, chapter, scope, draft, 5);
  if (change?.patch.operation !== "argument") throw new Error("Expected analysis.");
  expect(change.patch.points.map((p) => [p.role, p.reference.blockId, p.links])).toEqual([
    ["claim", "premise", []],
    ["counterexample", "exception", [1]],
    ["conclusion", "limit", [1, 2]],
  ]);
  const committed = applyTransaction(emptyLayer, change.transaction);
  if (!committed.ok) throw new Error("Analysis failed.");
  const { layer } = committed.value;
  const view = compose(blue, layer);
  expect(view.chapters[0]?.blocks.map((b) => b.id)).toEqual([
    "arrangement:" + change.patch.id,
    "premise",
    "exception",
    "limit",
  ]);
  const next = planChange(blue, layer, chapter, scope, draft, 11);
  if (!next) throw new Error("Missing revision.");
  const updated = applyTransaction(layer, next.transaction);
  if (!updated.ok) throw new Error("Failed to revise analysis.");
  expect(updated.value.layer.patches.filter((p) => p.enabled)).toEqual([next.patch]);
  expect(applyTransaction(updated.value.layer, updated.value.inverse)).toMatchObject({
    ok: true,
    value: { layer },
  });
  const cyclic = { points: draft.points.map((p, i) => (i === 1 ? { ...p, links: [3] } : p)) };
  expect(planChange(blue, emptyLayer, chapter, scope, cyclic, 6)).toBeUndefined();
});

it("condenses a summary to checked sentences without moving the surviving citations", async () => {
  const summary = { kind: "detail", scope: "chapter", level: "summary", blockId: "cause" } as const;
  const book: SourceVersion = {
    id: "doubts",
    chapters: [
      {
        id: "iv",
        title: "Doubts",
        blocks: [
          paragraph("cause", "Consider cause and effect."),
          paragraph(
            "experience",
            "We know this relation through experience. A first encounter is not enough.",
          ),
        ],
      },
    ],
  };
  const scope = readingScope(book, summary, new Set(indexLeafBlocks(book).keys()), new Set());
  if (!scope) throw Error("Missing summary target.");
  const read = (numbers: number[]) =>
    readStructure({
      source: book,
      scope,
      intent: summary,
      layer: emptyLayer,
      budget: 6000,
      language: "en",
      memory: "",
      progress: () => undefined,
      complete: (prompt) => {
        if (prompt.startsWith("Review each")) {
          expect(prompt).toContain('"before":"Consider cause and effect."');
          return Promise.resolve(
            JSON.stringify({
              texts: numbers.map((number) => ({ number, text: "Checked point " + String(number) })),
            }),
          );
        }
        return Promise.resolve(
          JSON.stringify({
            points: [
              { source: 2, text: "We learn through experience." },
              { source: 2, text: "Experience is how we learn." },
              { source: 3, text: "We need more than one encounter." },
            ],
          }),
        );
      },
    });
  const result = await read([3, 1]);
  expect(result).toMatchObject({
    points: [
      {
        text: "Checked point 1",
        reference: { blockId: "experience", quote: "We know this relation through experience." },
      },
      {
        text: "Checked point 3",
        reference: { blockId: "experience", quote: "A first encounter is not enough." },
      },
    ],
  });
  for (const invalid of [
    [1, 1],
    [2, 4],
  ]) {
    expect(await read(invalid)).toEqual({ kind: "failed", reason: "invalidAnswer" });
  }
  expect(await read([])).toEqual({ kind: "failed", reason: "noEvidence" });
});

it("asks once for the selected sentence when the analysis only cites a nearby claim", async () => {
  const book: SourceVersion = {
    id: "terms",
    chapters: [
      {
        id: "v",
        title: "Habit",
        blocks: [paragraph("habit", "Experience guides us. This principle is custom or habit.")],
      },
    ],
  };
  const selection = { blockId: "habit", quote: "custom" };
  for (const intent of [
    { kind: "trace", selection },
    { kind: "argument", scope: "selection", selection },
  ] as const) {
    const scope = readingScope(book, intent, new Set(["habit"]), new Set());
    if (!scope) throw Error("Missing reading selection.");
    for (const fix of [true, false]) {
      let attempts = 0;
      const draft = await readStructure({
        source: book,
        scope,
        intent,
        layer: emptyLayer,
        budget: 6000,
        language: "en",
        memory: "",
        progress: () => undefined,
        complete: (prompt) => {
          if (prompt.startsWith("Review each"))
            return Promise.resolve(
              JSON.stringify({ texts: [{ number: 1, text: "Custom is another word for habit." }] }),
            );
          attempts++;
          const correct = fix && attempts === 2;
          return Promise.resolve(
            JSON.stringify({
              points: [
                {
                  source: correct ? 2 : 1,
                  text: correct ? "Custom means habit." : "Experience guides us.",
                  role: intent.kind === "trace" ? "definition" : "claim",
                },
              ],
            }),
          );
        },
      });
      expect(attempts).toBe(2);
      if (fix)
        expect(draft).toMatchObject({
          points: [
            { reference: { blockId: "habit", quote: "This principle is custom or habit." } },
          ],
        });
      else expect(draft).toEqual({ kind: "failed", reason: "noEvidence" });
    }
  }
});
