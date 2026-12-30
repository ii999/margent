import type { Chapter, DetailPatch } from "@margent/document";
import { outlineOf, type PositionRequest, type SourceSummary } from "@margent/protocol";
import { expect, test, type Page } from "@playwright/test";
import { showReaderTools, inserted, library, sourceId, versionId } from "./library.js";

test.use({ viewport: { width: 336, height: 740 }, hasTouch: true });

/** The native resource cache and TLS transport have their own platform tests. This fixture
 * keeps the per-enrollment reading records alive across page restarts. */
async function phone(page: Page, rejectWrite?: (key: string) => boolean) {
  const data = new Map<string, string>();
  const errors: Error[] = [];
  const offlineRequests: string[] = [];
  const uploaded: PositionRequest[] = [];
  page.on("pageerror", (error) => errors.push(error));
  let online = true;
  await page.exposeFunction(
    "readingRecord",
    ({ operation, key, value }: { operation: string; key: string; value: string }) => {
      if (operation === "write") {
        if (rejectWrite?.(key)) throw new Error("Device storage is full.");
        data.set(key, value);
      }
      if (operation === "discard")
        for (const path of data.keys()) if (path.startsWith(key + "/")) data.delete(path);
      return operation === "read" ? (data.get(key) ?? null) : null;
    },
  );
  await page.addInitScript(() => {
    window.__margentOffline = sessionStorage.getItem("disconnected") === "yes";
    window.__margentReadingCache = {
      postMessage: (request) => {
        const bridge = Reflect.get(window, "readingRecord") as (
          arg: unknown,
        ) => Promise<string | null>;
        return bridge(request);
      },
    };
    window.__margentMobile = {
      postMessage(event) {
        if (event === "authorize")
          return Promise.resolve(sessionStorage.getItem("disconnected") !== "yes");
        if (event === "offline" || event === "live" || event === "cached")
          document.documentElement.dataset["state"] =
            event === "cached"
              ? window.__margentOffline
                ? "offline"
                : (document.documentElement.dataset["state"] ?? "loading")
              : event;
        return Promise.resolve(true);
      },
    };
  });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!online) {
      offlineRequests.push(path);
      await route.abort();
      return;
    }
    if (path.endsWith("/position"))
      uploaded.push(route.request().postDataJSON() as PositionRequest);
    await route.fallback();
  });
  return {
    errors,
    offlineRequests,
    data,
    uploaded,
    async drop() {
      await page.evaluate(() => {
        sessionStorage.setItem("disconnected", "yes");
      });
      online = false;
    },
    async restore() {
      online = true;
      await page.evaluate(() => {
        sessionStorage.removeItem("disconnected");
      });
      await expect(page.locator("html")).toHaveAttribute("data-state", "live", { timeout: 15000 });
    },
  };
}

const chapterAt = (i: number): Chapter => ({
  id: "part" + String(i),
  title: "Chapter " + String(i + 1),
  blocks: Array.from({ length: 16 }, (_, j) => ({
    id: "section" + String(i) + "-" + String(j),
    type: "paragraph" as const,
    content: [
      {
        type: "text" as const,
        text:
          "Passage " +
          String(i) +
          "." +
          String(j) +
          ". " +
          "The water rose until it covered the steps of the old pier. ".repeat(4),
      },
    ],
  })),
});
const book = {
  chapter: chapterAt(0),
  otherChapters: Array.from({ length: 11 }, (_, index) => chapterAt(index + 1)),
};

test("a warm shelf opens a distant chapter offline, restores it after restart and syncs without a jump", async ({
  context,
  page,
}) => {
  const peer = await library(context, [], book);
  const device = await phone(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "A fixed chapter" })).toBeVisible();
  await expect.poll(() => device.data.has(sourceId + "/" + versionId + "/chapter-11")).toBe(true);
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.getByRole("link", { name: "A fixed chapter" }).click();
  await expect(page.locator('[data-block="section0-0"]')).toBeInViewport();
  await showReaderTools(page);
  await expect(page.getByRole("button", { name: "Chat", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Contents", exact: true }).click();
  await page.getByRole("button", { name: "Chapter 12", exact: true }).click();
  const passage = page.locator('[data-block="section11-0"]');
  await expect(passage).toBeInViewport();
  await page.evaluate(() => window.margent?.applyPreferences({ theme: "sepia" }));
  await expect.poll(() => device.data.get("preferences") ?? "").toContain("sepia");
  await expect.poll(() => device.data.get("positions") ?? "").toContain("part11");
  await page.reload();
  await expect(passage).toBeInViewport();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "sepia");
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "openFind", query: "passage 7.8." }),
  );
  const dialog = page.getByRole("dialog", { name: "Find in saved content" });
  await expect(dialog.locator("mark")).toHaveText("Passage 7.8.");
  await dialog.locator("mark").click();
  const hit = page.locator('[data-block="section7-8"]');
  await expect(hit).toBeInViewport();
  await expect.poll(() => device.data.get("positions") ?? "").toContain("part7");
  await expect(page.getByRole("alert")).toHaveCount(0);
  const before = await hit.evaluate((el) => el.getBoundingClientRect().top);
  expect(device.offlineRequests).toEqual([]);
  await device.restore();
  await showReaderTools(page);
  await expect(page.getByRole("button", { name: "Chat", exact: true })).toBeEnabled();
  await expect.poll(() => device.uploaded.at(-1)?.position.chapterId).toBe("part7");
  await expect.poll(() => device.data.get("positions") ?? "").toContain('"pending":false');
  await expect(hit).toBeInViewport();
  expect(
    Math.abs((await hit.evaluate((el) => el.getBoundingClientRect().top)) - before),
  ).toBeLessThan(2);
  expect(device.errors).toEqual([]);
});

test("a dropped stream keeps saved annotations and a chat draft while the composer is paused", async ({
  page,
  context,
}) => {
  const peer = await library(context, [
    { ...inserted("note", "p2", "An explanation for the shoreline."), pinned: true },
  ]);
  const device = await phone(page);
  await page.goto("/#/read/" + sourceId);
  await expect(page.getByText("An explanation for the shoreline.").first()).toBeAttached();
  await showReaderTools(page);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "New chat" }).click();
  const draft = page.locator(".chat-panel textarea");
  await draft.fill("What happens next?");
  await device.drop();
  await peer.disconnect();
  await expect(draft).toBeDisabled();
  await expect(draft).toHaveValue("What happens next?");
  await device.restore();
  await expect(draft).toBeEnabled();
  await expect(draft).toHaveValue("What happens next?");
  await device.drop();
  await peer.disconnect();
  await expect(draft).toBeDisabled();
  await page.reload();
  await expect(page.getByText("An explanation for the shoreline.").first()).toBeAttached();
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "openFind", query: "shoreline" }),
  );
  await expect(page.locator("dialog mark")).toHaveText("shoreline");
  expect(device.errors).toEqual([]);
});

test("an uncached chapter leaves the current passage readable and removal while away retires the saved copy", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], book);
  const device = await phone(page);
  peer.failChapter("part11", "internal");
  await page.goto("/#/read/" + sourceId);
  const first = page.locator('[data-block="section0-0"]');
  await expect(first).toBeInViewport();
  await expect.poll(() => device.data.has(sourceId + "/" + versionId + "/chapter-10")).toBe(true);
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "openChapter", chapterId: "part11" }),
  );
  await expect(page.getByText("This chapter hasn’t been saved on this device yet.")).toBeVisible();
  await expect(first).toBeInViewport();
  await expect(page.getByRole("alert")).toHaveCount(0);
  peer.removeSourceUnannounced();
  await device.restore();
  await expect(page).toHaveURL(/#\/$/u);
  await expect
    .poll(() => [...device.data.keys()].filter((key) => key.startsWith(sourceId + "/")))
    .toEqual([]);
  await expect.poll(() => device.data.get("library")).not.toContain(sourceId);
  expect(device.errors).toEqual([]);
});

test("an interrupted edition download keeps the prior edition intact until the replacement is ready", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { chapter: chapterAt(0) });
  const device = await phone(page);
  await page.goto("/");
  await expect.poll(() => device.data.get("library") ?? "").toContain('"complete":true');
  let missing = true;
  await page.route("**/chapters/part9", async (route) => {
    if (missing) await route.fulfill({ status: 503, json: { error: "unavailable" } });
    else await route.fallback();
  });
  const unavailable = page.waitForResponse(
    (response) => response.url().endsWith("/chapters/part9") && response.status() === 503,
  );
  peer.newVersion({
    id: "version002",
    chapters: [chapterAt(8), chapterAt(9)],
    layer: { patches: [] },
    reanchored: 0,
    detached: 0,
  });
  await unavailable;
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.reload();
  await page.getByRole("link", { name: "A fixed chapter" }).click();
  const old = page.locator('[data-block="section0-0"]');
  await expect(old).toBeInViewport();
  missing = false;
  await device.restore();
  const replacement = page.locator('[data-block="section8-0"]');
  await expect(replacement).toBeInViewport();
  await expect(old).toHaveCount(0);
  await expect.poll(() => device.data.has(sourceId + "/version002/chapter-1")).toBe(true);
  await expect.poll(() => device.data.has(sourceId + "/" + versionId + "/chapter-0")).toBe(false);
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.reload();
  await expect(replacement).toBeInViewport();
  expect(device.errors).toEqual([]);
});

test("a failed outline write leaves online reading usable and the saved shelf accurate", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], book);
  let full = true;
  const device = await phone(page, (key) => full && key.endsWith("/outline"));
  await page.goto("/");
  await expect(
    page.getByText("Some reading data couldn’t be saved.", { exact: false }),
  ).toBeVisible();
  await page.getByRole("link", { name: "A fixed chapter" }).click();
  await expect(page.locator('[data-block="section0-0"]')).toBeInViewport();
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.goto("/#/");
  await expect(page.getByText("Needs a connection")).toBeVisible();
  await expect(page.getByRole("link", { name: "A fixed chapter" })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  full = false;
  await device.restore();
  await expect.poll(() => device.data.get("library") ?? "").toContain('"complete":true');
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.reload();
  await page.getByRole("link", { name: "A fixed chapter" }).click();
  await expect(page.locator('[data-block="section0-0"]')).toBeInViewport();
  expect(device.errors).toEqual([]);
});

test("a later offline page turn survives an older position acknowledgement", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], book);
  const device = await phone(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sent = page.waitForRequest((request) => request.url().endsWith("/position"));
  await page.route(
    "**/position",
    async (route) => {
      await held;
      await route.fulfill({ status: 204 });
    },
    { times: 1 },
  );
  await page.goto("/#/read/" + sourceId);
  try {
    await sent;
    await expect.poll(() => device.data.has(sourceId + "/" + versionId + "/chapter-11")).toBe(true);
    await device.drop();
    await peer.disconnect();
    await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
    await page.evaluate(() =>
      window.margent?.dispatchAction({ type: "openChapter", chapterId: "part9" }),
    );
    await expect(page.locator('[data-block="section9-0"]')).toBeInViewport();
    await expect.poll(() => device.data.get("positions") ?? "").toContain("part9");
  } finally {
    release();
  }
  await device.restore();
  await expect.poll(() => device.uploaded.at(-1)?.position.chapterId).toBe("part9");
  expect(device.errors).toEqual([]);
});

test("a temporarily missing desktop folder leaves the saved book and offline position intact", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], book);
  const device = await phone(page);
  await page.goto("/#/read/" + sourceId);
  await expect.poll(() => device.data.get("library") ?? "").toContain('"complete":true');
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "openChapter", chapterId: "part6" }),
  );
  const passage = page.locator('[data-block="section6-0"]');
  await expect(passage).toBeInViewport();
  await expect.poll(() => device.data.get("positions") ?? "").toContain("part6");
  let missing = true;
  await page.route("**/api/library", async (route) => {
    if (missing) await route.fulfill({ json: { sources: [] } });
    else await route.fallback();
  });
  await page.route(/\/api\/sources\/source0001(?:\/(?:versions|position))?$/u, async (route) => {
    if (missing) await route.fulfill({ status: 404, json: { error: "notFound" } });
    else await route.fallback();
  });
  const unavailable = page.waitForResponse(
    (r) => r.url().endsWith("/position") && r.status() === 404,
  );
  const absent = page.waitForResponse(
    (r) => r.url().endsWith("/" + sourceId) && r.status() === 404,
  );
  await device.restore();
  await Promise.all([unavailable, absent]);
  await expect(passage).toBeInViewport();
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.reload();
  await expect(passage).toBeInViewport();
  await expect.poll(() => device.data.get("positions") ?? "").toContain('"pending":true');
  missing = false;
  await device.restore();
  await expect.poll(() => device.uploaded.at(-1)?.position.chapterId).toBe("part6");
  await expect.poll(() => device.data.get("positions") ?? "").toContain('"pending":false');
  expect(device.errors).toEqual([]);
});

test("the shelf saves recent books plus an older title opened by the reader", async ({
  page,
  context,
}) => {
  const chapter = chapterAt(0);
  const peer = await library(context, [], { chapter });
  const titles = Array.from({ length: 7 }, (_, i): SourceSummary => ({
    id: "source000" + String(i + 1),
    versionId,
    title: i === 0 ? "A fixed chapter" : "Edition " + String(i + 1),
    kind: "plainText",
    authors: [],
    origin: { kind: "path", path: "/book.txt" },
    importedAt: i + 1,
    versionCount: 1,
    observed: false,
    trust: "untrusted",
    trustBasis: "default",
    fiction: false,
    fictionBasis: "importer",
    scan: { state: "complete", flagged: 0 },
  }));
  await context.route("**/api/library", async (route) => {
    await route.fulfill({ json: { sources: titles } });
  });
  await context.route(/\/api\/sources\/source000[2-7]\b/u, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const source = titles.find((item) => path.endsWith(item.id + "/versions/" + versionId));
    if (path.endsWith("/layer"))
      await route.fulfill({ json: { versionId, layer: { patches: [] } } });
    else if (source)
      await route.fulfill({ json: { source, versionId, chapters: [outlineOf(chapter)] } });
    else await route.fallback();
  });
  const device = await phone(page);
  await page.goto("/");
  await expect.poll(() => device.data.has("source0003/" + versionId + "/chapter-0")).toBe(true);
  await page.getByRole("link", { name: "A fixed chapter" }).click();
  await expect(page.locator('[data-block="section0-0"]')).toBeInViewport();
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.goto("/#/");
  await page.reload();
  await expect(page.getByRole("link", { name: "A fixed chapter" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Edition/u })).toHaveCount(5);
  await expect(page.getByRole("heading", { name: "Edition 2" }).locator("a")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.getByRole("link", { name: "Edition 7" }).click();
  await expect(page.locator('[data-block="section0-0"]')).toBeInViewport();
  expect(device.offlineRequests).toEqual([]);
  expect(device.errors).toEqual([]);
});

/** Opens the reading plan and asks for a summary of the first chapter. */
async function summarize(page: Page) {
  await showReaderTools(page);
  await page.getByRole("button", { name: "More tools" }).click();
  await page.getByRole("menuitem", { name: "Reading plan" }).click();
  await page.locator(".plan-detail").first().getByRole("radio", { name: "Summary" }).click();
}

test("a summary requested before an outage appears after it, and the reader can undo it", async ({
  context,
  page,
}) => {
  const peer = await library(context, [], book);
  const device = await phone(page);
  const requests: string[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    requests.push(await peer.acceptReading(route));
  });
  await page.goto(`/#/read/${sourceId}`);
  await summarize(page);
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  const anchor = { blockId: "section0-0", quote: "Passage 0.0." };
  const patch: DetailPatch = {
    id: "summary",
    author: "agent",
    trigger: { kind: "readerAction" },
    pinned: false,
    enabled: true,
    createdAt: 1,
    kind: "arrangement",
    operation: "detail",
    scope: "chapter",
    level: "summary",
    anchor,
    points: [{ text: "The pier disappears under the water.", reference: anchor }],
  };
  const [transactionId = ""] = requests;
  peer.apply({ operations: [{ type: "add", patch }] }, transactionId);
  peer.endReading(transactionId, { kind: "applied", patchId: patch.id, anchor });
  await device.restore();
  await expect(page.locator('.doc [data-block="arrangement:summary"]')).toContainText(
    "The pier disappears under the water.",
  );
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  expect(peer.cancelledReading).toEqual([]);
  expect(await page.evaluate(() => window.margent?.undo())).toBe(true);
  await expect(page.locator('.doc [data-block="arrangement:summary"]')).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(device.errors).toEqual([]);
});

test("leaving the book during an outage cancels its reading task after the connection returns", async ({
  context,
  page,
}) => {
  const peer = await library(context, [], book);
  const device = await phone(page);
  const requests: string[] = [];
  await page.route("**/api/sources/*/reading", async (route) => {
    requests.push(await peer.acceptReading(route));
  });
  await page.goto(`/#/read/${sourceId}`);
  await summarize(page);
  await expect.poll(() => requests).toHaveLength(1);
  await device.drop();
  await peer.disconnect();
  await expect(page.locator("html")).toHaveAttribute("data-state", "offline");
  await page.evaluate(() => {
    window.location.hash = "#/";
  });
  await expect(page.getByRole("link", { name: "A fixed chapter" })).toBeVisible();
  expect(peer.cancelledReading).toEqual([]);
  await device.restore();
  await expect.poll(() => peer.cancelledReading).toEqual(requests);
});
