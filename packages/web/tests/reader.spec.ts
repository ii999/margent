import { expect, test, type Page } from "@playwright/test";
import { blockText, isLeafBlock, type Transaction } from "@margent/document";
import {
  showReaderTools,
  chapter,
  forms,
  header,
  inserted,
  library,
  rewritten,
  sourceId,
} from "./library.js";

async function open(page: Page) {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
}
/** The margin notes of the view, without the fading copy of content that a change replaced. */
function notes(page: Page) {
  return page.locator(".margin-note:not(.patch-ghost .margin-note)");
}
async function settle(page: Page) {
  await page.evaluate(async () => {
    const article = document.querySelector(".doc");
    await Promise.all(
      (article?.getAnimations({ subtree: true }) ?? []).map((animation) => animation.finished),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          resolve();
        }),
      ),
    );
  });
}

test("reopening a saved passage uses the top of the viewport while tools are hidden", async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await library(context, [], { position: { chapterId: chapter.id, blockId: "p20", offset: 48 } });
  await open(page);
  const paragraph = page.locator('[data-block="p20"]');
  await expect(paragraph).toBeInViewport();
  await settle(page);
  const bounds = await paragraph.evaluate((element) => {
    const viewport = element.closest(".reader-scroll");
    if (viewport === null) {
      throw new Error("Missing scroll container");
    }
    return {
      top: element.getBoundingClientRect().top,
      bottom: element.getBoundingClientRect().bottom,
      viewportTop: viewport.getBoundingClientRect().top,
      viewportBottom: viewport.getBoundingClientRect().bottom,
    };
  });
  expect(bounds.top).toBeGreaterThanOrEqual(bounds.viewportTop);
  expect(bounds.top - bounds.viewportTop).toBeLessThan(36);
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewportBottom);
});

test("the mobile reader keeps the visible passage during reconnection and catches up in place", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.addInitScript(() => {
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          margentConnection: {
            postMessage: (event: string) =>
              Promise.resolve(
                event !== "authorize" ||
                  !document.documentElement.hasAttribute("data-test-offline"),
              ),
          },
        },
      },
    });
  });
  const peer = await library(context);
  await open(page);
  const passage = page.locator('[data-block="p20"]');
  await passage.scrollIntoViewIfNeeded();
  await settle(page);
  const scrollTop = () => page.locator(".reader-scroll").evaluate((el) => el.scrollTop);
  const position = await scrollTop();
  expect(position).toBeGreaterThan(0);
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-test-offline", "");
  });
  await peer.disconnect();
  const notice = page.getByRole("status").filter({ hasText: "Reading offline" });
  await showReaderTools(page);
  const chat = page.getByRole("button", { name: "Chat", exact: true });
  await expect(chat).toBeDisabled();
  await expect(notice).toBeVisible();
  // The notice fades while the service is still down, even as the connection retries.
  await expect(notice).toBeHidden();
  await expect(chat).toBeDisabled();
  await expect(passage).toBeInViewport();
  expect(await scrollTop()).toBe(position);
  expect(
    peer.apply({
      operations: [
        { type: "add", patch: inserted("missed", "p25", "Change made while disconnected") },
      ],
    }).ok,
  ).toBe(true);
  await page.evaluate(() => {
    document.documentElement.removeAttribute("data-test-offline");
  });
  await expect(chat).toBeEnabled({ timeout: 10000 });
  await expect(page.getByText("Change made while disconnected", { exact: true })).toBeAttached();
  expect(await scrollTop()).toBe(position);
});

test("patch changes above and inside the viewport preserve the focused block within one pixel", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await page.locator('[data-block="p20"]').evaluate((element) => {
    const container = element.closest(".reader-scroll");
    if (container === null) throw new Error("No scroll container");
    container.scrollTop +=
      element.getBoundingClientRect().top - container.getBoundingClientRect().top - 180;
  });
  await settle(page);
  await page.locator('[data-block="p20"]').click();
  const baseline = await page
    .locator('[data-block="p20"]')
    .evaluate((element) => element.getBoundingClientRect().top);
  const transactions: Transaction[] = [
    { operations: [{ type: "add", patch: inserted("above", "p2") }] },
    { operations: [{ type: "add", patch: rewritten("above-rewrite", "p4") }] },
    { operations: [{ type: "add", patch: inserted("inside", "p19") }] },
    { operations: [{ type: "add", patch: rewritten("focused-rewrite", "p20") }] },
    { operations: [{ type: "setEnabled", patchId: "inside", enabled: false }] },
    { operations: [{ type: "setEnabled", patchId: "inside", enabled: true }] },
    { operations: [{ type: "setEnabled", patchId: "focused-rewrite", enabled: false }] },
    { operations: [{ type: "setEnabled", patchId: "focused-rewrite", enabled: true }] },
  ];
  for (const transaction of transactions) {
    const sampling = page.evaluate(async () => {
      const positions: number[] = [];
      const end = performance.now() + 400;
      while (performance.now() < end) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => {
            resolve();
          }),
        );
        const element = document.querySelector('[data-block="p20"]');
        if (element !== null) positions.push(element.getBoundingClientRect().top);
      }
      return positions;
    });
    expect(peer.apply(transaction).ok).toBe(true);
    const positions = await sampling;
    expect(
      Math.max(...positions.map((position) => Math.abs(position - baseline))),
      JSON.stringify({ transaction, baseline, positions }),
    ).toBeLessThanOrEqual(1);
  }
});

test("the reader's scroll during a cross-fade is kept", async ({ page, context }) => {
  const peer = await library(context);
  await open(page);
  await page.locator('[data-block="p10"]').evaluate((element) => {
    const container = element.closest(".reader-scroll");
    if (container === null) throw new Error("No scroll container");
    container.scrollTop +=
      element.getBoundingClientRect().top - container.getBoundingClientRect().top;
  });
  await settle(page);
  const waiting = page.evaluate(async () => {
    while (!document.getAnimations().some((animation) => animation.playState === "running")) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          resolve();
        }),
      );
    }
  });
  // A block in view below the passage the reader scrolls past changes and cross-fades.
  expect(peer.apply({ operations: [{ type: "add", patch: rewritten("below", "p14") }] }).ok).toBe(
    true,
  );
  await waiting;
  const scrolled = await page.locator('[data-block="p12"]').evaluate(async (element) => {
    const container = element.closest(".reader-scroll");
    if (container === null) throw new Error("No scroll container");
    container.scrollTop += 200;
    await new Promise((resolve) => {
      container.addEventListener("scroll", resolve, { once: true });
    });
    return element.getBoundingClientRect().top;
  });
  await settle(page);
  const settled = await page
    .locator('[data-block="p12"]')
    .evaluate((element) => element.getBoundingClientRect().top);
  expect(Math.abs(settled - scrolled)).toBeLessThanOrEqual(1);
});

test("peek restores the exact source, comparison remains open, and every author has distinct marks", async ({
  page,
  context,
}) => {
  await library(context, forms());
  await open(page);
  for (const author of ["agent", "reader"]) {
    for (const form of ["highlight", "marginNote", "popover"])
      await expect(page.locator(`.patch-mark.${form}[data-author="${author}"]`)).toHaveCount(1);
    await expect(page.locator(`.inserted-block[data-author="${author}"]`)).toHaveCount(1);
    await expect(page.locator(`.rewrite-block[data-author="${author}"]`)).toHaveCount(1);
  }
  const fonts = await page.evaluate(() =>
    ["source", "agent", "reader"].map((author) => {
      const element = document.querySelector(`[data-author="${author}"][data-leaf]`);
      if (element === null) throw new Error("Missing author");
      return getComputedStyle(element).fontFamily;
    }),
  );
  expect(new Set(fonts).size).toBe(3);
  const block = page.locator('.rewrite-block[data-author="agent"]');
  await block.scrollIntoViewIfNeeded();
  const badge = block.getByRole("button", { name: "Original", exact: true });
  await badge.hover();
  await page.mouse.down();
  await page.waitForTimeout(220);
  const source = chapter.blocks[2];
  if (source === undefined || !isLeafBlock(source)) throw new Error("Missing source fixture");
  await expect(block.locator(".original-version")).toHaveText(blockText(source));
  await expect(block.locator('[data-block="p2"]')).toBeHidden();
  const bounds = await badge.boundingBox();
  if (!bounds) throw new Error("Missing origin badge");
  await page.mouse.move(bounds.x + 2, bounds.y + 2);
  await expect(block.locator(".original-version")).toBeVisible();
  await page.mouse.up();
  await expect(block.locator('[data-block="p2"]')).toBeVisible();
  await expect(block.locator(".patch-comparison")).toBeHidden();
  await badge.press("Enter");
  await expect(block.locator(".patch-comparison")).toBeVisible();
  await block.getByRole("button", { name: "Switch off", exact: true }).click();
  await expect(page.locator('[data-block="p2"]')).toHaveText(blockText(source));
});

test("reader notes synchronize across windows, edit conditionally, and use window-local undo", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  const other = await context.newPage();
  await open(other);
  await page.locator('[data-block="p0"]').evaluate((element) => {
    const text = element.firstChild;
    if (text === null) throw new Error("No text");
    const range = document.createRange();
    range.setStart(text, 3);
    range.setEnd(text, 20);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.getByRole("button", { name: "Add a note", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Margin note", exact: true })
    .fill("A shared reader note");
  expect(await page.evaluate(() => window.margent?.undo())).toBe(false);
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await settle(other);
  await expect(notes(other)).toContainText("A shared reader note");
  expect(peer.layer.patches[0]?.anchor.quote).toBe("The reader follow");
  expect(await other.evaluate(() => window.margent?.undo())).toBe(false);
  await notes(page).getByRole("button", { name: "Inspect patch" }).click();
  await page.getByRole("button", { name: "Edit note", exact: true }).click();
  await page.getByRole("textbox", { name: "Margin note", exact: true }).fill("Edited reader note");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await settle(other);
  await expect(notes(other)).toContainText("Edited reader note");
  expect(peer.submissions.at(-1)?.transaction.operations[0]).toMatchObject({
    type: "replace",
    expected: { operation: "marginNote" },
  });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await expect(notes(other)).toContainText("A shared reader note");
  expect(await page.evaluate(() => window.margent?.redo())).toBe(true);
  await expect(notes(other)).toContainText("Edited reader note");
  await notes(page).getByRole("button", { name: "Inspect patch" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(notes(other)).toHaveCount(0);
});

test("collapsed and detached patches stay inspectable, and preference changes reach the surface", async ({
  page,
  context,
}) => {
  const rewrite = rewritten("rewrite", "p1");
  await library(context, [
    rewrite,
    { ...header("collapsed", "p1", "reader"), kind: "annotation", operation: "highlight" },
    {
      ...header("detached", "missing", "reader"),
      kind: "annotation",
      operation: "marginNote",
      note: [{ type: "paragraph", id: "note", content: [{ type: "text", text: "Detached note" }] }],
    },
  ]);
  await open(page);
  await expect(page.getByText("Annotations on hidden text", { exact: true })).toBeVisible();
  await showReaderTools(page);
  await page.getByRole("button", { name: "Detached patches (1)", exact: true }).click();
  await expect(page.getByText("Detached note", { exact: true })).toBeVisible();
  await expect(page.locator(".patch-list-entry blockquote")).toHaveText(
    "The reader follows a passage",
  );
  await page.evaluate(() =>
    window.margent?.preferencesChanged({ insertedBlockStyle: "sheet", marginNoteStyle: "card" }),
  );
  await expect(page.locator("html")).toHaveAttribute("data-inserted-block-style", "sheet");
  await expect(page.locator("html")).toHaveAttribute("data-margin-note-style", "card");
});

test("marks keep table cells in place and open the patch of the mark that is activated", async ({
  page,
  context,
}) => {
  const anchor = (blockId: string, quote: string, prefix?: string) => ({
    ...header(`${blockId}-${quote}`, blockId, "reader"),
    anchor: { blockId, quote, ...(prefix === undefined ? {} : { prefix }) },
  });
  const note = [
    { type: "paragraph" as const, id: "n", content: [{ type: "text" as const, text: "Note" }] },
  ];
  await library(context, [
    { ...anchor("table", "Apple"), id: "cell", kind: "annotation", operation: "highlight" },
    {
      ...anchor("p3", "The reader follows a passage", "3. "),
      id: "outer",
      kind: "annotation",
      operation: "highlight",
    },
    {
      ...anchor("p3", "The reader follows a passage", "3. "),
      id: "same",
      kind: "annotation",
      operation: "marginNote",
      note,
    },
    {
      ...anchor("p3", "follows", "3. The reader "),
      id: "inner",
      kind: "annotation",
      operation: "marginNote",
      note,
    },
  ]);
  await open(page);
  const cells = await page
    .locator('[data-block="table"]')
    .evaluate((block) =>
      [...(block.querySelector("table")?.rows ?? [])].map((row) =>
        [...row.cells].map((cell) => cell.textContent),
      ),
    );
  expect(cells).toEqual([
    ["Apple", "Banana"],
    ["Cherry", "Date"],
  ]);
  await expect(page.locator('td > .patch-mark[data-patch="cell"]')).toHaveText("Apple");

  const dialog = page.getByRole("dialog");
  await page.locator('.patch-mark[data-patch="same"]').dispatchEvent("click");
  await expect(dialog.getByRole("heading")).toHaveText("Margin note");
  await page.keyboard.press("Escape");
  await page.locator('.patch-mark[data-patch="outer"]').dispatchEvent("click");
  await expect(dialog.getByRole("heading")).toHaveText("Highlight");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.locator('.patch-mark[data-patch="inner"]').click();
  await expect(dialog.getByRole("heading")).toHaveText("Margin note");
  await expect(dialog).toHaveCount(1);
});

test("a link in a patch dialog goes to its passage and keeps the document open", async ({
  page,
  context,
}) => {
  await library(context, [
    {
      ...header("linked", "p1", "agent"),
      kind: "annotation",
      operation: "marginNote",
      note: [
        {
          type: "paragraph",
          id: "linked-note",
          content: [
            {
              type: "link",
              target: { kind: "location", blockId: "p40" },
              children: [{ type: "text", text: "Later passage" }],
            },
          ],
        },
      ],
    },
  ]);
  await open(page);
  const route = await page.evaluate(() => location.hash);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Patches", exact: true }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Later passage" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => location.hash)).toBe(route);
  await expect(page.locator('[data-block="p40"]')).toBeInViewport();
});

test("marked links navigate on click and their focused marks open on Enter and Space", async ({
  page,
  context,
}) => {
  await library(context, [
    {
      ...header("internal-link", "source-links", "reader"),
      anchor: { blockId: "source-links", quote: "Later passage" },
      kind: "annotation",
      operation: "highlight",
    },
    {
      ...header("external-link", "source-links", "reader"),
      anchor: { blockId: "source-links", quote: "External reference" },
      kind: "annotation",
      operation: "highlight",
    },
  ]);
  await open(page);
  await page.evaluate(() => {
    window.open = (url) => {
      document.documentElement.dataset["openedExternal"] = String(url);
      return null;
    };
  });
  const route = await page.evaluate(() => location.hash);
  const dialog = page.getByRole("dialog");
  const internal = page.locator('.patch-mark[data-patch="internal-link"]');
  const external = page.locator('.patch-mark[data-patch="external-link"]');
  await internal.click();
  await page.getByRole("button", { name: "Go to passage" }).click();
  await expect(page.locator('[data-block="p40"]')).toBeInViewport();
  expect(await page.evaluate(() => location.hash)).toBe(route);
  await expect(dialog).toHaveCount(0);
  await external.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-opened-external",
    "https://example.com/reference",
  );
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => {
    delete document.documentElement.dataset["openedExternal"];
  });
  for (const mark of [internal, external]) {
    for (const key of ["Enter", "Space"]) {
      await mark.focus();
      await page.keyboard.press(key);
      await expect(dialog.getByRole("heading")).toHaveText("Highlight");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }
  }
  await expect(page.locator("html")).not.toHaveAttribute("data-opened-external");
  expect(await page.evaluate(() => location.hash)).toBe(route);
});
