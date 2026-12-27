import {
  applyTransaction,
  arrangementId,
  chooseDetail,
  compose,
  emptyLayer,
  guideProfile,
  indexLeafBlocks,
  moveLayer,
  toggleReadingPatch,
  type Anchor,
  type Block,
  type LayoutPatch,
  type PatchLayer,
  type SourceVersion,
  type Transaction,
} from "@margent/document";
import type { ReadingIntent } from "@margent/protocol";
import { expect, it } from "vitest";
import { readStructure } from "./reading-guide.js";
import { planChange, readingScope } from "./reading-plan.js";

const anchor = (id: string): Anchor => ({ blockId: id, quote: id });
function block(id: string, level?: 1 | 2 | 3): Block {
  const content = [{ type: "text" as const, text: id }];
  return level ? { type: "heading", id, level, content } : { type: "paragraph", id, content };
}
const book: SourceVersion = {
  id: "v1",
  chapters: [
    {
      id: "a",
      title: "Origins",
      blocks: [
        block("Origins", 1),
        block("The question", 2),
        block("A first example."),
        block("Dissent", 3),
        block("An objection."),
        block("Limits", 2),
        block("A limitation."),
      ],
    },
    { id: "b", title: "Aside", blocks: [block("Aside", 1), block("An unrelated passage.")] },
    { id: "c", title: "Response", blocks: [block("Response", 1), block("A proposed solution.")] },
    { id: "d", title: "Appendix", blocks: [block("Appendix", 1), block("Notes on terminology.")] },
  ],
};
const layout: LayoutPatch = {
  id: "reading-order",
  kind: "arrangement",
  operation: "layout",
  author: "reader",
  anchor: anchor("The question"),
  createdAt: 1,
  trigger: { kind: "readerAction" },
  enabled: true,
  pinned: false,
  orders: [],
  groups: [],
  moves: [
    { section: anchor("The question"), destination: anchor("Response") },
    { section: anchor("Dissent"), destination: anchor("Appendix") },
  ],
};
const moved = { patches: [layout] };
const leaves = indexLeafBlocks(book);
const all = new Set(leaves.keys());
const scopeOf = (intent: ReadingIntent, layer: PatchLayer = moved) => {
  const scope = readingScope(book, intent, all, new Set(), layer);
  if (!scope) throw Error("Missing source passages.");
  return scope;
};
function apply(layer: PatchLayer, transaction: Transaction) {
  const result = applyTransaction(layer, transaction);
  if (!result.ok) throw Error("The reading change could not be applied.");
  return result.value.layer;
}
const cited = (id: string) => ({ text: "A reading note.", reference: anchor(id) });

it("folds only the displayed chapter and restores the right cached summary when a nested move changes", () => {
  const intent = {
    kind: "detail",
    scope: "chapter",
    blockId: "Response",
    level: "summary",
  } as const;
  const received = scopeOf(intent);
  expect([...received.targets]).toEqual([
    "Response",
    "A proposed solution.",
    "The question",
    "A first example.",
  ]);
  expect([...scopeOf({ ...intent, blockId: "Origins" }).targets]).toEqual([
    "Origins",
    "Limits",
    "A limitation.",
  ]);
  expect([...scopeOf({ ...intent, scope: "section", blockId: "The question" }).targets]).toEqual([
    "The question",
    "A first example.",
  ]);
  expect(
    planChange(book, moved, intent, received, { points: [cited("An objection.")] }, 2),
  ).toBeUndefined();
  const change = planChange(
    book,
    moved,
    intent,
    received,
    { points: [cited("A first example.")] },
    3,
  );
  if (!change) throw Error("Missing summary.");
  const layer = apply(moved, change.transaction);
  const view = compose(book, layer);
  expect([...view.hiddenBy.keys()]).toEqual([
    "A proposed solution.",
    "The question",
    "A first example.",
  ]);
  expect(compose(book, layer, { reveal: "A first example." }).hiddenBy.size).toBe(0);
  expect(compose(book, layer, { reveal: "An objection." }).hiddenBy.size).toBe(3);
  const combined = { ...layout, moves: layout.moves.slice(0, 1) };
  const updated = apply(layer, {
    operations: [{ type: "replace", expected: layout, patch: combined }],
  });
  const inactive = compose(book, updated);
  expect(inactive.inactiveRanges?.has(change.patch.id)).toBe(true);
  expect(inactive.hiddenBy.size).toBe(0);
  const fresh = planChange(
    book,
    updated,
    intent,
    scopeOf(intent, updated),
    { points: [cited("An objection.")] },
    4,
  );
  if (!fresh) throw Error("Missing combined summary.");
  const regenerated = apply(updated, fresh.transaction);
  expect(compose(book, regenerated).hiddenBy.get("An objection.")).toBe(fresh.patch.id);
  const back = apply(regenerated, {
    operations: [{ type: "replace", expected: combined, patch: layout }],
  });
  expect(compose(book, back).hiddenBy.get("A first example.")).toBe(change.patch.id);
});

it("restricts sources, routes, guide profiles and order changes to the selected chapter slots", async () => {
  const other = {
    kind: "guide",
    scope: "chapter",
    chapterId: "b",
    goal: "Keep this aside.",
  } as const;
  const separate = planChange(
    book,
    moved,
    other,
    scopeOf(other),
    { points: [cited("An unrelated passage.")] },
    2,
    ["other"],
  );
  if (!separate) throw Error("Missing independent guide.");
  const prior = apply(moved, separate.transaction);
  const intent = {
    kind: "guide",
    scope: "chapters",
    chapterIds: ["a", "c", "d"],
    minutes: 3,
    goal: "Begin with the example.",
  } as const;
  const request = { ...intent, chapterIds: [...intent.chapterIds] };
  const scope = scopeOf(request, prior);
  const draft = await readStructure({
    source: book,
    layer: prior,
    intent: request,
    scope,
    memory: "",
    language: "en",
    budget: 7100,
    progress: () => undefined,
    complete: (prompt) => {
      expect(prompt).not.toContain("An unrelated passage.");
      expect(prompt).not.toContain("Aside");
      if (prompt.startsWith("Review each numbered point")) {
        expect(prompt).toContain(request.goal);
        return Promise.resolve(
          JSON.stringify({
            texts: [
              { number: 1, text: "Consider the example." },
              { number: 2, text: "Its scope is limited." },
            ],
          }),
        );
      }
      const source = (text: string) =>
        Number(
          prompt
            .split("\n")
            .find((line) => line.endsWith(" " + JSON.stringify(text)))
            ?.split(" ")[0],
        );
      const appendix = /(C\d+) "Appendix"/u.exec(prompt)?.[1];
      if (!appendix) throw Error("Missing chapter label.");
      return Promise.resolve(
        JSON.stringify({
          points: [
            { source: source("A first example."), text: "Consider the example." },
            { source: source("A limitation."), text: "Its scope is limited." },
          ],
          fold: [{ unit: appendix, summary: "Notes on terminology." }],
        }),
      );
    },
  });
  if ("kind" in draft || !draft.path) throw Error("Missing reading path.");
  expect(draft.path.steps.map((s) => s.from.blockId)).toEqual([
    "A first example.",
    "A limitation.",
  ]);
  const change = planChange(book, prior, request, scope, draft, 3, ["selected"]);
  if (!change) throw Error("Missing guide.");
  const layer = apply(prior, change.transaction);
  const view = compose(book, layer);
  expect(view.chapterOrder).toEqual(["c", "b", "a", "d"]);
  expect(view.chapters[0]?.blocks.some((b) => b.id === arrangementId(change.patch.id))).toBe(true);
  expect(view.patches.get(separate.patch.id)?.status).toBe("arranged");
  expect(view.hiddenBy.has("An objection.")).toBe(true);
  expect(view.hiddenBy.has("A first example.")).toBe(false);
  expect(guideProfile(layer, leaves, "b", book)).toEqual(["other"]);
  expect(guideProfile(layer, leaves, "c", book)).toEqual(["selected"]);
  const off = apply(layer, toggleReadingPatch(layer, change.patch));
  expect(compose(book, off).chapterOrder).toEqual(["a", "b", "c", "d"]);
  expect(compose(book, off).patches.get(separate.patch.id)?.status).toBe("arranged");
  expect(guideProfile(off, leaves, "a", book)).toBeUndefined();
});

it("keeps a transferred section and its reading profile inside the same boundary, including in a partial reading window", () => {
  const request = {
    kind: "guide",
    scope: "chapters",
    chapterIds: ["c", "b"],
    goal: "Explore the first example.",
  } as const;
  const intent = { ...request, chapterIds: [...request.chapterIds] };
  const scope = scopeOf(intent);
  const change = planChange(
    book,
    moved,
    intent,
    scope,
    { points: [cited("A first example.")], chapterOrder: ["Response", "Aside"] },
    3,
    ["chapter-rule"],
  );
  if (!change) throw Error("Missing selection guide.");
  const layer = apply(moved, change.transaction);
  expect(guideProfile(layer, leaves, "a", book, "A first example.")).toEqual(["chapter-rule"]);
  expect(guideProfile(layer, leaves, "a", book, "An objection.")).toBeUndefined();
  const outline = book.chapters.map((c) => ({
    id: c.id,
    blockIds: c.blocks.map((b) => b.id),
    headings: c.blocks.flatMap((b) =>
      b.type === "heading" ? [{ blockId: b.id, level: b.level, text: b.id }] : [],
    ),
  }));
  const window = compose({ ...book, chapters: book.chapters.filter((c) => c.id === "b") }, layer, {
    outline,
  });
  expect(window.chapterOrder).toEqual(["a", "c", "b", "d"]);
  expect(window.patches.get(change.patch.id)).toEqual({ status: "arranged", blockId: "Response" });
  const original = apply(layer, {
    operations: [{ type: "setEnabled", patchId: layout.id, enabled: false }],
  });
  const paused = compose(book, original);
  expect(paused.chapterOrder).toEqual(["a", "b", "c", "d"]);
  expect(paused.decorations).toHaveLength(0);
  expect(paused.patches.get(change.patch.id)?.status).toBe("off");
  expect(guideProfile(original, leaves, "c", book)).toBeUndefined();
});

it("retains distinct overviews with overlapping selections across a version change", () => {
  let layer: PatchLayer = emptyLayer;
  const ids: string[] = [];
  for (const end of ["b", "d", "b"]) {
    const intent = { kind: "overview", chapterIds: ["a", end] } as const;
    const request = { ...intent, chapterIds: [...intent.chapterIds] };
    const next = planChange(
      book,
      layer,
      request,
      scopeOf(request, layer),
      { points: [cited(end === "b" ? "An unrelated passage." : "Notes on terminology.")] },
      ids.length + 1,
    );
    if (!next) throw Error("Missing overview.");
    expect(next.patch.anchor.blockId).toBe(end === "b" ? "Aside" : "Appendix");
    layer = apply(layer, next.transaction);
    ids.push(next.patch.id);
  }
  expect(layer.patches.filter((p) => p.enabled).map((p) => p.id)).toEqual(ids.slice(1));
  const revised = {
    id: "v2",
    chapters: book.chapters.map((c) => ({
      ...c,
      blocks: c.blocks.map((b) => ({ ...b, id: "v2-" + b.id })),
    })),
  };
  const projected = moveLayer(layer, revised);
  const overview = projected.layer.patches.at(-1);
  if (overview?.operation !== "overview") throw Error("Missing relocated overview.");
  expect(overview.range.chapters.map((a) => a.blockId)).toEqual(["v2-Origins", "v2-Aside"]);
  expect(overview.points[0]?.reference.blockId).toBe("v2-An unrelated passage.");
  expect(compose(revised, projected.layer).patches.get(overview.id)?.status).toBe("attached");
});

it("keeps a parent summary and argument tied to their material when parent and child move independently", () => {
  const apart: LayoutPatch = {
    ...layout,
    moves: layout.moves.map((move) => ({ ...move, destination: anchor("Response") })),
  };
  const together = { ...apart, moves: apart.moves.slice(0, 1) };
  const initial = { patches: [apart] };
  const target = { scope: "section", blockId: "The question" } as const;
  const summary = { kind: "detail", ...target, level: "summary" } as const;
  const scope = scopeOf(summary, initial);
  expect([...scope.targets]).toEqual(["The question", "A first example."]);
  const point = cited("A first example.");
  const fold = planChange(book, initial, summary, scope, { points: [point] }, 3);
  if (!fold) throw Error("Missing section summary.");
  const argument = { kind: "argument", ...target } as const;
  const analysis = planChange(
    book,
    initial,
    argument,
    scopeOf(argument, initial),
    { points: [{ ...point, role: "claim", links: [] }] },
    4,
  );
  if (!analysis) throw Error("Missing section argument.");
  const both = apply(apply(initial, fold.transaction), analysis.transaction);
  const revealed = compose(book, both, { reveal: "An objection." });
  expect(revealed.hiddenBy.get("A first example.")).toBe(fold.patch.id);
  expect(revealed.hiddenBy.has("An objection.")).toBe(false);
  expect(revealed.inactiveRanges?.size ?? 0).toBe(0);
  const inside = apply(both, {
    operations: [{ type: "replace", expected: apart, patch: together }],
  });
  const restored = compose(book, inside);
  expect(restored.inactiveRanges).toEqual(new Set([fold.patch.id, analysis.patch.id]));
  expect(restored.hiddenBy.size).toBe(0);
  expect(restored.patches.get(analysis.patch.id)?.status).toBe("off");
  const replacement = planChange(
    book,
    inside,
    summary,
    scopeOf(summary, inside),
    { points: [cited("An objection.")] },
    5,
  );
  if (!replacement) throw Error("Missing replacement summary.");
  const full = apply(inside, replacement.transaction);
  expect(compose(book, full).hiddenBy.get("An objection.")).toBe(replacement.patch.id);
  const original = apply(
    full,
    chooseDetail(full, target, undefined, { source: book, transfers: restored.transfers }),
  );
  expect(compose(book, original).hiddenBy.size).toBe(0);
  const again = apply(original, {
    operations: [{ type: "replace", expected: together, patch: apart }],
  });
  const returned = compose(book, again);
  expect(returned.hiddenBy.get("A first example.")).toBe(fold.patch.id);
  expect(returned.patches.get(analysis.patch.id)?.status).toBe("attached");
  const next = {
    ...book,
    id: "v2",
    chapters: book.chapters.map((chapter) => ({
      ...chapter,
      blocks: chapter.blocks.map((b) => ({ ...b, id: "new-" + b.id })),
    })),
  };
  const carried = moveLayer(again, next);
  const migrated = compose(next, carried.layer);
  expect(migrated.inactiveRanges).toEqual(new Set([replacement.patch.id]));
  expect(migrated.patches.get(analysis.patch.id)?.status).toBe("attached");
  expect(migrated.hiddenBy.get("new-A first example.")).toBe(fold.patch.id);
});
