import { describe, expect, it } from "vitest";
import {
  applyTransaction,
  arrangementId,
  chapterOrderAnchor,
  chooseDetail,
  compose,
  createLayer,
  detailsFor,
  emptyLayer,
  moveLayer,
  rateExercise,
  sectionsOf,
  toDisplayPosition,
  toSourcePosition,
  type Anchor,
  type Block,
  type Chapter,
  type DetailPatch,
  type Patch,
  type PatchLayer,
  type ReorderPatch,
  type SourceVersion,
} from "./index.js";
import { highlight, insertBlocks, paragraph, rewrite } from "./testing/examples.js";

const anchor = (id: string): Anchor => ({ blockId: id, quote: id });
function heading(id: string, level: 1 | 2 | 3 | 4): Block {
  return { id, type: "heading", level, content: [{ type: "text", text: id }] };
}
const chapter: Chapter = {
  id: "a",
  title: "Title",
  blocks: [
    paragraph("start", "start"),
    heading("Install", 1),
    paragraph("one", "one"),
    heading("Mac", 3),
    paragraph("two", "two"),
    heading("Windows", 2),
    paragraph("three", "three"),
    heading("Verify", 1),
    paragraph("four", "four"),
  ],
};
const source: SourceVersion = {
  id: "first",
  chapters: [chapter, { id: "b", title: "B", blocks: [paragraph("last", "last")] }],
};
const header = {
  kind: "arrangement",
  author: "agent",
  trigger: { kind: "readerAction" },
  pinned: false,
  enabled: true,
  createdAt: 10,
} as const;
const summary: DetailPatch = {
  ...header,
  id: "summary",
  operation: "detail",
  anchor: anchor("Install"),
  scope: "section",
  level: "summary",
  points: [{ text: "Install the client.", reference: anchor("two") }],
};
const reorder: ReorderPatch = {
  ...header,
  id: "order",
  operation: "reorder",
  anchor: anchor("Verify"),
  scope: "section",
  following: [anchor("Install")],
};
function layer(...patches: Patch[]): PatchLayer {
  const result = createLayer(patches);
  if (!result.ok) throw new Error("Duplicate test patch.");
  return result.value;
}

describe("arranging a chapter", () => {
  it("moves sibling subtrees intact, with their insertions, leaving the preamble and source order unchanged", () => {
    const view = compose(source, layer(reorder, insertBlocks("extra", anchor("one"), "note")));
    expect(view.chapters[0]?.blocks.map(({ id }) => id)).toEqual([
      "start",
      "Verify",
      "four",
      "Install",
      "one",
      "extra-c",
      "Mac",
      "two",
      "Windows",
      "three",
    ]);
    expect(view.headingOrder.get("a")).toEqual(["Verify", "Install", "Mac", "Windows"]);
    expect(
      sectionsOf(chapter)
        .byHeading.get("Install")
        ?.children.map((s) => s.heading.id),
    ).toEqual(["Mac", "Windows"]);
    expect(chapter.blocks[1]?.id).toBe("Install");
    for (const following of [
      [anchor("Mac")],
      [anchor("Verify")],
      [anchor("one")],
      [anchor("unknown")],
    ]) {
      const bad = compose(source, layer({ ...reorder, following }));
      expect(bad.patches.get("order")?.status).toBe("detached");
      expect(bad.chapters).toEqual(compose(source, emptyLayer).chapters);
    }
  });

  it("maps hidden positions to a summary, then restores nested rewrites and notes when opened", () => {
    const before = layer(
      rewrite("replace", anchor("two"), "TWO"),
      highlight("mark", { blockId: "two", transformId: "replace", quote: "TWO" }),
      reorder,
    );
    const added = applyTransaction(before, { operations: [{ type: "add", patch: summary }] });
    if (!added.ok) throw new Error("Missing summary.");
    const view = compose(source, added.value.layer);
    expect(view.chapters[0]?.blocks.map(({ id }) => id)).toEqual([
      "start",
      "Verify",
      "four",
      "Install",
      arrangementId(summary.id),
    ]);
    expect(view.decorations).toHaveLength(0);
    expect(toDisplayPosition(view, { blockId: "two", offset: 1 })).toEqual({
      ok: true,
      value: { kind: "text", blockId: arrangementId(summary.id), offset: 0 },
    });
    expect(toSourcePosition(view, { kind: "patchContent", patchId: summary.id })).toEqual({
      ok: true,
      value: { blockId: "Install", offset: 0 },
    });
    const undone = applyTransaction(added.value.layer, added.value.inverse);
    expect(undone.ok && undone.value.layer).toEqual(before);
    const opened = compose(source, added.value.layer, { enabled: new Map([[summary.id, false]]) });
    expect(opened.chapters).toEqual(compose(source, before).chapters);
    expect(opened.decorations[0]?.patchId).toBe("mark");
    expect(opened.patches.get("summary")?.status).toBe("off");
  });

  it("keeps a cached paragraph level independent of its enclosing section and chapter", () => {
    const short: DetailPatch = {
      ...summary,
      scope: "paragraph",
      anchor: anchor("two"),
      id: "short",
    };
    const expanded: DetailPatch = { ...short, id: "extra", level: "expanded", createdAt: 20 };
    const target = { scope: "paragraph" as const, blockId: "two" };
    const base = layer(short);
    const changed = applyTransaction(base, chooseDetail(base, target, expanded));
    if (!changed.ok) throw new Error("Level change rejected.");
    expect(detailsFor(changed.value.layer, target).map(({ enabled }) => enabled)).toEqual([
      false,
      true,
    ]);
    const folded = compose(source, layer(...changed.value.layer.patches, summary));
    expect(folded.hiddenBy.get("two")).toBe(summary.id);
    expect(compose(source, changed.value.layer).chapters[0]?.blocks.map(({ id }) => id)).toContain(
      arrangementId(expanded.id),
    );
    const original = applyTransaction(
      changed.value.layer,
      chooseDetail(changed.value.layer, target),
    );
    expect(original.ok && compose(source, original.value.layer).chapters).toEqual(
      compose(source, emptyLayer).chapters,
    );
  });

  it("orders unloaded chapters from the full outline and relocates both order targets and evidence", () => {
    const chapters: ReorderPatch = {
      ...reorder,
      scope: "chapter",
      anchor: anchor("last"),
      following: [anchor("start")],
    };
    const outline = source.chapters.map(({ id, blocks }) => ({
      id,
      blockIds: blocks.map((block) => block.id),
    }));
    const window = compose({ ...source, chapters: [chapter] }, layer(chapters), { outline });
    expect(window.chapterOrder).toEqual(["b", "a"]);
    expect(window.chapters.map(({ id }) => id)).toEqual(["a"]);
    const next = {
      ...source,
      id: "v2",
      chapters: source.chapters.map((entry) => ({
        ...entry,
        blocks: entry.blocks.map((block) => ({ ...block, id: "new-" + block.id })),
      })),
    };
    const moved = moveLayer(layer(chapters, summary), next);
    const display = compose(next, moved.layer);
    expect(display.chapterOrder).toEqual(["b", "a"]);
    expect(display.hiddenBy.get("new-two")).toBe("summary");
    expect(
      compose(
        source,
        layer({ ...summary, points: [{ text: "Invalid citation", reference: anchor("missing") }] }),
      ).hiddenBy.size,
    ).toBe(0);
  });
});

it("opens enclosing summaries in the same transaction as a nested detail and validates local citations", () => {
  const folded: DetailPatch = {
    ...summary,
    id: "folded",
    scope: "chapter",
    anchor: anchor("start"),
  };
  const paragraph: DetailPatch = {
    ...summary,
    id: "more",
    level: "expanded",
    scope: "paragraph",
    anchor: anchor("two"),
  };
  const before = layer(folded, summary, reorder);
  const result = applyTransaction(
    before,
    chooseDetail(before, { scope: "paragraph", blockId: "two" }, paragraph, chapter),
  );
  if (!result.ok) throw new Error("Nested detail did not apply.");
  const view = compose(source, result.value.layer);
  expect(view.chapters[0]?.blocks.map(({ id }) => id)).toContain(arrangementId(paragraph.id));
  expect(view.hiddenBy.size).toBe(0);
  const reverted = applyTransaction(result.value.layer, result.value.inverse);
  expect(reverted.ok && reverted.value.layer).toEqual(before);
  for (const patch of [summary, paragraph, folded]) {
    const wrong = {
      ...patch,
      points: [
        { text: "Outside this unit.", reference: anchor(patch === folded ? "last" : "four") },
      ],
    };
    expect(compose(source, layer(wrong)).patches.get(wrong.id)?.status).toBe("detached");
  }
});

it("moves a book guide to the first displayed chapter and uncovers evidence only while the guide is active", () => {
  const moved: ReorderPatch = {
    ...reorder,
    scope: "chapter",
    anchor: anchor("last"),
    following: [anchor("start")],
  };
  const guide = {
    ...header,
    operation: "guide",
    id: "path",
    scope: "document",
    goal: "Install on Mac",
    anchor: anchor("start"),
    points: summary.points,
    trigger: { kind: "goal", goalId: "install" },
    createdAt: 20,
  } as const;
  const view = compose(source, layer(summary, guide, moved));
  expect(view.chapters[0]?.blocks[0]?.id).toBe(arrangementId(guide.id));
  expect(view.hiddenBy.has("two")).toBe(false);
  expect(toSourcePosition(view, { kind: "patchContent", patchId: guide.id })).toEqual({
    ok: true,
    value: { blockId: "last", offset: 0 },
  });
  expect(
    compose(source, layer(summary, { ...guide, enabled: false }, moved)).hiddenBy.get("two"),
  ).toBe(summary.id);
  const window = compose({ ...source, chapters: [chapter] }, layer(summary, guide, moved), {
    outline: [
      { id: "a", blockIds: ["start", "two"] },
      { id: "b", blockIds: ["last"] },
    ],
  });
  expect(window.patches.get(guide.id)).toEqual({ status: "arranged", blockId: "last" });
  expect(window.hiddenBy.has("two")).toBe(false);
});

it("projects unloaded sections in the contents without separating quoted headings from their parent", () => {
  const view = compose({ ...source, chapters: [] }, layer(reorder), {
    outline: [
      {
        id: "a",
        blockIds: ["Install", "Mac", "Quoted", "Verify"],
        headings: [
          { level: 1, blockId: "Install", text: "Install" },
          { level: 3, blockId: "Mac", text: "Mac" },
          { level: 1, blockId: "Quoted", text: "Quoted", nested: true },
          { level: 1, blockId: "Verify", text: "Verify" },
        ],
      },
    ],
  });
  expect(view.headingOrder.get("a")).toEqual(["Verify", "Install", "Mac"]);
});
it("schedules actual recall intervals, resets a miss and restores the previous schedule on undo", () => {
  const original = {
    ...header,
    id: "practice",
    kind: "annotation",
    operation: "exercise",
    anchor: anchor("one"),
    question: "Which step comes first?",
    answer: "Install.",
    dueAt: 0,
    attempts: 0,
    intervalDays: 0,
  } as const;
  let current = layer(original);
  for (const [attempt, days] of [1, 3, 6, 12, 24, 48, 96, 192, 365, 365, 0, 1].entries()) {
    const card = current.patches[0];
    if (card?.operation !== "exercise") throw new Error("Missing review card.");
    const now = card.dueAt + 100;
    const result = applyTransaction(current, rateExercise(card, days !== 0, now));
    if (!result.ok) throw new Error("Review failed.");
    expect(result.value.layer.patches[0]).toMatchObject({
      attempts: attempt + 1,
      intervalDays: days,
      dueAt: now + (days === 0 ? 600000 : days * 86400000),
    });
    const undone = applyTransaction(result.value.layer, result.value.inverse);
    expect(undone.ok && undone.value.layer).toEqual(current);
    current = result.value.layer;
  }
});

it("moves an image-only cover in loaded and unloaded views and identifies it again by its asset", () => {
  const image = {
    type: "figure",
    id: "image",
    asset: "a".repeat(32) + ".png",
    alt: "",
    caption: [],
  } as const;
  const cover: Chapter = { id: "cover", title: "", blocks: [image] };
  const target = chapterOrderAnchor(cover);
  if (!target) throw new Error("Missing cover target.");
  const book = { ...source, chapters: [chapter, cover] };
  const move: ReorderPatch = {
    ...reorder,
    scope: "chapter",
    anchor: target,
    following: [anchor("start")],
  };
  const result = applyTransaction(emptyLayer, { operations: [{ type: "add", patch: move }] });
  if (!result.ok) throw new Error("Cover move rejected.");
  const outline = [
    { id: "a", firstTextBlockId: "start", blockIds: ["start", "one"] },
    {
      id: "cover",
      characters: 0,
      blockIds: [image.id],
      imageStart: { blockId: image.id, asset: image.asset },
    },
  ];
  const guide = {
    ...header,
    operation: "guide",
    id: "path",
    scope: "document",
    anchor: anchor("start"),
    goal: "Start with installation.",
    points: [{ text: "Get the installer.", reference: anchor("one") }],
  } as const;
  for (const chapters of [book.chapters, [chapter], []]) {
    const view = compose({ ...book, chapters }, layer(move, guide), { outline });
    expect(view.chapterOrder).toEqual(["cover", "a"]);
    expect(view.patches.get("path")).toEqual({ status: "arranged", blockId: "start" });
    const wrong = compose(
      { ...book, chapters },
      layer({ ...move, anchor: { ...target, figureAsset: "b".repeat(32) + ".png" } }),
      { outline },
    );
    expect(wrong.chapterOrder).toEqual(["a", "cover"]);
    expect(wrong.patches.get(move.id)?.status).toBe("detached");
  }
  const next = {
    id: "new",
    chapters: [chapter, { ...cover, blocks: [{ ...image, id: "newImage" }] }],
  };
  const updated = moveLayer(result.value.layer, next);
  expect(compose(next, updated.layer).chapterOrder).toEqual(["cover", "a"]);
  const duplicate = {
    ...next,
    chapters: [
      ...next.chapters,
      { ...cover, id: "other", blocks: [{ ...image, id: "duplicate" }] },
    ],
  };
  expect(moveLayer(result.value.layer, duplicate).results.get(move.id)?.outcome).toBe("detached");
});
