import { expect, test, type Page } from "@playwright/test";
import type { MarginNotePatch } from "@margent/document";
import type { MeasurementReport } from "@margent/protocol";
import { showReaderTools, emptyReport, header, library, rewritten, sourceId } from "./library.js";

/** Messages the page sent to a stand-in for the shell's message handler, by command. */
async function stubShell(page: Page, update: unknown = null): Promise<void> {
  await page.addInitScript((initial) => {
    const sent: unknown[] = [];
    // The preferences outlast a reload, as the shell's user defaults do.
    let preferences = JSON.parse(sessionStorage.getItem("preferences") ?? "{}") as Record<
      string,
      unknown
    >;
    Object.assign(window, { shellMessages: sent });
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          margent: {
            postMessage(message: { command: string; preferences?: Record<string, unknown> }) {
              sent.push(message);
              if (message.command === "getPreferences") return Promise.resolve(preferences);
              if (message.command === "setPreferences") {
                preferences = { ...preferences, ...message.preferences };
                sessionStorage.setItem("preferences", JSON.stringify(preferences));
              }
              if (message.command === "getUpdate") return Promise.resolve(initial);
              if (message.command === "saveFile") return Promise.resolve(true);
              return Promise.resolve(null);
            },
          },
        },
      },
    });
  }, update);
}

function shellMessages(page: Page): Promise<{ command: string; [key: string]: unknown }[]> {
  return page.evaluate(
    () => (window as unknown as { shellMessages: { command: string }[] }).shellMessages,
  );
}

const note: MarginNotePatch = {
  ...header("note", "p3"),
  kind: "annotation",
  operation: "marginNote",
  note: [{ id: "note-body", type: "paragraph", content: [{ type: "text", text: "A note." }] }],
};

test("a reading session reports its patches in view, peeks, comparisons, and openings", async ({
  page,
  context,
}) => {
  const service = await library(context, [rewritten("rewrite", "p2"), note]);
  await page.goto(`/#/read/${sourceId}`);
  const rewrite = page.locator('.rewrite-block[data-patch="rewrite"]');
  await expect(rewrite).toBeVisible();
  // Comparing the rewrite and opening the note.
  await rewrite.getByRole("button", { name: "Original" }).click();
  await expect(rewrite.locator(".patch-comparison")).toBeVisible();
  await page.locator('details.margin-note[data-patch="note"] summary').click();

  await expect
    .poll(() => service.measurementEvents.map((event) => event.kind).sort(), { timeout: 10_000 })
    .toEqual(
      expect.arrayContaining([
        "sessionOpened",
        "patchDisplayed",
        "patchDisplayed",
        "patchInspected",
        "patchOpened",
      ]),
    );
  // React's development mode mounts the reader twice, which opens and closes a first session.
  const sessionId = service.measurementEvents.find(
    (event) => event.kind === "patchDisplayed",
  )?.sessionId;
  const events = service.measurementEvents.filter((event) => event.sessionId === sessionId);
  expect(events[0]).toMatchObject({ kind: "sessionOpened", sourceId });
  expect(events.filter((event) => event.kind === "patchDisplayed")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ patchId: "rewrite", operation: "rewrite", author: "agent" }),
      expect.objectContaining({ patchId: "note", operation: "marginNote" }),
    ]),
  );
  expect(events).toContainEqual(
    expect.objectContaining({ kind: "patchInspected", patchId: "rewrite", how: "compare" }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({ kind: "patchOpened", patchId: "note", how: "open" }),
  );
  // The comparison counts once in the session, however often it is opened.
  await rewrite.getByRole("button", { name: "Original" }).click();
  await rewrite.getByRole("button", { name: "Original" }).click();

  await page.goto("/#/");
  await expect
    .poll(
      () => service.measurementEvents.filter((event) => event.sessionId === sessionId).at(-1)?.kind,
      { timeout: 10_000 },
    )
    .toBe("sessionClosed");
  expect(service.measurementEvents.filter((event) => event.kind === "patchInspected")).toHaveLength(
    1,
  );
});

test("the settings show the measurement report and usage over a period and export the report", async ({
  page,
  context,
}) => {
  const report: MeasurementReport = {
    ...emptyReport,
    sessions: { count: 4, long: 2, medianLength: 12 * 60_000 },
    started: { operations: 3, conversations: 1, rules: 2 },
    willingness: {
      sessionsWithStart: { count: 1, of: 2, threshold: 0.5, bound: "atLeast" },
      patchesKept: { count: 9, of: 10, threshold: 0.8, bound: "atLeast" },
    },
    accuracy: {
      inspected: { count: 1, of: 20, threshold: 0.15, bound: "atMost" },
      listings: { pending: 0, verified: 3, failed: 1, unverified: 2 },
    },
  };
  const totals = { calls: 2, input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, cost: 0.5 };
  const service = await library(context, [], {
    measurementReport: report,
    usage: {
      period: { from: null, to: null },
      total: { ...totals, calls: 3, cost: 0.75 },
      byOperation: [{ operation: "meaning", ...totals }],
      bySource: [
        { sourceId, title: "Reading", ...totals },
        { sourceId: "gone000001", title: null, ...totals, calls: 1, cost: 0.25 },
      ],
    },
  });
  await stubShell(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "Insights & Usage" }).click();
  await expect(
    dialog.getByText("4 reading sessions, 2 of them 10 minutes or longer"),
  ).toBeVisible();
  const row = (name: string) => dialog.getByRole("row", { name: new RegExp(name, "u") });
  await expect(row("Agent changes neither reverted")).toContainText("9 of 10 (90%)");
  await expect(row("Agent changes neither reverted")).toContainText("target at least 80%");
  await expect(row("peeked at or compared")).toContainText("target at most 15%");
  await expect(row("Changes shown again")).toContainText("No data");
  await expect(dialog.getByText("3 verified, 1 failed, 2 unverified, 0 pending")).toBeVisible();
  await expect(dialog.getByRole("table", { name: "By operation" })).toContainText("Meaning");
  const sources = dialog.getByRole("table", { name: "By document" });
  await expect(sources).toContainText("Reading");
  await expect(sources).toContainText("Removed document");
  expect(service.measurementPeriods.at(-1)?.to).toBeNull();

  await dialog.getByRole("radio", { name: "Everything" }).click();
  await expect.poll(() => service.measurementPeriods.at(-1)?.from).toBeNull();

  await dialog.getByRole("button", { name: "Export…" }).click();
  await expect(dialog.getByText("The report was saved.")).toBeVisible();
  const saved = (await shellMessages(page)).find((message) => message.command === "saveFile");
  expect(saved?.["name"]).toBe("margent-measurements-2026-11-27.json");
  expect(JSON.parse(String(saved?.["contents"]))).toMatchObject({
    format: "margent-measurements/1",
    report: { sessions: { count: 4 } },
  });
});

test("the library shows a newer release with its link until it is dismissed, and the check can be switched off", async ({
  page,
  context,
}) => {
  await library(context);
  await stubShell(page, {
    version: "0.2.0",
    current: "0.1.0",
    url: "https://github.com/ii999/margent/releases/tag/v0.2.0",
  });
  await page.goto("/");
  const notice = page.getByRole("status").filter({ hasText: "Margent 0.2.0 is available" });
  await expect(notice).toContainText("You are using 0.1.0.");
  await notice.getByRole("button", { name: "Download" }).click();
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toBeHidden();
  const messages = await shellMessages(page);
  expect(messages).toContainEqual({
    command: "openExternal",
    url: "https://github.com/ii999/margent/releases/tag/v0.2.0",
  });
  expect(messages).toContainEqual({ command: "dismissUpdate", version: "0.2.0" });

  // The shell reports a release it found later.
  await page.evaluate(() => {
    window.margent?.updateChanged({ version: "0.3.0", current: "0.1.0", url: "https://x" });
  });
  await expect(page.getByText("Margent 0.3.0 is available")).toBeVisible();

  await page.getByRole("button", { name: "Settings" }).click();
  const check = page.getByRole("switch", { name: "Check for new releases" });
  await expect(check).toBeChecked();
  await check.click();
  await expect(check).not.toBeChecked();
  expect(await shellMessages(page)).toContainEqual({
    command: "setPreferences",
    preferences: { updateCheck: false },
  });
});

test("the welcome panel leads to a provider and a first document until the reader closes it", async ({
  page,
  context,
}) => {
  await library(context, [], { emptyLibrary: true });
  await stubShell(page);
  await page.goto("/");
  const welcome = page.getByRole("region", { name: "Welcome to Margent" });
  await expect(welcome).toContainText("Your library stays on this computer.");
  await welcome.getByRole("button", { name: "Add provider" }).click();
  expect(await shellMessages(page)).toContainEqual({ command: "openCredentials" });
  await welcome.getByRole("button", { name: "Web page…" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");

  await welcome.getByRole("button", { name: "Close" }).click();
  await expect(welcome).toBeHidden();
  expect(await shellMessages(page)).toContainEqual({
    command: "setPreferences",
    preferences: { welcomeClosed: true },
  });
  await page.reload();
  await expect(page.getByText("Your library is empty", { exact: false })).toBeVisible();
  await expect(welcome).toBeHidden();
});

test("a library with a document and a model shows no welcome panel", async ({ page, context }) => {
  await library(context, [], {
    agent: {
      providers: [],
      model: { provider: "anthropic", id: "test-model" },
      chosen: null,
      models: [],
      refusedEndpoints: [],
    },
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Welcome to Margent" })).toHaveCount(0);
});

test("tabbed Settings and Folio dialogs keep stable geometry across tabs and pending period refreshes", async ({
  page,
  context,
}) => {
  const report: MeasurementReport = {
    ...emptyReport,
    sessions: { count: 4, long: 2, medianLength: 12 * 60_000 },
    started: { operations: 3, conversations: 1, rules: 2 },
  };
  await library(context, [], { measurementReport: report });

  // Hold the second period's measurement report so we can observe the in-flight state.
  let reportCalls = 0;
  let releasePendingReport!: () => void;
  const pendingReport = new Promise<void>((resolve) => {
    releasePendingReport = resolve;
  });
  await page.route("**/api/measurements/report", async (route) => {
    reportCalls += 1;
    if (reportCalls === 2) {
      await pendingReport;
    }
    await route.fallback();
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await settings.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const initialBox = await settings.boundingBox();
  if (initialBox === null) throw new Error("Missing Settings dialog box.");

  for (const tabName of ["Models", "Memory", "Budget & Safety", "Insights & Usage", "General"]) {
    await settings.getByRole("tab", { name: tabName }).click();
    const box = await settings.boundingBox();
    expect(box?.y).toBeCloseTo(initialBox.y, 0);
    expect(box?.height).toBeCloseTo(initialBox.height, 0);
  }

  await settings.getByRole("tab", { name: "Insights & Usage" }).click();
  await expect(settings.getByText("4 reading sessions", { exact: false })).toBeVisible();
  await settings.getByRole("radio", { name: "Everything" }).click();
  // Previous report stays rendered and dialog height stays steady while the new period loads.
  await expect(settings.getByText("4 reading sessions", { exact: false })).toBeVisible();
  const whileLoadingBox = await settings.boundingBox();
  expect(whileLoadingBox?.y).toBeCloseTo(initialBox.y, 0);
  expect(whileLoadingBox?.height).toBeCloseTo(initialBox.height, 0);
  releasePendingReport();
  await expect(settings.getByText("4 reading sessions", { exact: false })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();
  await showReaderTools(page);
  await page.getByRole("button", { name: "Versions" }).click();
  const folio = page.getByRole("dialog");
  await expect(folio).toBeVisible();
  await folio.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const folioInitialBox = await folio.boundingBox();
  if (folioInitialBox === null) throw new Error("Missing Folio dialog box.");
  for (const tabName of [/Patches/u, /Rules/u, /Versions/u]) {
    await folio.getByRole("tab", { name: tabName }).click();
    const box = await folio.boundingBox();
    expect(box?.y).toBeCloseTo(folioInitialBox.y, 0);
    expect(box?.height).toBeCloseTo(folioInitialBox.height, 0);
  }
});
