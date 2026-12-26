import { expect, test, type Page } from "@playwright/test";
import type { Block, Chapter, Patch, ReadingViewBlock } from "@margent/document";
import {
  header,
  showReaderTools,
  inserted,
  library,
  passage,
  rewritten,
  sourceId,
} from "./library.js";

const words = (count: number, seed: number): string =>
  Array.from({ length: count }, (_, index) => `word${String((index * 7 + seed) % 97)}`).join(" ");

/** A chapter with headings, paragraphs of many lengths, a list, a code listing, and a long table. */
function bookChapter(id = "chapter"): Chapter {
  const blocks: Block[] = [];
  for (let section = 0; section < 6; section += 1) {
    blocks.push({
      type: "heading",
      id: `h${String(section)}`,
      level: 2,
      content: [{ type: "text", text: `Section ${String(section)} ${words(4, section)}` }],
    });
    for (let index = 0; index < 5; index += 1) {
      const n = section * 5 + index;
      blocks.push({
        type: "paragraph",
        id: `p${String(n)}`,
        content: [
          {
            type: "text",
            text: `${String(n)}. The reader follows a passage. ${words(20 + ((n * 37) % 140), n)}`,
          },
        ],
      });
    }
    if (section === 2) {
      blocks.push({
        type: "table",
        id: "table",
        headerRows: 1,
        rows: Array.from({ length: 40 }, (_, row) => [
          { content: [{ type: "text", text: `Row ${String(row)}` }] },
          { content: [{ type: "text", text: words(6, row) }] },
        ]),
      });
    }
    if (section === 3) {
      blocks.push({
        type: "codeListing",
        id: "code",
        language: "rust",
        code: Array.from(
          { length: 30 },
          (_, line) => `let value${String(line)} = ${String(line)};`,
        ).join("\n"),
      });
      blocks.push({
        type: "list",
        id: "list",
        ordered: false,
        items: Array.from({ length: 6 }, (_, item) => ({
          blocks: [
            {
              type: "paragraph" as const,
              id: `li${String(item)}`,
              content: [{ type: "text" as const, text: words(30, item) }],
            },
          ],
        })),
      });
    }
  }
  return { id, title: "A paginated chapter", blocks };
}

async function openPages(page: Page, textSize: number, firstBlock = "h0") {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator(`[data-block="${firstBlock}"]`)).toBeAttached();
  await page.evaluate(
    (size) => window.margent?.preferencesChanged({ view: "pages", textSize: size }),
    textSize,
  );
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
  await expect(page.locator(".page-foot")).toContainText("Page 1 of about");
}

interface PageLines {
  /** Every line of running text on the page that is fully visible: its leaf and index. */
  readonly visible: { readonly leaf: string; readonly line: number; readonly count: number }[];
  /** Lines that cross an edge of the page. */
  readonly partial: string[];
  /** The leaves whose lines the page divides, with the number of their lines on the page. */
  readonly parts: { readonly leaf: string; readonly lines: number; readonly count: number }[];
  /** Whether the last content of the page is a heading. */
  readonly endsWithHeading: boolean;
  /** Table rows on the page that are cut by an edge. */
  readonly cutRows: number;
  /** Items without boxes that are not on the page. */
  readonly displayedOffPage: number;
}

/** Reads the lines of the current page from WebKit's layout. */
function readPage(page: Page): Promise<PageLines> {
  return page.evaluate(() => {
    const article = document.querySelector<HTMLElement>(".doc");
    if (article === null) throw new Error("No chapter");
    const band = article.getBoundingClientRect();
    const skip = "button, .code-language, .rewrite-header, .patch-comparison, summary, table";
    const visible: PageLines["visible"] = [];
    const partial: string[] = [];
    const parts: PageLines["parts"] = [];
    let last: { bottom: number; heading: boolean } | undefined;
    for (const leaf of article.querySelectorAll<HTMLElement>("[data-leaf], .chapter-title")) {
      const id = leaf.dataset["block"] ?? "title";
      const boxes: { top: number; bottom: number }[] = [];
      const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (node.parentElement?.closest(skip)) continue;
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width === 0 || rect.height === 0) continue;
          const center = (rect.top + rect.bottom) / 2;
          const line = boxes.find((box) => center >= box.top && center <= box.bottom);
          if (line === undefined) boxes.push({ top: rect.top, bottom: rect.bottom });
          else {
            line.top = Math.min(line.top, rect.top);
            line.bottom = Math.max(line.bottom, rect.bottom);
          }
        }
      }
      boxes.sort((a, b) => a.top - b.top);
      let shown = 0;
      for (const [index, box] of boxes.entries()) {
        const inside = box.top >= band.top - 0.5 && box.bottom <= band.bottom + 0.5;
        const outside = box.bottom <= band.top + 0.5 || box.top >= band.bottom - 0.5;
        if (inside) {
          visible.push({ leaf: id, line: index, count: boxes.length });
          shown += 1;
          const heading = /^H[1-6]$/.test(leaf.tagName);
          if (last === undefined || box.bottom >= last.bottom)
            last = { bottom: box.bottom, heading };
        } else if (!outside) partial.push(`${id}:${String(index)}`);
      }
      if (shown > 0 && shown < boxes.length)
        parts.push({ leaf: id, lines: shown, count: boxes.length });
    }
    let cutRows = 0;
    for (const row of article.querySelectorAll("tr")) {
      const rect = row.getBoundingClientRect();
      if (rect.height === 0) continue;
      const crosses =
        (rect.top < band.top - 0.5 && rect.bottom > band.top + 0.5) ||
        (rect.top < band.bottom - 0.5 && rect.bottom > band.bottom + 0.5);
      if (crosses) cutRows += 1;
    }
    let displayedOffPage = 0;
    for (const child of article.children) {
      if (!(child instanceof HTMLElement) || child.hasAttribute("popover")) continue;
      const rect = child.getBoundingClientRect();
      const boxes = child.getClientRects().length;
      if (boxes > 0 && (rect.bottom <= band.top || rect.top >= band.bottom)) displayedOffPage += 1;
    }
    return {
      visible,
      partial,
      parts,
      endsWithHeading: last?.heading ?? false,
      cutRows,
      displayedOffPage,
    };
  });
}

async function openSpread(page: Page) {
  await showReaderTools(page);
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await page.getByRole("switch", { name: "Two pages" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader-page .doc")).toHaveAttribute("data-spread", "");
}

/** Waits until the page is laid out again after the browser reports the new height of a block. */
function settled(page: Page): Promise<unknown> {
  return page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function turn(page: Page) {
  const label = await page.locator(".page-foot p").textContent();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".page-foot p")).not.toHaveText(label ?? "");
}

async function lastPage(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const next = document.querySelector<HTMLButtonElement>(".page-foot button:last-of-type");
    return next?.dataset["last"] === "true";
  });
}

for (const { name, width, size } of [
  { name: "wide at 18 px", width: 1400, size: 18 },
  { name: "wide at 32 px", width: 1400, size: 32 },
  { name: "narrow at 18 px", width: 720, size: 18 },
  { name: "narrow at 32 px", width: 720, size: 32 },
]) {
  test(`every line is shown on exactly one page and the break rules hold, ${name}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await library(context, [], { kind: "epub", chapter: bookChapter() });
    await openPages(page, size);
    const seen = new Map<string, number[]>();
    for (let index = 0; index < 400; index += 1) {
      const lines = await readPage(page);
      expect(lines.partial, `page ${String(index + 1)}`).toEqual([]);
      expect(lines.cutRows, `page ${String(index + 1)}`).toBe(0);
      expect(lines.displayedOffPage, `page ${String(index + 1)}`).toBe(0);
      for (const part of lines.parts) {
        expect(part.lines, `${part.leaf} on page ${String(index + 1)}`).toBeGreaterThanOrEqual(2);
      }
      for (const line of lines.visible) {
        const counts = seen.get(line.leaf) ?? new Array<number>(line.count).fill(0);
        counts[line.line] = (counts[line.line] ?? 0) + 1;
        seen.set(line.leaf, counts);
      }
      if (await lastPage(page)) break;
      expect(lines.endsWithHeading, `page ${String(index + 1)}`).toBe(false);
      await turn(page);
    }
    const chapter = bookChapter();
    const leaves = chapter.blocks.flatMap((block) =>
      block.type === "list"
        ? block.items.flatMap((item) => item.blocks.map((b) => b.id))
        : [block.id],
    );
    for (const leaf of leaves.filter((id) => id !== "table")) {
      const counts = seen.get(leaf);
      expect(counts, leaf).toBeDefined();
      expect(
        counts?.every((count) => count === 1),
        `${leaf}: ${JSON.stringify(counts)}`,
      ).toBe(true);
    }
  });
}

test("a change above the page leaves its lines where they are", async ({ page, context }) => {
  const peer = await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);
  await turn(page);
  await turn(page);
  const snapshot = () =>
    page.evaluate(() => {
      const article = document.querySelector<HTMLElement>(".doc");
      const top = article?.getBoundingClientRect().top ?? 0;
      return [...(article?.querySelectorAll<HTMLElement>("[data-leaf]") ?? [])]
        .filter((leaf) => leaf.getClientRects().length > 0)
        .map(
          (leaf) =>
            `${leaf.dataset["block"] ?? ""}@${String(Math.round(leaf.getBoundingClientRect().top - top))}`,
        );
    });
  const before = await snapshot();
  const shownBefore = await readPage(page);
  expect(peer.apply({ operations: [{ type: "add", patch: inserted("above", "p1") }] }).ok).toBe(
    true,
  );
  await expect(page.locator('[data-patch="above"]').first()).toBeAttached();
  expect(await snapshot()).toEqual(before);
  expect((await readPage(page)).visible).toEqual(shownBefore.visible);
  expect(
    peer.apply({ operations: [{ type: "add", patch: rewritten("above-rewrite", "p2") }] }).ok,
  ).toBe(true);
  await expect(page.locator('[data-patch="above-rewrite"]').first()).toBeAttached();
  expect(await snapshot()).toEqual(before);
});

test("a change on the page keeps its start and leaves the pages before unchanged", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);
  const pages = [await readPage(page)];
  await turn(page);
  pages.push(await readPage(page));
  await turn(page);
  const current = await readPage(page);
  const first = current.visible[0];
  const target = current.visible.at(-1)?.leaf;
  if (first === undefined || target === undefined) throw new Error("The page shows no line");
  expect(peer.apply({ operations: [{ type: "add", patch: inserted("on-page", target) }] }).ok).toBe(
    true,
  );
  await expect(page.locator('[data-patch="on-page"]').first()).toBeAttached();
  expect((await readPage(page)).visible[0]).toEqual(first);
  await expect(page.locator(".page-foot p")).toContainText("Page 3 of about");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".page-foot p")).toContainText("Page 2 of about");
  expect((await readPage(page)).visible).toEqual(pages[1]?.visible);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".page-foot p")).toContainText("Page 1 of about");
  expect((await readPage(page)).visible).toEqual(pages[0]?.visible);
});

test("switching views keeps the passage at the top", async ({ page, context }) => {
  await library(context, [], { kind: "epub", chapter: bookChapter() });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="h0"]')).toBeAttached();
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  await expect(page.locator('[data-block="p12"]')).toBeVisible();
  await page.locator('[data-block="p12"]').evaluate((element) => {
    const container = element.closest(".reader-scroll");
    if (container === null) throw new Error("No scroll container");
    container.scrollTop +=
      element.getBoundingClientRect().top - container.getBoundingClientRect().top;
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "pages" }));
  await expect(page.locator(".page-foot")).toBeAttached();
  const first = (await readPage(page)).visible[0];
  expect(first?.leaf).toBe("p12");
  await turn(page);
  const second = await page
    .locator(".doc > [data-block]:not(.off-page)")
    .first()
    .getAttribute("data-block");
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  const top = await page.evaluate(() => {
    const container = document.querySelector(".reader-scroll");
    const bounds = container?.getBoundingClientRect();
    if (bounds === undefined) return undefined;
    const leaves = [...document.querySelectorAll<HTMLElement>(".doc [data-leaf]")];
    return leaves.find((leaf) => leaf.getBoundingClientRect().bottom > bounds.top + 4)?.dataset[
      "block"
    ];
  });
  expect(top).toBe(second);
});

test("a selection extended across a turn is one range of one block", async ({ page, context }) => {
  await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 32);
  // Turn until a page ends inside a paragraph.
  let divided: { leaf: string; lines: number; count: number } | undefined;
  for (let index = 0; index < 40 && divided === undefined; index += 1) {
    const lines = await readPage(page);
    const lastLine = lines.visible.at(-1);
    divided = lines.parts.find((part) => part.leaf === lastLine?.leaf && part.leaf.startsWith("p"));
    if (divided === undefined) await turn(page);
  }
  if (divided === undefined) throw new Error("No page divides a paragraph");
  const leaf = page.locator(`[data-block="${divided.leaf}"]`);
  // Start the selection on the last visible line, turn, and extend it on the next page.
  const start = await page.evaluate(() => {
    const band = document.querySelector(".doc")?.getBoundingClientRect();
    if (band === undefined) throw new Error("No page");
    return { x: band.left + 40, y: band.bottom - 12 };
  });
  await page.mouse.click(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 120, start.y, { steps: 4 });
  await page.mouse.up();
  await page.locator(".page-edge.right-0").click();
  const next = await page.evaluate(() => {
    const band = document.querySelector(".doc")?.getBoundingClientRect();
    if (band === undefined) throw new Error("No page");
    return { x: band.left + 200, y: band.top + 12 };
  });
  await page.keyboard.down("Shift");
  await page.mouse.click(next.x, next.y);
  await page.keyboard.up("Shift");
  const selected = await page.evaluate(() => {
    const selection = window.getSelection();
    if (selection === null || selection.rangeCount === 0) return undefined;
    const range = selection.getRangeAt(0);
    const leafOf = (node: Node) =>
      (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-leaf]")
        ?.dataset["block"];
    return {
      start: leafOf(range.startContainer),
      end: leafOf(range.endContainer),
      text: selection.toString(),
    };
  });
  expect(selected?.start).toBe(divided.leaf);
  expect(selected?.end).toBe(divided.leaf);
  await expect(page.getByRole("toolbar")).toBeVisible();
  await expect(leaf).toBeAttached();
});

test("the edges, the foot, the keys, and the wheel turn pages, across chapters", async ({
  page,
  context,
}) => {
  await library(context, [], {
    kind: "epub",
    chapter: bookChapter(),
    otherChapters: [
      {
        id: "second",
        title: "A second chapter",
        blocks: [{ type: "paragraph", id: "s0", content: [{ type: "text", text: passage }] }],
      },
    ],
  });
  await openPages(page, 18);
  const label = page.locator(".page-foot p");
  await page.locator(".page-edge.right-0").click();
  await expect(label).toContainText("Page 2 of about");
  await page.getByRole("button", { name: "Next page" }).last().click();
  await expect(label).toContainText("Page 3 of about");
  await page.keyboard.press("PageDown");
  await expect(label).toContainText("Page 4 of about");
  await page.keyboard.press("ArrowLeft");
  await expect(label).toContainText("Page 3 of about");
  await page.locator(".page-edge.left-0").click();
  await expect(label).toContainText("Page 2 of about");
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, 120);
  await expect(label).toContainText("Page 3 of about");
  // Past the chapter's last page, the next chapter opens at its first page.
  for (
    let index = 0;
    index < 100 && !(await page.locator('[data-block="s0"]').isVisible());
    index += 1
  ) {
    await page.keyboard.press("ArrowRight");
  }
  await expect(page.locator('[data-block="s0"]')).toBeVisible();
  // Back from its first page, the previous chapter opens at its last page.
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-block="s0"]')).not.toBeAttached();
  const lines = await readPage(page);
  const chapter = bookChapter();
  const lastLeaf = chapter.blocks.at(-1)?.id;
  expect(lines.visible.at(-1)?.leaf).toBe(lastLeaf);
});

/** Selects characters `start` to `end` of a paragraph's text. */
async function select(page: Page, blockId: string, start: number, end: number) {
  await page.locator(`[data-block="${blockId}"]`).evaluate(
    (element, [from, to]) => {
      const text = element.firstChild;
      if (text === null) throw new Error("No text");
      const range = document.createRange();
      range.setStart(text, from ?? 0);
      range.setEnd(text, to ?? 0);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    },
    [start, end],
  );
}

/** The leaves the page shows and the screen position of each, relative to the page. */
function lineTops(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const article = document.querySelector<HTMLElement>(".doc");
    const top = article?.getBoundingClientRect().top ?? 0;
    return [...(article?.querySelectorAll<HTMLElement>("[data-leaf]") ?? [])]
      .filter((leaf) => leaf.getClientRects().length > 0)
      .map(
        (leaf) =>
          `${leaf.dataset["block"] ?? ""}@${String(Math.round(leaf.getBoundingClientRect().top - top))}`,
      );
  });
}

test("streamed output lays out only the page it is on and leaves other pages alone", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);
  await turn(page);
  const shown = await readPage(page);
  // A paragraph that the page shows whole.
  const whole = shown.visible.find(
    (line) =>
      line.line === 0 &&
      line.leaf.startsWith("p") &&
      shown.visible.filter((other) => other.leaf === line.leaf).length === line.count,
  );
  if (whole === undefined) throw new Error("The page shows no whole paragraph");
  const prefix = `${whole.leaf.slice(1)}. `.length;
  await select(page, whole.leaf, prefix, prefix + "The reader follows a passage".length);
  await page.getByRole("button", { name: "Background", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (request === undefined) throw new Error("No operation was requested");
  const first = (await readPage(page)).visible[0];
  const operation = peer.operation("op1", request);
  operation.start("insertBlocks", 120);
  await expect(page.locator(".inserted-block.streaming")).toHaveCount(1);
  const portions = [
    "The passage belongs to a tradition ",
    "of observational writing. ",
    "Each remark is kept beside the words it describes, ",
    "so that a reader can compare them.",
  ];
  for (const portion of portions) {
    operation.output(portion);
    await expect(page.locator(".inserted-block.streaming")).toContainText(portion.trim());
    const lines = await readPage(page);
    expect(lines.displayedOffPage).toBe(0);
    expect(lines.partial).toEqual([]);
    expect(lines.visible[0]).toEqual(first);
  }

  // Output into a block on the page before leaves this page as it is.
  await turn(page);
  const before = await lineTops(page);
  for (const portion of [" Later writers ", "adopted the same habit ", "and kept it."]) {
    operation.output(portion);
    await expect(page.locator(".inserted-block.streaming")).toContainText(portion.trim());
    expect(await lineTops(page)).toEqual(before);
    expect((await readPage(page)).displayedOffPage).toBe(0);
  }
});

test("a drag below the page's last line selects no line the page hides", async ({
  page,
  context,
}) => {
  await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 32);
  for (let index = 0; index < 40; index += 1) {
    const lines = await readPage(page);
    const last = lines.visible.at(-1);
    if (lines.parts.some((part) => part.leaf === last?.leaf)) break;
    await turn(page);
  }
  const band = await page.evaluate(() => {
    const rect = document.querySelector(".doc")?.getBoundingClientRect();
    if (rect === undefined) throw new Error("No page");
    return { left: rect.left, top: rect.top, bottom: rect.bottom };
  });
  await page.mouse.move(band.left + 60, band.bottom - 60);
  await page.mouse.down();
  await page.mouse.move(band.left + 200, band.bottom + 30, { steps: 8 });
  await page.mouse.up();
  // The browser dispatches selectionchange after the mouse event that updates the selection.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const selection = window.getSelection();
        if (selection === null || selection.isCollapsed || selection.rangeCount === 0)
          return Infinity;
        // The selected text has geometry even when WebKit gives its collapsed endpoint no box.
        const lines = [...selection.getRangeAt(0).getClientRects()].filter(
          (rect) => rect.width > 0 && rect.height > 0,
        );
        return lines.length === 0 ? Infinity : Math.max(...lines.map((line) => line.bottom));
      }),
    )
    .toBeLessThanOrEqual(band.bottom + 0.5);
});

/** The page number the foot shows. */
async function pageNumber(page: Page): Promise<number> {
  const text = (await page.locator(".page-foot p").textContent()) ?? "";
  return Number(/Page (\d+)/.exec(text)?.[1]);
}

test("turning across a chapter end counts on and returns to the page the reader left", async ({
  page,
  context,
}) => {
  await library(context, [], {
    kind: "epub",
    chapter: bookChapter(),
    otherChapters: [
      {
        id: "second",
        title: "A second chapter",
        blocks: [{ type: "paragraph", id: "s0", content: [{ type: "text", text: passage }] }],
      },
    ],
  });
  // The pages start from a reading position in the middle of the chapter.
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="h0"]')).toBeAttached();
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  await expect(page.locator('[data-block="p12"]')).toBeVisible();
  await page.locator('[data-block="p12"]').evaluate((element) => {
    const container = element.closest(".reader-scroll");
    if (container === null) throw new Error("No scroll container");
    container.scrollTop +=
      element.getBoundingClientRect().top - container.getBoundingClientRect().top + 40;
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "pages" }));
  await expect(page.locator(".page-foot")).toBeAttached();
  while (!(await lastPage(page))) await turn(page);
  const last = await readPage(page);
  const number = await pageNumber(page);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-block="s0"]')).toBeVisible();
  expect(await pageNumber(page)).toBe(number + 1);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-block="s0"]')).not.toBeAttached();
  expect(await pageNumber(page)).toBe(number);
  expect((await readPage(page)).visible).toEqual(last.visible);
});

test("switching views inside inserted content keeps that passage at the top", async ({
  page,
  context,
}) => {
  await library(context, [inserted("answer", "p3", passage.repeat(40))], {
    kind: "epub",
    chapter: bookChapter(),
  });
  await openPages(page, 18);
  /** The leaf and text offset of the first character of the topmost line in view. */
  const atTop = () =>
    page.evaluate(() => {
      const paged = document.querySelector(".reader-scroll[data-view='pages']") !== null;
      const area = (
        paged ? document.querySelector(".doc") : document.querySelector(".reader-scroll")
      )?.getBoundingClientRect();
      if (area === undefined) return undefined;
      let best: DOMRect | undefined;
      const range = document.createRange();
      for (const leaf of document.querySelectorAll<HTMLElement>(".doc [data-leaf]")) {
        const walker = document.createTreeWalker(leaf, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) {
            if (rect.height === 0 || rect.top < area.top - 1 || rect.top > area.bottom) continue;
            if (
              best === undefined ||
              rect.top < best.top - 1 ||
              (Math.abs(rect.top - best.top) <= 1 && rect.left < best.left)
            )
              best = rect;
          }
        }
      }
      if (best === undefined) return undefined;
      const caret = document.caretPositionFromPoint(best.left + 2, (best.top + best.bottom) / 2);
      const node = caret?.offsetNode;
      const leaf = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(
        "[data-leaf]",
      );
      if (caret === null || node === undefined || leaf === null || leaf === undefined)
        return undefined;
      const before = document.createRange();
      before.setStart(leaf, 0);
      before.setEnd(node, caret.offset);
      return { leaf: leaf.dataset["block"], offset: before.toString().length };
    });
  // Turn until a page begins inside the inserted answer, below its first line.
  let start: { leaf: string | undefined; offset: number } | undefined;
  for (let index = 0; index < 20; index += 1) {
    start = await atTop();
    if (start?.leaf === "answer-text" && start.offset > 0) break;
    await turn(page);
  }
  expect(start?.leaf).toBe("answer-text");
  expect(start?.offset ?? 0).toBeGreaterThan(0);
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  // The scroll view settles once the blocks around the passage are laid out.
  await expect
    .poll(async () => {
      const top = await atTop();
      return top?.leaf === "answer-text" ? Math.abs(top.offset - (start?.offset ?? 0)) : Infinity;
    })
    .toBeLessThan(40);
});

for (const [where, order] of [
  ["below its first line", "together"],
  ["at its first line", "together"],
  ["below its first line", "answer first"],
  ["at its first line", "answer first"],
] as const) {
  test(`a page that begins in a streamed answer, ${where}, keeps its start as the answer grows and ends, ${order}`, async ({
    page,
    context,
  }) => {
    const peer = await library(context, [], { kind: "epub", chapter: bookChapter() });
    await openPages(page, 18);
    const prefix = "0. ".length;
    await select(page, "p0", prefix, prefix + "The reader follows a passage".length);
    await page.getByRole("button", { name: "Background", exact: true }).click();
    await expect.poll(() => peer.operationRequests.length).toBe(1);
    const request = peer.operationRequests[0];
    if (request === undefined) throw new Error("No operation was requested");
    const operation = peer.operation("op1", request);
    operation.start("insertBlocks", 400);
    const sentence =
      "Each remark is kept beside the words it describes, so a reader can compare them. ";
    let text = "";
    // Keep the answer longer than a full page even at the widest reading measure.
    for (let index = 0; index < 48; index += 1) {
      operation.output(sentence);
      text += sentence;
    }
    const streaming = page.locator(".inserted-block.streaming");
    await expect(streaming).toContainText(text.trim());
    /** The page's first line, when it lies in the inserted answer. */
    const firstInAnswer = async () => {
      const lines = await readPage(page);
      const first = lines.visible[0];
      if (first === undefined || first.leaf === "title") return undefined;
      const inAnswer = await page
        .locator(`[data-block="${first.leaf}"]`)
        .evaluate((element) => element.closest(".inserted-block") !== null);
      return inAnswer ? first.line : undefined;
    };
    let line: number | undefined;
    if (where === "below its first line") {
      for (let index = 0; index < 10 && (line === undefined || line === 0); index += 1) {
        await turn(page);
        line = await firstInAnswer();
      }
      expect(line).toBeGreaterThan(0);
    } else {
      // The scrolling view puts the answer's top at the top, and the page begins there.
      await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
      await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
      await page.locator(".inserted-block.streaming").evaluate((element) => {
        element.scrollIntoView({ block: "start" });
      });
      await page.evaluate(() => window.margent?.preferencesChanged({ view: "pages" }));
      await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
      line = 0;
      await expect.poll(firstInAnswer).toBe(line);
    }
    const number = await pageNumber(page);
    for (let index = 0; index < 6; index += 1) {
      operation.output(sentence);
      text += sentence;
    }
    await expect(streaming).toContainText(text.trim());
    await expect.poll(firstInAnswer).toBe(line);
    const answer: Patch = {
      id: "answer",
      anchor: request.selection.anchor,
      author: "agent",
      trigger: { kind: "readerAction" },
      pinned: false,
      enabled: true,
      createdAt: 2,
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [
        {
          type: "callout",
          id: "answer.answer",
          blocks: [
            { type: "paragraph", id: "answer.0", content: [{ type: "text", text: text.trim() }] },
          ],
        },
      ],
    };
    const transaction = { operations: [{ type: "add" as const, patch: answer }] };
    if (order === "together") {
      operation.end({ kind: "committed", epoch: "test", sequence: 1 }, transaction);
    } else {
      // The committed answer is shown beside the provisional one before the stream ends.
      peer.apply(transaction);
      await expect(page.locator('[data-block="answer.0"]')).toBeAttached();
      await expect(page.locator(".inserted-block.streaming")).toHaveCount(1);
      operation.end({ kind: "committed", epoch: "test", sequence: 1 });
    }
    await expect(page.locator(".inserted-block.streaming")).toHaveCount(0);
    await expect(page.locator('[data-block="answer.0"]')).toBeAttached();
    expect(await firstInAnswer()).toBe(line);
    expect(await pageNumber(page)).toBe(number);
  });
}

/**
 * The text of the first table row at the top of the view: on a page, the first row that begins
 * on it; when scrolling, the first row that reaches below the view's top edge.
 */
function firstRowAtTop(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const container = document.querySelector<HTMLElement>(".reader-scroll");
    const article = document.querySelector<HTMLElement>(".doc");
    if (container === null || article === null) return undefined;
    const pages = container.dataset["view"] === "pages";
    const top = pages ? article.getBoundingClientRect().top : container.getBoundingClientRect().top;
    const rows = [...article.querySelectorAll<HTMLElement>("tr")].filter(
      (row) => row.getClientRects().length > 0,
    );
    return rows
      .find((row) =>
        pages
          ? row.getBoundingClientRect().top >= top - 0.5
          : row.getBoundingClientRect().bottom > top + 4,
      )
      ?.querySelector("td, th")
      ?.textContent.trim();
  });
}

test("a page that continues a table keeps its row across view switches", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 32);
  const continues = () =>
    page.evaluate(() => {
      const table = document.querySelector<HTMLElement>('[data-block="table"]');
      const article = document.querySelector<HTMLElement>(".doc");
      if (table === null || article === null || table.getClientRects().length === 0) return false;
      return table.getBoundingClientRect().top < article.getBoundingClientRect().top - 1;
    });
  for (let index = 0; index < 60 && !(await continues()); index += 1) await turn(page);
  expect(await continues()).toBe(true);
  const row = await firstRowAtTop(page);
  expect(row).toMatch(/^Row [1-9]/u);

  await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  // The scrolling view settles its position once the heights around it are estimated.
  await expect.poll(() => firstRowAtTop(page)).toBe(row);
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "pages" }));
  await expect(page.locator(".page-foot")).toBeAttached();
  await expect.poll(() => firstRowAtTop(page)).toBe(row);
});

test("a table row taller than the page is read across pages, and turning moves past it", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 720, height: 900 });
  await library(context, [], {
    kind: "epub",
    chapter: {
      id: "chapter",
      title: "A tall row",
      blocks: [
        { type: "paragraph", id: "before", content: [{ type: "text", text: words(40, 1) }] },
        {
          type: "table",
          id: "tall",
          headerRows: 0,
          rows: [
            [
              { content: [{ type: "text", text: words(1500, 2) }] },
              { content: [{ type: "text", text: "A short cell" }] },
            ],
            [
              { content: [{ type: "text", text: "Row after" }] },
              { content: [{ type: "text", text: words(4, 3) }] },
            ],
          ],
        },
        { type: "paragraph", id: "after", content: [{ type: "text", text: words(40, 4) }] },
      ],
    },
  });
  await openPages(page, 18, "before");
  const tableTop = () =>
    page.evaluate(() => {
      const table = document.querySelector<HTMLElement>('[data-block="tall"]');
      const article = document.querySelector<HTMLElement>(".doc");
      if (table === null || article === null || table.getClientRects().length === 0)
        return undefined;
      return table.getBoundingClientRect().top - article.getBoundingClientRect().top;
    });
  const tops: number[] = [];
  for (
    let index = 0;
    index < 40 && !(await readPage(page)).visible.some((line) => line.leaf === "after");
    index += 1
  ) {
    const top = await tableTop();
    if (top !== undefined) tops.push(top);
    await turn(page);
  }
  expect((await readPage(page)).visible.some((line) => line.leaf === "after")).toBe(true);
  // Every turn showed a later part of the row.
  expect(tops.length).toBeGreaterThan(2);
  for (let index = 1; index < tops.length; index += 1) {
    expect(tops[index] ?? 0).toBeLessThan(tops[index - 1] ?? 0);
  }
});

test("a page repaginates when an image on it loads, and no line is skipped", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const paragraphs: Block[] = Array.from({ length: 14 }, (_, index) => ({
    type: "paragraph",
    id: `q${String(index)}`,
    content: [{ type: "text", text: `${String(index)}. ${words(30 + index * 9, index)}` }],
  }));
  const chapter: Chapter = {
    id: "chapter",
    title: "A late image",
    blocks: [
      ...paragraphs.slice(0, 1),
      { type: "figure", id: "late", asset: "late.svg", alt: "A tall diagram", caption: [] },
      ...paragraphs.slice(1),
    ],
  };
  await library(context, [], { kind: "epub", chapter });
  let release: () => void = () => undefined;
  const loaded = new Promise<void>((resolve) => {
    release = resolve;
  });
  await context.route("**/assets/late.svg", async (route) => {
    await loaded;
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="420"><rect width="400" height="420" fill="#3b98a1"/></svg>',
    });
  });
  await openPages(page, 18, "q0");
  release();
  await expect
    .poll(() =>
      page
        .locator('[data-block="late"] img')
        .evaluate((image: HTMLImageElement) => image.complete && image.naturalHeight > 0),
    )
    .toBe(true);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const seen = new Map<string, number[]>();
  for (let index = 0; index < 40; index += 1) {
    const lines = await readPage(page);
    expect(lines.partial, `page ${String(index + 1)}`).toEqual([]);
    for (const line of lines.visible) {
      const counts = seen.get(line.leaf) ?? new Array<number>(line.count).fill(0);
      counts[line.line] = (counts[line.line] ?? 0) + 1;
      seen.set(line.leaf, counts);
    }
    if (await lastPage(page)) break;
    await turn(page);
  }
  for (const { id } of paragraphs) {
    const counts = seen.get(id);
    expect(
      counts?.every((count) => count === 1),
      `${id}: ${JSON.stringify(counts)}`,
    ).toBe(true);
  }
});

test("the wheel scrolls a wide code listing sideways and leaves the page where it is", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await library(context, [], {
    kind: "epub",
    chapter: {
      id: "chapter",
      title: "A wide listing",
      blocks: [
        {
          type: "codeListing",
          id: "wide",
          language: "rust",
          code: Array.from(
            { length: 6 },
            (_, line) => `let value${String(line)} = "${"x".repeat(400)}";`,
          ).join("\n"),
        },
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "paragraph" as const,
          id: `w${String(index)}`,
          content: [{ type: "text" as const, text: words(120, index) }],
        })),
      ],
    },
  });
  await openPages(page, 18, "wide");
  const label = page.locator(".page-foot p");
  const listing = page.locator('[data-block="wide"] pre').first();
  const box = await listing.boundingBox();
  if (box === null) throw new Error("The listing is not displayed");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(240, 0);
  await expect.poll(() => listing.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  await expect(label).toContainText("Page 1 of about");
  // Along the direction in which the listing does not scroll, the wheel turns the page.
  await page.mouse.wheel(0, 120);
  await expect(label).toContainText("Page 2 of about");
});

test("a heading followed by a figure taller than the rest of its page does not repeat the page", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await library(context, [], {
    kind: "epub",
    chapter: {
      id: "chapter",
      title: "A tall figure",
      blocks: [
        { type: "paragraph", id: "intro", content: [{ type: "text", text: words(40, 1) }] },
        { type: "heading", id: "figures", level: 2, content: [{ type: "text", text: "Figures" }] },
        {
          type: "figure",
          id: "tall",
          asset: "tall.svg",
          alt: "A tall diagram",
          caption: [{ type: "text", text: "A diagram as tall as the page allows" }],
        },
        { type: "paragraph", id: "after", content: [{ type: "text", text: words(40, 2) }] },
      ],
    },
  });
  await context.route("**/assets/tall.svg", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="2000"><rect width="400" height="2000" fill="#3b98a1"/></svg>',
    }),
  );
  await openPages(page, 18, "intro");
  const starts: string[] = [];
  for (
    let index = 0;
    index < 10 && !(await readPage(page)).visible.some((line) => line.leaf === "after");
    index += 1
  ) {
    starts.push(JSON.stringify((await readPage(page)).visible[0] ?? null));
    await turn(page);
  }
  expect((await readPage(page)).visible.some((line) => line.leaf === "after")).toBe(true);
  // No page was shown twice on the way.
  expect(new Set(starts).size).toBe(starts.length);
});

/**
 * How many times each line of the open comparison's two texts was shown whole on the pages from
 * the current one to the chapter's last, how often an edge cut a line, and how full each page
 * before the last was.
 */
async function readComparison(page: Page) {
  const fills: number[] = [];
  const shown = new Map<string, number[]>();
  let cut = 0;
  for (let index = 0; index < 40; index += 1) {
    const state = await page.evaluate(() => {
      const article = document.querySelector<HTMLElement>(".doc");
      if (article === null) throw new Error("No chapter");
      const band = article.getBoundingClientRect();
      const height = Number.parseFloat(article.style.getPropertyValue("--page-height"));
      const texts = [".comparison-source", ".comparison-rewrite"].map((name) => {
        const element = article.querySelector(name);
        const tops = new Map<number, DOMRect>();
        if (element !== null) {
          const range = document.createRange();
          range.selectNodeContents(element);
          for (const box of range.getClientRects())
            if (box.width > 0 && box.height > 0) tops.set(Math.round(box.top), box);
        }
        const lines = [...tops.values()].sort((a, b) => a.top - b.top);
        // Half of the leading may differ between the two typefaces, so an edge can graze the
        // empty part of a line box without touching its glyphs.
        const slack = (box: DOMRect) => box.height * 0.15 + 0.5;
        return {
          name,
          lines: lines.map(
            (box) => box.top >= band.top - slack(box) && box.bottom <= band.bottom + slack(box),
          ),
          cut: lines.filter(
            (box) =>
              (box.top < band.top - slack(box) && box.bottom > band.top + slack(box)) ||
              (box.top < band.bottom - slack(box) && box.bottom > band.bottom + slack(box)),
          ).length,
        };
      });
      return { fill: band.height / height, texts };
    });
    for (const text of state.texts) {
      cut += text.cut;
      if (text.lines.length === 0) continue;
      const counts = shown.get(text.name) ?? new Array<number>(text.lines.length).fill(0);
      shown.set(
        text.name,
        counts.map((count, line) => count + (text.lines[line] === true ? 1 : 0)),
      );
    }
    if (await lastPage(page)) break;
    fills.push(state.fill);
    await turn(page);
  }
  return { fills, shown, cut };
}

for (const { name, count, width, nested } of [
  { name: "shorter than a page", count: 90, width: 1120, nested: false },
  { name: "taller than a page", count: 120, width: 1120, nested: false },
  { name: "of a paragraph that crosses a page", count: 360, width: 1120, nested: false },
  { name: "in a narrow window", count: 250, width: 560, nested: false },
  { name: "inside a list", count: 200, width: 1120, nested: true },
]) {
  test(`an open comparison ${name} continues across pages between its lines`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const paragraph = (id: string, length: number, seed: number) => ({
      type: "paragraph" as const,
      id,
      content: [{ type: "text" as const, text: words(length, seed) }],
    });
    const long = paragraph("long", count, 3);
    const chapter: Chapter = {
      id: "chapter",
      title: "A long comparison",
      blocks: [
        nested
          ? {
              type: "list",
              id: "list",
              ordered: false,
              items: [
                { blocks: [paragraph("before", 30, 1)] },
                { blocks: [long] },
                { blocks: [paragraph("behind", 60, 2)] },
              ],
            }
          : long,
        ...Array.from({ length: 4 }, (_, index) => paragraph(`q${String(index)}`, 60, index)),
      ],
    };
    await library(
      context,
      [
        {
          ...rewritten("compared", "long"),
          anchor: { blockId: "long", quote: words(count, 3) },
          replacement: [{ type: "text", text: words(count - 6, 11) }],
        },
      ],
      { kind: "epub", chapter },
    );
    await openPages(page, 18, nested ? "before" : "long");
    await page.locator(".origin-badge").click();
    await expect(page.locator(".patch-comparison")).toBeVisible();
    await settled(page);
    const { fills, shown, cut } = await readComparison(page);
    expect(cut).toBe(0);
    expect([...shown.keys()].sort()).toEqual([".comparison-rewrite", ".comparison-source"]);
    for (const [text, counts] of shown)
      expect(
        counts.every((times) => times === 1),
        `${text}: ${JSON.stringify(counts)}`,
      ).toBe(true);
    // Every page before the last one is filled, so none holds a stray line above a blank.
    expect(Math.min(...fills), JSON.stringify(fills)).toBeGreaterThan(0.8);
    // Each following paragraph is still reached.
    expect((await readPage(page)).visible.some((line) => line.leaf === "q3")).toBe(true);
  });
}

for (const { name, width, size, intro, spread } of [
  { name: "a long introduction", width: 1120, size: 18, intro: 120, spread: false },
  { name: "a short introduction", width: 1120, size: 18, intro: 18, spread: false },
  { name: "an introduction in a narrow window", width: 560, size: 18, intro: 60, spread: false },
  { name: "an introduction in large type", width: 1120, size: 26, intro: 40, spread: false },
  { name: "an introduction in a spread", width: 1440, size: 18, intro: 60, spread: true },
]) {
  test(`a tall generated view after ${name} is whole on a page and leaves no near-empty page`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const paragraph = (id: string, length: number, seed: number) => ({
      type: "paragraph" as const,
      id,
      content: [{ type: "text" as const, text: words(length, seed) }],
    });
    const view = (id: string, title: string, length: number): ReadingViewBlock => ({
      type: "readingView",
      id,
      view: {
        type: "stack",
        title,
        panels: Array.from({ length: 4 }, (_, panel) => ({
          label: `Stage ${String(panel)}`,
          text: words(length, panel),
        })),
      },
    });
    await library(
      context,
      [
        {
          ...header("example", "q1"),
          anchor: { blockId: "q1", quote: words(60, 1) },
          kind: "annotation",
          operation: "insertBlocks",
          blocks: [
            {
              type: "callout",
              id: "example-callout",
              blocks: [
                paragraph("intro", intro, 5),
                view("first-view", "The first stages", 70),
                paragraph("between", 40, 6),
                view("last-view", "The last stages", 50),
              ],
            },
          ],
        },
      ],
      {
        kind: "epub",
        chapter: {
          id: "chapter",
          title: "Generated views",
          blocks: Array.from({ length: 5 }, (_, index) =>
            paragraph(`q${String(index)}`, 60, index),
          ),
        },
      },
    );
    await openPages(page, size, "q0");
    if (spread) await openSpread(page);
    const fills: number[] = [];
    const whole = new Map<string, number>();
    const clipped: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      // A view draws its content once it is displayed.
      await settled(page);
      const state = await page.evaluate(() => {
        const article = document.querySelector<HTMLElement>(".doc");
        if (article === null) throw new Error("No chapter");
        const band = article.getBoundingClientRect();
        const views = [...article.querySelectorAll<HTMLElement>(".view-block")].flatMap((block) => {
          const box = block.querySelector(".reading-view")?.getBoundingClientRect();
          if (box === undefined || box.height === 0) return [];
          if (box.bottom <= band.top + 1 || box.top >= band.bottom - 1) return [];
          return [
            {
              id: block.dataset["block"] ?? "",
              whole: box.top >= band.top - 0.5 && box.bottom <= band.bottom + 0.5,
            },
          ];
        });
        const height = Number.parseFloat(article.style.getPropertyValue("--page-height"));
        return { fill: band.height / height, views };
      });
      for (const { id, whole: shown } of state.views) {
        if (shown) whole.set(id, (whole.get(id) ?? 0) + 1);
        else clipped.push(`${id} on page ${String(index + 1)}`);
      }
      if (await lastPage(page)) break;
      fills.push(state.fill);
      await turn(page);
    }
    expect(clipped).toEqual([]);
    expect(Object.fromEntries(whole)).toEqual({ "first-view": 1, "last-view": 1 });
    expect(Math.min(...fills), JSON.stringify(fills)).toBeGreaterThan(0.15);
    // A view can scroll, and then divides its own lines.
    const partial = (await readPage(page)).partial.filter((line) => !line.includes("-view:"));
    expect(partial).toEqual([]);
  });
}

for (const length of [150, 230, 310]) {
  test(`a generated view taller than the page fills the page it begins on, below ${String(length)} words`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1120, height: 720 });
    const paragraph = (id: string, count: number, seed: number) => ({
      type: "paragraph" as const,
      id,
      content: [{ type: "text" as const, text: words(count, seed) }],
    });
    await library(
      context,
      [
        {
          ...header("example", "q0"),
          anchor: { blockId: "q0", quote: words(length, 0) },
          kind: "annotation",
          operation: "insertBlocks",
          blocks: [
            {
              type: "callout",
              id: "example-callout",
              blocks: [
                paragraph("intro", 30, 5),
                {
                  type: "readingView",
                  id: "tall-view",
                  view: {
                    type: "stack",
                    title: "The stages",
                    panels: Array.from({ length: 4 }, (_, panel) => ({
                      label: `Stage ${String(panel)}`,
                      text: words(110, panel),
                    })),
                  },
                },
              ],
            },
          ],
        },
      ],
      {
        kind: "epub",
        chapter: {
          id: "chapter",
          title: "Generated views",
          blocks: [paragraph("q0", length, 0), paragraph("q1", 150, 1), paragraph("q2", 150, 2)],
        },
      },
    );
    await openPages(page, 18, "q0");
    const fills: number[] = [];
    let whole = 0;
    for (let index = 0; index < 10; index += 1) {
      await settled(page);
      const state = await page.evaluate(() => {
        const article = document.querySelector<HTMLElement>(".doc");
        if (article === null) throw new Error("No chapter");
        const band = article.getBoundingClientRect();
        const view = article.querySelector(".reading-view")?.getBoundingClientRect();
        const controls = article.querySelector(".inserted-block-actions")?.getBoundingClientRect();
        return {
          fill: band.height / Number.parseFloat(article.style.getPropertyValue("--page-height")),
          whole:
            view !== undefined &&
            controls !== undefined &&
            view.height > 0 &&
            view.top >= band.top - 0.5 &&
            controls.bottom <= band.bottom + 0.5,
        };
      });
      if (state.whole) whole += 1;
      if (await lastPage(page)) break;
      fills.push(state.fill);
      await turn(page);
    }
    expect(whole).toBe(1);
    expect(Math.min(...fills), JSON.stringify(fills)).toBeGreaterThan(0.4);
  });
}

for (const { name, width, spread } of [
  { name: "one page", width: 1120, spread: false },
  { name: "a narrow window", width: 560, spread: false },
  { name: "a spread", width: 1440, spread: true },
]) {
  test(`a page marks where it divides a note, and not where it divides the source, in ${name}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await library(
      context,
      [
        {
          ...inserted("note", "p4", words(700, 3)),
          anchor: { blockId: "p4", quote: "4. The reader follows a passage." },
        },
      ],
      { kind: "epub", chapter: bookChapter() },
    );
    await openPages(page, 18);
    if (spread) await openSpread(page);
    const read = () =>
      page.evaluate(() => {
        const article = document.querySelector<HTMLElement>(".doc");
        const container = document.querySelector<HTMLElement>(".reader-scroll");
        if (article === null || container === null) throw new Error("No chapter");
        const band = article.getBoundingClientRect();
        const frame = container.getBoundingClientRect();
        const cue = (edge: string) => {
          const element = document.querySelector<HTMLElement>(`.page-cue[data-edge="${edge}"]`);
          const box = element?.getBoundingClientRect();
          if (box === undefined || box.height === 0) return undefined;
          return {
            /** Whether the cue is beside the text, and not cut by the window. */
            clear:
              (edge === "start" ? box.bottom <= band.top + 0.5 : box.top >= band.top + 100) &&
              box.top >= frame.top &&
              box.bottom <= frame.bottom,
          };
        };
        const crosses = (elements: Iterable<Element>, y: number) =>
          [...elements].some((element) => {
            const box = element.getBoundingClientRect();
            return box.height > 0 && box.top < y - 2 && box.bottom > y + 2;
          });
        const notes = article.querySelectorAll(".inserted-block");
        return {
          start: cue("start"),
          end: cue("end"),
          startsInside: crosses(notes, band.top),
          endsInside: crosses(notes, band.bottom),
          dividesSource: crosses(article.querySelectorAll(":scope > p"), band.bottom),
          text: document.querySelector(".page-cue")?.textContent,
          height: band.height,
          pageHeight: Number.parseFloat(article.style.getPropertyValue("--page-height")),
        };
      });
    let before = await read();
    expect(before.start).toBeUndefined();
    let divided = 0;
    let source = 0;
    for (let index = 0; index < 30; index += 1) {
      const state = await read();
      if (!spread) {
        expect(state.start !== undefined, `start of page ${String(index + 1)}`).toBe(
          state.startsInside,
        );
        expect(state.end !== undefined, `end of page ${String(index + 1)}`).toBe(state.endsInside);
      }
      if (index > 0) expect(state.start !== undefined).toBe(before.end !== undefined);
      expect(state.start?.clear ?? true).toBe(true);
      expect(state.end?.clear ?? true).toBe(true);
      expect(state.height).toBeLessThanOrEqual(state.pageHeight + 0.5);
      expect(state.text).toBe("");
      if (state.end !== undefined) divided += 1;
      else if (state.dividesSource) source += 1;
      before = state;
      if (await lastPage(page)) break;
      await turn(page);
    }
    expect(before.end).toBeUndefined();
    expect(divided).toBeGreaterThan(0);
    expect(source).toBeGreaterThan(0);
    // The scrolling view has no pages to continue.
    await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
    await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
    await expect(page.locator(".page-cue:visible")).toHaveCount(0);
  });
}

test("scrolling mode flows continuously across chapters without chapter-turn buttons", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  const titlePage: Chapter = {
    id: "titlepage",
    title: "Titlepage",
    blocks: [{ type: "paragraph", id: "tp0", content: [{ type: "text", text: "A short cover." }] }],
  };
  await library(context, [], {
    kind: "epub",
    chapter: titlePage,
    otherChapters: [bookChapter("main")],
  });
  await page.goto(`/#/read/${sourceId}`);
  // E-books default to paginated mode, and the reader can switch cleanly to continuous scroll.
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
  await showReaderTools(page);
  await expect(page.locator(".page-foot")).toBeAttached();
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await page.getByRole("radio", { name: "Scrolling", exact: true }).click();
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  await expect(page.locator(".page-foot")).toHaveCount(0);

  // Both the short frontmatter chapter and the next chapter are rendered continuously together.
  await expect(page.locator('.doc-chapter[data-chapter="titlepage"]')).toBeVisible();
  await expect(page.locator('.doc-chapter[data-chapter="main"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Next chapter" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Previous chapter" })).toHaveCount(0);

  // Scrolling continuously down into the second chapter moves into it and keeps the passage across view switches.
  await page.locator('[data-block="p12"]').evaluate((element) => {
    const container = element.closest(".reader-scroll");
    if (container === null) throw new Error("No scroll container");
    container.scrollTop +=
      element.getBoundingClientRect().top - container.getBoundingClientRect().top;
  });
  await page.waitForTimeout(120);
  await page.getByRole("radio", { name: "Pages", exact: true }).click();
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
  expect((await readPage(page)).visible[0]?.leaf).toBe("p12");
  // In paginated mode the container is non-scrolling and Space / Shift+Space turn whole pages.
  expect(
    await page.locator(".reader-scroll").evaluate((el) => getComputedStyle(el).overflowY),
  ).toBe("clip");
  const beforeSpace = await pageNumber(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Space");
  expect(await pageNumber(page)).toBe(beforeSpace + 1);
  await page.keyboard.press("Shift+Space");
  expect(await pageNumber(page)).toBe(beforeSpace);
});

for (const kind of ["markdown", "webPage"] as const) {
  test(`${kind} opens in scrolling mode even when e-books prefer pages`, async ({
    page,
    context,
  }) => {
    await library(context, [], { kind, chapter: bookChapter() });
    await page.goto(`/#/read/${sourceId}`);
    await page.evaluate(() => window.margent?.preferencesChanged({ view: "pages" }));
    await expect(page.locator('[data-block="h0"]')).toBeVisible();
    await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
    await expect(page.locator(".page-foot")).toHaveCount(0);
  });
}

test("scrolling mode hides the native scrollbar and makes the progress bar clickable and draggable", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await library(context, [], {
    kind: "markdown",
    chapter: bookChapter("first"),
    otherChapters: [
      {
        id: "second",
        title: "Second chapter",
        blocks: Array.from({ length: 20 }, (_, index) => ({
          type: "paragraph" as const,
          id: `s${String(index)}`,
          content: [{ type: "text" as const, text: `${String(index)}. ${words(80, index)}` }],
        })),
      },
    ],
  });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="h0"]')).toBeVisible();
  expect(
    await page.locator(".reader-scroll").evaluate((el) => getComputedStyle(el).scrollbarWidth),
  ).toBe("none");

  await showReaderTools(page);
  const slider = page.getByRole("slider", { name: "Reading progress" });
  await expect(slider).toBeVisible();
  const box = await slider.boundingBox();
  if (box === null) throw new Error("Missing reading progress scrubber");

  const clickX = box.x + box.width - 6;
  const midY = box.y + box.height * 0.5;
  await page.mouse.move(clickX, midY);
  await expect(page.locator("[data-scrubber-tooltip]")).toBeVisible();
  await expect(page.locator("[data-scrubber-tooltip]")).toContainText("50%");

  await page.mouse.click(clickX, midY);
  await expect
    .poll(async () => {
      const thumb = await page.locator("[data-scrubber-thumb]").boundingBox();
      return thumb === null ? Infinity : Math.abs(thumb.y + thumb.height / 2 - midY);
    })
    .toBeLessThan(8);
  const ratioAfterClick = await page.locator(".reader-scroll").evaluate((el) => {
    const max = el.scrollHeight - el.clientHeight;
    return max > 0 ? el.scrollTop / max : 0;
  });
  expect(Math.abs(ratioAfterClick - 0.5)).toBeLessThan(0.05);

  // Dragging from 50% down to 80% tracks the pointer cleanly.
  const endY = box.y + box.height * 0.8;
  await page.mouse.move(clickX, midY);
  await page.mouse.down();
  await page.mouse.move(clickX, endY, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const thumb = await page.locator("[data-scrubber-thumb]").boundingBox();
      return thumb === null ? Infinity : Math.abs(thumb.y + thumb.height / 2 - endY);
    })
    .toBeLessThan(8);
  const ratioAfterDrag = await page.locator(".reader-scroll").evaluate((el) => {
    const max = el.scrollHeight - el.clientHeight;
    return max > 0 ? el.scrollTop / max : 0;
  });
  expect(Math.abs(ratioAfterDrag - 0.8)).toBeLessThan(0.05);
});

test("hovering a scrubber marker dot previews its annotation and clicking jumps to the passage", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  const patches: Patch[] = [
    {
      id: "reader-note-1",
      kind: "annotation",
      operation: "marginNote",
      author: "reader",
      trigger: { kind: "readerAction" },
      pinned: false,
      enabled: true,
      createdAt: 1,
      anchor: {
        blockId: "s14",
        quote: "14. word0",
        prefix: "",
        suffix: "",
      },
      note: [
        {
          type: "paragraph",
          id: "reader-note-body-1",
          content: [{ type: "text", text: "Remember to revisit this argument later." }],
        },
      ],
    },
    rewritten("agent-rewrite-1", "p4"),
  ];
  await library(context, patches, {
    kind: "markdown",
    chapter: bookChapter("first"),
    otherChapters: [
      {
        id: "second",
        title: "Second chapter",
        blocks: Array.from({ length: 20 }, (_, index) => ({
          type: "paragraph" as const,
          id: `s${String(index)}`,
          content: [{ type: "text" as const, text: `${String(index)}. ${words(80, index)}` }],
        })),
      },
    ],
  });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="h0"]')).toBeVisible();

  await showReaderTools(page);
  const readerDot = page.locator('[data-scrubber-marker="reader"]');
  const agentDot = page.locator('[data-scrubber-marker="agent"]');
  await expect(readerDot).toHaveCount(1);
  await expect(agentDot).toHaveCount(1);

  const dotBox = await readerDot.boundingBox();
  const sliderBox = await page.getByRole("slider", { name: "Reading progress" }).boundingBox();
  if (dotBox === null || sliderBox === null) {
    throw new Error("Missing scrubber or reader marker dot");
  }

  // Hovering the reader marker dot highlights it and explains what it is.
  const dotX = dotBox.x + dotBox.width / 2;
  const dotY = dotBox.y + dotBox.height / 2;
  await page.mouse.move(dotX, dotY);
  await expect(readerDot).toHaveAttribute("data-active", "true");
  const preview = page.locator("[data-scrubber-marker-preview]");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("You · Margin note");
  await expect(preview).toContainText("Remember to revisit this argument later.");
  await expect(preview).toContainText("Click to jump");

  // Moving away from markers returns the tooltip to the plain percentage pill.
  await page.mouse.move(dotX, sliderBox.y + sliderBox.height * 0.5);
  await expect(page.locator("[data-scrubber-tooltip]")).toBeVisible();
  await expect(preview).toHaveCount(0);

  // Clicking the reader marker dot jumps directly to the annotated block.
  await page.mouse.move(dotX, dotY);
  await expect(preview).toBeVisible();
  await page.mouse.click(dotX, dotY);
  await expect
    .poll(async () => {
      const target = await page.locator('[data-block="s14"]').boundingBox();
      const scrollBox = await page.locator(".reader-scroll").boundingBox();
      if (target === null || scrollBox === null) return false;
      return target.y >= scrollBox.y && target.y < scrollBox.y + scrollBox.height * 0.6;
    })
    .toBe(true);
});

test("consecutive wheel turns work without moving the pointer and page controls auto-hide", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);

  const label = page.locator(".page-foot p");
  const pill = page.locator("[data-page-foot-pill]");

  // Place the stationary pointer directly over a visible paragraph in the middle of the page.
  const firstParagraph = page.locator('[data-block="p1"]');
  const pBox = await firstParagraph.boundingBox();
  if (pBox === null) throw new Error("Expected p1 to be visible on page 1");
  await page.mouse.move(pBox.x + pBox.width / 2, pBox.y + pBox.height / 2);

  // Page controls are hidden by default while the pointer is on the reading surface.
  await expect(pill).toBeHidden();

  // Consecutive horizontal swipes without moving the pointer turn pages cleanly, even after the
  // hovered block becomes `.off-page` (`display: none`).
  await page.mouse.wheel(80, 0);
  await expect(label).toContainText("Page 2 of about");
  await page.waitForTimeout(200);
  await page.mouse.wheel(80, 0);
  await expect(label).toContainText("Page 3 of about");
  // Immediate reversal without waiting for the quiet timer or moving the pointer turns back.
  await page.mouse.wheel(-80, 0);
  await expect(label).toContainText("Page 2 of about");

  // Native shell turnPage actions also work consecutively at a stationary coordinate.
  const point = { x: pBox.x + pBox.width / 2, y: pBox.y + pBox.height / 2 };
  await page.evaluate(
    ({ x, y }) =>
      window.margent?.dispatchAction({ type: "turnPage", direction: 1, x, y, axis: "x" }),
    point,
  );
  await expect(label).toContainText("Page 3 of about");
  await page.evaluate(
    ({ x, y }) =>
      window.margent?.dispatchAction({ type: "turnPage", direction: -1, x, y, axis: "x" }),
    point,
  );
  await expect(label).toContainText("Page 2 of about");

  // Hover leaves the page unchanged and only reveals the controls while the pointer is near an edge.
  await page.mouse.move(600, 795);
  await expect(pill).toBeVisible();
  await page.mouse.move(point.x, point.y);
  await expect(pill).toBeHidden();

  // Keyboard users can summon the controls and dismiss them without moving the pointer.
  await page.keyboard.press("F6");
  await expect(pill).toBeVisible();
  await page.locator(".page-foot").getByRole("button", { name: "Next page" }).focus();
  await page.keyboard.press("Escape");
  await expect(pill).toBeHidden();
});

test("starting an inserted answer on a passage near the page bottom turns to show it and keeps back navigation", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);
  await turn(page);
  const beforePage = await readPage(page);
  const bottomParagraph = [...beforePage.visible]
    .reverse()
    .find((line) => line.leaf.startsWith("p"));
  if (bottomParagraph === undefined) throw new Error("The page shows no paragraph");
  const leafId = bottomParagraph.leaf;
  const text = await page.locator(`[data-block="${leafId}"]`).textContent();
  const sample = (text ?? "").trim().slice(0, 24);
  const startOffset = (text ?? "").indexOf(sample);
  await select(page, leafId, Math.max(0, startOffset), Math.max(0, startOffset) + sample.length);
  await page.getByRole("button", { name: "Background", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (request === undefined) throw new Error("No operation was requested");

  const operation = peer.operation("op-bottom", request);
  operation.start("insertBlocks", 120);

  const insertedBox = page.locator(".inserted-block.streaming");
  await expect(insertedBox).toBeVisible();
  const visibleInBand = await page.evaluate(() => {
    const doc = document.querySelector<HTMLElement>(".doc");
    const block = document.querySelector<HTMLElement>(".inserted-block.streaming");
    if (!doc || !block) return false;
    const band = doc.getBoundingClientRect();
    const rect = block.getBoundingClientRect();
    return rect.height > 0 && rect.top < band.bottom - 8 && rect.bottom > band.top + 8;
  });
  expect(visibleInBand).toBe(true);

  operation.output("**Context**\n\nThis passage introduces a recurring observation.");
  await expect(insertedBox).toContainText("This passage introduces a recurring observation.");

  const committed: Patch = {
    id: "answer-bottom",
    anchor: request.selection.anchor,
    author: "agent",
    trigger: { kind: "readerAction" },
    pinned: false,
    enabled: true,
    createdAt: 2,
    kind: "annotation",
    operation: "insertBlocks",
    blocks: [
      {
        type: "callout",
        id: "answer-bottom.callout",
        blocks: [
          {
            type: "heading",
            id: "answer-bottom.h",
            level: 3,
            content: [{ type: "text", text: "Context" }],
          },
          {
            type: "paragraph",
            id: "answer-bottom.p",
            content: [{ type: "text", text: "This passage introduces a recurring observation." }],
          },
        ],
      },
    ],
  };
  operation.end(
    { kind: "committed", epoch: "test", sequence: 1 },
    { operations: [{ type: "add", patch: committed }] },
  );

  const committedBox = page.locator('[data-block="answer-bottom.callout"]');
  await expect(committedBox).toBeVisible();
  const committedInBand = await page.evaluate(() => {
    const doc = document.querySelector<HTMLElement>(".doc");
    const block = document.querySelector<HTMLElement>('[data-block="answer-bottom.callout"]');
    if (!doc || !block) return false;
    const band = doc.getBoundingClientRect();
    const rect = block.getBoundingClientRect();
    return rect.height > 0 && rect.top < band.bottom - 8 && rect.bottom > band.top + 8;
  });
  expect(committedInBand).toBe(true);

  // If revealing the block turned forward to the next page, ArrowLeft restores the previous page.
  const currentNum = await pageNumber(page);
  if (currentNum > 2) {
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".page-foot p")).toContainText("Page 2 of about");
    expect((await readPage(page)).visible[0]).toEqual(beforePage.visible[0]);
  }
});

test("a note committed without a preview stays on the page opened for the insertion", async ({
  page,
  context,
}) => {
  const blocks: Block[] = Array.from({ length: 30 }, (_, i) => ({
    id: "p" + String(i),
    type: "paragraph",
    content: [{ type: "text", text: String(i) + ". " + passage.trim().slice(0, 40) }],
  }));
  const peer = await library(context, [], {
    kind: "epub",
    chapter: { id: "chapter", title: "", blocks },
  });
  await openPages(page, 18, "p0");
  const last = (await readPage(page)).visible.at(-1)?.leaf;
  if (!last) throw new Error("Expected a paragraph at the foot of the page");
  const offset = last.length + 1;
  await select(page, last, offset, offset + "The reader follows a passage".length);
  await page.getByRole("button", { name: "Background", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (!request) throw new Error("No operation was requested");
  const operation = peer.operation("direct", request);
  operation.start("insertBlocks", 75);
  const reserved = page.locator(".inserted-block.streaming");
  await expect(reserved).toBeInViewport();
  await expect(reserved).toHaveText("");
  const top = await reserved.evaluate((node) => node.getBoundingClientRect().top);
  const patch = {
    ...inserted("direct-answer", last, "An explanation in context."),
    anchor: request.selection.anchor,
  };
  operation.end(
    { kind: "committed", epoch: "test", sequence: 1 },
    {
      operations: [{ type: "add", patch }],
    },
  );
  const result = page.locator('[data-block="direct-answer-callout"]');
  await expect(result).toBeInViewport({ ratio: 1 });
  expect(
    Math.abs((await result.evaluate((node) => node.getBoundingClientRect().top)) - top),
  ).toBeLessThan(2);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(`[data-block="${last}"]`)).toBeInViewport();
});

test("running operations and reports sit above the paginated page controls without blocking hover or clicks", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1120, height: 780 });
  const peer = await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);

  const firstParagraph = page.locator('[data-block="p0"]');
  const text = (await firstParagraph.textContent()) ?? "";
  await select(page, "p0", 3, Math.min(28, text.length));
  await page.getByRole("button", { name: "Background", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (request === undefined) throw new Error("No operation was requested");

  const operation = peer.operation("op-foot", request);
  operation.start("insertBlocks", 80);

  const running = page.getByRole("status").filter({ hasText: "Background" });
  await expect(running).toBeVisible();

  const foot = page.locator(".page-foot");
  const pill = page.locator("[data-page-foot-pill]");
  const footBox = await foot.boundingBox();
  const runningBox = await running.boundingBox();
  if (footBox === null || runningBox === null) {
    throw new Error("Missing page foot or running operation banner");
  }
  expect(runningBox.y + runningBox.height).toBeLessThanOrEqual(footBox.y);

  // The page-turn pill stays operable while a report is visible.
  await showReaderTools(page);
  await page.mouse.move(footBox.x + footBox.width / 2, footBox.y + footBox.height / 2);
  await expect(pill).toBeVisible();
  const pillBox = await pill.boundingBox();
  if (pillBox === null) throw new Error("Missing page foot pill");
  expect(runningBox.y + runningBox.height).toBeLessThan(pillBox.y);

  await foot.getByRole("button", { name: "Next page" }).click();
  await expect(page.locator(".page-foot p")).toContainText("Page 2 of about");

  // Failure reports also stay clear of the page-turn strip.
  operation.end({
    kind: "failed",
    reason: "provider",
    message: "Service temporarily unavailable.",
  });
  const report = page.getByRole("alert").filter({ hasText: "Background" });
  await expect(report).toBeVisible();
  const reportBox = await report.boundingBox();
  if (reportBox === null) throw new Error("Missing operation report");
  expect(reportBox.y + reportBox.height).toBeLessThanOrEqual(footBox.y);

  await foot.getByRole("button", { name: "Previous page" }).click();
  await expect(page.locator(".page-foot p")).toContainText("Page 1 of about");
});

test("optional page-turn animations are configurable in Appearance and clean up across same-chapter, rapid, and cross-chapter turns", async ({
  page,
  context,
}) => {
  await library(context, [], {
    kind: "epub",
    chapter: bookChapter(),
    otherChapters: [
      {
        id: "second",
        title: "A second chapter",
        blocks: [{ type: "paragraph", id: "s0", content: [{ type: "text", text: passage }] }],
      },
    ],
  });
  await openPages(page, 18);

  // Appearance popover exposes Page turn controls in paginated mode and hides them in scroll mode.
  await showReaderTools(page);
  await page.getByRole("button", { name: "Theme" }).click();
  const pageTurnGroup = page.getByRole("radiogroup", { name: "Page turn" });
  await expect(pageTurnGroup).toBeVisible();
  await expect(pageTurnGroup.getByRole("radio", { name: "None" })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // Switch to Scrolling -> Page turn control disappears; switch back to Pages -> reappears.
  const viewGroup = page.getByRole("radiogroup", { name: "View" });
  await viewGroup.getByRole("radio", { name: "Scrolling" }).click();
  await expect(pageTurnGroup).not.toBeVisible();
  await viewGroup.getByRole("radio", { name: "Pages" }).click();
  await expect(pageTurnGroup).toBeVisible();

  // Default "None" performs an instant turn without mounting any ghost sheet.
  await showReaderTools(page);
  await page.getByRole("button", { name: "Theme" }).click();
  await page.evaluate(() => {
    const win = window as unknown as { __sawGhost?: number };
    win.__sawGhost = 0;
    const observer = new MutationObserver(() => {
      if (document.querySelector(".page-turn-sheet") !== null) {
        win.__sawGhost = (win.__sawGhost ?? 0) + 1;
      }
    });
    const scroll = document.querySelector(".reader-scroll");
    if (scroll) observer.observe(scroll, { childList: true });
    (window as unknown as { __ghostObserver?: MutationObserver }).__ghostObserver = observer;
  });
  await turn(page);
  expect(await page.evaluate(() => (window as unknown as { __sawGhost?: number }).__sawGhost)).toBe(
    0,
  );
  await page.evaluate(() => {
    (window as unknown as { __ghostObserver?: MutationObserver }).__ghostObserver?.disconnect();
  });

  // Exercise Fade, Slide, and Cover forward & backward, checking ghost sanitization and cleanup.
  for (const [label, style] of [
    ["Fade", "fade"],
    ["Slide", "slide"],
    ["Cover", "cover"],
  ] as const) {
    await showReaderTools(page);
    await page.getByRole("button", { name: "Theme" }).click();
    await page
      .getByRole("radiogroup", { name: "Page turn" })
      .getByRole("radio", { name: label })
      .click();
    await expect(
      page.getByRole("radiogroup", { name: "Page turn" }).getByRole("radio", { name: label }),
    ).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");

    await page.evaluate(() => {
      const win = window as unknown as {
        __observed?: {
          style: string | undefined;
          direction: string | undefined;
          leakedIds: number;
        }[];
      };
      win.__observed = [];
      const scroll = document.querySelector(".reader-scroll");
      if (!scroll) return;
      const observer = new MutationObserver(() => {
        for (const sheet of scroll.querySelectorAll<HTMLElement>(".page-turn-sheet")) {
          win.__observed?.push({
            style: sheet.dataset["pageTurnStyle"],
            direction: sheet.dataset["pageTurnDirection"],
            leakedIds: sheet.querySelectorAll("[data-block], [data-leaf], [data-patch]").length,
          });
        }
      });
      observer.observe(scroll, { childList: true });
      (window as unknown as { __ghostObserver?: MutationObserver }).__ghostObserver = observer;
    });

    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
    await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);
    const linesAfterForward = await readPage(page);
    expect(linesAfterForward.partial).toEqual([]);
    expect(linesAfterForward.displayedOffPage).toBe(0);

    await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
    await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);

    const observed = await page.evaluate(() => {
      (window as unknown as { __ghostObserver?: MutationObserver }).__ghostObserver?.disconnect();
      return (
        window as unknown as {
          __observed?: {
            style: string | undefined;
            direction: string | undefined;
            leakedIds: number;
          }[];
        }
      ).__observed;
    });
    expect(observed?.some((entry) => entry.style === style && entry.direction === "forward")).toBe(
      true,
    );
    expect(observed?.some((entry) => entry.style === style && entry.direction === "backward")).toBe(
      true,
    );
    expect(observed?.every((entry) => entry.leakedIds === 0)).toBe(true);
  }

  // Rapid consecutive turns leave at most one ghost during flight and zero ghosts afterward.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  expect(await page.locator(".page-turn-sheet").count()).toBeLessThanOrEqual(1);
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);

  // Cross-chapter forward and backward turns work cleanly under active animation.
  while (!(await lastPage(page))) await turn(page);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-block="s0"]')).toBeVisible();
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);

  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-block="s0"]')).not.toBeAttached();
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  const chapter = bookChapter();
  expect((await readPage(page)).visible.at(-1)?.leaf).toBe(chapter.blocks.at(-1)?.id);
});

test("a turning page carries the mark of a divided note along", async ({ page, context }) => {
  await library(
    context,
    [
      {
        ...inserted("note", "p0", words(900, 3)),
        anchor: { blockId: "p0", quote: "0. The reader follows a passage." },
      },
    ],
    { kind: "epub", chapter: bookChapter() },
  );
  await openPages(page, 18);
  await page.evaluate(() => window.margent?.preferencesChanged({ pageTurnAnimation: "slide" }));
  const cue = page.locator('.reader-page > div > .page-cue[data-edge="end"]');
  await expect(cue).toBeVisible();
  const before = await cue.boundingBox();
  // The sheet is read as the turn begins, before it moves.
  const sheet = await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const copy = document.querySelector('.page-turn-sheet .page-cue[data-edge="end"]');
    const box = copy?.getBoundingClientRect();
    return box === undefined ? undefined : { x: box.x, y: box.y };
  });
  if (before === null || sheet === undefined) throw new Error("The sheet has no mark");
  expect(Math.abs(sheet.x - before.x)).toBeLessThan(1);
  expect(Math.abs(sheet.y - before.y)).toBeLessThan(1);
});

test("reduced motion downgrades spatial page-turn animations to an opacity-only fade", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);
  await page.evaluate(() => window.margent?.preferencesChanged({ pageTurnAnimation: "cover" }));

  await page.evaluate(() => {
    const win = window as unknown as { __reducedStyles?: (string | undefined)[] };
    win.__reducedStyles = [];
    const scroll = document.querySelector(".reader-scroll");
    if (!scroll) return;
    const observer = new MutationObserver(() => {
      for (const sheet of scroll.querySelectorAll<HTMLElement>(".page-turn-sheet")) {
        win.__reducedStyles?.push(sheet.dataset["pageTurnStyle"]);
      }
    });
    observer.observe(scroll, { childList: true });
    (window as unknown as { __reducedObserver?: MutationObserver }).__reducedObserver = observer;
  });

  await turn(page);
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  const styles = await page.evaluate(() => {
    (window as unknown as { __reducedObserver?: MutationObserver }).__reducedObserver?.disconnect();
    return (window as unknown as { __reducedStyles?: (string | undefined)[] }).__reducedStyles;
  });
  expect(styles).toContain("fade");
  expect(styles).not.toContain("cover");
});

async function dispatchGesture(
  page: Page,
  gesture: {
    readonly phase: "began" | "changed" | "ended" | "cancelled";
    readonly dx: number;
    readonly dy: number;
    readonly x: number;
    readonly y: number;
    readonly timestamp: number;
  },
): Promise<void> {
  await page.evaluate((payload) => {
    window.margent?.dispatchAction({ type: "pageTurnGesture", ...payload });
  }, gesture);
}

test("macOS trackpad gestures track 1:1 with live preview, snap back, commit on flick, reverse mid-drag, and rubber-band at boundaries", async ({
  page,
  context,
}) => {
  await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);
  await page.evaluate(() => window.margent?.preferencesChanged({ pageTurnAnimation: "cover" }));

  const box = await page.locator(".reader-scroll").boundingBox();
  if (box === null) throw new Error("Missing reader container");
  const pt = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // 1) Drag forward below threshold in Cover mode -> live Page 2 preview tracks 1:1, then snaps back.
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 1000 });
  await dispatchGesture(page, { phase: "changed", dx: 120, dy: 0, ...pt, timestamp: 1016 });

  const coverDrag = await page.evaluate(() => {
    const live = document.querySelector<HTMLElement>(".reader-page");
    const sheet = document.querySelector<HTMLElement>(".page-turn-sheet");
    return {
      liveTransform: live?.style.transform ?? "",
      sheetStyle: sheet?.dataset["pageTurnStyle"],
      sheetDir: sheet?.dataset["pageTurnDirection"],
      sheetTextLength: sheet?.textContent.trim().length ?? 0,
      leakedIds: sheet?.querySelectorAll("[data-block], [data-leaf], [data-patch]").length ?? -1,
    };
  });
  expect(coverDrag.liveTransform).toBe("translateX(-120px)");
  expect(coverDrag.sheetStyle).toBe("cover");
  expect(coverDrag.sheetDir).toBe("forward");
  expect(coverDrag.sheetTextLength).toBeGreaterThan(20);
  expect(coverDrag.leakedIds).toBe(0);

  // Release after a pause (zero release velocity) -> springs back cleanly to Page 1.
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 1150 });
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(1);

  // 2) Short high-velocity flick commits smoothly to Page 2 despite offset < distance threshold.
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 2000 });
  await dispatchGesture(page, { phase: "changed", dx: 30, dy: 0, ...pt, timestamp: 2016 });
  await dispatchGesture(page, { phase: "changed", dx: 35, dy: 0, ...pt, timestamp: 2032 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 2040 });
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(2);

  // 3) In Slide mode, reversing across 0 swaps previews cleanly and commits backward to Page 1.
  await page.evaluate(() => window.margent?.preferencesChanged({ pageTurnAnimation: "slide" }));
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 3000 });
  await dispatchGesture(page, { phase: "changed", dx: 90, dy: 0, ...pt, timestamp: 3016 });
  expect(
    await page.evaluate(() => ({
      transform: document.querySelector<HTMLElement>(".reader-page")?.style.transform,
      dir: document.querySelector<HTMLElement>(".page-turn-sheet")?.dataset["pageTurnDirection"],
    })),
  ).toEqual({ transform: "translateX(-90px)", dir: "forward" });

  await dispatchGesture(page, { phase: "changed", dx: -180, dy: 0, ...pt, timestamp: 3032 });
  expect(
    await page.evaluate(() => ({
      transform: document.querySelector<HTMLElement>(".reader-page")?.style.transform,
      dir: document.querySelector<HTMLElement>(".page-turn-sheet")?.dataset["pageTurnDirection"],
    })),
  ).toEqual({ transform: "translateX(90px)", dir: "backward" });

  await dispatchGesture(page, { phase: "changed", dx: -140, dy: 0, ...pt, timestamp: 3048 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 3060 });
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(1);

  // 4) Dragging backward at Page 1 applies rubber-band resistance with no preview sheet, then snaps back.
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 4000 });
  await dispatchGesture(page, { phase: "changed", dx: -160, dy: 0, ...pt, timestamp: 4016 });
  const boundary = await page.evaluate(() => {
    const transform = document.querySelector<HTMLElement>(".reader-page")?.style.transform ?? "";
    const match = /translateX\(([-\d.]+)px\)/.exec(transform);
    return {
      sheetCount: document.querySelectorAll(".page-turn-sheet").length,
      tx: match === null ? 0 : Number(match[1]),
    };
  });
  expect(boundary.sheetCount).toBe(0);
  expect(boundary.tx).toBeGreaterThan(0);
  expect(boundary.tx).toBeLessThan(160);
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 4032 });
  await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(1);

  // 5) Fade mode tracks opacity without spatial translate and commits cleanly.
  await page.evaluate((point) => {
    const gesture = { type: "pageTurnGesture" as const, ...point, dy: 0 };
    window.margent?.preferencesChanged({ pageTurnAnimation: "fade" });
    window.margent?.dispatchAction({ ...gesture, phase: "began", dx: 0, timestamp: 5000 });
    window.margent?.dispatchAction({ ...gesture, phase: "changed", dx: 90, timestamp: 5016 });
  }, pt);
  const fadeDrag = await page.evaluate(() => {
    const live = document.querySelector<HTMLElement>(".reader-page");
    const sheet = document.querySelector<HTMLElement>(".page-turn-sheet");
    return {
      transform: live?.style.transform ?? "",
      opacity: Number(live?.style.opacity ?? "1"),
      sheetStyle: sheet?.dataset["pageTurnStyle"],
    };
  });
  expect(fadeDrag.transform).toBe("");
  expect(fadeDrag.opacity).toBeGreaterThan(0);
  expect(fadeDrag.opacity).toBeLessThan(1);
  expect(fadeDrag.sheetStyle).toBe("fade");

  await dispatchGesture(page, { phase: "changed", dx: 180, dy: 0, ...pt, timestamp: 5032 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 5048 });
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(2);
});

test("macOS trackpad gestures preview across chapters, preserve instant turns for none, and respect scrollable code blocks", async ({
  page,
  context,
}) => {
  await library(context, [], {
    kind: "epub",
    chapter: bookChapter(),
    otherChapters: [
      {
        id: "second",
        title: "A second chapter",
        blocks: [
          { type: "paragraph", id: "s0", content: [{ type: "text", text: passage }] },
          {
            type: "codeListing",
            id: "wide-code",
            language: "ts",
            code: `const wideLine = "${"x".repeat(260)}";`,
          },
        ],
      },
    ],
  });
  await openPages(page, 18);
  await page.evaluate(() => window.margent?.preferencesChanged({ pageTurnAnimation: "cover" }));

  const box = await page.locator(".reader-scroll").boundingBox();
  if (box === null) throw new Error("Missing reader container");
  const pt = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // Advance to last page of Chapter 1.
  while (!(await lastPage(page))) await turn(page);
  const lastNumber = await pageNumber(page);

  // Dragging forward from the last page of Chapter 1 previews Chapter 2 live before committing.
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 1000 });
  await dispatchGesture(page, { phase: "changed", dx: 120, dy: 0, ...pt, timestamp: 1016 });
  const crossPreview = await page.evaluate(
    () => document.querySelector<HTMLElement>(".page-turn-sheet")?.textContent ?? "",
  );
  expect(crossPreview).toContain("A second chapter");

  await dispatchGesture(page, { phase: "changed", dx: 120, dy: 0, ...pt, timestamp: 1032 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 1044 });
  await expect(page.locator('[data-block="s0"]')).toBeVisible();
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(lastNumber + 1);

  // Horizontal gesture over a horizontally scrollable `<pre>` must not start a page drag.
  const preBox = await page.locator("pre").boundingBox();
  if (preBox === null) throw new Error("Missing scrollable code block");
  const prePt = { x: preBox.x + preBox.width / 2, y: preBox.y + preBox.height / 2 };
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...prePt, timestamp: 2000 });
  await dispatchGesture(page, { phase: "changed", dx: -200, dy: 0, ...prePt, timestamp: 2016 });
  expect(await page.locator(".page-turn-sheet").count()).toBe(0);
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...prePt, timestamp: 2032 });
  await expect(page.locator('[data-block="s0"]')).toBeVisible();

  // Dragging backward over prose previews Chapter 1's last page and commits cleanly back.
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 3000 });
  await dispatchGesture(page, { phase: "changed", dx: -120, dy: 0, ...pt, timestamp: 3016 });
  expect(await page.locator(".page-turn-sheet").count()).toBe(1);
  await dispatchGesture(page, { phase: "changed", dx: -120, dy: 0, ...pt, timestamp: 3032 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 3044 });
  await expect(page.locator('[data-block="s0"]')).not.toBeAttached();
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(lastNumber);

  // When animation is "none", trackpad gesture turns instantaneously at >= 30px without a ghost sheet.
  await page.evaluate(() => window.margent?.preferencesChanged({ pageTurnAnimation: "none" }));
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 4000 });
  await dispatchGesture(page, { phase: "changed", dx: 40, dy: 0, ...pt, timestamp: 4016 });
  expect(await page.locator(".page-turn-sheet").count()).toBe(0);
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 4032 });
  await expect(page.locator('[data-block="s0"]')).toBeVisible();
});

test("macOS trackpad gestures stay interruptible mid-spring and degrade to opacity-only tracking under reduced motion", async ({
  page,
  context,
}) => {
  await library(context, [], { kind: "epub", chapter: bookChapter() });
  await openPages(page, 18);
  await page.evaluate(() => window.margent?.preferencesChanged({ pageTurnAnimation: "cover" }));

  const box = await page.locator(".reader-scroll").boundingBox();
  if (box === null) throw new Error("Missing reader container");
  const pt = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // Start a committing forward drag, release into the spring, then immediately catch and reverse it.
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 1000 });
  await dispatchGesture(page, { phase: "changed", dx: 220, dy: 0, ...pt, timestamp: 1016 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 1024 });

  // Catch the settling spring mid-flight and pull backward past cancel threshold.
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 1040 });
  await dispatchGesture(page, { phase: "changed", dx: -160, dy: 0, ...pt, timestamp: 1056 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 1072 });
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(1);

  // Rapid consecutive same-direction gesture catches a settling commit, finalizes Page 2, and turns to Page 3.
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 2000 });
  await dispatchGesture(page, { phase: "changed", dx: 220, dy: 0, ...pt, timestamp: 2016 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 2024 });

  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 2040 });
  await dispatchGesture(page, { phase: "changed", dx: 220, dy: 0, ...pt, timestamp: 2056 });
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 2064 });
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  await expect(page.locator(".reader-page.page-turn-live")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(3);

  // Under reduced motion, spatial drag degrades to opacity-only tracking without translateX.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await dispatchGesture(page, { phase: "began", dx: 0, dy: 0, ...pt, timestamp: 3000 });
  await dispatchGesture(page, { phase: "changed", dx: 90, dy: 0, ...pt, timestamp: 3016 });
  const reducedDrag = await page.evaluate(() => {
    const live = document.querySelector<HTMLElement>(".reader-page");
    const sheet = document.querySelector<HTMLElement>(".page-turn-sheet");
    return {
      transform: live?.style.transform ?? "",
      opacity: Number(live?.style.opacity ?? "1"),
      sheetStyle: sheet?.dataset["pageTurnStyle"],
    };
  });
  expect(reducedDrag.transform).toBe("");
  expect(reducedDrag.opacity).toBeGreaterThan(0);
  expect(reducedDrag.opacity).toBeLessThan(1);
  expect(reducedDrag.sheetStyle).toBe("fade");

  // Under reduced motion, short high-velocity flick below distance threshold snaps back cleanly.
  await dispatchGesture(page, { phase: "ended", dx: 0, dy: 0, ...pt, timestamp: 3024 });
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  expect(await pageNumber(page)).toBe(3);
});
