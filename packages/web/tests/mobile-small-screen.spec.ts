import type { Chapter } from "@margent/document";
import {
  MobileChromeState,
  type MeasurementReport,
  type SourceSummary,
  type UsageSummary,
} from "@margent/protocol";
import { expect, test, type Page } from "@playwright/test";
import { Check } from "typebox/value";
import { showReaderTools, library, sourceId, versionId } from "./library.js";

async function stubMobileClient(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          margentConnection: {
            postMessage: () => Promise.resolve(true),
          },
        },
      },
    });
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = `
        :root[data-mobile-client] #root {
          top: 47px !important;
          bottom: 34px !important;
          left: 0px !important;
          right: 0px !important;
        }
      `;
      document.head.appendChild(style);
    });
  });
}

async function selectPassage(page: Page, blockId: string, start: number, end: number) {
  await page.locator(`[data-block="${blockId}"]`).evaluate(
    (element, [from, to]) => {
      const text = element.firstChild;
      if (text === null) throw new Error("No text node");
      const range = document.createRange();
      range.setStart(text, from ?? 0);
      range.setEnd(text, to ?? 0);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    },
    [start, end],
  );
}

const sampleReport: MeasurementReport = {
  period: { from: null, to: null },
  sessions: { count: 3, long: 2, medianLength: 900_000 },
  willingness: {
    sessionsWithStart: { count: 2, of: 3, threshold: 0.5, bound: "atLeast" },
    patchesKept: { count: 7, of: 8, threshold: 0.8, bound: "atLeast" },
  },
  reuse: {
    displayedAgain: { count: 4, of: 7, threshold: 0.4, bound: "atLeast" },
    opened: { count: 2, of: 7, threshold: 0.2, bound: "atLeast" },
  },
  accuracy: {
    inspected: { count: 1, of: 8, threshold: 0.15, bound: "atMost" },
    listings: { verified: 2, failed: 0, unverified: 1, pending: 0 },
  },
  pace: {
    ready: { count: 6, of: 7, threshold: 0.75, bound: "atLeast" },
  },
  started: { operations: 5, conversations: 2, rules: 1 },
};

const sampleUsage: UsageSummary = {
  period: { from: null, to: null },
  total: { calls: 6, input: 18_400, output: 3_200, cacheRead: 0, cacheWrite: 0, cost: 0.0412 },
  byOperation: [
    {
      operation: "meaning",
      calls: 4,
      input: 10_200,
      output: 1_800,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0.0241,
    },
    {
      operation: "conversation",
      calls: 2,
      input: 8_200,
      output: 1_400,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0.0171,
    },
  ],
  bySource: [
    {
      sourceId,
      title: "An Unusually Long Monograph Title For Narrow Phone Screens",
      calls: 6,
      input: 18_400,
      output: 3_200,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0.0412,
    },
  ],
};

test("narrow iOS library collapses filters into dropdowns, keeps 2-column cover grids, and fits settings at 320px", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await stubMobileClient(page);

  await library(context, [], {
    kind: "epub",
    measurementReport: sampleReport,
    usage: sampleUsage,
  });

  const makeSource = (
    id: string,
    title: string,
    kind: SourceSummary["kind"],
    importedAt: number,
  ): SourceSummary => ({
    id,
    versionId,
    kind,
    title,
    authors: ["Source author"],
    origin: { kind: "path", path: `/tmp/${id}` },
    importedAt,
    versionCount: 1,
    observed: false,
    trust: "untrusted",
    trustBasis: "default",
    fiction: false,
    fictionBasis: "importer",
    scan: { state: "complete", flagged: 0 },
  });

  const entries: SourceSummary[] = [
    makeSource(sourceId, "First Pocket Edition", "epub", 3_000),
    makeSource("source0002", "Second Pocket Edition", "epub", 2_000),
    makeSource("source0003", "Field Notes Markdown", "markdown", 1_000),
  ];

  await context.route("**/api/library", async (route) => {
    await route.fulfill({ json: { sources: entries } });
  });

  await page.goto("/#/");
  await expect(page.getByRole("link", { name: "First Pocket Edition" })).toBeVisible();

  // Library header has zero horizontal overflow at 320px.
  const headerOverflow = await page
    .locator("header")
    .evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(headerOverflow).toBeLessThanOrEqual(0);

  // Medium grid keeps two columns on narrow iPhone viewports instead of collapsing to one huge card.
  const firstBox = await page
    .getByRole("listitem")
    .filter({ hasText: "First Pocket Edition" })
    .boundingBox();
  const secondBox = await page
    .getByRole("listitem")
    .filter({ hasText: "Second Pocket Edition" })
    .boundingBox();
  if (firstBox === null || secondBox === null) throw new Error("Missing library cards");
  expect(Math.abs(firstBox.y - secondBox.y)).toBeLessThan(4);
  expect(secondBox.x).toBeGreaterThan(firstBox.x + 100);

  // Filter strip collapses into a dropdown combobox on phones.
  const filterCombo = page.getByRole("combobox", { name: "Filter library" });
  await expect(filterCombo).toBeVisible();
  await filterCombo.click();
  await page.getByRole("listbox").getByRole("option", { name: "Documents", exact: true }).click();
  await expect(page.getByRole("link", { name: "Field Notes Markdown" })).toBeVisible();
  await expect(page.getByRole("link", { name: "First Pocket Edition" })).toHaveCount(0);

  await filterCombo.click();
  await page.getByRole("listbox").getByRole("option", { name: "All", exact: true }).click();
  await expect(page.getByRole("link", { name: "First Pocket Edition" })).toBeVisible();

  // Mobile search toggle expands a dedicated search bar and filters in place.
  await page.getByRole("button", { name: "Search library…" }).click();
  const searchInput = page.getByRole("searchbox", { name: "Search library…" });
  await expect(searchInput).toBeVisible();
  await searchInput.fill("Second");
  await expect(page.getByRole("link", { name: "Second Pocket Edition" })).toBeVisible();
  await expect(page.getByRole("link", { name: "First Pocket Edition" })).toHaveCount(0);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("link", { name: "First Pocket Edition" })).toBeVisible();

  // Display options opens as a bottom sheet and keeps open while picking from dropdown portals.
  await page.getByRole("button", { name: "Display options" }).click();
  const displaySheet = page.getByRole("dialog", { name: "Display options" });
  await expect(displaySheet).toBeVisible();
  await displaySheet.getByRole("combobox", { name: "Sort by" }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Title", exact: true }).click();
  await expect(displaySheet).toBeVisible();
  await displaySheet.getByRole("button", { name: "Close" }).click();
  await expect(displaySheet).toHaveCount(0);

  // Settings opens as a bottom sheet, uses a dropdown section switcher, and does not overflow horizontally.
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();

  const sectionCombo = settings.getByRole("combobox", { name: "Settings" });
  await expect(sectionCombo).toBeVisible();

  const fontCombo = settings.getByRole("combobox", { name: "Font" });
  await fontCombo.click();
  await page
    .getByRole("listbox")
    .getByRole("option", { name: /Charter/u })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-font-family", "charter");

  for (const section of ["Models & Privacy", "Memory", "Budget & Safety", "Insights & Usage"]) {
    await sectionCombo.click();
    await page.getByRole("listbox").getByRole("option", { name: section, exact: true }).click();
    const overflowX = await settings.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflowX).toBeLessThanOrEqual(1);
  }

  await expect(settings.getByRole("table", { name: "By document" })).toContainText(
    "An Unusually Long Monograph Title For Narrow Phone Screens",
  );
});

test("narrow iOS reader condenses toolbar and selection actions and clamps overlays to safe-area bounds", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await stubMobileClient(page);

  const chapterTwo: Chapter = {
    id: "two",
    title: "Second chapter",
    path: "docs/second.md",
    blocks: [
      {
        id: "two-p0",
        type: "paragraph",
        content: [{ type: "text", text: "Second file in a markdown set." }],
      },
    ],
  };

  await library(context, [], {
    kind: "markdownSet",
    otherChapters: [chapterTwo],
  });

  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  const rootBox = await page.locator("#root").boundingBox();
  if (rootBox === null) throw new Error("Missing #root");
  expect(rootBox.y).toBe(47);

  // Reader header stays strictly within 320px without horizontal clipping or overflow.
  await showReaderTools(page);
  const headerMetrics = await page.locator("header").evaluate((el) => ({
    overflow: el.scrollWidth - el.clientWidth,
    right: el.getBoundingClientRect().right,
  }));
  expect(headerMetrics.overflow).toBeLessThanOrEqual(0);
  expect(headerMetrics.right).toBeLessThanOrEqual(320);

  // Appearance opens as a bottom sheet inside safe-area bounds and updates dropdown settings cleanly.
  await page.getByRole("button", { name: "Theme" }).click();
  const appearance = page.getByRole("dialog", { name: "Theme" });
  await expect(appearance).toBeVisible();
  const appearanceBox = await appearance.boundingBox();
  if (appearanceBox === null) throw new Error("Missing Appearance sheet");
  expect(appearanceBox.y + appearanceBox.height).toBeLessThanOrEqual(rootBox.y + rootBox.height);

  await appearance.getByRole("combobox", { name: "Line spacing" }).click();
  await page.getByRole("listbox").getByRole("option", { name: "1.8", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-line-height", "relaxed");
  await expect(appearance).toBeVisible();
  await appearance.getByRole("button", { name: "Close" }).click();
  await expect(appearance).toHaveCount(0);

  // More tools menu exposes Find in document and Folio sections cleanly.
  await page.getByRole("button", { name: "More tools" }).click();
  await page.getByRole("menuitem", { name: "Find in document" }).click();
  const findDialog = page.getByRole("dialog", { name: "Find in document" });
  await expect(findDialog).toBeVisible();
  const findBox = await findDialog.boundingBox();
  if (findBox === null) throw new Error("Missing Find dialog");
  expect(findBox.y).toBeGreaterThanOrEqual(rootBox.y);
  await findDialog.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "More tools" }).click();
  await page.getByRole("menuitem", { name: /Rules/u }).click();
  const folio = page.getByRole("dialog");
  await expect(folio).toBeVisible();
  const folioCombo = folio.getByRole("combobox");
  await folioCombo.click();
  await page
    .getByRole("listbox")
    .getByRole("option", { name: /Versions/u })
    .click();
  expect(await folio.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await folio.getByRole("button", { name: "Close" }).click();
  await expect(folio).toHaveCount(0);

  // Selection pill clamps within #root safe-area bounds and folds extra actions into More actions.
  await selectPassage(page, "p0", 0, 22);
  const pill = page.getByRole("toolbar", { name: "Actions for the selection" });
  await expect(pill).toBeVisible();
  const pillBox = await pill.boundingBox();
  if (pillBox === null) throw new Error("Missing selection pill");
  expect(pillBox.x).toBeGreaterThanOrEqual(rootBox.x);
  expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(rootBox.x + rootBox.width);
  expect(pillBox.y).toBeGreaterThanOrEqual(rootBox.y);

  await pill.getByRole("button", { name: "More actions" }).click();
  const moreMenu = page.getByRole("menu");
  await expect(moreMenu.getByRole("menuitem", { name: "Example" })).toBeVisible();
  await moreMenu.getByRole("menuitem", { name: "Make a rule" }).click();
  const ruleSheet = page.getByRole("dialog", { name: "Make a rule" });
  await expect(ruleSheet).toBeVisible();
  const ruleBox = await ruleSheet.boundingBox();
  if (ruleBox === null) throw new Error("Missing Make a rule sheet");
  expect(ruleBox.x).toBeGreaterThanOrEqual(rootBox.x);
  expect(ruleBox.x + ruleBox.width).toBeLessThanOrEqual(rootBox.x + rootBox.width);
});

test("glisse Liquid Glass controls preserve sepia contrast under OS dark mode and compact sheets drag to dismiss", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1024, height: 768 });
  await library(context);

  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  // Floating reader chrome renders via glisse Glass primitives.
  await showReaderTools(page);
  await expect(page.locator("header .lg-glass.margent-glass-pill").first()).toBeVisible();

  await page.getByRole("button", { name: "Theme" }).click();
  const appearance = page.getByRole("dialog", { name: "Theme" });
  await expect(appearance.locator(".lg-segmented").first()).toBeVisible();

  // Selecting Sepia under OS dark mode keeps sepia ink foreground rather than dark-mode white.
  await appearance
    .getByRole("radiogroup", { name: "Theme" })
    .getByRole("radio", { name: "Sepia" })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "sepia");
  const lgForeground = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--lg-foreground").trim(),
  );
  expect(lgForeground).toBe("#342a1e");

  // Switch to compact mobile viewport and test bottom-sheet drag snap-back and drag-to-dismiss.
  await page.setViewportSize({ width: 375, height: 812 });
  const grabber = appearance.locator("[data-sheet-grabber]");
  await grabber.hover();
  const grabberBox = await grabber.boundingBox();
  if (grabberBox === null) throw new Error("Missing sheet grabber");
  const startX = grabberBox.x + grabberBox.width / 2;
  const startY = grabberBox.y + grabberBox.height / 2;

  // Short drag snaps back without dismissing.
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + 24, { steps: 4 });
  await page.mouse.up();
  await expect(appearance).toBeVisible();

  // Verify that snap-back has finished before using the original pointer coordinates.
  await expect.poll(async () => (await grabber.boundingBox())?.y).toBeCloseTo(grabberBox.y, 0);

  // Deep downward drag dismisses the bottom sheet.
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + 260, { steps: 8 });
  await page.mouse.up();
  await expect(appearance).toHaveCount(0);
});

async function stubIOSChrome(page: Page, insets = { top: 59, right: 0, bottom: 34, left: 0 }) {
  await page.addInitScript((safeArea) => {
    const events: string[] = [];
    Object.assign(window, {
      __margentIOSChrome: true,
      __iosChromeEvents: events,
    });
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          margentConnection: {
            postMessage: () => Promise.resolve(true),
          },
          margentIOS: {
            postMessage: (msg: { event?: string; screen?: string; settingsSections?: boolean }) => {
              if (msg.settingsSections) Object.assign(window, { __iosSettingsSections: true });
              if (typeof msg.event === "string") events.push(msg.event);
              return Promise.resolve(true);
            },
          },
        },
      },
    });
    document.addEventListener("DOMContentLoaded", () => {
      for (const [side, value] of Object.entries(safeArea)) {
        document.documentElement.style.setProperty(`--safe-area-${side}`, `${String(value)}px`);
      }
    });
  }, insets);
}

test("iOS opens a single computer setting and can return to native Settings or dismiss", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 648 });
  await stubIOSChrome(page);
  await library(context, [], { kind: "epub" });
  await page.goto("/#/");
  await expect(page.getByRole("main")).toBeVisible();
  const events = () =>
    page.evaluate(() => (window as unknown as { __iosChromeEvents: string[] }).__iosChromeEvents);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __iosSettingsSections?: boolean }).__iosSettingsSections,
      ),
    )
    .toBe(true);

  await page.evaluate(() => {
    window.margent?.dispatchAction({ type: "openLibrarySettings", section: "safety" });
  });
  const safety = page.getByRole("dialog", { name: "Budget & Safety" });
  await expect(safety.getByText("Budget mode", { exact: true }).first()).toBeVisible();
  await expect(safety.getByRole("combobox", { name: "Settings" })).toHaveCount(0);
  const panel = safety.getByRole("tabpanel");
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await safety.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(safety).toBeHidden();
  await expect.poll(events).toContain("showSettings");

  await page.evaluate(() => {
    window.margent?.dispatchAction({ type: "openLibrarySettings", section: "memory" });
  });
  const memory = page.getByRole("dialog", { name: "Memory", exact: true });
  await memory.getByRole("button", { name: "Close", exact: true }).click();
  await expect(memory).toBeHidden();
  expect((await events()).filter((event) => event === "showSettings")).toHaveLength(1);
});

test("returning from a book restores the iOS shelf position, query and category", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubIOSChrome(page);
  await library(context, [], { kind: "epub" });
  const titles = [
    "The Art of Noticing",
    "潮汐与岛屿",
    "On Light and Colour",
    "The Quiet Library",
    "Geometries of the Everyday",
    "A Field Guide to the Trees of North America",
    "山川与河流",
    "A fixed chapter",
  ];
  const sources = [...titles, "Other collection", "Reading notes"].map(
    (title, i): SourceSummary => ({
      id: i === titles.length - 1 ? sourceId : "entry" + String(10000 + i),
      versionId,
      title,
      kind: title === "Reading notes" ? "markdown" : "epub",
      authors: [title === "Other collection" ? "M. Smith" : "E. Reading"],
      origin: { kind: "path", path: "/books/" + String(i) },
      importedAt: titles.length + 2 - i,
      versionCount: 1,
      observed: false,
      trust: "untrusted",
      trustBasis: "default",
      fiction: false,
      fictionBasis: "importer",
      scan: { state: "complete", flagged: 0 },
    }),
  );
  await context.route("**/api/library", async (route) => route.fulfill({ json: { sources } }));
  await page.goto("/#/");
  const shelf = page.getByRole("main");
  const book = page.getByRole("link", { name: "A fixed chapter" });
  await expect(book).toBeVisible();
  await page.evaluate(() => {
    window.margent?.dispatchAction({ type: "setLibraryFilter", filter: "books" });
    window.margent?.dispatchAction({ type: "setLibrarySearch", query: "Reading" });
  });
  await expect(shelf.getByRole("link")).toHaveCount(titles.length);
  await book.scrollIntoViewIfNeeded();
  const top = await shelf.evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  await book.click();
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  await page.evaluate(() => window.margent?.dispatchAction({ type: "navigateLibrary" }));
  await expect(shelf.getByRole("link")).toHaveCount(titles.length);
  await expect(book).toBeInViewport();
  expect(await shelf.evaluate((el) => el.scrollTop)).toBeCloseTo(top, 0);
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "setLibrarySearch", query: "missing" }),
  );
  await page.getByRole("button", { name: "Show all sources" }).click();
  await expect(shelf.getByRole("link")).toHaveCount(sources.length);
  expect(await shelf.evaluate((el) => el.scrollTop)).toBe(0);
});

test("native iOS reader chrome hides web bars, toggles on neutral prose taps, and auto-hides on page turns and scrolling", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await stubIOSChrome(page);

  await library(context, [], { kind: "epub" });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  // Web header and web pagination footer are omitted when native iOS Liquid Glass chrome is active.
  await expect(page.locator("header")).toHaveCount(0);
  await expect(page.locator(".page-foot")).toHaveCount(0);

  // The narrow edge targets leave the full paragraph selectable.
  const nextEdge = page.getByRole("button", { name: "Next page" });
  const edgeBox = await nextEdge.boundingBox();
  if (edgeBox === null) throw new Error("Missing next page edge");
  expect(edgeBox.width).toBeGreaterThanOrEqual(18);
  expect(edgeBox.width).toBeLessThanOrEqual(24);
  const textBox = await page.locator('[data-block="p0"]').boundingBox();
  if (!textBox) throw new Error("Missing first paragraph");
  expect(textBox.x + textBox.width).toBeLessThanOrEqual(edgeBox.x);
  expect(textBox.x).toBeGreaterThanOrEqual(edgeBox.width);

  const readEvents = () =>
    page.evaluate(() => [
      ...(window as unknown as { __iosChromeEvents: string[] }).__iosChromeEvents,
    ]);
  const clearEvents = () =>
    page.evaluate(() => {
      (window as unknown as { __iosChromeEvents: string[] }).__iosChromeEvents.length = 0;
    });
  await clearEvents();

  // A clean single tap on neutral reading prose toggles native iOS chrome visibility.
  await page.locator('[data-block="p0"]').click({ position: { x: 120, y: 24 } });
  await expect.poll(readEvents).toEqual(["toggleReaderChrome"]);
  await clearEvents();

  // Clicking the right page-turn edge turns the page and hides chrome without toggling it back on.
  await nextEdge.click();
  await expect.poll(readEvents).toEqual(["hideReaderChrome"]);
  await clearEvents();

  // Tapping while a selection is active dismisses the selection without toggling chrome.
  const visibleBlocks = page.locator(".doc [data-block]:not(.off-page)");
  const visibleBlockId = await visibleBlocks.first().getAttribute("data-block");
  if (!visibleBlockId) throw new Error("Missing visible block");
  await selectPassage(page, visibleBlockId, 0, 18);
  await expect(page.getByRole("toolbar", { name: "Actions for the selection" })).toBeVisible();
  await visibleBlocks.nth(2).click({ position: { x: 140, y: 40 } });
  await page.waitForTimeout(50);
  expect(await readEvents()).toEqual([]);

  // Native tools own the visibility of the shared progress scrubber while scrolling.
  await page.evaluate(() => {
    (
      window as unknown as {
        margent?: { dispatchAction?: (action: { type: string; view: string }) => void };
      }
    ).margent?.dispatchAction?.({ type: "setView", view: "scroll" });
  });
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  const scrubber = page.getByRole("slider", { name: "Reading progress" });
  await expect(scrubber).toBeHidden();
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "readerToolsVisibility", visible: true }),
  );
  await expect(scrubber).toBeVisible();
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "readerToolsVisibility", visible: false }),
  );
  await expect(scrubber).toBeHidden();
  await clearEvents();
  await page.locator(".reader-scroll").evaluate((el) => {
    el.scrollTop = 80;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect.poll(readEvents).toEqual(["hideReaderChrome"]);
});

test("iOS bars can move to reserved space without changing page geometry or the passage", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 466, height: 678 });
  await stubIOSChrome(page);
  await library(context, [], { kind: "epub" });
  await page.goto(`/#/read/${sourceId}`);
  const shown = page.locator(".doc [data-block]:not(.off-page)");
  await expect(shown.first()).toBeVisible();

  const firstBlock = () => shown.first().getAttribute("data-block");
  const metrics = () =>
    page.locator(".reader-scroll").evaluate((scroll) => {
      const article = scroll.querySelector(".doc")?.getBoundingClientRect();
      const view = scroll.getBoundingClientRect();
      if (!article) throw new Error("Missing chapter");
      return { top: article.top - view.top, height: article.height };
    });
  await page.getByRole("button", { name: "Next page" }).click();
  await expect.poll(firstBlock).not.toBe("p0");
  const passage = await firstBlock();
  const floating = await metrics();

  await page.evaluate(() => window.margent?.setBarsReserved(true));
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect(await metrics()).toEqual(floating);
  expect(await firstBlock()).toBe(passage);

  await page.evaluate(() => window.margent?.setBarsReserved(false));
  await expect.poll(metrics).toEqual(floating);
  expect(await firstBlock()).toBe(passage);
});

test("an iOS fold can move without a resize and keeps the spread clear of an off-center crease", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 678, height: 466 });
  await stubIOSChrome(page, { top: 0, right: 0, bottom: 34, left: 84 });
  await library(context, [], { kind: "epub" });
  await page.goto(`/#/read/${sourceId}`);
  const article = page.locator(".reader-page .doc");
  await expect(article).toBeVisible();
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleSpread" }));
  await expect(article).toHaveAttribute("data-spread", "");
  const edges = () =>
    article.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const bounds = element.getBoundingClientRect();
      const middle = bounds.left + bounds.width / 2;
      const lines = [...range.getClientRects()].filter(
        (r) =>
          r.width > 1 &&
          r.width < bounds.width / 2 &&
          r.top < bounds.bottom &&
          r.bottom > bounds.top,
      );
      return [
        Math.round(Math.max(...lines.filter((r) => r.left < middle).map((r) => r.right))),
        Math.round(Math.min(...lines.filter((r) => r.left > middle).map((r) => r.left))),
      ];
    });
  const flat = await edges();
  // The safe area starts at 84, but the physical fold is at 339.
  await page.evaluate(() => window.margent?.setBarsReserved(true, 104));
  await expect.poll(edges).toEqual([329, 433]);
  await page.evaluate(() => window.margent?.setBarsReserved(true, 150));
  await expect(article).not.toHaveAttribute("data-spread");
  await page.evaluate(() => window.margent?.setBarsReserved(true, 0));
  await expect(article).toHaveAttribute("data-spread", "");
  await expect.poll(edges).toEqual(flat);
});

test("moving the iOS toolbar keeps the start of a scrolling document and the passage farther down", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 466, height: 678 });
  await stubIOSChrome(page, { top: 0, right: 84, bottom: 34, left: 0 });
  await library(context, [], { kind: "epub" });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  await page.evaluate(() => {
    window.margent?.setBarsReserved(true);
    window.margent?.dispatchAction({ type: "setView", view: "scroll" });
  });
  const scroll = page.locator(".reader-scroll");
  await expect(scroll).toHaveAttribute("data-view", "scroll");
  const afterScroll = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  await scroll.evaluate((el) => {
    el.scrollTo(0, 0);
  });
  await afterScroll();
  const top = () => scroll.evaluate((el) => el.scrollTop);
  await expect.poll(top).toBe(0);
  await page.evaluate(() => window.margent?.setBarsReserved(false));
  expect(await top()).toBe(0);

  const passage = page.locator('[data-block="p4"]');
  await passage.evaluate((el) => {
    el.scrollIntoView({ block: "start" });
  });
  await afterScroll();
  const passageTop = () => passage.evaluate((el) => el.getBoundingClientRect().top);
  await expect.poll(passageTop).toBeCloseTo(0, 0);
  await page.evaluate(() => window.margent?.setBarsReserved(true));
  expect(await passageTop()).toBeCloseTo(0, 0);
});

for (const { size, insets } of [
  { size: { width: 466, height: 678 }, insets: { top: 0, right: 84, bottom: 34, left: 0 } },
  { size: { width: 678, height: 466 }, insets: { top: 0, right: 0, bottom: 34, left: 84 } },
]) {
  test(`iOS dialogs stay clear of a system bar beside a ${String(size.width)}px wide page`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize(size);
    await stubIOSChrome(page, insets);
    await library(context, [], {});
    await page.goto("/");
    await expect(page.locator("ul[data-layout]")).toBeVisible();
    await page.evaluate(() => {
      window.margent?.dispatchAction({ type: "openLibrarySettings", section: "models" });
    });
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect
      .poll(async () => {
        const box = await dialog.boundingBox();
        return (
          box !== null &&
          box.x >= insets.left &&
          box.x + box.width <= size.width - insets.right &&
          box.y >= insets.top
        );
      })
      .toBe(true);
  });
}

test("Android __margentMobileChrome bridge synchronizes state, applies --safe-area-* fallbacks to sheets, and reports selection overlays", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.addInitScript(() => {
    const states: unknown[] = [];
    const copied: string[] = [];
    Object.assign(window, {
      __margentMobileStates: states,
      __margentCopied: copied,
      __margentAndroidChrome: true,
      __margentInitialPreferences: {
        systemAccent: { light: "#23684a", dark: "#75c79f" },
      },
      __margentMobile: {
        postMessage: (event: string) =>
          Promise.resolve(
            event !== "authorize" || !document.documentElement.hasAttribute("data-test-offline"),
          ),
        copyText: (text: string) => {
          copied.push(text);
        },
      },
      __margentMobileChrome: {
        postMessage: (msg: unknown) => {
          states.push(msg);
        },
      },
    });
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.style.setProperty("--safe-area-top", "44px");
      document.documentElement.style.setProperty("--safe-area-bottom", "48px");
    });
  });

  const peer = await library(context, [], { kind: "epub" });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  // Web chrome bars are omitted when __margentMobileChrome is present.
  await expect(page.locator("header")).toHaveCount(0);
  await expect(page.locator(".page-foot")).toHaveCount(0);

  // #root honors the CSS --safe-area-* custom properties when WebView omits env(safe-area-inset-*).
  const rootBox = await page.locator("#root").boundingBox();
  if (rootBox === null) throw new Error("Missing #root");
  expect(rootBox.y).toBe(44);
  expect(Math.round(rootBox.y + rootBox.height)).toBe(800 - 48);

  // Selecting text marks overlayOpen = true so native floating bars clear out of the way.
  const visibleBlockId = await page
    .locator(".doc [data-block]:not(.off-page)")
    .first()
    .getAttribute("data-block");
  if (!visibleBlockId) throw new Error("Missing visible block");
  await selectPassage(page, visibleBlockId, 0, 18);
  const selectionToolbar = page.getByRole("toolbar", { name: "Actions for the selection" });
  await expect(selectionToolbar).toBeVisible();

  // Android selection pill renders an opaque high-contrast surface without heavy backdrop-filter
  // blur and includes a Copy button wired to the native clipboard bridge.
  const pillStyle = await selectionToolbar.locator(".margent-android-pill").evaluate((el) => ({
    backdropFilter: getComputedStyle(el).backdropFilter,
    backgroundColor: getComputedStyle(el).backgroundColor,
  }));
  expect(pillStyle.backdropFilter).toBe("none");
  expect(pillStyle.backgroundColor).toContain("0.97");

  await expect
    .poll(() =>
      page.evaluate(() => {
        const list = (
          window as unknown as {
            __margentMobileStates: { screen?: string; overlayOpen?: boolean }[];
          }
        ).__margentMobileStates;
        return list.at(-1)?.overlayOpen ?? false;
      }),
    )
    .toBe(true);

  await selectionToolbar.getByRole("button", { name: "Copy" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __margentCopied: string[] }).__margentCopied),
    )
    .toHaveLength(1);

  // Portaled Settings bottom sheet respects --safe-area-bottom padding so Android nav bars never cover controls.
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges();
    (
      window as unknown as {
        margent?: { dispatchAction?: (action: { type: string }) => void };
      }
    ).margent?.dispatchAction?.({ type: "openLibrarySettings" });
  });
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  const settingsStyle = await settings.evaluate((el) => ({
    backdropFilter: getComputedStyle(el).backdropFilter,
    backgroundColor: getComputedStyle(el).backgroundColor,
  }));
  expect(settingsStyle.backdropFilter).toBe("none");
  expect(settingsStyle.backgroundColor).toContain("0.97");
  const tabPanelPaddingBottom = await settings
    .locator('[role="tabpanel"]')
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
  expect(tabPanelPaddingBottom).toBeGreaterThanOrEqual(48 + 18);

  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-test-offline", "");
  });
  await peer.disconnect();
  await expect(page.getByText("Reading offline", { exact: true })).toBeVisible();
  await selectPassage(page, visibleBlockId, 0, 18);
  await expect(selectionToolbar.getByRole("button")).toHaveCount(1);
  await selectionToolbar.getByRole("button", { name: "Copy" }).click();
  const copied = await page.evaluate(
    () => (window as unknown as { __margentCopied: string[] }).__margentCopied,
  );
  expect(copied).toHaveLength(2);
  expect(copied[1]).toBe(copied[0]);

  const states = await page.evaluate(
    () => (window as unknown as { __margentMobileStates: object[] }).__margentMobileStates,
  );
  expect(states.filter((state) => !("event" in state) && !Check(MobileChromeState, state))).toEqual(
    [],
  );
});

test("Android library recovers from empty filters and carries the query into full text search", async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    Object.assign(window, {
      __margentAndroidChrome: true,
      __margentMobile: { postMessage: () => Promise.resolve(true) },
      __margentMobileChrome: { postMessage: () => undefined },
    });
  });
  await library(context, [], { kind: "epub" });
  await page.goto("/#/");
  const book = page.getByRole("link", { name: "A fixed chapter" });
  await expect(book).toBeVisible();
  const menu = page.getByRole("button", { name: /Actions for/u });
  const bounds = await menu.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(44);
  expect(bounds?.height).toBeGreaterThanOrEqual(44);
  expect(await page.locator("main").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.evaluate(() => {
    window.margent?.dispatchAction({ type: "setLibraryFilter", filter: "docs" });
    window.margent?.dispatchAction({ type: "setLibrarySearch", query: "missing" });
  });
  await expect(book).not.toBeVisible();
  await page.getByRole("button", { name: "Show all sources" }).click();
  await expect(book).toBeVisible();
  await page.evaluate(() => {
    window.margent?.dispatchAction({ type: "openFind", query: "  passage  " });
  });
  await expect(page.getByRole("searchbox")).toHaveValue("passage");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("searchbox")).not.toBeVisible();
  await book.click();
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  const surface = page.locator(".reader-scroll");
  await expect(surface).toHaveAttribute("data-view", "pages");
  const margins = await surface.evaluate((el) => {
    const article = el.querySelector("article.doc");
    if (!article) throw new Error("Missing chapter");
    const page = article.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { top: page.top - box.top, bottom: box.bottom - page.bottom };
  });
  expect(margins.top).toBeLessThanOrEqual(32);
  expect(margins.bottom).toBeGreaterThanOrEqual(12);
  expect(margins.bottom).toBeLessThan(64);
});
