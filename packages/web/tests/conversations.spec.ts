import { test, expect, type Page } from "@playwright/test";
import { chapter, header, library, sourceId, blockedPatch } from "./library.js";

test("a patch follow-up keeps its result and a reply can allow a blocked item", async ({
  page,
  context,
}) => {
  const peer = await library(context, [
    {
      ...header("definition"),
      kind: "annotation",
      operation: "marginNote",
      note: [
        {
          type: "paragraph",
          id: "definition-text",
          content: [{ type: "text", text: "An observation records the passage." }],
        },
      ],
    },
  ]);
  await open(page);
  await page.getByRole("button", { name: "Ask a follow-up" }).click();
  await page.getByRole("textbox", { name: "Ask a follow-up" }).fill("Give an example.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect
    .poll(() => peer.chatRequests[0]?.seed)
    .toEqual({ kind: "patch", patchId: "definition" });
  const thread = page.locator("[data-thread]");
  await expect(thread).toContainText("An observation records the passage.");
  const id = [...peer.conversations.keys()][0];
  const patch = blockedPatch();
  if (!id || patch.operation !== "insertBlocks") throw new Error("Missing conversation fixture");
  peer.answerChat(id, [...patch.blocks]);
  await thread.locator(".blocked-chip").first().click();
  await page.getByRole("button", { name: "Show link anyway", exact: true }).click();
  await expect(thread.locator("a[data-external]")).toHaveCount(1);
});

test("a cross-chapter location link previews its neighbours before a jump and return", async ({
  page,
  context,
}) => {
  await library(context, [], {
    chapter: {
      ...chapter,
      blocks: [
        {
          type: "paragraph",
          id: "start",
          content: [
            {
              type: "link",
              target: { kind: "location", blockId: "definition" },
              children: [{ type: "text", text: "See definition" }],
            },
          ],
        },
        ...chapter.blocks,
      ],
    },
    otherChapters: [
      {
        id: "reference",
        title: "Reference chapter",
        blocks: ["Before definition", "Definition", "After definition"].map((text, i) => ({
          type: "paragraph",
          id: ["before", "definition", "after"][i] ?? "",
          content: [{ type: "text", text }],
        })),
      },
    ],
  });
  await open(page);
  const link = page.getByRole("link", { name: "See definition" });
  await link.click();
  const card = page.getByRole("complementary", { name: "Passage preview" });
  await expect(card).toContainText("Before definition");
  await expect(card).toContainText("Reference chapter");
  await expect(card).toContainText("After definition");
  await expect(page.locator('[data-block="start"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await link.click();
  await card.getByRole("button", { name: "Go to passage" }).click();
  await expect(page.locator('[data-block="definition"]')).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(link).toBeInViewport();
});

async function open(page: Page) {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
}
test("a passage question survives a reload and continues beside its passage", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await page.locator('[data-block="p2"]').evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByLabel("Ask", { exact: true }).fill("Which observation?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => peer.conversations.size).toBe(1);
  const id = [...peer.conversations.keys()][0];
  if (!id) throw new Error("Missing conversation");
  peer.chatOutput(id, "The second one.");
  await expect(page.locator(".margin-note").getByText("The second one.")).toBeVisible();
  peer.answerChat(id, [
    { type: "paragraph", id: "answer", content: [{ type: "text", text: "The second one." }] },
  ]);
  await page.reload();
  const thread = page.locator(".margin-note");
  await expect(thread.getByText("The second one.")).toBeVisible();
  await thread.getByRole("textbox", { name: "Reply" }).fill("Explain further.");
  await thread.getByRole("button", { name: "Send" }).click();
  await expect(thread.getByText("Explain further.")).toBeVisible();
  await thread.getByRole("button", { name: "Stop" }).click();
  await expect(thread.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await thread.getByRole("button", { name: "Delete conversation" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete conversation" }).click();
  await expect(thread).toHaveCount(0);
});

test("tool navigation goes to the sending window, with an inline preview and a precise return", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("Where was this defined?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Reply" })).toBeVisible();
  const id = [...peer.conversations.keys()][0];
  if (!id) throw new Error("Missing conversation");
  const other = await context.newPage();
  await open(other);
  await other.getByRole("button", { name: "Chat", exact: true }).click();
  await other.getByRole("button", { name: "Where was this defined?" }).click();
  await expect(other.getByRole("textbox", { name: "Reply" })).toBeVisible();
  const scroll = page.locator(".reader-scroll");
  await scroll.evaluate((el) => {
    el.scrollTop = 427;
  });
  const top = await scroll.evaluate((el) => el.scrollTop);
  peer.navigate(id, "preview", "p39");
  const card = page.getByRole("complementary", { name: "Passage preview" });
  await expect(card).toContainText("38.");
  await expect(card).toContainText("40.");
  await expect(other.getByRole("complementary", { name: "Passage preview" })).toHaveCount(0);
  expect(await scroll.evaluate((el) => el.scrollTop)).toEqual(top);
  await card.getByRole("button", { name: "Go to passage" }).click();
  await expect(page.locator('[data-block="p39"]')).toBeInViewport();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect
    .poll(async () => Math.abs((await scroll.evaluate((el) => el.scrollTop)) - top))
    .toBeLessThanOrEqual(1);
  peer.navigate(id, "jump", "p33");
  await expect(page.locator('[data-block="p33"]')).toBeInViewport();
  await expect(other.locator('[data-block="p33"]')).not.toBeInViewport();
  await other.getByRole("textbox", { name: "Reply" }).fill("Show an earlier example.");
  await other.getByRole("button", { name: "Send", exact: true }).click();
  await expect(other.getByRole("textbox", { name: "Reply" })).toHaveValue("");
  peer.answerChat(id, [
    { type: "paragraph", id: "answer", content: [{ type: "text", text: "See the definition." }] },
  ]);
  await expect(other.getByText("Show an earlier example.")).toBeVisible();
  peer.navigate(id, "preview", "p5");
  await expect(other.getByRole("complementary", { name: "Passage preview" })).toContainText("5.");
  await expect(card).toHaveCount(0);
});
