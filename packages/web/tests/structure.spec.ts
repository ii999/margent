import { expect, test, type Page } from "@playwright/test";
import {
  type Chapter,
  type DetailPatch,
  type ReadingPoint,
  type ReadingViewBlock,
  type Patch,
  chooseDetail,
} from "@margent/document";
import type { PositionRequest, ReadingRequest } from "@margent/protocol";
import { header, library, sourceId, showReaderTools } from "./library.js";

// John Stuart Mill, On Liberty, chapters I and IV.
const opening =
  "The subject of this Essay is not the so-called Liberty of the Will, so unfortunately opposed to the misnamed doctrine of Philosophical Necessity; but Civil, or Social Liberty: the nature and limits of the power which can be legitimately exercised by society over the individual.";
const limits =
  "What, then, is the rightful limit to the sovereignty of the individual over himself? Where does the authority of society begin? How much of human life should be assigned to individuality, and how much to society?";
const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  id,
  content: [{ type: "text" as const, text }],
});
const heading = (id: string, text: string) => ({
  ...paragraph(id, text),
  type: "heading" as const,
  level: 2 as const,
});
const chapter: Chapter = {
  id: "book",
  title: "On Liberty",
  blocks: [
    heading("introduction", "Introduction"),
    paragraph("subject", opening),
    heading("limits", "Of the Limits to the Authority of Society over the Individual"),
    paragraph("limit", limits),
  ],
};
const points: ReadingPoint[] = [
  {
    text: "Mill asks what power society may legitimately exercise over an individual.",
    reference: { blockId: "subject", quote: "Civil, or Social Liberty" },
  },
];
const summary: DetailPatch = {
  id: "short",
  anchor: { blockId: "subject", quote: opening },
  scope: "paragraph",
  level: "summary",
  author: "agent",
  kind: "arrangement",
  operation: "detail",
  trigger: { kind: "readerAction" },
  enabled: true,
  pinned: false,
  createdAt: 1,
  points,
};

async function open(page: Page) {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator(".doc")).toBeVisible();
}
async function plan(page: Page) {
  await showReaderTools(page);
  if ((page.viewportSize()?.width ?? 0) < 560) {
    await page.getByRole("button", { name: "More tools" }).click();
    await page.getByRole("menuitem", { name: "Reading plan" }).click();
  } else await page.getByRole("button", { name: "Reading plan" }).click();
  await expect(page.locator("#reading-goal")).toBeVisible();
}

test("the gutter summarizes a paragraph in place and reuses the result after returning to the original", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter, kind: "markdown" });
  const requests: ReadingRequest[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    const request = route.request().postDataJSON() as ReadingRequest;
    requests.push(request);
    if (request.intent.kind !== "detail") throw new Error("Expected a detail request.");
    peer.apply(chooseDetail({ patches: [] }, request.intent, summary), request.transactionId);
    await peer.answerReading(route, {
      kind: "applied",
      patchId: summary.id,
      anchor: summary.anchor,
    });
  });
  await open(page);
  const subject = page.locator('.doc [data-block="subject"]');
  const summarize = async () => {
    await subject.hover();
    await page.getByRole("button", { name: "This paragraph · Level of detail" }).click();
    await page.getByRole("menuitem", { name: "Summary" }).click();
    await expect(page.locator(".reading-arrangement")).toContainText("Mill asks");
  };
  await summarize();
  await expect(subject).toHaveCount(0);
  await page.getByRole("link", { name: "Source 1" }).click();
  await expect(page.locator(".location-preview")).toContainText("Civil, or Social Liberty");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Show original" }).click();
  await expect(subject).toContainText(opening);
  await summarize();
  expect(requests.map(({ intent }) => intent)).toEqual([
    { kind: "detail", scope: "paragraph", blockId: "subject", level: "summary" },
  ]);
  expect(peer.chatRequests).toHaveLength(0);
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await expect(subject).toBeVisible();
});

test("a narrow reader moves a whole section and keeps its order across a reload", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await library(context, [], { chapter, kind: "markdown" });
  await open(page);
  await plan(page);
  const dialog = page.getByRole("dialog");
  expect(
    await dialog.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Move Introduction down" }).click();
  await expect(page.getByRole("button", { name: "Move Introduction up" })).toBeEnabled();
  await page.keyboard.press("Escape");
  const order = () =>
    page
      .locator(".doc [data-leaf]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-block")));
  await expect.poll(order).toEqual(["limits", "limit", "introduction", "subject"]);
  await page.reload();
  await expect.poll(order).toEqual(["limits", "limit", "introduction", "subject"]);
  await plan(page);
  await page.getByRole("button", { name: "Restore reading order" }).click();
  await expect.poll(order).toEqual(["introduction", "subject", "limits", "limit"]);
});

test("in a paginated book a goal and its evidence can be dismissed and undone together", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter, kind: "epub" });
  const trigger = { kind: "goal", goalId: "focus" } as const;
  await page.route("**/api/sources/*/reading", async (route) => {
    const { intent, transactionId } = route.request().postDataJSON() as ReadingRequest;
    if (intent.kind !== "guide") throw new Error("Expected a reading goal.");
    const base = { author: "agent", trigger, pinned: false, enabled: true, createdAt: 10 } as const;
    const patches: Patch[] = [
      {
        ...base,
        id: "guide",
        kind: "arrangement",
        operation: "guide",
        scope: intent.scope,
        goal: intent.goal,
        anchor: { blockId: "introduction", quote: "Introduction" },
        points,
      },
      {
        ...base,
        id: "evidence",
        kind: "annotation",
        operation: "highlight",
        anchor: points[0]?.reference ?? summary.anchor,
      },
      {
        ...summary,
        trigger,
        scope: "section",
        anchor: { blockId: "limits", quote: "Of the Limits" },
        points: [
          {
            text: "The limits of social power.",
            reference: { blockId: "limit", quote: "individuality" },
          },
        ],
      },
    ];
    peer.apply({ operations: patches.map((patch) => ({ type: "add", patch })) }, transactionId);
    await peer.answerReading(route, {
      kind: "applied",
      patchId: "guide",
      anchor: { blockId: "introduction", quote: "Introduction" },
    });
  });
  await open(page);
  await plan(page);
  await page.getByLabel("Reading goal").fill("What kind of liberty does Mill mean?");
  await page.getByRole("button", { name: "Organize reading" }).click();
  await expect(page.locator(".doc[data-view=pages] .reading-arrangement").first()).toContainText(
    "What kind of liberty",
  );
  await expect(page.locator(".doc mark.highlight")).toHaveCount(1);
  await expect(page.locator('.doc [data-block="limit"]')).toHaveCount(0);
  const fold = page.locator('.doc [data-block="arrangement:short"]');
  await expect(fold).toContainText("Folded for this goal");
  await expect(fold.getByRole("link")).toHaveCount(0);
  await page.getByRole("button", { name: "Close guide" }).click();
  await expect(page.locator(".reading-arrangement")).toHaveCount(0);
  await expect(page.locator(".doc mark.highlight")).toHaveCount(0);
  await expect(page.locator('.doc [data-block="limit"]')).toHaveCount(1);
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await expect(page.locator(".reading-arrangement")).toHaveCount(2);
});

test("a lens survives reload and restores its saved goal", async ({ page, context }) => {
  await library(context, [], { chapter, kind: "markdown" });
  await open(page);
  await plan(page);
  const goal = "Track the argument for individual liberty";
  await page.getByLabel("Reading goal").fill(goal);
  await page.getByRole("button", { name: "Save as lens" }).click();
  await page.getByLabel("Lens name").fill("Political philosophy");
  await page.getByRole("button", { name: "Save lens", exact: true }).click();
  await expect(page.getByRole("button", { name: "Apply lens" })).toBeVisible();
  await page.reload();
  await plan(page);
  await page.getByRole("combobox", { name: "Reading lenses" }).click();
  await page.getByRole("option", { name: "Political philosophy" }).click();
  await expect(page.getByLabel("Reading goal")).toHaveValue(goal);
});

test("self assessment survives a restart and notes export includes only the requested authors and revisions", async ({
  page,
  context,
}) => {
  const card: Patch = {
    id: "question",
    anchor: summary.anchor,
    kind: "annotation",
    operation: "exercise",
    question: "Whose power does Mill consider?",
    answer: "The power of society over the individual.",
    enabled: true,
    pinned: false,
    author: "agent",
    createdAt: 2,
    dueAt: 1,
    intervalDays: 0,
    attempts: 0,
    trigger: { kind: "readerAction" },
  };
  const note: Patch = {
    id: "memo",
    author: "reader",
    kind: "annotation",
    anchor: summary.anchor,
    trigger: { kind: "readerAction" },
    createdAt: 4,
    pinned: false,
    enabled: true,
    operation: "marginNote",
    note: [
      paragraph("memo-text", "Check this against the next chapter."),
      paragraph("memo-list", "1. Compare the editions."),
    ],
  };
  const rewrite: Patch = {
    id: "rewrite",
    kind: "transform",
    operation: "rewrite",
    author: "agent",
    enabled: false,
    pinned: false,
    createdAt: 3,
    anchor: { blockId: "limit", quote: "Where does the authority of society begin?" },
    trigger: { kind: "readerAction" },
    replacement: [{ type: "text", text: "Where does social power start?" }],
  };
  const graph: Patch = {
    ...header("pinned-diagram"),
    anchor: summary.anchor,
    kind: "annotation",
    operation: "insertBlocks",
    enabled: false,
    pinned: true,
    blocks: [
      {
        id: "plot",
        type: "readingView",
        view: {
          type: "diagram",
          title: "A reading map",
          nodes: [
            { id: "will", label: "Will" },
            {
              id: "civil",
              label: "Civil liberty",
              note: "![Untrusted image](https://example.com/image)",
            },
          ],
          edges: [{ from: "will", to: "civil", label: "Compare" }],
        },
      },
    ],
  };
  const input: Patch[] = [card, note, rewrite, graph, { ...summary, enabled: false, pinned: true }];
  await library(context, input, { chapter, kind: "markdown" });
  await open(page);
  await page.getByRole("button", { name: "Show answer" }).click();
  await expect(page.locator(".reading-arrangement")).toContainText("power of society");
  await page.getByRole("button", { name: "I remembered" }).click();
  await expect(page.locator('.reading-arrangement[data-block="exercise:question"]')).toContainText(
    "Next review",
  );
  await page.reload();
  await expect(page.locator('.reading-arrangement[data-block="exercise:question"]')).toContainText(
    "Next review",
  );
  await showReaderTools(page);
  await page.getByRole("button", { name: "Patches", exact: true }).click();
  await page.getByText("Export notes", { exact: true }).click();
  const save = async () => {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save Markdown" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.md$/u);
    return (await (await file.createReadStream()).toArray()).join("");
  };
  const markdown = await save();
  expect(markdown).toContain("Check this against the next chapter.");
  expect(markdown).toContain("\n1\\. Compare the editions.");
  expect(markdown).toContain("Mill asks what power");
  expect(markdown).toContain("Will → Compare → Civil liberty");
  expect(markdown).toContain("\\!\\[Untrusted image\\]");
  expect(markdown).not.toContain("![Untrusted image](");
  expect(markdown).not.toContain("Where does social power start?");
  expect(markdown).not.toContain("Whose power does Mill consider?");
  await page.getByText("Include unpinned rewrites").click();
  expect(await save()).toContain("Where does social power start?");
});

async function selectSubject(page: Page) {
  await page.locator('.doc [data-block="subject"]').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await expect(page.getByRole("button", { name: "Explain", exact: true })).toBeVisible();
}

test("Explain can connect claims in an interactive diagram with a source link and no layout request", async ({
  context,
  page,
}) => {
  const peer = await library(context, [], { chapter, kind: "markdown" });
  await open(page);
  await selectSubject(page);
  await page.getByRole("button", { name: "Explain", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (!request) throw new Error("Missing explanation request.");
  expect(request).toMatchObject({ action: "explain", selection: { text: opening } });
  const operation = peer.operation("explain", request);
  operation.start("insertBlocks", 100);
  const diagram: ReadingViewBlock = {
    id: "distinction",
    type: "readingView",
    view: {
      type: "diagram",
      title: "Two senses of liberty",
      nodes: [
        { id: "liberty", label: "Liberty" },
        {
          id: "will",
          label: "Liberty of the Will",
          note: "Mill sets this philosophical question aside.",
        },
        {
          id: "social",
          label: "Civil or Social Liberty",
          note: "Mill asks when society may exercise power over an individual.",
          source: {
            blockId: "subject",
            text: "Civil, or Social Liberty",
            offset: opening.indexOf("Civil, or Social Liberty"),
          },
        },
      ],
      edges: [
        { from: "liberty", to: "will", label: "Sets aside" },
        { from: "liberty", to: "social", label: "Examines" },
      ],
    },
  };
  operation.end(
    { kind: "committed", epoch: "test", sequence: 1 },
    {
      operations: [
        {
          type: "add",
          patch: {
            ...header("explained"),
            kind: "annotation",
            operation: "insertBlocks",
            anchor: request.selection.anchor,
            blocks: [{ type: "callout", id: "explanation", blocks: [diagram] }],
          },
        },
      ],
    },
  );
  const diagramRegion = page.getByRole("region", { name: diagram.view.title, exact: true });
  const map = diagramRegion.locator(".diagram-map");
  const inspection = diagramRegion.locator(".diagram-inspect");
  await expect(map.locator("svg > path[d^=M]")).toHaveCount(2);
  await inspection.getByRole("button", { name: /Examines/ }).click();
  await expect(map.getByRole("button", { name: "Civil or Social Liberty" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(inspection).toContainText("exercise power");
  await inspection.getByRole("link", { name: "View passage" }).click();
  await expect(page.locator(".passage-excerpt mark")).toHaveText("Civil, or Social Liberty");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 320, height: 700 });
  await expect
    .poll(() => map.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(1);
  await map.getByRole("button", { name: "Liberty of the Will" }).click();
  await expect(inspection).toContainText("philosophical question");
  expect(peer.chatRequests).toEqual([]);
});

const agent = {
  providers: [{ id: "google", name: "Google", hasCredential: true, agreed: true }],
  model: { provider: "google", id: "gemini-4-carbon" },
  chosen: null,
  models: [],
  refusedEndpoints: [],
};
test("assistance stays out of the document until kept, and turning it off survives a reload", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter, kind: "markdown", agent });
  const requests: ReadingRequest[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    const request = route.request().postDataJSON() as ReadingRequest;
    requests.push(request);
    await peer.answerReading(route, {
      kind: "suggestion",
      offer: {
        anchor: points[0]?.reference ?? summary.anchor,
        explanation: "Mill considers the boundary of social power.",
      },
    });
  });
  await page.clock.install();
  await open(page);
  await selectSubject(page);
  await page.clock.fastForward(9000);
  const marker = page.getByRole("button", { name: "Reading help for this passage" });
  await expect(marker).toBeVisible();
  expect(requests.map(({ intent }) => intent)).toMatchObject([
    {
      kind: "assist",
      blockId: "subject",
      reason: "selection",
      selection: { blockId: "subject", quote: opening },
    },
  ]);
  expect(peer.layer.patches).toEqual([]);
  await marker.click();
  await expect(page.getByText("Mill considers the boundary of social power.")).toBeVisible();
  expect(peer.layer.patches).toEqual([]);
  await page.getByRole("button", { name: "Turn off suggestions" }).click();
  await expect.poll(() => peer.settings.budget.proactive).toBe(false);
  await expect(marker).toHaveCount(0);
  await page.reload();
  await selectSubject(page);
  await page.clock.fastForward(90_000);
  expect(requests).toHaveLength(1);
  expect(peer.layer.patches).toEqual([]);
});

test("chapter moves cross the loaded window and leave source anchors valid after a reload", async ({
  page,
  context,
}) => {
  const rest: Chapter[] = Array.from({ length: 6 }, (_, index) => ({
    id: "ch" + String(index),
    title: "Chapter " + String(index + 2),
    blocks: [
      heading("h" + String(index), "Section " + String(index + 2)),
      paragraph("p" + String(index), limits),
    ],
  }));
  const peer = await library(context, [], { chapter, otherChapters: rest, kind: "markdown" });
  await open(page);
  await plan(page);
  await page.getByRole("button", { name: "Move Chapter 7 up" }).click();
  await expect(page.getByRole("button", { name: "Move Chapter 7 down" })).toBeEnabled();
  await page.getByRole("button", { name: "Move Chapter 7 up" }).click();
  await expect
    .poll(() => peer.layer.patches.filter((p) => p.operation === "reorder").length)
    .toBe(2);
  const titles = () => page.locator(".plan-jump").allTextContents();
  const expected = [
    "On Liberty",
    "Chapter 2",
    "Chapter 3",
    "Chapter 4",
    "Chapter 7",
    "Chapter 5",
    "Chapter 6",
  ];
  await expect.poll(async () => (await titles()).slice(-7)).toEqual(expected);
  await page.reload();
  await plan(page);
  await expect.poll(async () => (await titles()).slice(-7)).toEqual(expected);
  await page.getByRole("button", { name: "Chapter 7", exact: true }).click();
  await expect(page.locator('.doc [data-block="p5"]')).toBeVisible();
  await plan(page);
  await expect.poll(async () => (await titles()).slice(-7)).toEqual(expected);
  await page.getByRole("button", { name: "Restore reading order" }).click();
  await expect
    .poll(async () => (await titles()).slice(-7))
    .toEqual([chapter.title, ...rest.map(({ title }) => title)]);
});

test("an earlier edition can show folded source locally without submitting a change", async ({
  context,
  page,
}) => {
  const folded: DetailPatch = {
    ...summary,
    scope: "chapter",
    anchor: { blockId: "introduction", quote: "Introduction" },
  };
  const peer = await library(context, [folded], { chapter, kind: "markdown" });
  peer.newVersion({
    id: "version002",
    chapters: [chapter],
    layer: { patches: [] },
    reanchored: 0,
    detached: 0,
  });
  await page.goto(`/#/read/${sourceId}/version001`);
  await page.getByRole("button", { name: "Show original" }).click();
  await expect(page.locator('.doc [data-block="subject"]')).toHaveText(opening);
  await page.getByRole("button", { name: "Restore saved view" }).click();
  await expect(page.locator('.doc [data-block="subject"]')).toHaveCount(0);
  await expect(page.locator(".reading-arrangement")).toContainText("Mill asks");
  expect(peer.submissions).toEqual([]);
});

test.describe("a touch reader", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("tapping the margin opens the three levels for the adjacent passage", async ({
    context,
    page,
  }) => {
    await library(context, [], { chapter, kind: "markdown" });
    await open(page);
    const rect = await page.locator('.doc [data-block="subject"]').boundingBox();
    if (!rect || rect.x < 6) throw new Error("No paragraph gutter.");
    await page.touchscreen.tap(rect.x - 5, rect.y + 14);
    const menu = page.getByRole("menu", { name: "This paragraph · Level of detail" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Summary", "Original", "Expanded"]);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  });
});

test("a book without a saved position opens at the first arranged chapter with a single title", async ({
  context,
  page,
}) => {
  const other: Chapter = {
    id: "other",
    title: "Individual liberty",
    blocks: [heading("authority", "Individual liberty"), paragraph("powers", limits)],
  };
  const first = { blockId: "introduction", quote: "Introduction" };
  const second = { blockId: "authority", quote: "Individual liberty" };
  const trigger = { kind: "goal", goalId: "first" } as const;
  const base = { ...header("book-goal"), trigger, kind: "arrangement" } as const;
  const goal =
    "What is social liberty? Begin with the limits on the authority of society over the individual, then explain why Mill distinguishes social liberty from freedom of the will.";
  await library(
    context,
    [
      {
        ...base,
        operation: "guide",
        anchor: first,
        scope: "document",
        points,
        goal,
      },
      {
        ...base,
        id: "order",
        operation: "reorder",
        anchor: second,
        following: [first],
        scope: "chapter",
      },
    ],
    { chapter, otherChapters: [other], kind: "epub" },
  );
  await open(page);
  await expect(page.locator(".doc .reading-arrangement")).toContainText("What is social liberty?");
  await expect(
    page.locator(".doc").getByRole("heading", { name: "Individual liberty" }),
  ).toHaveCount(1);
  await expect(page.locator('.doc [data-block="powers"]')).toHaveText(limits);
  // A long active goal must not push all of the other controls off the sheet.
  for (const width of [1360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await plan(page);
    const panel = page.locator(".reading-plan");
    await expect(panel).toContainText(goal);
    expect(
      await panel.evaluate((el) => {
        const { left, right } = el.getBoundingClientRect();
        return [...el.querySelectorAll("button, textarea")].every((control) => {
          const box = control.getBoundingClientRect();
          return box.left >= left - 1 && box.right <= right + 1;
        });
      }),
    ).toBe(true);
    await expect(panel.getByRole("button", { name: "View guide" })).toBeInViewport();
    await expect(panel.getByRole("button", { name: "Close guide" })).toBeInViewport();
    await panel.getByRole("button", { name: "Edit goal" }).click();
    await expect(page.getByLabel("Reading goal")).toHaveValue(goal);
    await expect(panel.getByRole("radio", { name: "Whole document" })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  }
});

test("the reader can keep a prepared explanation beside a word and undo it without a chat", async ({
  context,
  page,
}) => {
  const peer = await library(context, [], { chapter, kind: "markdown", agent });
  const word = "Necessity";
  const explanation = "Mill is setting aside a debate over free will.";
  const requests: ReadingRequest[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    requests.push(route.request().postDataJSON() as ReadingRequest);
    await peer.answerReading(route, {
      kind: "suggestion",
      offer: { anchor: { blockId: "subject", quote: word }, explanation },
    });
  });
  await page.clock.install();
  await open(page);
  await page.locator('.doc [data-block="subject"]').evaluate((element, word) => {
    const text = element.firstChild;
    if (!text) throw new Error("Missing source text.");
    const index = text.textContent?.indexOf(word) ?? -1;
    const range = document.createRange();
    range.setStart(text, index);
    range.setEnd(text, index + word.length);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  }, word);
  await expect(page.getByRole("toolbar", { name: "Actions for the selection" })).toBeVisible();
  await page.clock.fastForward(9000);
  await page.getByRole("button", { name: "Reading help for this passage" }).click();
  expect(requests[0]?.intent).toMatchObject({
    kind: "assist",
    selection: { blockId: "subject", quote: word },
  });
  expect(peer.layer.patches).toHaveLength(0);
  await page.getByRole("button", { name: "Keep explanation" }).click();
  await expect(page.locator(".doc .inserted-block")).toContainText(explanation);
  expect(peer.layer.patches).toMatchObject([
    { operation: "insertBlocks", trigger: { kind: "proactive" }, pinned: true },
  ]);
  expect(peer.chatRequests).toEqual([]);
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await expect(page.locator(".doc .inserted-block")).toHaveCount(0);
});

test("a guide resumes on its page and opens the first citation in another chapter with a return path", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const other: Chapter = {
    id: "other",
    title: "IV: Limits",
    blocks: [
      heading("number", "IV"),
      paragraph("subtitle", "Limits"),
      paragraph("authority", limits.repeat(12)),
      paragraph("comparison", limits),
      paragraph("next", "The third question concerns the division of human life."),
    ],
  };
  const start = { chapterId: chapter.id, blockId: "introduction", offset: 0 };
  const options = {
    chapter,
    otherChapters: [other],
    kind: "epub",
    position: { ...start, arrangement: { patchId: "path", point: 0, offset: 0 } },
  } as const;
  await library(
    context,
    [
      {
        ...header("path"),
        kind: "arrangement",
        operation: "guide",
        scope: "document",
        goal: "Begin with the question about authority.",
        anchor: { blockId: "introduction", quote: "Introduction" },
        points: [
          {
            text: "Start with the limit of social authority.",
            reference: { blockId: "comparison", quote: "authority of society" },
            continuation: [{ blockId: "next", quote: "division of human life" }],
          },
          ...points,
        ],
      },
    ],
    options,
  );
  const saved: PositionRequest[] = [];
  await page.route("**/api/sources/*/position", async (route) => {
    saved.push(route.request().postDataJSON() as PositionRequest);
    await route.fulfill({ status: 204 });
  });
  await open(page);
  const guide = page.locator('.doc [data-block="arrangement:path"]');
  await expect(guide).toBeVisible();
  const link = guide.getByRole("link", { name: "Source 1" });
  await expect(link).toHaveAttribute("title", other.title);
  await link.click();
  await expect(page.locator(".location-preview mark")).toHaveText("authority of society");
  await page.keyboard.press("Escape");
  await guide.getByRole("link", { name: "Source 2" }).click();
  await expect(page.locator(".location-preview mark")).toHaveText("division of human life");
  await page.keyboard.press("Escape");
  await expect(guide.getByRole("link", { name: "Source 3" })).toHaveAttribute(
    "title",
    chapter.title,
  );
  await guide.getByRole("button", { name: "Read first passage" }).click();
  await expect(page.locator('.doc [data-block="comparison"]')).toBeVisible();
  await expect(page.locator(".doc .chapter-title")).toHaveCount(0);
  await showReaderTools(page);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(guide).toBeVisible();
  await expect.poll(() => saved.at(-1)?.position).toEqual(options.position);
  await guide.getByRole("button", { name: "Close guide" }).click();
  await expect(guide).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.doc [data-block="introduction"]')).toBeVisible();
  await expect(guide).toHaveCount(0);
});

test("the reader can move a text chapter ahead of an uncaptioned EPUB cover and undo", async ({
  page,
  context,
}) => {
  const cover: Chapter = {
    id: "cover",
    title: "",
    blocks: [{ id: "image", type: "figure", alt: "", asset: "a".repeat(32) + ".png", caption: [] }],
  };
  await library(context, [], { chapter: cover, otherChapters: [chapter], kind: "epub" });
  await open(page);
  await plan(page);
  const labels = () => page.locator(".reading-plan .plan-jump").allTextContents();
  await expect.poll(labels).toEqual(["Image page", chapter.title]);
  await page.getByRole("button", { name: "Move On Liberty up" }).click();
  await expect.poll(labels).toEqual([chapter.title, "Image page"]);
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await plan(page);
  await expect.poll(labels).toEqual(["Image page", chapter.title]);
});

test("a failed restatement reopens with the same selection and editable text", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter, kind: "markdown" });
  const requests: ReadingRequest[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    requests.push(route.request().postDataJSON() as ReadingRequest);
    await peer.answerReading(route, { kind: "failed", reason: "provider" });
  });
  await open(page);
  await selectSubject(page);
  await page.getByRole("button", { name: "Study selection" }).click();
  const original = "Mill asks about the limits of free will.";
  const field = page.getByLabel("Restate the passage in your own words");
  await field.fill(original);
  await page.getByRole("button", { name: "Check against source" }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(field).toHaveValue(original);
  await expect(page.getByRole("dialog").locator("blockquote")).toHaveText(opening);
  const revised = "Mill examines how far society may exercise power over individuals.";
  await field.fill(revised);
  await page.getByRole("button", { name: "Check against source" }).click();
  await expect(page.getByRole("alert")).toContainText("The model could not complete");
  expect(requests.map((r) => r.intent)).toMatchObject(
    [original, revised].map((text) => ({
      kind: "restate",
      text,
      selection: { blockId: "subject", quote: opening },
    })),
  );
});

test("revealing an answer near the page foot keeps the question and rating controls in view", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 1100 });
  const answer =
    "Mill considers the power that society may legitimately exercise over an individual. He distinguishes civil or social liberty from the question of freedom of the will.";
  const exercise: Patch = {
    ...header("at-edge"),
    kind: "annotation",
    operation: "exercise",
    anchor: summary.anchor,
    question:
      "Which kind of power does Mill consider, and how does he distinguish it from freedom of the will?",
    answer,
    attempts: 0,
    intervalDays: 0,
    dueAt: 1,
  };
  await library(context, [exercise], { chapter, kind: "epub" });
  await open(page);
  const card = page.locator('.doc[data-view=pages] [data-block="exercise:at-edge"]');
  const openAnswer = card.getByRole("button", { name: "Show answer" });
  await expect(openAnswer).toBeInViewport();
  // Leave room for the question, but not for its answer. Measure with the actual reader font.
  const height = await card.evaluate((el) => {
    const sheet = el.closest(".doc");
    if (!sheet) throw Error("The exercise needs a reading page.");
    const room = Number.parseFloat(getComputedStyle(sheet).getPropertyValue("--page-height"));
    return Math.ceil(
      el.getBoundingClientRect().bottom +
        innerHeight -
        sheet.getBoundingClientRect().top -
        room +
        30,
    );
  });
  const layout = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  await page.setViewportSize({ width: 390, height });
  await layout();
  await expect(openAnswer).toBeInViewport();
  await openAnswer.click();
  await layout();
  const rating = card.getByRole("button", { name: "I remembered" });
  await expect(rating).toBeInViewport({ ratio: 0.98 });
  await expect(card.getByText(answer, { exact: true })).toBeInViewport({ ratio: 0.98 });
  await rating.click();
  await expect(card).toContainText("Next review");
});
