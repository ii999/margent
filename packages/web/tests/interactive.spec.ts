import { expect, test } from "@playwright/test";
import type { ReadingViewBlock, Table } from "@margent/document";
import { chapter, header, inserted, library, sourceId } from "./library.js";

const table: Table = {
  type: "table",
  id: "results",
  headerRows: 1,
  rows: [
    ["Season", "North", "South", "Growth"],
    ["Spring", "1,100", "320", "4%"],
    ["Summer", "2,350", "125", "12%"],
    ["Autumn", "850", "210", "3%"],
    ["Winter", "0", "−60", "−7%"],
  ].map((row) => row.map((text) => ({ content: [{ type: "text", text }] }))),
};

test("the reader explores numeric source tables without a model and can inspect an exact value", async ({
  page,
  context,
}) => {
  await library(context, [], { chapter: { ...chapter, blocks: [table, ...chapter.blocks] } });
  await page.goto(`/#/read/${sourceId}`);
  await page.getByText("Explore chart", { exact: true }).first().click();
  const view = page.locator(".reading-view");
  await expect(view.locator(".recharts-bar-rectangle").first()).toBeVisible();
  await view.locator(".recharts-bar-rectangle").nth(1).click();
  await expect(page.locator(".passage-excerpt mark")).toHaveText("2,350");
  await page.keyboard.press("Escape");
  await view.getByRole("button", { name: "Lines" }).click();
  await expect(view.locator(".recharts-line-curve").first()).toBeVisible();
  await view.getByLabel("Sort chart").selectOption("-1");
  await expect(view.locator(".view-scrub")).toContainText("Summer");
  await view.getByRole("link", { name: "View North (2,350) in the source" }).click();
  await expect(page.locator(".passage-excerpt mark")).toHaveText("2,350");
  await page.keyboard.press("Escape");
  await expect(view.locator(".recharts-line-curve")).toHaveCount(2);
  await view.getByRole("button", { name: "Growth (%)" }).click();
  await expect(view.locator(".recharts-line-curve")).toHaveCount(1);
  await expect(view.getByRole("link", { name: "View Growth (12%) in the source" })).toBeVisible();
  await expect(view.locator(".view-scrub")).toContainText("Summer");
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(view).toBeVisible();
  await expect
    .poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
});

test("a rewritten listing exposes its line changes, both versions and the original toggle", async ({
  page,
  context,
}) => {
  const code = "let speed = 1;\nmove(speed);";
  await library(
    context,
    [
      {
        id: "edit",
        author: "agent",
        trigger: { kind: "conversation" },
        enabled: true,
        pinned: false,
        createdAt: 1,
        kind: "transform",
        operation: "rewrite",
        anchor: { blockId: "code", quote: code },
        replacement: [{ type: "text", text: "let speed = 2;\nmove(speed);" }],
      },
    ],
    {
      chapter: {
        ...chapter,
        blocks: [{ type: "codeListing", id: "code", language: "js", code }, ...chapter.blocks],
      },
    },
  );
  await page.goto(`/#/read/${sourceId}`);
  await page.locator(".origin-badge").first().click();
  const diff = page.getByRole("region", { name: "Code comparison" });
  await expect(diff.locator(".removed")).toContainText("speed = 1");
  await expect(diff.locator(".added")).toContainText("speed = 2");
  await diff.getByRole("button", { name: "Original" }).click();
  await expect(diff.locator("code")).toHaveText(code);
  await diff.getByRole("button", { name: "Revised" }).click();
  await expect(diff.locator("code")).toContainText("speed = 2");
  await page.getByRole("button", { name: "Switch off" }).click();
  await expect(page.locator(".origin-badge")).toHaveCount(0);
  await expect(page.locator('[data-block="code"] pre')).toHaveText(code);
});

const lesson: ReadingViewBlock = {
  type: "readingView",
  id: "motion.view-0",
  view: {
    type: "steps",
    title: "Motion under gravity",
    panels: [
      {
        label: "Distance over time",
        formula: "s(t) = at^2/2",
        text: "Increase the acceleration to see the curve steepen.",
        view: {
          type: "plot",
          title: "Distance in metres",
          expression: "a*x^2/2",
          min: 0,
          max: 4,
          parameters: [{ name: "a", min: 0, max: 10, value: 4, step: 1 }],
        },
      },
      {
        label: "Check your understanding",
        view: {
          type: "quiz",
          title: "What happens if acceleration doubles?",
          choices: ["Distance doubles", "Distance quadruples"],
          answer: 0,
          explanation: "At a fixed time, distance grows in proportion to acceleration.",
        },
      },
      {
        label: "Practice",
        view: {
          type: "checklist",
          title: "Next steps",
          items: ["Change the initial velocity", "Compare the two curves"],
        },
      },
    ],
  },
};

test("Explain turns a selection into an inline lesson without chat and keeps controls through commit", async ({
  page,
  context,
}) => {
  const peer = await library(context);
  await page.goto(`/#/read/${sourceId}`);
  await page.locator('[data-block="p2"]').evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.getByRole("button", { name: "Explain", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (!request) throw new Error("No selection operation was started");
  expect(request).toMatchObject({
    action: "explain",
    selection: { kind: "prose", anchor: { blockId: "p2" } },
  });
  expect(peer.chatRequests).toHaveLength(0);
  await expect(page.getByRole("textbox", { name: "Ask", exact: true })).toHaveCount(0);
  const operation = peer.operation("op1", request);
  operation.start("insertBlocks", 110);
  const text = JSON.stringify(lesson.view);
  operation.output("```margent\n" + text.slice(0, 180));
  await expect(page.locator(".inserted-block.streaming")).toBeVisible();
  await expect(page.getByText('"panels"', { exact: false })).toHaveCount(0);
  operation.output(text.slice(180) + "\n```\n", [{ offset: 0, block: lesson }]);
  const view = page.getByRole("region", { name: lesson.view.title });
  const slider = view.getByRole("slider", { name: "a", exact: true });
  await expect(view.locator(".view-equation .katex")).toBeVisible();
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("5");
  await expect(view.locator("output").first()).toContainText("y = 10");
  const practice: ReadingViewBlock = {
    type: "readingView",
    id: "motion.view-1",
    view: { type: "checklist", title: "After the lesson", items: ["Test your prediction"] },
  };
  const extra = "\nTry the **next step**. [a changing document](#quote:p2)\n\n";
  const offset = ("```margent\n" + text + "\n```\n" + extra).length;
  operation.output(extra + "```margent\n" + JSON.stringify(practice.view) + "\n```\n", [
    { offset, block: practice },
  ]);
  const done = page.getByRole("checkbox", { name: "Test your prediction" });
  await done.check();
  const preview = page.locator(".inserted-block.streaming");
  await expect(preview.locator("p strong")).toHaveText("next step");
  await expect(preview).toContainText("“a changing document”");
  await expect(preview).not.toContainText("#quote:");
  await expect(preview.getByRole("link")).toHaveCount(0);
  await expect(slider).toHaveValue("5");
  operation.end(
    { kind: "committed", epoch: "test", sequence: 1 },
    {
      operations: [
        {
          type: "add",
          patch: {
            ...header("delivered"),
            anchor: request.selection.anchor,
            kind: "annotation",
            operation: "insertBlocks",
            blocks: [
              {
                type: "callout",
                id: "delivered.answer",
                blocks: [
                  lesson,
                  {
                    id: "next",
                    type: "paragraph",
                    content: [
                      { type: "text", text: "Try the " },
                      { type: "strong", children: [{ type: "text", text: "next step" }] },
                      { type: "text", text: ". " },
                      {
                        type: "link",
                        target: { kind: "location", blockId: "p2" },
                        children: [{ type: "text", text: "“a changing document”" }],
                      },
                    ],
                  },
                  practice,
                ],
              },
            ],
          },
        },
      ],
    },
  );
  await expect(page.locator(".inserted-block.streaming")).toHaveCount(0);
  await expect(page.locator('[data-block="delivered.answer"][data-author="agent"]')).toBeVisible();
  expect(peer.conversations.size).toBe(0);
  await expect(done).toBeChecked();
  await expect(view.locator("xpath=ancestor::margent-reading-view").first()).toBeAttached();
  await expect(slider).toHaveValue("5");
  await view.getByRole("button", { name: "Next step" }).click();
  await view.getByText("Distance quadruples").click();
  await expect(view.getByRole("status")).toContainText("Not quite");
  await view.getByText("Try again").click();
  await view.getByText("Distance doubles").click();
  await expect(view.getByRole("status")).toContainText("Correct");
  await view.getByRole("button", { name: "Next step" }).click();
  await view.getByRole("checkbox").first().check();
  await expect(view.getByRole("status")).toHaveText("1 of 2 complete");
  await view.getByRole("button", { name: "Start over" }).click();
  await expect(slider).toHaveValue("5");
});

test("a lesson fits in a narrow inline annotation", async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await library(context, [
    {
      ...header("motion", "p0"),
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [{ type: "callout", id: "lesson", blocks: [lesson] }],
    },
  ]);
  await page.goto(`/#/read/${sourceId}`);
  const view = page.locator('[data-view-type="steps"]');
  await expect(view.locator(".recharts-line-curve").first()).toBeVisible();
  await expect
    .poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
});

test("the JavaScript sandbox runs on demand with numeric inputs, interrupts loops and forgets prior runs", async ({
  page,
  context,
}) => {
  const code = "console.log(params.n ** 2);";
  await library(context, [
    {
      ...header("sample", "p0"),
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [
        {
          type: "readingView",
          id: "script",
          view: {
            type: "javascript",
            title: "Square a number",
            code,
            parameters: [{ name: "n", min: 0, max: 10, value: 2, step: 1 }],
          },
        },
      ],
    },
  ]);
  await page.goto(`/#/read/${sourceId}`);
  const view = page.getByRole("region", { name: "Square a number" });
  const editor = view.getByRole("textbox");
  const run = view.getByRole("button", { name: "Run code" });
  await expect(editor).toHaveCount(0);
  await expect(view.locator(".view-output")).toHaveCount(0);
  await view.getByRole("slider").press("ArrowRight");
  await run.click();
  await expect(view.locator(".view-output pre")).toHaveText("9");
  await view.getByRole("button", { name: "View code" }).click();
  await expect(editor).toHaveValue(code);
  await editor.fill(
    'globalThis.temp=1; console.log([typeof fetch, typeof document, typeof process, typeof postMessage].join(" "));',
  );
  await run.click();
  await expect(view.locator(".view-output pre")).toHaveText(
    "undefined undefined undefined undefined",
  );
  await editor.fill("typeof temp");
  await run.click();
  await expect(view.locator(".view-output pre")).toHaveText("undefined");
  await editor.fill('console.log("step 1"); null.x;');
  await run.click();
  await expect(view.locator(".view-output pre")).toHaveText(/^step 1\nTypeError: /u);
  await editor.fill("while(true) {}");
  await run.click();
  await view.getByRole("button", { name: "Stop" }).click();
  await expect(view.locator(".view-output")).toHaveText("Execution stopped.");
  await run.click();
  await expect(view.locator(".view-output")).toContainText("limit", { timeout: 7000 });
  await editor.fill("/*" + "字".repeat(350_000) + "*/");
  await run.click();
  await expect(view.locator(".view-output")).toContainText("1 MiB");
  await editor.fill("console.log('x'.repeat(50000))");
  await run.click();
  await expect(view.locator(".view-output")).toContainText("limit");
  await view.getByRole("button", { name: "Restore example" }).click();
  await run.click();
  await expect(view.locator(".view-output pre")).toHaveText("9");
});

test("a paginated lesson scrolls within the page and keeps state across reading modes", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 510 });
  await library(
    context,
    [
      {
        ...header("example", "p0"),
        kind: "annotation",
        operation: "insertBlocks",
        blocks: [{ type: "callout", id: "lesson", blocks: [lesson] }],
      },
    ],
    {
      kind: "epub",
      chapter: {
        ...chapter,
        blocks: [
          {
            type: "paragraph",
            id: "p0",
            // The lesson begins on the next page: the first one has too little room left for it.
            content: [
              {
                type: "text",
                text:
                  "0. The reader follows a passage. " +
                  "A sample paragraph provides the surrounding context. ".repeat(5),
              },
            ],
          },
          ...chapter.blocks.slice(1),
        ],
      },
    },
  );
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
  const view = page.locator('[data-view-type="steps"]');
  await expect(view).toBeAttached();
  await expect(page.locator(".off-page [data-view-type=steps]")).toBeAttached();
  await page.keyboard.press("PageDown");
  const input = view.getByRole("slider", { name: "a", exact: true });
  await expect(input).toBeVisible();
  await input.press("ArrowRight");
  await expect(input).toHaveValue("5");
  await view.getByRole("button", { name: "Next step" }).click();
  await view.getByText("Distance doubles").click();
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  await expect(view.getByRole("status")).toContainText("Correct");
  await view.getByRole("button", { name: "Previous step" }).click();
  await expect(input).toHaveValue("5");
});

test("grouped bars retain the selected source row across windows of a long table", async ({
  page,
  context,
}) => {
  const long: Table = {
    ...table,
    rows: [
      [
        { content: [{ type: "text", text: "Sample" }] },
        { content: [{ type: "text", text: "Cost" }] },
      ],
      ...Array.from({ length: 1000 }, (_, i) =>
        ["Sample " + String(i + 1), String(2000 - i)].map((text) => ({
          content: [{ type: "text" as const, text }],
        })),
      ),
    ],
  };
  await page.setViewportSize({ width: 375, height: 720 });
  await library(context, [], { chapter: { ...chapter, blocks: [long] } });
  await page.goto(`/#/read/${sourceId}`);
  await page.locator(".table-chart summary").click();
  const view = page.locator(".reading-view");
  await expect(view.getByRole("button", { name: "Lines" })).toHaveAttribute("aria-pressed", "true");
  await view.getByRole("button", { name: "Bars" }).click();
  await view.getByRole("button", { name: "Next rows" }).click();
  await view.getByRole("slider").press("End");
  await expect(view.getByRole("link", { name: "View Cost (1001) in the source" })).toBeVisible();
  await expect(view.getByRole("button", { name: "Next rows" })).toBeDisabled();
  await view.getByRole("combobox").selectOption("1");
  await expect(view.getByRole("slider")).toHaveValue("0");
  await expect(view.locator(".view-scrub")).toContainText("Sample 1000");
});

test("a study panel and quiz explanation use verified quotations without activating outside links", async ({
  page,
  context,
}) => {
  const text = "2. The reader follows a passage";
  const citation = { at: 0, blockId: "p2", quote: { text, offset: 0 } };
  const explanation = "[" + text + "](#quote:p2)";
  const view: ReadingViewBlock = {
    type: "readingView",
    id: "evidence.view-0",
    view: {
      type: "tabs",
      title: "Check the source",
      panels: [
        {
          label: "Passage",
          text: explanation + " and [outside](https://example.org)",
          references: [citation],
        },
        {
          label: "Question",
          view: {
            type: "quiz",
            title: "Who follows the passage?",
            choices: ["Reader", "Writer"],
            answer: 0,
            explanation,
            references: [citation],
          },
        },
      ],
    },
  };
  await library(context, [
    {
      ...header("evidence", "p0"),
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [view],
    },
  ]);
  await page.goto(`/#/read/${sourceId}`);
  const panel = page.getByRole("region", { name: "Check the source" });
  await expect(panel.getByRole("link")).toHaveCount(1);
  await expect(panel.getByRole("link")).toHaveText("“" + text + "”");
  await panel.getByRole("button", { name: "Question" }).click();
  await panel.getByRole("button", { name: /Reader/u }).click();
  await panel.getByRole("link").click();
  await expect(page.locator(".passage-excerpt mark")).toHaveText(text);
});

test("a number selected in a table can be explained in place on a narrow screen", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 360, height: 730 });
  const peer = await library(context, [], {
    chapter: { ...chapter, blocks: [table, ...chapter.blocks] },
  });
  await page.goto(`/#/read/${sourceId}`);
  await page.getByRole("cell", { name: "320", exact: true }).evaluate((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  const bar = page
    .getByRole("toolbar")
    .filter({ has: page.getByRole("button", { name: "Explain", exact: true }) });
  await expect(bar.getByRole("button", { name: "Background", exact: true })).toBeInViewport();
  await bar.getByRole("button", { name: "Explain", exact: true }).click();
  await expect
    .poll(() => peer.operationRequests[0])
    .toMatchObject({
      action: "explain",
      selection: { kind: "table", anchor: { blockId: "results", quote: "320" }, text: "320" },
    });
  expect(peer.chatRequests).toHaveLength(0);
});

test("supporting citations expand in place and keep the exact source while inline quotes stay visible", async ({
  page,
  context,
}) => {
  const quote = "2. The reader follows a passage";
  const link = (text: string) => ({
    type: "link" as const,
    target: { kind: "location" as const, blockId: "p2" },
    children: [{ type: "text" as const, text }],
  });
  await library(
    context,
    [
      {
        ...header("sources", "p0"),
        kind: "annotation",
        operation: "insertBlocks",
        blocks: [
          {
            type: "callout",
            id: "sources-note",
            blocks: [
              {
                id: "evidence-text",
                type: "paragraph",
                content: [
                  { type: "text", text: "The phrase " },
                  link("“a changing document”"),
                  { type: "text", text: " describes the setting. " },
                  link("“" + quote + "”"),
                  { type: "text", text: " See also " },
                  link("the next passage"),
                ],
              },
            ],
          },
        ],
      },
    ],
    { kind: "epub" },
  );
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
  const note = page.locator('[data-block="sources-note"]');
  const prose = note.locator("p");
  const visibleText = { useInnerText: true };
  await expect(prose).toContainText("“a changing document”", visibleText);
  await expect(prose).toContainText("the next passage", visibleText);
  await expect(prose).not.toContainText(quote, visibleText);
  await note.getByRole("link", { name: "View selection" }).press("Enter");
  await expect(page.locator(".passage-excerpt mark")).toHaveText("The reader follows a passage");
  await page.keyboard.press("Escape");
  const source = note.getByRole("link", { name: /Source 1/u });
  await source.press("Enter");
  await expect(page.locator(".passage-excerpt mark")).toHaveText(quote);
  await page.keyboard.press("Escape");
  await note.getByRole("button", { name: "Show quotations" }).click();
  await expect(prose).toContainText(quote, visibleText);
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  await expect(prose).toContainText(quote, visibleText);
  await note.getByRole("button", { name: "Collapse quotations" }).click();
  await expect(prose).not.toContainText(quote, visibleText);
});

test("expanding an experiment near the foot of a page keeps it visible and aligns repeated results", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1100, height: 780 });
  const title = "Compare production stages";
  const records = [
    "First | Labor: 20.00 | Profit: 15.00",
    "Second | Labor: 40.00 | Profit: 38.75",
    "Third | Labor: 60.00 | Profit: 73.21",
    "The final stage has the largest increase.",
  ] as const;
  const script: ReadingViewBlock = {
    id: "script",
    type: "readingView",
    view: {
      type: "javascript",
      title,
      code: [
        ...Array.from({ length: 12 }, (_, i) => "// Step " + String(i)),
        ...records.map((line) => "console.log(" + JSON.stringify(line) + ");"),
      ].join("\n"),
      parameters: [{ name: "n", min: 1, max: 3, step: 1, value: 2 }],
    },
  };
  const source = {
    id: "p0",
    type: "paragraph" as const,
    content: [
      {
        type: "text" as const,
        text:
          "0. The reader follows a passage. " +
          "A sample paragraph provides the surrounding context. ".repeat(16),
      },
    ],
  };
  await library(
    context,
    [
      {
        ...header("example", "p0"),
        kind: "annotation",
        operation: "insertBlocks",
        blocks: [
          {
            type: "callout",
            id: "exp",
            blocks: [
              {
                id: "compare",
                type: "paragraph",
                content: [{ type: "text", text: "Three increments are compared below." }],
              },
              script,
            ],
          },
        ],
      },
    ],
    {
      kind: "epub",
      chapter: { ...chapter, title: "", blocks: [source, ...chapter.blocks.slice(1)] },
    },
  );
  await page.goto("/#/read/" + sourceId);
  const view = page.getByRole("region", { name: title });
  const button = (name: string) => view.getByRole("button", { name, exact: true });
  await expect(button("View code")).toBeInViewport();
  await button("View code").click();
  await expect(view.getByRole("textbox")).toBeInViewport();
  await button("Hide code").click();
  await button("Run code").click();
  const table = view.getByRole("table", { name: "Compare results" });
  await expect(table.getByRole("columnheader")).toHaveText(["Item", "Labor", "Profit"]);
  await expect(table.getByRole("row").last().getByRole("cell")).toHaveText(["60.00", "73.21"], {
    useInnerText: true,
  });
  await expect(view.getByText(records[3])).toBeInViewport();
  await button("View raw output").click();
  expect(await view.locator(".view-output pre").textContent()).toEqual(records.join("\n"));
  await button("Compare results").click();
  await expect(table).toBeVisible();
});

test("a long listing reveals its note once and preserves indentation in the selected source", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 900, height: 580 });
  const quote = "function count() {\n  let n = 0;";
  const code = quote + "\n  n++;".repeat(26) + "\n  return n;\n}";
  const peer = await library(context, [], {
    chapter: {
      ...chapter,
      blocks: [
        { id: "listing", type: "codeListing", language: "javascript", code },
        ...chapter.blocks,
      ],
    },
  });
  await page.goto("/#/read/" + sourceId);
  await page.locator('[data-block="listing"] pre code').evaluate((el, length) => {
    const range = document.createRange();
    if (!el.firstChild) throw new Error("Missing code");
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, length);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  }, quote.length);
  await page.getByRole("button", { name: "Explain", exact: true }).click();
  await expect.poll(() => peer.operationRequests.length).toBe(1);
  const request = peer.operationRequests[0];
  if (!request) throw new Error("No reading operation");
  const operation = peer.operation("explanation", request);
  operation.start("insertBlocks", 90);
  await expect(page.locator(".inserted-block.streaming")).toBeInViewport({ ratio: 0.25 });
  const saved = {
    ...inserted("listing-note", "listing", "The counter starts at zero."),
    anchor: request.selection.anchor,
  };
  operation.end(
    { kind: "committed", epoch: "test", sequence: 1 },
    { operations: [{ type: "add", patch: saved }] },
  );
  const note = page.locator('[data-block="listing-note-callout"]');
  await expect(note).toBeInViewport();
  // Removing the provisional note renders the chapter again, which would drop an open preview.
  await expect(page.locator(".inserted-block")).toHaveCount(1);
  await note.getByRole("link", { name: "View selection" }).click();
  const mark = page.locator(".passage-excerpt pre code mark");
  await expect(mark).toBeVisible();
  expect(await mark.textContent()).toEqual(quote);
  await expect(mark).toHaveCSS("white-space", "pre");
});

test("source equations remain typeset in the selection and its expanded citation", async ({
  page,
  context,
}) => {
  const formula = String.raw`\alpha + \beta < 1`;
  const quote = "When " + formula + ", returns decrease.";
  const source = {
    id: "formula-source",
    type: "paragraph" as const,
    content: [
      { type: "text" as const, text: "When " },
      { type: "inlineFormula" as const, tex: formula },
      { type: "text" as const, text: ", returns decrease." },
    ],
  };
  await library(
    context,
    [
      {
        ...header("returns", source.id),
        anchor: { blockId: source.id, quote },
        kind: "annotation",
        operation: "insertBlocks",
        blocks: [
          {
            type: "callout",
            id: "returns-note",
            blocks: [
              {
                id: "answer",
                type: "paragraph",
                content: [
                  { type: "text", text: "Both inputs change. " },
                  {
                    type: "link",
                    target: { kind: "location", blockId: source.id },
                    children: [{ type: "text", text: "“" + quote + "”" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    { chapter: { ...chapter, blocks: [source, ...chapter.blocks] } },
  );
  await page.goto("/#/read/" + sourceId);
  const note = page.locator('[data-block="returns-note"]');
  await note.getByRole("button", { name: "Show quotations" }).click();
  await expect(note.locator("a .katex")).toBeVisible();
  for (const name of ["View selection", /Source 1/u]) {
    await note.getByRole("link", { name }).click();
    const selection = page.locator(".passage-excerpt mark");
    await expect(selection.locator(".katex")).toBeVisible();
    await expect(selection.locator(".math")).toHaveAttribute("data-tex", formula);
    await expect(selection).toContainText("returns decrease.");
    await page.keyboard.press("Escape");
  }
});

test("plot controls share a stable track across parameter names, values and column widths", async ({
  page,
  context,
}) => {
  const title = "Output at different levels of labor";
  await library(context, [
    {
      ...header("curve", "p0"),
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [
        {
          type: "readingView",
          id: "curve.view-0",
          view: {
            type: "plot",
            title,
            expression: "A*x^alpha",
            min: 0,
            max: 20,
            parameters: [
              { name: "A", min: 1, max: 20000, value: 1, step: 1 },
              { name: "alpha", min: 0.1, max: 1, value: 0.75, step: 0.05 },
            ],
          },
        },
      ],
    },
  ]);
  await page.goto(`/#/read/${sourceId}`);
  const view = page.getByRole("region", { name: title });
  const sliders = view.getByRole("slider");
  await expect(sliders).toHaveCount(3);
  const tracks = () =>
    sliders.evaluateAll((inputs) =>
      inputs.map((input) => {
        const { left, right } = input.getBoundingClientRect();
        return [Math.round(left), Math.round(right)];
      }),
    );
  for (const width of [1200, 340]) {
    await page.setViewportSize({ width, height: 1000 });
    await view.getByRole("button", { name: "Reset", exact: true }).click();
    const before = await tracks();
    expect(before[1]).toEqual(before[0]);
    expect(before[2]).toEqual(before[0]);
    await view.getByRole("slider", { name: "A", exact: true }).press("End");
    await expect(view.locator("output").nth(1)).toHaveText("20,000");
    expect(await tracks()).toEqual(before);
  }
});

test("a plot opens at the worked input and compares the new curve at the same coordinate", async ({
  page,
  context,
}) => {
  const title = "Output when both inputs double";
  await library(context, [
    {
      ...header("returns", "p0"),
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [
        {
          type: "readingView",
          id: "power",
          view: {
            type: "plot",
            title,
            expression: "x^(alpha+beta)",
            min: 1,
            max: 4.5,
            initialX: 2,
            parameters: [
              { name: "alpha", label: "Labor", min: 0, max: 1, step: 0.1, value: 0.4 },
              { name: "beta", label: "Capital", min: 0, max: 1, step: 0.1, value: 0.3 },
            ],
          },
        },
      ],
    },
  ]);
  await page.goto(`/#/read/${sourceId}`);
  const view = page.getByRole("region", { name: title });
  await expect(view.locator(".view-expression msup")).toBeAttached();
  const input = view.getByRole("slider", { name: "Inspect x" });
  const result = view.locator("output").first();
  await expect(input).toHaveValue("2");
  await expect(result).toHaveText("y = 1.6245");
  await view.getByRole("slider", { name: "Capital" }).press("ArrowRight");
  await expect(result).toHaveText("y = 1.7411");
  await expect(view.getByText("Initial curve · y = 1.6245")).toBeVisible();
  await input.press("End");
  await expect(input).toHaveValue("4.5");
  await view.getByRole("button", { name: "Reset" }).click();
  await expect(input).toHaveValue("2");
  await expect(result).toHaveText("y = 1.6245");
  await expect(view.getByText(/Initial curve/u)).toHaveCount(0);
});

test("long experiments keep the controls visible and distinguish previous output after input changes", async ({
  page,
  context,
}) => {
  const title = "A counter with private state";
  const code = [
    "function counter(){",
    "  let n=0;",
    "  return () => ++n;",
    "}",
    "const increment = counter();",
    "let value = 0;",
    "for(let i=0;i<params.count;i++){",
    "  value = increment();",
    "}",
    "console.log(value);",
  ].join("\n");
  await library(context, [
    {
      ...header("counter", "p0"),
      kind: "annotation",
      operation: "insertBlocks",
      blocks: [
        {
          type: "readingView",
          id: "experiment",
          view: {
            type: "javascript",
            title,
            code,
            parameters: [{ name: "count", label: "Calls", min: 0, max: 8, value: 2, step: 1 }],
          },
        },
      ],
    },
  ]);
  await page.goto(`/#/read/${sourceId}`);
  const view = page.getByRole("region", { name: title });
  const run = view.getByRole("button", { name: "Run code" });
  const output = view.locator(".view-output pre");
  await expect(run).toBeVisible();
  await expect(view.getByRole("textbox")).toHaveCount(0);
  await run.click();
  await expect(output).toHaveText("2");
  const slider = view.getByRole("slider", { name: "Calls" });
  await slider.press("ArrowRight");
  await expect(view.getByText(/Previous output/u)).toBeVisible();
  await expect(output).toHaveText("2");
  await run.click();
  await expect(output).toHaveText("3");
  await view.getByRole("button", { name: "View code" }).click();
  const editor = view.getByRole("textbox");
  await expect(editor).toHaveValue(code);
  await editor.fill("console.log(params.count * 2)");
  await view.getByRole("button", { name: "Hide code" }).click();
  await expect(output).toHaveCount(0);
  await run.click();
  await expect(output).toHaveText("6");
});
