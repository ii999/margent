import { expect, test, type Page } from "@playwright/test";
import type { ReadingRequest } from "@margent/protocol";
import type { Chapter, LayoutPatch, ArgumentPatch } from "@margent/document";
import { header, library, showReaderTools, sourceId } from "./library.js";

// Hume, An Enquiry Concerning Human Understanding, sections IV–V.
const sun =
  "That the sun will not rise to-morrow is no less intelligible a proposition, and implies no more contradiction, than the affirmation, that it will rise.";
const habit = "All inferences from experience, therefore, are effects of custom, not of reasoning.";
const premise =
  "We have said that all arguments concerning existence are founded on the relation of cause and effect.";
const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  id,
  content: [{ type: "text" as const, text }],
});
const heading = (id: string, text: string, level: 1 | 2 = 2) => ({
  ...paragraph(id, text),
  type: "heading" as const,
  level,
});
const doubts: Chapter = {
  id: "doubts",
  title: "Doubts",
  blocks: [
    heading("question", "Doubts", 1),
    heading("part1", "Part I"),
    paragraph("sun", sun),
    heading("part2", "Part II"),
    paragraph("premise", premise),
  ],
};
const solution: Chapter = {
  id: "solution",
  title: "Solution",
  blocks: [heading("answer", "Solution", 1), paragraph("habit", habit)],
};
const rest: Chapter[] = Array.from({ length: 4 }, (_, i) => ({
  id: "other" + String(i),
  title: "Interlude " + String(i),
  blocks: [paragraph("other-p" + String(i), "Of the association of ideas.")],
}));

async function open(page: Page) {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator(".doc")).toBeVisible();
}
async function plan(page: Page) {
  await showReaderTools(page);
  if ((page.viewportSize()?.width ?? 0) < 560) {
    await page.getByRole("button", { name: "More tools" }).click();
    await page.getByRole("menuitem", { name: "Reading plan" }).click();
  } else await page.getByRole("button", { name: "Reading plan" }).click();
  await expect(page.locator("#reading-goal")).toBeVisible();
  return page.locator(".reading-plan");
}

test("a moved section opens at its destination even when only its source position is stored", async ({
  page,
  context,
}) => {
  const layout: LayoutPatch = {
    ...header("layout", "part2", "reader"),
    kind: "arrangement",
    operation: "layout",
    anchor: { blockId: "part2", quote: "Part II" },
    moves: [
      {
        section: { blockId: "part2", quote: "Part II" },
        destination: { blockId: "answer", quote: "Solution" },
      },
    ],
    groups: [],
    orders: [],
  };
  await library(context, [layout], {
    kind: "epub",
    chapter: doubts,
    otherChapters: [
      ...rest,
      {
        ...solution,
        blocks: [
          heading("answer", "Solution", 1),
          heading("answer-first", "Custom"),
          paragraph("habit", habit),
        ],
      },
    ],
    position: { chapterId: doubts.id, blockId: "part2", offset: 0 },
  });
  await open(page);
  await expect(page.locator('.doc [data-block="part2"]')).toHaveAttribute(
    "data-section-source",
    "From Doubts",
  );
  await expect(page.locator('.doc [data-block="premise"]')).toHaveText(premise);
  const panel = await plan(page);
  await expect(panel.locator(".plan-jump[aria-current]")).toHaveText("Solution");
  const peer = panel.getByRole("button", { name: "Drag Part II to reorder" });
  await peer.press("ArrowUp");
  await expect(panel.locator(".plan-section .plan-jump")).toHaveText(["Part II", "Custom"]);
  await panel.locator('.plan-section[data-order-id="part2"] .plan-jump').click();
  await expect(page.locator('.doc [data-block="part2"]')).toBeInViewport();
  await expect(page.locator('.doc [data-block="answer"]')).not.toBeInViewport();
  await plan(page);
  await panel.getByRole("button", { name: "Move Part II to another chapter" }).click();
  await panel.getByRole("combobox", { name: "Move to chapter" }).click();
  await page.getByRole("option", { name: "Return to Doubts" }).click();
  await expect(panel.getByText("From Doubts")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator('.doc [data-block="part2"]')).toHaveCount(1);
  await expect(page.locator('.doc [data-block="part2"]')).not.toHaveAttribute(
    "data-section-source",
  );
});

test("save and restore an order after a touch-sized section drag and a keyboard move", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await library(context, [], { kind: "epub", chapter: doubts, otherChapters: [solution] });
  await open(page);
  const panel = await plan(page);
  const sections = panel.locator(".plan-section .plan-jump");
  const first = panel.getByRole("button", { name: "Drag Part I to reorder", exact: true });
  const second = panel.getByRole("button", { name: "Drag Part II to reorder", exact: true });
  await second.scrollIntoViewIfNeeded();
  await second.dragTo(first);
  await expect(sections).toHaveText(["Part II", "Part I"]);
  await panel.getByRole("button", { name: "Drag Solution to reorder" }).press("ArrowUp");
  const chapters = panel.locator('[data-peers="chapter"] .plan-jump');
  await expect(chapters).toHaveText(["Solution", "Doubts"]);
  await panel.getByRole("button", { name: "Save order", exact: true }).click();
  await panel.getByLabel("Order name").fill("Answer first");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  const apply = panel.getByRole("button", { name: "Use Answer first" });
  await expect(apply).toBeVisible();
  await panel.getByRole("button", { name: "Restore reading order" }).click();
  await expect(chapters).toHaveText(["Doubts", "Solution"]);
  await expect(sections).toHaveText(["Part I", "Part II"]);
  await apply.click();
  await expect(chapters).toHaveText(["Solution", "Doubts"]);
  await expect(sections).toHaveText(["Part II", "Part I"]);
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await plan(page);
  await expect(chapters).toHaveText(["Doubts", "Solution"]);
});

test("a timed guide exposes the exact original, follows its route and keeps the text clear of the controls", async ({
  page,
  context,
}) => {
  const from = { blockId: "sun", quote: sun };
  const to = { blockId: "habit", quote: habit };
  await page.setViewportSize({ width: 390, height: 844 });
  await library(
    context,
    [
      {
        ...header("itinerary", "question"),
        kind: "arrangement",
        operation: "guide",
        scope: "document",
        trigger: { kind: "goal", goalId: "route" },
        anchor: { blockId: "question", quote: "Doubts" },
        goal: "Spend five minutes on experience.",
        points: [
          { text: "Conceive the opposite.", reference: from },
          { text: "Habit is the answer.", reference: to },
        ],
        path: {
          minutes: 5,
          omitted: 0,
          steps: [
            { point: 0, from, to: from, seconds: 12, why: "Begin with the sunrise." },
            {
              point: 1,
              from: to,
              to,
              seconds: 6,
              why: "Return to Hume’s answer.",
              prerequisite: "Consider what experience supplies.",
            },
          ],
        },
      },
    ],
    { kind: "epub", chapter: doubts, otherChapters: [...rest, solution] },
  );
  await open(page);
  const guide = page.locator('.doc [data-block="arrangement:itinerary"]');
  await guide.getByRole("button", { name: /Reading route/ }).click();
  const path = page.locator(".plan-path");
  await expect(path).toContainText("Begin with the sunrise.");
  await expect(path).toContainText("Consider what experience supplies.");
  await path.getByRole("button", { name: "Read excerpt" }).last().click();
  await expect(path.locator(".route-passage mark")).toHaveText(habit);
  await path.getByRole("button", { name: "Read in book" }).first().click();
  const footer = page.locator(".reading-path-controls");
  await footer.getByRole("button", { name: "Next passage" }).click();
  await expect(page.locator('.doc [data-block="habit"]')).toBeVisible();
  const bottom = await page
    .locator(".reader-scroll")
    .evaluate((el) => el.getBoundingClientRect().bottom);
  expect(await footer.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    bottom - 1,
  );
  await footer.getByRole("button", { name: "Back to guide" }).click();
  await expect(guide).toBeVisible();
  await page.reload();
  await guide.getByRole("button", { name: /Reading route/ }).click();
  await expect(path.locator('li[aria-current="step"]')).toContainText("Return to Hume’s answer.");
  await path.getByRole("button", { name: "Resume at passage 2" }).click();
  await expect(page.locator('.doc [data-block="habit"]')).toBeVisible();
  await expect(footer.getByRole("button", { name: "Next passage" })).toBeDisabled();
  await footer.getByRole("button", { name: "Back to guide" }).click();
  await expect(guide).toBeVisible();
  const panel = await plan(page);
  await panel.getByRole("button", { name: "Edit goal" }).click();
  const time = panel.getByRole("spinbutton", { name: "Reading time" });
  await expect(time).toHaveValue("5");
  await panel.getByLabel("Reading goal").fill("Spend ten minutes on experience.");
  await expect(time).toHaveValue("10");
});

test("a concept trace restores its page on undo and opens the earlier question at an unloaded passage", async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const earlier =
    "Such is the influence of custom, that, where it is strongest, it not only covers our natural ignorance, but even conceals itself.";
  const previous = { blockId: "earlier", quote: "custom" };
  const question = "Why does custom conceal itself?";
  const ownership = { chapterId: solution.id, blockId: "habit", offset: 0 };
  const passage = [habit, ...Array<string>(8).fill(sun)].join(" ");
  await library(
    context,
    [
      {
        ...header("chat-patch", "earlier", "reader"),
        kind: "annotation",
        operation: "conversation",
        conversationId: "thread",
        anchor: previous,
        trigger: { kind: "conversation" },
        author: "reader",
      },
      {
        ...header("lineage", "habit"),
        kind: "annotation",
        operation: "trace",
        anchor: { blockId: "habit", quote: "custom" },
        createdAt: 10,
        points: [
          {
            role: "introduction",
            text: "Custom can hide its own influence.",
            reference: { blockId: "earlier", quote: earlier },
          },
          {
            role: "use",
            text: "Experience leads to inference by custom.",
            reference: { blockId: "habit", quote: habit },
          },
        ],
      },
    ],
    {
      kind: "epub",
      chapter: { ...doubts, blocks: [...doubts.blocks, paragraph("earlier", earlier)] },
      otherChapters: [...rest, { ...solution, blocks: [paragraph("habit", passage)] }],
      position: { ...ownership, arrangement: { patchId: "lineage", point: 0, offset: 0 } },
      conversations: [
        {
          id: "thread",
          scope: "passage",
          patchId: "chat-patch",
          title: question,
          createdAt: 2,
          updatedAt: 3,
          messages: [{ id: "old", role: "reader", text: question, createdAt: 2 }],
        },
      ],
    },
  );
  await open(page);
  const trace = page.locator('.doc [data-block="arrangement:lineage"]');
  await expect(trace).toBeVisible();
  await expect(trace.locator("[data-reading-role]").first()).toHaveAttribute(
    "data-reading-role",
    "Introduction",
  );
  await trace.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(trace).toHaveCount(0);
  await expect(page.locator('.doc [data-block="habit"]')).toBeVisible();
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await expect(trace).toBeVisible();
  await trace.getByRole("link", { name: "Source 1" }).click();
  await expect(page.locator(".passage-excerpt mark")).toHaveText(earlier);
  await page.keyboard.press("Escape");
  await trace.getByRole("button", { name: question }).click();
  await expect(page.locator('.chat-panel .chat-message[data-author="reader"]')).toContainText(
    question,
  );
});

test("a section argument links directly to an inference, its source and the precise limit inside a long paragraph", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const limit = "The contrary of every matter of fact is still possible.";
  const chapter = {
    ...doubts,
    blocks: [
      heading("question", "Doubts", 1),
      heading("part1", "Part I"),
      paragraph("sun", sun),
      paragraph("qualification", limit + " " + (sun + " ").repeat(13)),
    ],
  };
  const peer = await library(context, [], { chapter, kind: "epub" });
  const patch: ArgumentPatch = {
    ...header("reasoning", "part1"),
    kind: "annotation",
    operation: "argument",
    scope: "section",
    anchor: { blockId: "part1", quote: "Part I" },
    points: [
      {
        role: "claim",
        text: "Matters of fact admit alternatives.",
        reference: { blockId: "qualification", quote: limit },
        links: [],
      },
      {
        role: "inference",
        text: "The opposite can be conceived.",
        reference: { blockId: "sun", quote: sun },
        links: [1],
      },
      {
        role: "limit",
        text: "This concerns matters of fact.",
        reference: { blockId: "qualification", quote: limit },
        links: [1, 2],
      },
    ],
  };
  await page.route("**/api/sources/*/reading", async (route) => {
    const request = route.request().postDataJSON() as ReadingRequest;
    expect(request.intent).toEqual({ kind: "argument", scope: "section", blockId: "part1" });
    peer.apply({ operations: [{ type: "add", patch }] }, request.transactionId);
    await peer.answerReading(route, { kind: "applied", patchId: patch.id, anchor: patch.anchor });
  });
  await open(page);
  const panel = await plan(page);
  await panel
    .locator('.plan-section[data-order-id="part1"]')
    .getByRole("button", { name: "Analyze section argument" })
    .click();
  const added = page.locator('.doc [data-block="arrangement:reasoning"]');
  const step = added.locator("[data-reading-role]").nth(1);
  await expect(step).toHaveAttribute("data-reading-role", "2 · Inference");
  await added.getByRole("link", { name: "Source 3" }).click();
  await expect(page.locator(".passage-excerpt mark")).toHaveText(limit);
  await page.getByRole("button", { name: "Go to passage" }).click();
  const marker = page.locator('.doc [data-block="qualification"] .argument-marker');
  await expect(marker).toBeInViewport();
  await marker.click();
  const note = page.getByRole("dialog", { name: "Scope" });
  await expect(note).toContainText("This concerns matters of fact.");
  await note.getByRole("button", { name: "Go to step 3" }).click();
  await added.getByRole("button", { name: "Go to step 2" }).click();
  await expect(step).toBeInViewport();
  await step.getByRole("link", { name: "Source 2" }).click();
  await expect(page.locator(".passage-excerpt mark")).toHaveText(sun);
});
