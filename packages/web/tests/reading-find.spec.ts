import { expect, test } from "@playwright/test";
import type { ReadingSearchHit, ReadingSearchRequest } from "@margent/protocol";
import { showReaderTools, chapter, header, library, sourceId, versionId } from "./library.js";

const sourceHit: ReadingSearchHit = {
  kind: "source",
  sourceId,
  sourceTitle: "Study guide",
  versionId,
  chapterId: chapter.id,
  chapterTitle: chapter.title,
  blockId: "p40",
  offset: 4,
  before: "40. ",
  match: "The reader",
  after: " follows a passage.",
};

test("an open library search discards excerpts from a removed book", async ({ page, context }) => {
  const peer = await library(context);
  let present = true;
  await page.route("**/api/library/search", (route) =>
    route.fulfill({
      json: { results: present ? [sourceHit] : [], nextOffset: null },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Find passages in library" }).click();
  const dialog = page.getByRole("dialog", { name: "Find passages in library" });
  await dialog.getByRole("searchbox").fill("reader");
  await expect(dialog.locator("mark")).toHaveText(sourceHit.match);
  present = false;
  peer.removeSource();
  await expect(dialog).toContainText("No matching passages.");
  await expect(dialog.locator("mark")).toHaveCount(0);
});

test("library find opens the matching passage, and Back restores the original page", async ({
  page,
  context,
}) => {
  await library(context);
  await page.route("**/api/library/search", async (route) => {
    const request = route.request().postDataJSON() as ReadingSearchRequest;
    expect(request.sourceId).toBeUndefined();
    expect(request.query).toBe("reader");
    await route.fulfill({ json: { results: [sourceHit], nextOffset: null } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Find passages in library" }).click();
  const search = page.getByRole("searchbox", {
    name: "Search original text, notes, and pinned AI content",
  });
  await expect(search).toBeFocused();
  await search.fill("reader");
  await expect(page.locator("dialog mark")).toHaveText("The reader");
  await search.press("ArrowDown");
  const result = page.getByRole("button", { name: /The reader follows a passage/u });
  await expect(result).toBeFocused();
  await result.press("ArrowUp");
  await expect(search).toBeFocused();
  await search.press("Enter");
  await expect(page.locator('[data-block="p40"]').first()).toBeInViewport();
  await showReaderTools(page);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator('[data-block="p0"]').first()).toBeInViewport();
});

test("book find retries failed requests and opens a matching note from the next page", async ({
  page,
  context,
}) => {
  const note = "Look up this distinction later.";
  await library(context, [
    {
      ...header("reader-note", "p33", "reader"),
      kind: "annotation",
      operation: "marginNote",
      note: [{ type: "paragraph", id: "note-text", content: [{ type: "text", text: note }] }],
    },
  ]);
  let fail = true;
  await page.route("**/api/library/search", async (route) => {
    const request = route.request().postDataJSON() as ReadingSearchRequest;
    expect(request.sourceId).toBe(sourceId);
    if (fail) {
      fail = false;
      await route.fulfill({ status: 500, json: { error: "internal" } });
    } else if (!request.offset) {
      await route.fulfill({ json: { results: [sourceHit], nextOffset: 1 } });
    } else {
      await route.fulfill({
        json: {
          results: [
            {
              ...sourceHit,
              kind: "note",
              blockId: "p33",
              patchId: "reader-note",
              match: "distinction",
              before: "Look up this ",
              after: " later.",
            },
          ],
          nextOffset: null,
        },
      });
    }
  });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeInViewport();
  await page.keyboard.press("Control+f");
  const dialog = page.getByRole("dialog", { name: "Find in document" });
  await dialog.getByRole("searchbox").fill("distinction");
  await dialog.getByRole("button", { name: "Try again" }).click();
  await dialog.getByRole("button", { name: "Show more matches" }).click();
  await dialog.getByRole("button", { name: /Your note/ }).click();
  await expect(page.getByRole("dialog")).toContainText(note);
});
