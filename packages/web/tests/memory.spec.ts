import { expect, test, type Page } from "@playwright/test";
import type { ExplainedSummary, PauseRequest, ProfileEntry } from "@margent/protocol";
import { showReaderTools, chapter, library, rewritten, sourceId, versionId } from "./library.js";

const deletionTiming =
  "Margent removes the text from this computer’s own files immediately. If a copy came from another computer, the deletion must sync there first. The next time Margent reads the affected profile or history on that computer, it removes the text from its files. The updated files then sync to your other computers.";

const pauseAtStart = {
  id: expect.stringMatching(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  ),
  versionId,
  blockId: "p0",
};

function explanation(text: string, blockId = "p2"): ExplainedSummary {
  return {
    id: crypto.randomUUID(),
    term: "reader",
    sourceId,
    versionId,
    blockId,
    sourceTitle: chapter.title,
    createdAt: Date.UTC(2026, 0, 15),
    body: [
      {
        id: "answer",
        type: "paragraph",
        content: [{ type: "strong", children: [{ type: "text", text }] }],
      },
    ],
  };
}

test("profile entries can be added, edited in place, and permanently deleted, with their inferred sources shown", async ({
  page,
  context,
}) => {
  const inferred: ProfileEntry = {
    id: crypto.randomUUID(),
    category: "style",
    text: "Prefers short examples",
    origin: "inferred",
    from: { sourceId, conversationId: "chat" },
    createdAt: 1,
    updatedAt: 1,
  };
  await library(context, [], {
    profile: [
      inferred,
      {
        ...inferred,
        id: crypto.randomUUID(),
        text: "Prefers diagrams",
        from: { sourceId: "unlisted", conversationId: "chat" },
      },
    ],
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("tab", { name: "Memory" }).click();
  const profile = page.getByRole("region", { name: "Reader profile" });
  await expect(profile).toContainText("Inferred · A fixed chapter");
  await expect(profile).toContainText("Inferred · Source not in this library");
  await profile.getByLabel("Category").selectOption("environment");
  const field = profile.getByLabel("Profile entry");
  // Entry text is not autocorrected or completed, so typed values stay as typed and no pending
  // suggestion takes the first click.
  await expect(field).toHaveAttribute("spellcheck", "false");
  await expect(field).toHaveAttribute("autocorrect", "off");
  await expect(field).toHaveAttribute("writingsuggestions", "false");
  await field.pressSequentially("Uses PostgreSQL");
  await profile.getByRole("button", { name: "Add entry" }).click();
  const row = profile.getByRole("listitem").filter({ hasText: "Uses PostgreSQL" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Edit" }).click();
  const editor = profile
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: "Save changes" }) });
  await editor.getByLabel("Profile entry").fill("Uses SQLite");
  await editor.getByLabel("Category").selectOption("knowledge");
  await editor.getByRole("button", { name: "Save changes" }).click();
  const edited = profile.getByRole("listitem").filter({ hasText: "Uses SQLite" });
  await expect(edited).toBeVisible();
  await expect(profile.getByRole("heading", { name: "Knowledge" })).toBeVisible();
  await edited.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete profile entry" });
  await expect(confirm).toContainText("Permanently delete");
  await expect(confirm).toContainText(deletionTiming);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await edited.getByRole("button", { name: "Delete" }).click();
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(edited).toHaveCount(0);
  await expect(profile.getByText("Prefers short examples")).toBeVisible();
});

test("reading history refreshes on events and supports removing an explanation and clearing all records", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], {
    history: { passages: 2, explained: [explanation("A person who reads.")] },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("tab", { name: "Memory" }).click();
  const history = page.getByRole("region", { name: "Reading history" });
  await expect(history).toContainText("2 passages");
  peer.explain({
    ...explanation("An annotation."),
    term: "Note",
    createdAt: Date.UTC(2026, 1, 16),
  });
  const records = history.getByRole("listitem");
  await expect(records.first()).toContainText("Note");
  await expect(records.first()).toContainText("Feb 16, 2026");
  await records.first().getByRole("button", { name: "Remove" }).click();
  const confirm = page.getByRole("dialog", { name: "Remove explanation" });
  await expect(confirm).toContainText("Permanently remove");
  await expect(confirm).toContainText(deletionTiming);
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(records).toHaveCount(1);
  await expect(records.first()).toContainText("reader");
  await history.getByRole("button", { name: "Clear reading history" }).click();
  const clear = page.getByRole("dialog", { name: "Clear reading history" });
  await expect(clear).toContainText("permanently deletes");
  await expect(clear).toContainText(deletionTiming);
  await clear.getByRole("button", { name: "Clear reading history" }).click();
  await expect(records).toHaveCount(0);
  await expect(history).toContainText("0 passages");
});

async function markedBlocks(page: Page) {
  return page.evaluate(() =>
    [...(CSS.highlights.get("explained-term") ?? [])].map((range) => ({
      text: range instanceof Range ? range.toString() : undefined,
      block:
        range.startContainer.parentElement?.closest<HTMLElement>("[data-block]")?.dataset["block"],
    })),
  );
}

test("explained terms mark displayed occurrences and open the earlier answers and passage preview", async ({
  page,
  context,
}) => {
  const previous = explanation("First definition.", "p1");
  const decomposed = "cafe\u0301";
  const foreign = {
    ...explanation("A person reading.", "p0"),
    sourceId: "other",
    sourceTitle: "A different book",
  };
  const peer = await library(context, [], {
    chapter: {
      ...chapter,
      blocks: [
        ...chapter.blocks,
        {
          type: "paragraph",
          id: "accented",
          content: [{ type: "text", text: `At the ${decomposed} today.` }],
        },
        { type: "codeListing", id: "code", code: "reader" },
        { type: "formula", id: "formula", tex: "reader" },
        {
          type: "paragraph",
          id: "mixed",
          content: [
            { type: "text", text: "reader " },
            { type: "inlineFormula", tex: "reader" },
          ],
        },
      ],
    },
    history: {
      passages: 0,
      explained: [
        foreign,
        { ...foreign, id: crypto.randomUUID() },
        previous,
        { ...explanation("A coffee shop."), term: "café" },
      ],
    },
  });
  await page.goto(`/#/read/${sourceId}`);
  await expect.poll(() => markedBlocks(page)).toContainEqual({ block: "p0", text: "reader" });
  expect(await markedBlocks(page)).toContainEqual({ block: "accented", text: decomposed });
  peer.explain(explanation("The person following this passage.", "p2"));
  await expect
    .poll(async () => (await markedBlocks(page)).filter((item) => item.block === "p2"))
    .toHaveLength(0);
  const markers = await markedBlocks(page);
  expect(markers.some(({ block }) => ["code", "formula", "p1", "p2"].includes(block ?? ""))).toBe(
    false,
  );
  expect(markers.filter(({ block }) => block === "mixed")).toHaveLength(1);
  const word = page.locator('[data-block="p0"]');
  const point = await word.evaluate((leaf) => {
    const node = leaf.firstChild;
    if (!(node instanceof Text)) throw new Error("Expected a paragraph of text.");
    const index = node.data.indexOf("reader");
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + 6);
    const rect = range.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  const card = page.getByRole("dialog", { name: "Explained before" });
  await expect(card.getByText("The person following this passage.")).toBeVisible();
  await expect(
    card.locator("strong").filter({ hasText: "The person following this passage." }),
  ).toBeVisible();
  await expect(card).toContainText("A different book");
  await expect(card).not.toContainText("First definition.");
  await expect(card.getByRole("link", { name: "Preview earlier passage" })).toHaveCount(1);
  await card.getByRole("link", { name: "Preview earlier passage" }).click();
  const preview = card.getByRole("complementary", { name: "Passage preview" });
  await expect(preview).toContainText("2. The reader");
  await preview.getByRole("button", { name: "Close" }).click();
  await card.getByRole("button", { name: "Close" }).click();
  await page.mouse.dblclick(point.x, point.y);
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString().trim()))
    .toBe("reader");
  const first = page.getByRole("toolbar").getByRole("button").first();
  await expect(first).toHaveText("Explained before");
  await expect(card).toHaveCount(0);
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  const patch = {
    ...rewritten("changed", "p3"),
    replacement: [{ type: "text" as const, text: "A READER reads" }],
  };
  peer.apply({ operations: [{ type: "add", patch }] });
  await expect.poll(() => markedBlocks(page)).toContainEqual({ block: "p3", text: "READER" });
});

test("a pause requires a continuous focused, visible minute and is reported once per block", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await page.clock.install();
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  await page.clock.fastForward(30_000);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(70_000);
  expect(peer.pauses).toHaveLength(0);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(30_000);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.clock.fastForward(70_000);
  expect(peer.pauses).toHaveLength(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.fastForward(59_000);
  expect(peer.pauses).toHaveLength(0);
  await page.clock.fastForward(1_000);
  await expect.poll(() => peer.pauses).toEqual([pauseAtStart]);
  await page.clock.fastForward(65_000);
  expect(peer.pauses).toHaveLength(1);

  await showReaderTools(page);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("link", { name: "A fixed chapter" }).click();
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect.poll(() => peer.pauses).toEqual([pauseAtStart, pauseAtStart]);
  expect(peer.pauses[1]?.id).not.toBe(peer.pauses[0]?.id);
});

test("a reconnect retries a saved pause with its original ID after the response is lost", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { dropFirstPauseResponse: true });
  const attempts: PauseRequest[] = [];
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/history/pauses", async (route) => {
    attempts.push(route.request().postDataJSON() as PauseRequest);
    if (attempts.length === 2) await pending;
    await route.fallback();
  });
  const reconnect = async () => {
    const refreshed = page.waitForResponse("**/explained");
    await peer.disconnect();
    await refreshed;
  };
  await page.clock.install();
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  const failure = page.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/history/pauses"),
  );
  await page.clock.fastForward(60_000);
  await failure;
  expect(peer.pauses).toEqual([pauseAtStart]);
  const saved = peer.pauses[0];
  const acknowledgment = page.waitForResponse("**/history/pauses");
  try {
    await reconnect();
    await expect.poll(() => attempts).toEqual([saved, saved]);
    await reconnect();
    await page.clock.fastForward(60_000);
    expect(attempts).toHaveLength(2);
  } finally {
    release?.();
  }
  expect((await acknowledgment).status()).toBe(204);
  await reconnect();
  expect(attempts).toHaveLength(2);
  expect(peer.pauses).toEqual([saved]);
});

test("a pause report undelivered for an hour is not retried", async ({ page, context }) => {
  const peer = await library(context, [], { dropFirstPauseResponse: true });
  const attempts: PauseRequest[] = [];
  await page.route("**/history/pauses", async (route) => {
    attempts.push(route.request().postDataJSON() as PauseRequest);
    await route.fallback();
  });
  await page.clock.install();
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  const failure = page.waitForEvent("requestfailed", (request) =>
    request.url().endsWith("/history/pauses"),
  );
  await page.clock.fastForward(60_000);
  await failure;
  expect(attempts).toHaveLength(1);
  await page.clock.fastForward(60 * 60_000 + 1_000);
  const expired = page.waitForEvent("console", (message) =>
    message.text().includes("could not be sent within an hour"),
  );
  await peer.disconnect();
  await expired;
  expect(attempts).toHaveLength(1);
  expect(peer.pauses).toHaveLength(1);
});
