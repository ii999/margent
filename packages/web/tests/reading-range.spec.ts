import type {
  Chapter,
  GuidePatch,
  LayoutPatch,
  OverviewPatch,
  DetailPatch,
} from "@margent/document";
import type { ReadingRequest } from "@margent/protocol";
import { expect, test, type Page } from "@playwright/test";
import { header, library, showReaderTools, sourceId } from "./library.js";

const paragraph = (id: string, text: string) => ({
  id,
  type: "paragraph" as const,
  content: [{ type: "text" as const, text }],
});
const heading = (id: string, text: string, level: 1 | 2 = 1) => ({
  ...paragraph(id, text),
  type: "heading" as const,
  level,
});
const a = { blockId: "source", quote: "Sources" };
const b = { blockId: "examples", quote: "Examples" };
const c = { blockId: "claims", quote: "Findings" };
const evidence = { blockId: "result", quote: "The comparison rules out a chance effect." };
const example = { blockId: "method", quote: "Method" };
const chapters: [Chapter, Chapter, Chapter] = [
  {
    id: "a",
    title: a.quote,
    blocks: [heading(a.blockId, a.quote), paragraph("start", "The first survey used two samples.")],
  },
  {
    id: "b",
    title: b.quote,
    blocks: [
      heading(b.blockId, b.quote),
      heading(example.blockId, example.quote, 2),
      paragraph("procedure", "Both samples came from the same region."),
    ],
  },
  {
    id: "c",
    title: c.quote,
    blocks: [heading(c.blockId, c.quote), paragraph(evidence.blockId, evidence.quote)],
  },
];
const group: LayoutPatch = {
  ...header("group", "source", "reader"),
  anchor: a,
  kind: "arrangement",
  operation: "layout",
  orders: [],
  moves: [],
  groups: [{ name: "Survey", chapters: [a, c] }],
};
const options = { kind: "epub" as const, chapter: chapters[0], otherChapters: chapters.slice(1) };

async function openPlan(page: Page) {
  await expect(page.locator(".doc")).toBeVisible();
  await showReaderTools(page);
  if ((page.viewportSize()?.width ?? 0) < 560) {
    await page.getByRole("button", { name: "More tools" }).click();
    await page.getByRole("menuitem", { name: "Reading plan" }).click();
  } else await page.getByRole("button", { name: "Reading plan", exact: true }).click();
  await expect(page.locator("#reading-goal")).toBeVisible();
  return page.locator(".reading-plan");
}

test("a narrow reader can refine an interval, read an overview and reopen its exact chapters", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const peer = await library(context, [], options);
  const patch: OverviewPatch = {
    ...header("overview"),
    anchor: a,
    kind: "annotation",
    operation: "overview",
    range: { chapters: [a, c] },
    points: [{ text: "The two samples support the finding.", reference: evidence }],
  };
  const requests: ReadingRequest[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    const request = route.request().postDataJSON() as ReadingRequest;
    requests.push(request);
    peer.apply({ operations: [{ type: "add", patch }] }, request.transactionId);
    await peer.answerReading(route, { kind: "applied", patchId: patch.id, anchor: a });
  });
  await page.goto(`/#/read/${sourceId}`);
  const panel = await openPlan(page);
  await panel.getByRole("radio", { name: "Choose chapters" }).click();
  await panel.getByRole("combobox", { name: "Through chapter" }).click();
  await page.getByRole("option", { name: "Findings" }).click();
  const box = panel.getByRole("group", { name: "Chapters to read" });
  await expect(box.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await box.getByRole("checkbox", { name: "Examples" }).uncheck();
  await expect(panel).toContainText("2 chapters selected");
  const bounds = await panel.evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    return [...el.querySelectorAll("button,input,textarea")].every((control) => {
      const rect = control.getBoundingClientRect();
      return rect.width === 0 || (rect.left >= left - 1 && rect.right <= right + 1);
    });
  });
  expect(bounds).toBe(true);
  await panel.getByRole("button", { name: "Summarize", exact: true }).click();
  const note = page.locator('.doc [data-block="arrangement:overview"]');
  await expect(note).toContainText("2 chapters");
  await expect(note).toContainText("The two samples support the finding.");
  expect(requests.map((req) => req.intent)).toEqual([{ kind: "overview", chapterIds: ["a", "c"] }]);
  await note.getByRole("link", { name: "Source 1" }).click();
  await expect(page.locator(".passage-excerpt mark")).toHaveText(evidence.quote);
  await page.reload();
  await openPlan(page);
  await panel.getByRole("button", { name: /2 chapters selected/u }).click();
  await expect(box.getByRole("checkbox", { name: "Findings" })).toBeChecked();
  await expect(box.getByRole("checkbox", { name: "Examples" })).not.toBeChecked();
});

test("a saved group supplies the guide and time budget, with editing from another member", async ({
  page,
  context,
}) => {
  const peer = await library(context, [group], options);
  const patch: GuidePatch = {
    ...header("scoped"),
    anchor: a,
    kind: "arrangement",
    operation: "guide",
    scope: "chapters",
    range: { chapters: [a, c] },
    trigger: { kind: "goal", goalId: "survey" },
    goal: "Compare these surveys.",
    points: [{ text: "The outcome is significant.", reference: evidence }],
    path: {
      minutes: 4,
      omitted: 0,
      steps: [{ point: 0, seconds: 10, from: evidence, to: evidence }],
    },
  };
  const requests: ReadingRequest[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    const request = route.request().postDataJSON() as ReadingRequest;
    requests.push(request);
    peer.apply({ operations: [{ type: "add", patch }] }, request.transactionId);
    await peer.answerReading(route, { kind: "applied", patchId: patch.id, anchor: a });
  });
  await page.goto(`/#/read/${sourceId}`);
  const panel = await openPlan(page);
  await panel.getByRole("radio", { name: "Choose chapters" }).click();
  await panel
    .locator(".chapter-picker")
    .getByRole("button", { name: "Clear", exact: true })
    .click();
  await panel.getByLabel("Reading goal").fill(patch.goal);
  const apply = panel.locator('button[type="submit"]').first();
  await expect(apply).toBeDisabled();
  await panel.getByRole("button", { name: "Use group “Survey”" }).click();
  await panel.getByRole("spinbutton").fill("4");
  await apply.click();
  await expect(page.locator('.doc [data-block="arrangement:scoped"]')).toBeVisible();
  expect(requests.map((r) => r.intent)).toEqual([
    { kind: "guide", scope: "chapters", chapterIds: ["a", "c"], goal: patch.goal, minutes: 4 },
  ]);
  await openPlan(page);
  await panel.locator('[data-order-id="c"] .plan-jump').click();
  await expect(page.locator('.doc [data-block="claims"]')).toBeInViewport();
  await openPlan(page);
  await panel.getByRole("button", { name: "Edit goal" }).click();
  await expect(panel.getByLabel("Reading goal")).toHaveValue(patch.goal);
  await expect(panel.getByRole("spinbutton")).toHaveValue("4");
  await expect(panel.getByRole("radio", { name: "Choose chapters" })).toBeChecked();
  await expect(panel).toContainText("2 chapters selected");
});

test("a chapter with newly moved material requests a fresh summary", async ({ page, context }) => {
  const transfer: LayoutPatch = {
    ...group,
    groups: [],
    moves: [{ section: example, destination: a }],
  };
  const old: DetailPatch = {
    ...header("old"),
    anchor: a,
    kind: "arrangement",
    operation: "detail",
    scope: "chapter",
    level: "summary",
    range: { chapters: [a] },
    points: [{ text: "Old summary.", reference: a }],
  };
  const peer = await library(context, [old, transfer], options);
  const updated: DetailPatch = {
    ...old,
    id: "updated",
    createdAt: 7,
    range: { chapters: [a], transfers: [example] },
    points: [
      {
        text: "The samples share a region.",
        reference: { blockId: "procedure", quote: "Both samples came from the same region." },
      },
    ],
  };
  await page.route("**/api/sources/*/reading", async (route) => {
    const request = route.request().postDataJSON() as ReadingRequest;
    expect(request.intent).toEqual({
      kind: "detail",
      scope: "chapter",
      level: "summary",
      blockId: "source",
    });
    peer.apply({ operations: [{ type: "add", patch: updated }] }, request.transactionId);
    await peer.answerReading(route, { kind: "applied", patchId: updated.id, anchor: a });
  });
  await page.goto(`/#/read/${sourceId}`);
  const panel = await openPlan(page);
  await expect(panel).toContainText("includes sections moved here");
  await panel.locator(".plan-detail").first().getByRole("radio", { name: "Summary" }).click();
  await expect(page.locator('.doc [data-block="arrangement:updated"]')).toContainText(
    "The samples share a region.",
  );
  await expect(page.locator('.doc [data-block="procedure"]')).toHaveCount(0);
  await expect(page.locator('.doc [data-block="arrangement:old"]')).toHaveCount(0);
});

test("filtering a long outline changes only matching chapters and a failed guide keeps the reader's choices", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const extra = Array.from({ length: 8 }, (_, i) => ({
    id: "extra" + String(i),
    title: (i < 2 ? "Study" : "Survey") + " " + String(i),
    blocks: [paragraph("extra-p" + String(i), "An independent observation.")],
  }));
  const peer = await library(context, [], {
    ...options,
    otherChapters: [...chapters.slice(1), ...extra],
  });
  const requests: ReadingRequest[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    requests.push(route.request().postDataJSON() as ReadingRequest);
    await peer.answerReading(route, { kind: "failed", reason: "provider" });
  });
  await page.goto(`/#/read/${sourceId}`);
  const panel = await openPlan(page);
  await panel.getByRole("radio", { name: "Choose chapters" }).click();
  const picker = panel.locator(".chapter-picker");
  const search = picker.getByRole("searchbox");
  await search.fill("absent");
  await expect(picker).toContainText("No matching chapters.");
  await expect(picker.getByRole("button", { name: "Select matches" })).toBeDisabled();
  await search.fill("study");
  await picker.getByRole("button", { name: "Select matches" }).click();
  await expect(picker).toContainText("3 chapters selected");
  await expect(picker).toContainText("2 of 2 matches selected");
  await picker.getByRole("button", { name: "Clear matches" }).click();
  await expect(picker).toContainText("1 chapter selected");
  await picker.getByRole("button", { name: "Select matches" }).click();
  await picker.getByRole("button", { name: "Selected only" }).click();
  await expect(picker.getByRole("checkbox")).toHaveCount(3);
  await picker.getByRole("checkbox", { name: "Study 0" }).click();
  await expect(picker.getByRole("checkbox")).toHaveCount(2);
  await expect(picker.getByRole("checkbox", { name: "Sources" })).toBeChecked();
  await expect(picker.getByRole("combobox", { name: "Through chapter" })).toContainText(
    "Nonconsecutive",
  );
  expect(await picker.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const goal = "Compare these results in ten minutes.";
  await panel.getByLabel("Reading goal").fill(goal);
  await expect(panel.getByRole("spinbutton")).toHaveValue("10");
  await panel.getByRole("spinbutton").fill("7");
  await panel.getByRole("button", { name: "Save as lens" }).click();
  await panel.getByLabel("Lens name").fill("Compare findings");
  await panel.getByRole("button", { name: "Save lens", exact: true }).click();
  await panel.getByRole("button", { name: "Apply lens" }).click();
  await expect(page.getByRole("alert")).toContainText("The model could not complete");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(panel.getByLabel("Reading goal")).toHaveValue(goal);
  await expect(panel.getByRole("spinbutton")).toHaveValue("7");
  await expect(panel.getByRole("combobox", { name: "Reading lenses" })).toContainText(
    "Compare findings",
  );
  await expect(picker.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await panel.getByRole("spinbutton").clear();
  await page.keyboard.press("Escape");
  await openPlan(page);
  await expect(panel.getByRole("spinbutton")).toHaveValue("");
  await panel.getByRole("button", { name: "Apply lens" }).click();
  await expect(page.getByRole("alert")).toContainText("The model could not complete");
  const first = requests[0]?.intent;
  expect(first).toMatchObject({
    kind: "guide",
    goal,
    scope: "chapters",
    chapterIds: ["a", "extra1"],
    minutes: 7,
    lensId: expect.any(String),
  });
  expect(requests[1]?.intent).toMatchObject({ kind: "guide", goal, chapterIds: ["a", "extra1"] });
  expect(requests[1]?.intent).not.toHaveProperty("minutes");
});
