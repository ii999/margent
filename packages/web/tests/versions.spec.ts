// Source versions in the reader: moving to a new version, the update notice, detached patches
// with their former passages, re-anchoring and deletion, earlier versions, and checks for updates.
import type { Chapter, Patch } from "@margent/document";
import { expect, test, type Page } from "@playwright/test";
import { showReaderTools, library, sourceId } from "./library.js";

function chapterOf(texts: readonly (readonly [string, string])[]): Chapter {
  return {
    id: "chapter",
    title: "A fixed chapter",
    blocks: texts.map(([id, text]) => ({
      type: "paragraph" as const,
      id,
      content: [{ type: "text" as const, text }],
    })),
  };
}

const STEADY = "These steady words stay in every version of the page.";
const VANISHING = "These vanishing words leave the page in its next version.";
const REPLACEMENT = "A newly written paragraph takes the place of the old one.";
const first = chapterOf([
  ["version001.1", STEADY],
  ["version001.2", VANISHING],
]);
const second = chapterOf([
  ["version002.1", STEADY],
  ["version002.2", REPLACEMENT],
]);

function highlight(id: string, blockId: string, quote: string): Patch {
  return {
    id,
    anchor: { blockId, quote },
    author: "reader",
    trigger: { kind: "readerAction" },
    enabled: true,
    pinned: false,
    createdAt: 1,
    kind: "annotation",
    operation: "highlight",
  };
}

const kept = highlight("kept", "version001.1", "steady words");
const lost = highlight("lost", "version001.2", "vanishing words");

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

test("a window moves to a new version with a notice, and a detached patch leads to its earlier passage", async ({
  page,
  context,
}) => {
  const peer = await library(context, [kept, lost], { chapter: first });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="version001.2"]')).toBeVisible();

  peer.newVersion({
    id: "version002",
    chapters: [second],
    layer: { patches: [{ ...kept, anchor: { ...kept.anchor, blockId: "version002.1" } }, lost] },
    reanchored: 1,
    detached: 1,
  });
  await expect(page.locator('[data-block="version002.2"]')).toBeVisible();
  await expect(page.locator('[data-block="version001.2"]')).toHaveCount(0);
  const notice = page.getByRole("status").filter({ hasText: "This document was updated" });
  await expect(notice).toContainText(
    "1 patch is detached because the passage it quoted is gone; the others moved to the new version.",
  );

  await notice.getByRole("button", { name: "Show detached patches" }).click();
  const list = page.getByRole("dialog", { name: "Detached patches (1)" });
  const former = list.locator("[data-former-passage]");
  await expect(former).toContainText(VANISHING);
  await expect(former.locator("mark")).toHaveText("vanishing words");
  await former.getByRole("button", { name: "Open that version" }).click();

  // The earlier version opens read-only at the passage, with its own layer.
  await expect(page.locator('[data-block="version001.2"]')).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "· read-only" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Rules/u })).toHaveCount(0);
  await select(page, "version001.1", 0, 5);
  await expect(page.getByRole("toolbar", { name: "Actions for the selection" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open the current version" }).click();
  await expect(page.locator('[data-block="version002.2"]')).toBeVisible();
  expect(peer.submissions).toEqual([]);
});

test("an operation started on the earlier version reports its failure after the move to a new version", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter: first });
  await page.goto(`/#/read/${sourceId}`);
  await select(page, "version001.2", 6, 21);
  await page.getByRole("button", { name: "Example", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (request === undefined) throw new Error("No operation was requested");
  const operation = peer.operation("op1", request);
  operation.start("insertBlocks", 150);
  operation.output("A partial answer");
  await expect(page.locator(".inserted-block.streaming")).toContainText("A partial answer");

  peer.newVersion({
    id: "version002",
    chapters: [second],
    layer: { patches: [] },
    reanchored: 0,
    detached: 0,
  });
  await expect(page.locator('[data-block="version002.2"]')).toBeVisible();
  // The operation still runs on the earlier version, and the new version shows none of its text.
  await expect(page.getByRole("status").filter({ hasText: "Example: writing…" })).toBeVisible();
  await expect(page.getByText("A partial answer")).toHaveCount(0);

  // The earlier version shows its stored layer, without the running operation or its control.
  await page.goto(`/#/read/${sourceId}/version001`);
  await expect(page.getByRole("status").filter({ hasText: "· read-only" })).toBeVisible();
  await expect(page.locator('[data-block="version001.2"]')).toBeVisible();
  await expect(page.getByText("A partial answer")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open the current version" }).click();
  await expect(page.locator('[data-block="version002.2"]')).toBeVisible();

  operation.end({ kind: "failed", reason: "sourceUpdated" });
  await expect(page.getByRole("alert")).toContainText(
    "Example was not added because the document was updated while the answer was being written.",
  );
  await expect(page.getByRole("status").filter({ hasText: "Example: writing…" })).toHaveCount(0);
});

test("a popover of the current version is not shown on an earlier version", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter: first });
  await page.goto(`/#/read/${sourceId}`);
  peer.newVersion({
    id: "version002",
    chapters: [second],
    layer: { patches: [] },
    reanchored: 0,
    detached: 0,
  });
  await expect(page.locator('[data-block="version002.1"]')).toBeVisible();
  await select(page, "version002.1", 6, 12);
  await page.getByRole("button", { name: "Meaning", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (request === undefined) throw new Error("No operation was requested");
  const operation = peer.operation("op1", request);
  operation.start("popover", 60);
  operation.end({
    kind: "popover",
    body: [{ type: "paragraph", id: "b", content: [{ type: "text", text: "Not changing." }] }],
  });
  const card = page.getByRole("dialog", { name: "Meaning" });
  await expect(card).toContainText("Not changing.");

  await page.goto(`/#/read/${sourceId}/version001`);
  await expect(page.getByRole("status").filter({ hasText: "· read-only" })).toBeVisible();
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Open the current version" }).click();
  await expect(card).toContainText("Not changing.");
});

test("a detached patch is re-anchored to a selected passage, and a deleted one comes back with Undo", async ({
  page,
  context,
}) => {
  const other = highlight("other", "version001.2", "leave the page");
  const peer = await library(context, [kept, lost, other], { chapter: first });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="version001.2"]')).toBeVisible();
  peer.newVersion({
    id: "version002",
    chapters: [second],
    layer: { patches: [lost, other] },
    reanchored: 0,
    detached: 2,
  });
  await expect(page.locator('[data-block="version002.2"]')).toBeVisible();
  const notice = page.getByRole("status").filter({ hasText: "This document was updated" });
  await expect(notice).toContainText("2 patches are detached");

  await showReaderTools(page);
  await page.getByRole("button", { name: "Detached patches (2)" }).click();
  const list = page.getByRole("dialog", { name: "Detached patches (2)" });
  // The other entry's former passage holds these words too, unmarked.
  await list
    .locator("section")
    .filter({ has: page.locator("mark", { hasText: /^vanishing words$/u }) })
    .getByRole("button", { name: "Re-anchor" })
    .click();
  await expect(page.getByText("Select the passage for this patch.")).toBeVisible();
  await select(page, "version002.2", 2, 12);
  const bar = page.getByRole("toolbar", { name: "Actions for the selection" });
  await expect(bar.getByRole("button")).toHaveText(["Anchor here"]);
  await bar.getByRole("button", { name: "Anchor here" }).click();
  await expect(page.getByText("Select the passage for this patch.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Detached patches (1)" })).toBeVisible();
  // The notice counts the patches that are still detached.
  await expect(notice).toContainText("1 patch is detached");
  expect(peer.layer.patches.find((patch) => patch.id === "lost")?.anchor).toMatchObject({
    blockId: "version002.2",
    quote: "newly writ",
  });

  await showReaderTools(page);
  await page.getByRole("button", { name: "Detached patches (1)" }).click();
  await page
    .getByRole("dialog", { name: "Detached patches (1)" })
    .getByRole("button", { name: "Delete" })
    .click();
  const deleted = page.getByRole("status").filter({ hasText: "The patch was deleted." });
  await expect(deleted).toBeVisible();
  expect(peer.layer.patches.some((patch) => patch.id === "other")).toBe(false);
  await expect(notice).not.toContainText("detached");
  await expect(notice.getByRole("button", { name: "Show detached patches" })).toHaveCount(0);
  await deleted.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "Detached patches (1)" })).toBeVisible();
  expect(peer.layer.patches.some((patch) => patch.id === "other")).toBe(true);
});

test("Check for updates reports a source that is up to date", async ({ page, context }) => {
  const peer = await library(context, [], { chapter: first });
  peer.answerUpdates({ outcome: "unchanged" });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="version001.1"]')).toBeVisible();
  await showReaderTools(page);
  await page.getByRole("button", { name: "Versions" }).click();
  await page
    .getByRole("dialog", { name: "Versions" })
    .getByRole("button", { name: "Check for updates" })
    .click();
  await expect(page.getByText("“A fixed chapter” is up to date.")).toBeVisible();
});

test("dismissing the update notice keeps it dismissed after viewing an earlier version", async ({
  page,
  context,
}) => {
  const peer = await library(context, [kept, lost], { chapter: first });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="version001.1"]')).toBeVisible();
  peer.newVersion({
    id: "version002",
    chapters: [second],
    layer: { patches: [{ ...kept, anchor: { ...kept.anchor, blockId: "version002.1" } }, lost] },
    reanchored: 1,
    detached: 1,
  });
  const notice = page.getByRole("status").filter({ hasText: "This document was updated" });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);

  await page.goto(`/#/read/${sourceId}/version001`);
  await expect(page.getByRole("status").filter({ hasText: "· read-only" })).toBeVisible();
  await page.getByRole("button", { name: "Open the current version" }).click();
  await expect(page.locator('[data-block="version002.1"]')).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("an earlier version omits patch-editing, follow-up, and conversation-mutation controls", async ({
  page,
  context,
}) => {
  const rewritePatch: Patch = {
    id: "rw",
    anchor: { blockId: "version001.1", quote: "steady words" },
    author: "agent",
    trigger: { kind: "readerAction" },
    enabled: true,
    pinned: false,
    createdAt: 1,
    kind: "transform",
    operation: "rewrite",
    replacement: [{ type: "text", text: "rewritten words" }],
  };
  const threadPatch: Patch = {
    id: "thread-patch",
    anchor: { blockId: "version001.2", quote: "vanishing words" },
    author: "reader",
    trigger: { kind: "conversation" },
    enabled: true,
    pinned: false,
    createdAt: 2,
    kind: "annotation",
    operation: "conversation",
    conversationId: "conv-1",
  };
  const peer = await library(context, [rewritePatch, threadPatch], {
    chapter: first,
    conversations: [
      {
        id: "conv-1",
        scope: "passage",
        patchId: "thread-patch",
        title: "About vanishing words",
        createdAt: 2,
        updatedAt: 2,
        messages: [
          { id: "m1", role: "reader", text: "What does this mean?", createdAt: 2 },
          {
            id: "m2",
            role: "agent",
            text: "It refers to the earlier text.",
            body: [
              {
                type: "paragraph",
                id: "mb1",
                content: [{ type: "text", text: "It refers to the earlier text." }],
              },
            ],
            createdAt: 3,
          },
        ],
      },
    ],
  });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="version001.1"]')).toBeVisible();
  peer.newVersion({
    id: "version002",
    chapters: [second],
    layer: { patches: [threadPatch] },
    reanchored: 0,
    detached: 1,
  });
  await expect(page.locator('[data-block="version002.1"]')).toBeVisible();

  await page.goto(`/#/read/${sourceId}/version001`);
  await expect(page.getByRole("status").filter({ hasText: "· read-only" })).toBeVisible();
  // Rewrite comparison opens without Switch off.
  await page.locator(".origin-badge").click();
  const comparison = page.locator(".patch-comparison");
  await expect(comparison).toBeVisible();
  await expect(comparison.getByRole("button", { name: "Switch off" })).toHaveCount(0);
  // Passage conversation opens read-only without Reply or Delete.
  await page.locator("details.margin-note summary").click();
  const thread = page.locator("section.conversation");
  await expect(thread).toContainText("It refers to the earlier text.");
  await expect(thread.getByRole("textbox")).toHaveCount(0);
  await expect(thread.getByRole("button", { name: "Delete" })).toHaveCount(0);
});

test("detached conversation and transform patches re-anchor cleanly", async ({ page, context }) => {
  const rewritePatch: Patch = {
    id: "rw",
    anchor: { blockId: "version001.2", quote: "vanishing words" },
    author: "agent",
    trigger: { kind: "readerAction" },
    enabled: true,
    pinned: false,
    createdAt: 1,
    kind: "transform",
    operation: "rewrite",
    replacement: [{ type: "text", text: "rewritten phrase" }],
  };
  const dependent: Patch = {
    id: "dep",
    anchor: { blockId: "version001.2", transformId: "rw", quote: "rewritten" },
    author: "reader",
    trigger: { kind: "readerAction" },
    enabled: true,
    pinned: false,
    createdAt: 2,
    kind: "annotation",
    operation: "highlight",
  };
  const threadPatch: Patch = {
    id: "thread-patch",
    anchor: { blockId: "version001.2", quote: "leave the page" },
    author: "reader",
    trigger: { kind: "conversation" },
    enabled: true,
    pinned: false,
    createdAt: 3,
    kind: "annotation",
    operation: "conversation",
    conversationId: "conv-1",
  };
  const peer = await library(context, [rewritePatch, dependent, threadPatch], { chapter: first });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="version001.2"]')).toBeVisible();
  peer.newVersion({
    id: "version002",
    chapters: [second],
    layer: { patches: [rewritePatch, dependent, threadPatch] },
    reanchored: 0,
    detached: 3,
  });
  await expect(page.locator('[data-block="version002.2"]')).toBeVisible();

  await showReaderTools(page);
  await page.getByRole("button", { name: "Detached patches (3)" }).click();
  const list = page.getByRole("dialog", { name: "Detached patches (3)" });
  const convEntry = list.locator("section").filter({ hasText: "Conversation" });
  await expect(convEntry.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await convEntry.getByRole("button", { name: "Re-anchor" }).click();
  await select(page, "version002.2", 2, 12);
  await page.getByRole("button", { name: "Anchor here" }).click();
  expect(peer.layer.patches.find((patch) => patch.id === "thread-patch")?.anchor).toMatchObject({
    blockId: "version002.2",
    quote: "newly writ",
  });

  // Re-anchoring a detached transform moves its dependent annotation to the same block.
  await showReaderTools(page);
  await page.getByRole("button", { name: "Detached patches (2)" }).click();
  const list2 = page.getByRole("dialog", { name: "Detached patches (2)" });
  await list2
    .locator("section")
    .filter({ hasText: "Rewrite" })
    .getByRole("button", { name: "Re-anchor" })
    .click();
  await select(page, "version002.1", 6, 18);
  await page.getByRole("button", { name: "Anchor here" }).click();
  await expect(page.getByRole("button", { name: /Detached patches/u })).toHaveCount(0);
  expect(peer.layer.patches.find((patch) => patch.id === "rw")?.anchor.blockId).toBe(
    "version002.1",
  );
  expect(peer.layer.patches.find((patch) => patch.id === "dep")?.anchor).toMatchObject({
    blockId: "version002.1",
    transformId: "rw",
  });
});
