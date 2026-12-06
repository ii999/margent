import { expect, test } from "@playwright/test";
import { assetPath, type SourceSummary } from "@margent/protocol";
import { library, sourceId, versionId } from "./library.js";

const COVER_ASSET = "0123456789abcdef0123456789abcdef.svg";

test("library cards display book covers and keep secondary metadata and actions in the overflow menu", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], {
    kind: "epub",
    cover: COVER_ASSET,
    scan: { state: "complete", flagged: 0 },
  });
  peer.answerUpdates({ outcome: "unchanged" });

  await page.goto("/#/");
  const card = page.getByRole("listitem").filter({ hasText: "A fixed chapter" });
  await expect(card).toBeVisible();

  // Cover image loads from the version asset route.
  const cover = card.locator("img");
  await expect(cover).toBeVisible();
  await expect(cover).toHaveAttribute("src", assetPath(sourceId, versionId, COVER_ASSET));
  await expect
    .poll(() => cover.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
    .toBe(true);

  // Card face shows title and author, without format pills, origin/date, or scan status noise.
  await expect(card.getByRole("link", { name: "A fixed chapter" })).toBeVisible();
  await expect(card.getByText("Source author")).toBeVisible();
  await expect(card.getByText("EPUB")).toHaveCount(0);
  await expect(card.getByText("fixture.txt")).toHaveCount(0);
  await expect(card.getByText("No flagged passages")).toHaveCount(0);

  // Secondary menu holds format, origin, date, scan status, maintenance actions, and toggles.
  const menuButton = card.getByRole("button", { name: "Actions for “A fixed chapter”" });
  await menuButton.click();
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("EPUB · fixture.txt");
  await expect(menu).toContainText("Imported");
  await expect(menu).toContainText("No flagged passages");

  const ownItem = menu.getByRole("menuitemcheckbox", { name: "My writing" });
  const fictionItem = menu.getByRole("menuitemcheckbox", { name: "Fiction" });
  await expect(ownItem).toHaveAttribute("aria-checked", "false");
  await expect(fictionItem).toHaveAttribute("aria-checked", "false");

  await fictionItem.click();
  await menuButton.click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Fiction" })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // Check for updates reports via the floating status pill without expanding the card.
  await page.getByRole("menuitem", { name: "Check for updates" }).click();
  const status = page.getByRole("status").filter({ hasText: "“A fixed chapter” is up to date." });
  await expect(status).toBeVisible();
  await status.getByRole("button", { name: "Dismiss" }).click();
  await expect(status).toHaveCount(0);

  // Clicking directly on the cover opens the reader via the stretched card link.
  const box = await cover.boundingBox();
  expect(box).not.toBeNull();
  if (box !== null) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
});

test("library cards fall back to the typographic cover when a cover image fails to load", async ({
  page,
  context,
}) => {
  await library(context, [], {
    kind: "epub",
    cover: COVER_ASSET,
    coverStatus: 404,
  });

  await page.goto("/#/");
  const card = page.getByRole("listitem").filter({ hasText: "A fixed chapter" });
  await expect(card).toBeVisible();
  await expect(card.locator("img")).toHaveCount(0);
  await expect(card.locator(".source-cover")).toBeVisible();
});

test("library display options switch cover size, grid/list layout, and sort order and sync with settings", async ({
  page,
  context,
}) => {
  await library(context, [], {
    kind: "epub",
    cover: COVER_ASSET,
  });

  const makeSource = (
    id: string,
    title: string,
    authors: string[],
    importedAt: number,
    cover?: string,
  ): SourceSummary => ({
    id,
    versionId,
    kind: "epub",
    title,
    authors,
    origin: { kind: "path", path: `/tmp/${id}.epub` },
    importedAt,
    versionCount: 1,
    observed: false,
    trust: "untrusted",
    trustBasis: "default",
    fiction: false,
    fictionBasis: "importer",
    scan: { state: "complete", flagged: 0 },
    ...(cover === undefined ? {} : { cover }),
  });

  const entries: SourceSummary[] = [
    makeSource(sourceId, "Zebra Notes", ["Alice Smith"], 3_000, COVER_ASSET),
    makeSource("source0002", "Alpha Essays", ["Zoe Adams"], 1_000),
    makeSource("source0003", "Middle Monograph", [], 2_000),
  ];

  await context.route("**/api/library", async (route) => {
    await route.fulfill({ json: { sources: entries } });
  });

  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/#/");

  const list = page.locator("ul[data-layout]");
  await expect(list).toHaveAttribute("data-layout", "grid");
  await expect(list).toHaveAttribute("data-size", "medium");
  await expect(list).toHaveAttribute("data-sort", "recent");

  const titles = (): Promise<string[]> => list.locator("h2 a").allTextContents();
  await expect.poll(titles).toEqual(["Zebra Notes", "Middle Monograph", "Alpha Essays"]);

  // Measure cover width across Small, Medium, and Large grid sizes.
  const firstCover = list.locator(".source-cover").first();
  const mediumBox = await firstCover.boundingBox();
  if (mediumBox === null) throw new Error("Expected medium cover box");

  await page.getByRole("button", { name: "Display options" }).click();
  const popover = page.getByRole("dialog", { name: "Display options" });
  await expect(popover).toBeVisible();

  await popover.getByRole("radio", { name: "Small" }).click();
  await expect(list).toHaveAttribute("data-size", "small");
  const smallBox = await firstCover.boundingBox();
  if (smallBox === null) throw new Error("Expected small cover box");
  expect(smallBox.width).toBeLessThan(mediumBox.width);

  await popover.getByRole("radio", { name: "Large" }).click();
  await expect(list).toHaveAttribute("data-size", "large");
  const largeBox = await firstCover.boundingBox();
  if (largeBox === null) throw new Error("Expected large cover box");
  expect(largeBox.width).toBeGreaterThan(mediumBox.width);

  // Sorting updates item order for Title and Author (authorless last).
  await popover.getByRole("radio", { name: "Title" }).click();
  await expect(list).toHaveAttribute("data-sort", "title");
  await expect.poll(titles).toEqual(["Alpha Essays", "Middle Monograph", "Zebra Notes"]);

  await popover.getByRole("radio", { name: "Author" }).click();
  await expect(list).toHaveAttribute("data-sort", "author");
  await expect.poll(titles).toEqual(["Zebra Notes", "Alpha Essays", "Middle Monograph"]);

  // Switching to List mode renders rows with compact thumbnails and keeps the secondary menu working.
  await popover.getByRole("radio", { name: "List" }).click();
  await expect(list).toHaveAttribute("data-layout", "list");
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);

  const firstRow = list.locator(".source-row").first();
  await expect(firstRow).toBeVisible();
  const listLargeThumb = await firstRow.locator(".source-cover").boundingBox();
  if (listLargeThumb === null) throw new Error("Expected large list thumbnail box");
  expect(listLargeThumb.width).toBeLessThan(70);

  // Secondary menu works in list mode without triggering row navigation.
  await firstRow.getByRole("button", { name: "Actions for “Zebra Notes”" }).click();
  await expect(page.getByRole("menu")).toContainText("EPUB · source0001.epub");
  await page.keyboard.press("Escape");

  // Settings dialog reflects the same display preferences and updates them live.
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("radio", { name: "List" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(settings.getByRole("radio", { name: "Large" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(settings.getByRole("radio", { name: "Author" })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  await settings.getByRole("radio", { name: "Small" }).click();
  await page.keyboard.press("Escape");
  await expect(list).toHaveAttribute("data-size", "small");
  const listSmallThumb = await firstRow.locator(".source-cover").boundingBox();
  if (listSmallThumb === null) throw new Error("Expected small list thumbnail box");
  expect(listSmallThumb.width).toBeLessThan(listLargeThumb.width);

  // Clicking a list row navigates to the reader.
  await firstRow.getByRole("link", { name: "Zebra Notes" }).click();
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
});
