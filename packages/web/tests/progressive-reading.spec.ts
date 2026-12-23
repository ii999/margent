import type { Chapter } from "@margent/document";
import { expect, test } from "@playwright/test";
import { showReaderTools, library, sourceId, rewritten, versionId } from "./library.js";

const chapterAt = (index: number): Chapter => ({
  id: `ch${String(index)}`,
  title: `Chapter ${String(index + 1)}`,
  blocks: Array.from({ length: 24 }, (_, paragraph) => ({
    id: `c${String(index)}p${String(paragraph)}`,
    type: "paragraph",
    content: [
      {
        type: "text",
        text: `Chapter ${String(index + 1)} passage ${String(paragraph)}. `.repeat(12),
      },
    ],
  })),
});
const firstChapter = chapterAt(0);
const rest = Array.from({ length: 40 }, (_, i) => chapterAt(i + 1));

test("the saved passage opens while a previous chapter waits and remains in place when it arrives", async ({
  page,
  context,
}) => {
  await library(context, [], {
    chapter: firstChapter,
    otherChapters: rest,
    position: { chapterId: "ch20", blockId: "c20p8", offset: 0 },
  });
  let unblock = (): void => undefined;
  const waiting = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const requests: string[] = [];
  await page.route("**/chapters/*", async (route) => {
    const chapter = route.request().url().split("/").at(-1) ?? "";
    requests.push(chapter);
    if (chapter === "ch19") await waiting;
    await route.fallback();
  });
  await page.goto(`/#/read/${sourceId}`);
  const saved = page.locator('[data-block="c20p8"]');
  try {
    await expect(saved).toBeInViewport();
    await expect(page.locator('[data-block="c21p0"]')).toBeAttached();
    expect(requests[0]).toBe("ch20");
    expect(requests).toHaveLength(3);
    const before = await saved.evaluate((el) => el.getBoundingClientRect().top);
    await saved.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    const selection = await page.evaluate(() => window.getSelection()?.toString());
    expect(selection).toContain("Chapter 21 passage 8");
    unblock();
    await expect(page.locator('[data-block="c19p0"]')).toBeAttached();
    await expect
      .poll(() => saved.evaluate((el) => el.getBoundingClientRect().top))
      .toBeCloseTo(before, 0);
    await expect(page.locator(".doc [data-leaf]")).toHaveCount(72);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(selection);
  } finally {
    unblock();
  }
});

test("a failed distant jump keeps the book readable and retries just that chapter", async ({
  page,
  context,
}) => {
  await library(context, [], { chapter: firstChapter, otherChapters: rest });
  let failed = false;
  await page.route("**/chapters/ch38", async (route) => {
    if (!failed) {
      failed = true;
      await route.fulfill({ status: 503, json: { error: "internal" } });
    } else await route.fallback();
  });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="c0p0"]')).toBeInViewport();
  await showReaderTools(page);
  await page.getByRole("button", { name: "Contents", exact: true }).click();
  await page.getByRole("button", { name: "Chapter 39", exact: true }).click();
  const error = page.getByRole("alert").filter({ hasText: "Chapter 39" });
  await expect(error).toBeVisible();
  await expect(page.locator('[data-block="c0p0"]')).toBeVisible();
  await error.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator('[data-block="c38p0"]')).toBeInViewport();
  await expect(page.locator('[data-block="c0p0"]')).toHaveCount(0);
  await expect(error).toHaveCount(0);
});

test("a document scrub into an unloaded chapter keeps the visible window bounded", async ({
  context,
  page,
}) => {
  await library(context, [], { chapter: firstChapter, otherChapters: rest });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="c0p0"]')).toBeInViewport();
  await page.locator('[data-unloaded][data-chapter="ch30"]').evaluate((section) => {
    const scroller = section.closest(".reader-scroll");
    if (!scroller) throw new Error("Reading viewport is missing.");
    scroller.scrollTop +=
      section.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      section.clientHeight / 3;
  });
  await expect(page.locator('[data-block="c30p0"]')).toBeAttached();
  await expect(page.locator('[data-block="c31p0"]')).toBeAttached();
  await expect(page.locator(".doc [data-leaf]")).toHaveCount(72);
  await expect(page.locator('[data-chapter="ch30"]')).toBeInViewport();
});

test("a search match hidden by a rewrite opens the matching original words", async ({
  context,
  page,
}) => {
  await library(context, [
    { ...rewritten("rephrased", "p40"), replacement: [{ type: "text", text: "Someone reads." }] },
  ]);
  await page.route("**/api/library/search", (route) =>
    route.fulfill({
      json: {
        results: [
          {
            sourceId,
            versionId,
            sourceTitle: "A fixed chapter",
            chapterTitle: "A fixed chapter",
            chapterId: "chapter",
            blockId: "p40",
            kind: "source",
            offset: 4,
            before: "40. ",
            match: "The reader follows a passage",
            after: " through a changing document.",
          },
        ],
        nextOffset: null,
      },
    }),
  );
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeInViewport();
  await page.keyboard.press("Control+f");
  const input = page.getByRole("dialog", { name: "Find in document" }).getByRole("searchbox");
  await input.fill("The reader follows a passage");
  await expect(page.locator("dialog mark")).toBeVisible();
  await input.press("Enter");
  const original = page.locator(".location-preview");
  await expect(original.locator("mark")).toHaveText("The reader follows a passage");
  await expect(original).toContainText("Original text");
  await showReaderTools(page);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator('[data-block="p0"]')).toBeInViewport();
  await expect(original).toHaveCount(0);
});

test("a removed note and a failed search jump leave the return history untouched", async ({
  context,
  page,
}) => {
  await library(context, [], { chapter: firstChapter, otherChapters: rest });
  await page.route("**/chapters/ch35", (route) =>
    route.fulfill({ status: 500, json: { error: "internal" } }),
  );
  let deleted = true;
  await page.route("**/api/library/search", (route) =>
    route.fulfill({
      json: {
        results: [
          {
            sourceId,
            versionId,
            sourceTitle: "Study guide",
            chapterTitle: "Chapter 36",
            chapterId: "ch35",
            blockId: "c35p2",
            ...(deleted ? { kind: "note", patchId: "gone" } : { kind: "source" }),
            offset: 0,
            before: "",
            match: "Chapter",
            after: " 36",
          },
        ],
        nextOffset: null,
      },
    }),
  );
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="c0p0"]')).toBeInViewport();
  const choose = async () => {
    await page.keyboard.press("Control+f");
    const input = page.getByRole("dialog", { name: "Find in document" }).getByRole("searchbox");
    await input.fill("Chapter");
    await expect(page.locator("dialog mark")).toBeVisible();
    await input.press("Enter");
  };
  await choose();
  await expect(page.getByText(/This result is no longer available/)).toBeVisible();
  deleted = false;
  await choose();
  await expect(page.getByRole("alert").filter({ hasText: "Chapter 36" })).toBeVisible();
  await showReaderTools(page);
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  await expect(page.locator('[data-block="c0p0"]')).toBeInViewport();
});
