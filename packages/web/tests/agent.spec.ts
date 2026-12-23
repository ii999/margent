import { expect, test, type Page } from "@playwright/test";
import type { Patch } from "@margent/document";
import { showReaderTools, chapter, library, sourceId } from "./library.js";

async function open(page: Page) {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
}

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

/** The largest distance of a block's top from `baseline` while `action` runs and settles. */
async function drift(page: Page, blockId: string, baseline: number, action: () => void) {
  const sampling = page.evaluate(async (id) => {
    const positions: number[] = [];
    const end = performance.now() + 450;
    while (performance.now() < end) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          resolve();
        }),
      );
      const element = document.querySelector(`[data-block="${id}"]`);
      if (element !== null) positions.push(element.getBoundingClientRect().top);
    }
    return positions;
  }, blockId);
  action();
  const positions = await sampling;
  return Math.max(...positions.map((position) => Math.abs(position - baseline)));
}

test("a streamed insertion reserves its place, holds the focused passage, and reaches a second window from its beginning", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await select(page, "p3", 3, 31);
  await page.getByRole("button", { name: "Background", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (request === undefined) throw new Error("No operation was requested");
  expect(request).toMatchObject({
    action: "background",
    selection: { kind: "prose", anchor: { blockId: "p3", quote: "The reader follows a passage" } },
    readerLanguage: "en",
  });

  // The reader acts on a passage below the insertion while the answer is written.
  await page.locator('[data-block="p5"]').click();
  const focused = page.locator('[data-block="p5"]');
  const baseline = await focused.evaluate((element) => element.getBoundingClientRect().top);
  const operation = peer.operation("op1", request);
  const placeholder = page.locator(".inserted-block.streaming");

  expect(
    await drift(page, "p5", baseline, () => {
      operation.start("insertBlocks", 150);
    }),
  ).toBeLessThanOrEqual(1);
  await expect(placeholder).toHaveCount(1);
  const reserved = await placeholder.evaluate((element) => element.getBoundingClientRect().height);
  expect(reserved).toBeGreaterThan(200);
  expect(await placeholder.textContent()).toBe("");

  const portions = [
    "The passage belongs to a tradition ",
    "of observational writing. ",
    "Each remark is kept beside the words it describes, ",
    "so that a reader can compare them.\n\nLater writers ",
    "adopted the same habit.",
  ];
  const other = await context.newPage();
  for (const [index, portion] of portions.entries()) {
    expect(
      await drift(page, "p5", baseline, () => {
        operation.output(portion);
      }),
    ).toBeLessThanOrEqual(1);
    if (index === 1) {
      await open(other);
      await expect(other.locator(".inserted-block.streaming")).toContainText(
        "The passage belongs to a tradition of observational writing.",
      );
    }
  }
  await expect(other.locator(".inserted-block.streaming")).toContainText(
    "Later writers adopted the same habit.",
  );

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
          {
            type: "paragraph",
            id: "answer.0",
            content: [{ type: "text", text: portions.join("").replace("\n\n", " ") }],
          },
        ],
      },
    ],
  };
  expect(
    await drift(page, "p5", baseline, () => {
      operation.end(
        { kind: "committed", epoch: "test", sequence: 1 },
        {
          operations: [{ type: "add", patch: answer }],
        },
      );
    }),
  ).toBeLessThanOrEqual(1);
  await expect(page.locator(".inserted-block.streaming")).toHaveCount(0);
  await expect(other.locator('[data-block="answer.answer"]')).toContainText("Later writers");
  await expect(
    page
      .locator(
        '[data-block="answer.answer"][data-author="agent"], [data-block="answer.answer"] [data-author="agent"], [data-author="agent"] [data-block="answer.answer"]',
      )
      .first(),
  ).toBeVisible();

  // The result is the latest change of the window that asked for it, and undo reverts it.
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await expect(other.locator('[data-block="answer.answer"]')).toHaveCount(0);
  expect(await other.evaluate(() => window.margent?.undo())).toBe(false);
});

test("a short term of several words is a word, so Meaning is offered for it", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await select(page, "p7", 7, 21);
  await page.getByRole("button", { name: "Meaning", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  expect(peer.operationRequests[0]?.selection).toMatchObject({
    kind: "word",
    text: "reader follows",
  });
});

test("a popover streams into its card and leaves nothing when dismissed", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await select(page, "p7", 7, 13);
  await page.getByRole("button", { name: "Meaning", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (request === undefined) throw new Error("No operation was requested");
  expect(request.selection).toMatchObject({ kind: "word", text: "reader" });
  const operation = peer.operation("op1", request);
  operation.start("popover", 60);
  const card = page.getByRole("dialog", { name: "Meaning" });
  await expect(card).toContainText("Waiting for the model");
  operation.output("Here, the person who reads.");
  await expect(card).toContainText("Here, the person who reads.");
  await expect(card.getByRole("button", { name: "Pin" })).toBeDisabled();
  operation.end({
    kind: "popover",
    body: [
      { type: "paragraph", id: "b", content: [{ type: "text", text: "The person who reads." }] },
    ],
  });
  await expect(card).toContainText("The person who reads.");
  await expect(card.getByRole("button", { name: "Pin" })).toBeEnabled();
  await card.getByRole("button", { name: "Dismiss" }).click();
  await expect(card).toHaveCount(0);
  expect(peer.layer.patches).toEqual([]);
});

test("a popover follow-up seeds a passage thread and names its passage in the chat panel", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1050, height: 850 });
  const peer = await library(context);
  await open(page);
  await select(page, "p7", 7, 13);
  await page.getByRole("button", { name: "Meaning", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (!request) throw new Error("Missing operation request");
  const operation = peer.operation("op1", request);
  operation.start("popover", 30);
  operation.end({
    kind: "popover",
    body: [
      { type: "paragraph", id: "result", content: [{ type: "text", text: "A person who reads." }] },
    ],
  });
  await page.getByRole("button", { name: "Ask a follow-up" }).click();
  await page.getByRole("textbox", { name: "Ask a follow-up" }).fill("In this chapter?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => peer.chatRequests[0]?.seed)
    .toEqual({ kind: "operation", operationId: "op1" });
  const thread = page.locator("[data-thread]");
  await expect(thread.getByText("A person who reads.")).toBeVisible();
  await thread.locator("..").locator("summary").click();
  await expect(thread).toBeHidden();
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "reader In this chapter?" }).click();
  await expect(thread.getByText("In this chapter?")).toBeVisible();
  await page.getByRole("button", { name: "Patches", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Switch off" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Inspect patch" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Delete" })).toHaveCount(0);
});

test("selecting a rendered formula sends its original TeX to the selected action", async ({
  page,
  context,
}) => {
  const tex = "a^2 + b^2 = c^2";
  const peer = await library(context, [], {
    chapter: { ...chapter, blocks: [{ type: "formula", id: "formula", tex }, ...chapter.blocks] },
  });
  await open(page);
  await page.locator('[data-block="formula"] .katex-html').evaluate((formula) => {
    const range = document.createRange();
    range.selectNodeContents(formula);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.getByRole("button", { name: "Derivation", exact: true }).click();
  await expect
    .poll(() => peer.operationRequests[0])
    .toMatchObject({
      action: "derivation",
      selection: { kind: "formula", text: tex, anchor: { blockId: "formula", quote: tex } },
    });
});

test("a model that was not ready can retry the same selection without repeating the request automatically", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await page.route(
    "**/operations",
    async (route) => {
      await route.fulfill({ status: 409, json: { error: "noCredential" } });
    },
    { times: 1 },
  );
  await open(page);
  await select(page, "p3", 3, 31);
  await page.getByRole("button", { name: "Background", exact: true }).click();
  const warning = page.getByRole("alert").filter({ hasText: "No model is available" });
  await expect(warning).toBeVisible();
  expect(peer.operationRequests).toHaveLength(0);
  await warning.getByRole("button", { name: "Try again" }).click();
  await expect(warning).toHaveCount(0);
  await expect
    .poll(() => peer.operationRequests)
    .toMatchObject([
      {
        action: "background",
        selection: {
          kind: "prose",
          text: "The reader follows a passage",
          anchor: { blockId: "p3", quote: "The reader follows a passage" },
        },
      },
    ]);
  expect(peer.chatRequests).toHaveLength(0);
});

test("a failed or cancelled operation says what happened and leaves nothing", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await select(page, "p9", 3, 31);
  await page.getByRole("button", { name: "Example", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const first = peer.operationRequests[0];
  if (first === undefined) throw new Error("No operation was requested");
  const failing = peer.operation("op1", first);
  failing.start("insertBlocks", 150);
  failing.output("A partial answer");
  await expect(page.locator(".inserted-block.streaming")).toContainText("A partial answer");
  failing.end({ kind: "failed", reason: "provider", message: "401 The API key is invalid." });
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("The model provider did not complete Example");
  await expect(alert).toContainText("401 The API key is invalid.");
  await expect(page.locator(".inserted-block.streaming")).toHaveCount(0);
  await expect(page.getByText("A partial answer")).toHaveCount(0);

  await select(page, "p9", 3, 31);
  await page.getByRole("button", { name: "Example", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(2);
  const second = peer.operationRequests[1];
  if (second === undefined) throw new Error("No operation was requested");
  const cancelled = peer.operation("op2", second);
  cancelled.start("insertBlocks", 150);
  await expect(page.getByRole("status")).toContainText("Example: writing…");
  cancelled.end({ kind: "cancelled" });
  await expect(page.getByRole("alert")).toContainText("Example was cancelled");
  expect(peer.layer.patches).toEqual([]);
});

test("a triple-click explains just the selected paragraph, including in a paginated book", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { kind: "epub" });
  await open(page);
  const paragraph = page.locator('[data-block="p1"]').first();
  const text = (await paragraph.innerText()).trim();
  await paragraph.click({ clickCount: 3, position: { x: 110, y: 10 } });
  const explain = page.getByRole("button", { name: "Explain", exact: true });
  await expect(explain).toBeVisible();
  // The first character of a different block must not be silently dropped.
  await paragraph.evaluate((el) => {
    const next = el.nextElementSibling?.firstChild;
    if (!next) throw new Error("Missing second paragraph");
    const range = document.createRange();
    range.setStart(el, 0);
    range.setEnd(next, 1);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(explain).toHaveCount(0);
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges();
  });
  await paragraph.click({ clickCount: 3, position: { x: 110, y: 10 } });
  await explain.click();
  await expect
    .poll(() => peer.operationRequests[0])
    .toMatchObject({
      action: "explain",
      selection: { text, anchor: { blockId: "p1", quote: text } },
    });
  expect(peer.chatRequests).toHaveLength(0);
});
