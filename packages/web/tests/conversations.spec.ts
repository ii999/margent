import { test, expect, type Page } from "@playwright/test";
import { showReaderTools, chapter, header, library, sourceId, blockedPatch } from "./library.js";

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
  await showReaderTools(page);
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

test("a pending passage thread shows its question and enables replies after anchoring", async ({
  page,
  context,
}) => {
  const id = crypto.randomUUID();
  const patchId = crypto.randomUUID();
  const question = "A question waiting for its passage.";
  const peer = await library(context, [
    {
      ...header(patchId, "p2", "reader"),
      author: "reader",
      kind: "annotation",
      operation: "conversation",
      trigger: { kind: "conversation" },
      conversationId: id,
    },
  ]);
  peer.conversations.set(id, {
    id,
    scope: "passage",
    patchId,
    messages: [{ id: "first", role: "reader", text: question, createdAt: 1 }],
  });
  let pending = true;
  await page.route(`**/api/sources/${sourceId}/conversations`, (route) =>
    route.fulfill({
      json: {
        conversations: [
          {
            id,
            scope: "passage",
            patchId,
            title: question,
            createdAt: 1,
            updatedAt: 1,
            messageCount: 1,
            ...(pending ? { passagePending: true } : {}),
          },
        ],
      },
    }),
  );
  await open(page);
  const thread = page.locator("[data-thread]");
  await expect(thread).toContainText(question);
  const reply = thread.getByRole("textbox", { name: "Reply" });
  await expect(reply).toBeDisabled();

  pending = false;
  peer.changeChat(id);
  await expect(reply).toBeEnabled();
  await reply.fill("A follow-up after anchoring.");
  await thread.getByRole("button", { name: "Send", exact: true }).click();
  await expect(thread).toContainText("A follow-up after anchoring.");
});

test("tool navigation goes to the sending window, with an inline preview and a precise return", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("Where was this defined?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Reply" })).toBeVisible();
  const id = [...peer.conversations.keys()][0];
  if (!id) throw new Error("Missing conversation");
  const other = await context.newPage();
  await open(other);
  await showReaderTools(other);
  await other.getByRole("button", { name: "Chat", exact: true }).click();
  await other.getByRole("button", { name: "Where was this defined?" }).click();
  await expect(other.getByRole("textbox", { name: "Reply" })).toBeVisible();
  const scroll = page.locator(".reader-scroll");
  await scroll.evaluate((el) => {
    el.scrollTop = 427;
  });
  const top = await scroll.evaluate((el) => el.scrollTop);
  const card = page.getByRole("complementary", { name: "Passage preview" });
  peer.navigate(id, "preview", "p39");
  await expect(card).toContainText("38.");
  await expect(card).toContainText("40.");
  peer.navigate(id, "jump", "p33", "source0002");
  peer.chatOutput(id, "Still checking the passage.");
  await expect(page.getByText("Still checking the passage.")).toBeVisible();
  await expect(card).toContainText("40.");
  await expect(other.getByRole("complementary", { name: "Passage preview" })).toHaveCount(0);
  expect(await scroll.evaluate((el) => el.scrollTop)).toEqual(top);
  await card.getByRole("button", { name: "Go to passage" }).click();
  await expect(page.locator('[data-block="p39"]')).toBeInViewport();
  await showReaderTools(page);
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

test("a reply sent during an answer preserves edits made while the send is pending", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "New chat" }).click();
  const question = page.getByRole("textbox", { name: "Question" });
  await question.fill("First question.");
  await question.press("Meta+Enter");
  const reply = page.getByRole("textbox", { name: "Reply" });
  await expect(reply).toBeVisible();
  const id = [...peer.conversations.keys()][0];
  if (!id) throw new Error("Missing conversation");
  const path = `**/conversations/${id}/messages`;
  const requested = page.waitForRequest(path);
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(path, async (route) => {
    await pending;
    await route.fallback();
  });
  const send = page.getByRole("button", { name: "Send", exact: true });
  try {
    await reply.fill("Queued question.");
    await send.click();
    await requested;
    await reply.fill("A newer draft.");
    await expect(send).toBeDisabled();
  } finally {
    release?.();
  }
  await expect(send).toBeEnabled();
  await expect(reply).toHaveValue("A newer draft.");
  peer.chatOutput(id, "First answer in progress.");
  await expect(page.locator(".chat-message")).toHaveText([
    /First question/u,
    /First answer in progress\./u,
    /Queued question/u,
  ]);
});

test("a second window preserves a chat on a failed refresh and closes it when it is deleted", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const newChat = async (question: string) => {
    await page.getByRole("button", { name: "New chat" }).click();
    await page.getByRole("textbox", { name: "Question" }).fill(question);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Reply" })).toBeVisible();
  };
  await newChat("A conversation to keep.");
  await newChat("A conversation to remove.");
  const id = [...peer.conversations.keys()].at(-1);
  if (!id) throw new Error("Missing conversation");
  const other = await context.newPage();
  await open(other);
  await showReaderTools(other);
  await other.getByRole("button", { name: "Chat", exact: true }).click();
  await other.getByRole("button", { name: "A conversation to remove.", exact: true }).click();
  peer.chatOutput(id, "A streamed answer.");
  const panel = other.getByRole("complementary", { name: "Chat" });
  await expect(panel.getByText("A streamed answer.")).toBeVisible();

  const detail = `**/conversations/${id}`;
  await other.route(detail, (route) =>
    route.fulfill({ status: 502, json: { error: "fetchFailed" } }),
  );
  peer.changeChat(id);
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByText("A conversation to remove.")).toBeVisible();
  await expect(panel.getByText("A streamed answer.")).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "Reply" })).toBeVisible();
  await other.unroute(detail);
  peer.changeChat(id);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByText("A conversation to remove.")).toBeVisible();

  await page.getByRole("button", { name: "Delete conversation" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete conversation" }).click();
  await expect(
    panel.getByRole("button", { name: "A conversation to keep.", exact: true }),
  ).toBeVisible();
  await expect(panel.getByText("A conversation to remove.")).toHaveCount(0);
  await expect(panel.getByText("A streamed answer.")).toHaveCount(0);
  await expect(panel.getByRole("textbox", { name: "Reply" })).toHaveCount(0);
});

test("a missing passage conversation returns once its detail becomes available again", async ({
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
  const question = "A passage question to restore.";
  await page.getByLabel("Ask", { exact: true }).fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const thread = page.locator("[data-thread]");
  await expect(thread).toContainText(question);
  const id = [...peer.conversations.keys()][0];
  if (!id) throw new Error("Missing conversation");
  const stored = peer.conversations.get(id);
  if (!stored) throw new Error("Missing conversation detail");
  peer.conversations.delete(id);

  const missing = page.waitForResponse(
    (response) => response.url().endsWith(`/conversations/${id}`) && response.status() === 404,
  );
  await page.reload();
  await missing;
  await expect(thread).toHaveCount(0);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Chat" });
  await expect(panel.getByText(question)).toHaveCount(0);
  peer.conversations.set(id, stored);
  peer.changeChat(id);
  await expect(panel.getByText(question)).toBeVisible();
  await expect(thread).toContainText(question);
});

test("an unavailable passage is described in the chat list and its margin thread is hidden", async ({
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
  await page.getByLabel("Ask", { exact: true }).fill("A question about the observation.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const thread = page.locator("[data-thread]");
  await expect(thread).toHaveCount(1);
  const id = [...peer.conversations.keys()][0];
  if (!id) throw new Error("Missing conversation");
  peer.losePassage(id);
  await expect(thread).toHaveCount(0);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const entry = page.getByRole("button", { name: /Passage unavailable/u });
  await expect(entry).toContainText("A question about the observation.");
  await entry.click();
  await expect(page.getByRole("complementary", { name: "Chat" })).toContainText(
    "A question about the observation.",
  );
});

test("a conversation popover appears in the sender's window and can be pinned", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("Show a note.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Reply" })).toBeVisible();
  const id = [...peer.conversations.keys()][0];
  if (!id) throw new Error("Missing conversation");
  const other = await context.newPage();
  await open(other);
  const popoverId = "conversation-popover-test";
  await page.route(`**/operations/${popoverId}/pin`, (route) =>
    route.fulfill({ json: { epoch: "test", sequence: 0 } }),
  );
  peer.conversationPopover(id, popoverId, [
    { id: "note", type: "paragraph", content: [{ type: "text", text: "A temporary note." }] },
  ]);
  const popover = page.getByRole("dialog", { name: "Popover" });
  await expect(popover).toContainText("A temporary note.");
  await expect(other.getByRole("dialog", { name: "Popover" })).toHaveCount(0);
  const requested = page.waitForRequest((request) =>
    request.url().endsWith(`/operations/${popoverId}/pin`),
  );
  await popover.getByRole("button", { name: "Pin" }).click();
  expect((await requested).method()).toBe("POST");
  await expect(popover).toHaveCount(0);
});

async function startChat(page: Page, peer: Awaited<ReturnType<typeof library>>) {
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("First question.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Reply" })).toBeVisible();
  const id = [...peer.conversations.keys()][0];
  if (!id) throw new Error("Missing conversation");
  return id;
}

test("a failed answer reports the provider's reason until the reader replies", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  const id = await startChat(page, peer);
  peer.failChat(id, { kind: "failed", reason: "provider", message: "Rate limit reached." });
  const alert = page.locator(".conversation [role=alert]");
  await expect(alert).toHaveText(
    "The model provider did not finish the answer: Rate limit reached. Send a reply to try again.",
  );
  await page.getByRole("textbox", { name: "Reply" }).fill("Try again.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(alert).toHaveCount(0);
  peer.chatOutput(id, "Second answer.");
  await expect(page.locator('.chat-message[data-author="agent"] .patch-content')).toHaveText(
    "Second answer.",
  );
  await expect(alert).toHaveCount(0);
});

test("an answer in progress shows its Markdown and previews a location link", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await open(page);
  const id = await startChat(page, peer);
  peer.chatOutput(
    id,
    "The **passage** returns in [a later passage](#p40), not in [a page](https://example.com/x).",
  );
  const answer = page.locator('.chat-message[data-author="agent"]');
  await expect(answer.locator(".patch-content strong")).toHaveText("passage");
  await expect(answer.locator(".patch-content")).toHaveText(
    "The passage returns in a later passage, not in a page.",
  );
  await expect(answer.getByRole("link")).toHaveCount(1);
  await answer.getByRole("link", { name: "a later passage" }).click();
  await expect(page.locator(".location-preview")).toContainText("40.");
});

test("a passage thread keeps the messages it shows when the reader replies", async ({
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
  peer.chatOutput(id, "A long answer.");
  peer.answerChat(
    id,
    Array.from({ length: 6 }, (_, index) => ({
      type: "paragraph" as const,
      id: `answer-${String(index)}`,
      content: [{ type: "text" as const, text: `Answer paragraph ${String(index)}. `.repeat(8) }],
    })),
  );
  const thread = page.locator(".margin-note");
  const answer = thread.getByText("Answer paragraph 5.", { exact: false });
  await expect(answer).toBeVisible();
  const reply = thread.getByRole("textbox", { name: "Reply" });
  // The reply field is in view, and the thread's block starts above it.
  await reply.evaluate((element) => {
    const container = element.closest(".reader-scroll");
    if (container === null) throw new Error("No scroll container");
    container.scrollTop +=
      element.getBoundingClientRect().top - container.getBoundingClientRect().top - 500;
  });
  await expect
    .poll(() =>
      page.locator('[data-block="p2"]').evaluate((element) => element.getBoundingClientRect().top),
    )
    .toBeLessThan(0);
  const top = () =>
    answer.evaluate((element) =>
      element.isConnected ? element.getBoundingClientRect().top : undefined,
    );
  const before = await top();
  if (before === undefined) throw new Error("The existing answer is not in the thread.");
  await reply.fill("And the next one?");
  await thread.getByRole("button", { name: "Send", exact: true }).click();
  await expect(thread.getByText("And the next one?")).toBeVisible();
  await expect(thread.getByText("Which observation?")).toBeVisible();
  // A conversation refresh can replace the paragraph between locating it and measuring it.
  await expect
    .poll(async () => Math.abs(((await top()) ?? Infinity) - before))
    .toBeLessThanOrEqual(1);
});
