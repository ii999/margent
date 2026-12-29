import { expect, test } from "@playwright/test";
import { library, sourceId } from "./library.js";

test("removing a source asks for confirmation, keeps the source on Cancel, and removes it on Remove", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await page.goto("/#/");
  const card = page.getByRole("listitem").filter({ hasText: "A fixed chapter" });
  await expect(card).toBeVisible();

  // The removal is reachable by keyboard, and Cancel is the default.
  await page.getByRole("button", { name: "Actions for “A fixed chapter”" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Remove…" })).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Remove “A fixed chapter”?" });
  await expect(dialog).toContainText(
    "erases the document with its notes, agent results, rules, conversations, the reading history for it, and reading positions",
  );
  await expect(dialog).toContainText("This cannot be undone.");
  await expect(dialog).toContainText(
    "Other computers that share this library remove it the next time they read the library.",
  );
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(card).toBeVisible();
  expect(peer.removeRequests).toEqual([]);

  await page.getByRole("button", { name: "Actions for “A fixed chapter”" }).click();
  await page.getByRole("menuitem", { name: "Remove…" }).click();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(peer.removeRequests).toEqual([sourceId]);
  await expect(card).toHaveCount(0);
  await expect(page.getByText("Your library is empty")).toBeVisible();
});

test("a reader window returns to the library when another computer removes its source", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  peer.removeSource();
  await expect(page.getByText("“A fixed chapter” was removed from the library.")).toBeVisible();
  await expect(page.getByText("Your library is empty")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("a reader window keeps its document when a read of the source fails without a removal", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  const missing = page.waitForResponse(
    (response) => response.url().endsWith(`/api/sources/${sourceId}`) && response.status() === 404,
  );
  peer.loseSourceOnce();
  await missing;
  // A later change shows the window still reads the source.
  const reread = page.waitForResponse(
    (response) => response.url().endsWith(`/api/sources/${sourceId}`) && response.status() === 200,
  );
  peer.setScan({ state: "notNeeded" });
  await reread;
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  expect(new URL(page.url()).hash).toBe(`#/read/${sourceId}`);
  await expect(page.getByText("was removed from the library")).toHaveCount(0);
});

test("a reader window learns of a removal it missed while disconnected when it connects again", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  peer.removeSourceUnannounced();
  await peer.disconnect();
  await expect(page.getByText("“A fixed chapter” was removed from the library.")).toBeVisible();
  await expect(page.getByText("Your library is empty")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("opening a removed source returns to the library with a notice", async ({ page, context }) => {
  const peer = await library(context);
  peer.removeSourceUnannounced();
  await page.goto(`/#/read/${sourceId}`);
  await expect(
    page.getByText("The document you were reading was removed from the library."),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("a reader window whose chapters answer that the source was removed returns to the library", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  peer.removeSourceAtChapterRead();
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.getByText("“A fixed chapter” was removed from the library.")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("a reader window whose first load failed learns of a removal it missed when it connects again", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  peer.failChapters(true);
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.getByText("The document could not be loaded.")).toBeVisible();

  peer.failChapters(false);
  peer.removeSourceUnannounced();
  await peer.disconnect();
  await expect(page.getByText("“A fixed chapter” was removed from the library.")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("a reader window whose first load failed loads the document when it connects again", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  peer.failChapters(true);
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.getByText("The document could not be loaded.")).toBeVisible();

  peer.failChapters(false);
  await peer.disconnect();
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  expect(new URL(page.url()).hash).toBe(`#/read/${sourceId}`);
});

test("a removal answered for one chapter is seen when another chapter failed first", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], {
    otherChapters: [
      {
        id: "second",
        title: "A second chapter",
        blocks: [{ type: "paragraph", id: "second-1", content: [{ type: "text", text: "Two" }] }],
      },
    ],
  });
  peer.failChapter("chapter", "internal");
  peer.failChapter("second", "sourceRemoved", 300);
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.getByText("“A fixed chapter” was removed from the library.")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("a first read that fails after a reconnection is made again and finds a missed removal", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  const documentRead = peer.holdDocument();
  const lost = page.getByText("The connection to the Margent service was lost.");
  await page.goto(`/#/read/${sourceId}`);
  await documentRead.held;
  await expect(lost).toHaveCount(0);

  // The window is disconnected while its read waits, the source is removed meanwhile, and the
  // window connects again before the read fails.
  peer.removeSourceUnannounced();
  await peer.disconnect();
  await expect(lost).toBeVisible();
  await expect(lost).toHaveCount(0);
  await documentRead.fail();
  await expect(
    page.getByText("The document you were reading was removed from the library."),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("a removal answered for one chapter is seen while another chapter's answer stalls", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], {
    otherChapters: [
      {
        id: "second",
        title: "A second chapter",
        blocks: [{ type: "paragraph", id: "second-1", content: [{ type: "text", text: "Two" }] }],
      },
    ],
  });
  peer.stallChapter("chapter");
  peer.failChapter("second", "sourceRemoved");
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.getByText("“A fixed chapter” was removed from the library.")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("a removal answered for a chapter of an earlier load attempt still counts", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], {
    otherChapters: [
      {
        id: "second",
        title: "A second chapter",
        blocks: [{ type: "paragraph", id: "second-1", content: [{ type: "text", text: "Two" }] }],
      },
    ],
  });
  peer.failChapter("chapter", "internal");
  const secondRead = peer.holdChapter("second");
  const lost = page.getByText("The connection to the Margent service was lost.");
  await page.goto(`/#/read/${sourceId}`);
  await secondRead.held;
  await expect(page.getByText("The document could not be loaded.")).toBeVisible();

  // The window reconnects and starts a new load, whose document read is held, before the
  // second chapter of the first load answers that the source was removed.
  peer.removeSourceUnannounced();
  const documentRead = peer.holdDocument();
  await peer.disconnect();
  await expect(lost).toBeVisible();
  await expect(lost).toHaveCount(0);
  await documentRead.held;
  await secondRead.answerRemoved();
  await expect(page.getByText("“A fixed chapter” was removed from the library.")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#/");
});

test("the library names a document whose files are damaged, keeps the others, and removes it on request", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], {
    unreadable: [{ id: "damaged001", title: "field-notes.epub" }, { id: "damaged002" }],
  });
  await page.goto("/#/");
  await expect(page.getByRole("listitem").filter({ hasText: "A fixed chapter" })).toBeVisible();
  const notice = page.getByRole("region", { name: "2 documents can't be opened" });
  await expect(notice).toContainText("Your other documents are not affected.");
  await expect(notice.getByRole("listitem")).toContainText([
    "field-notes.epub",
    "Unknown document",
  ]);

  await notice.getByRole("button", { name: "Remove “field-notes.epub”…" }).click();
  await page
    .getByRole("dialog", { name: "Remove “field-notes.epub”?" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "1 document can't be opened" })).toBeVisible();
  expect(peer.removeRequests).toEqual(["damaged001"]);
});
