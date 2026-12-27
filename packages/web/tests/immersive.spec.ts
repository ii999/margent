import { expect, test, type Page } from "@playwright/test";
import { inlineText, type Chapter, type Inline } from "@margent/document";
import { library, showReaderTools, sourceId } from "./library.js";

const text = (index: number) =>
  `第${String(index)}段。沿着海岸往前走，穿过小镇，在天黑之前就能看到灯塔。 `;
const story = Array.from({ length: 130 }, (_, index) => text(index)).join("");
const chapter: Chapter = {
  id: "coast",
  title: "山间的信",
  blocks: [
    { id: "intro", type: "paragraph", content: [{ type: "text", text: "起点。" }] },
    { id: "story", type: "paragraph", content: [{ type: "text", text: story }] },
    { id: "end", type: "paragraph", content: [{ type: "text", text: "终点。" }] },
  ],
};

/** Read individual glyphs from the two visible columns, including a paragraph crossing the gutter. */
async function readSpread(page: Page) {
  return page.locator(".reader-page .doc").evaluate((article) => {
    const area = article.getBoundingClientRect();
    const middle = article.hasAttribute("data-spread") ? (area.left + area.right) / 2 : area.right;
    const letters: [string, string] = ["", ""];
    const rightClip = Number.parseFloat(
      getComputedStyle(article).getPropertyValue("--right-bottom"),
    );
    const rightBottom = Number.isFinite(rightClip)
      ? Math.min(area.bottom, area.top + rightClip)
      : area.bottom;
    const range = document.createRange();
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!(node instanceof Text) || !node.parentElement?.closest("p[data-leaf]:not(.off-page)"))
        continue;
      for (let i = 0; i < node.length; i++) {
        const letter = node.data.charAt(i);
        if (!letter.trim()) continue;
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getBoundingClientRect();
        const bottom = rect.x < middle ? area.bottom : rightBottom;
        if (
          rect.width === 0 ||
          rect.x < area.left - 1 ||
          rect.x >= area.right ||
          rect.bottom <= area.top + 0.5 ||
          rect.top >= bottom - 0.5
        )
          continue;
        if (rect.top < area.top - 0.5 || rect.bottom > bottom + 0.5)
          throw new Error("A glyph straddles the page boundary");
        letters[rect.x < middle ? 0 : 1] += letter;
      }
    }
    return letters;
  });
}

test("the canvas starts clear, keeps its place on tap and requests no microphone when voice is unconfigured", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 820, height: 820 });
  await library(context, [], { kind: "epub", chapter });
  await page.addInitScript(() => {
    window.__margentInitialPreferences = { twoPage: true };
    navigator.mediaDevices.getUserMedia = () => {
      document.documentElement.dataset["micRequested"] = "true";
      return Promise.reject(new Error("Unexpected microphone request"));
    };
  });
  await page.goto(`/#/read/${sourceId}`);
  const toolbar = page.locator("header");
  const foot = page.locator(".page-foot");
  const intro = page.locator('[data-block="intro"]');
  await expect(intro).toBeVisible();
  await expect(toolbar).toBeHidden();
  await expect(foot).toBeHidden();
  const initial = await intro.boundingBox();
  await intro.click();
  await expect(toolbar).toBeVisible();
  await expect(foot).toBeVisible();
  expect(await intro.boundingBox()).toEqual(initial);
  await page.getByRole("button", { name: "Live voice (Beta)", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Live voice (Beta)" });
  await expect(dialog).toContainText("OpenAI API key");
  await expect(dialog.getByRole("button", { name: "Start voice" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("html")).not.toHaveAttribute("data-mic-requested", "true");
  await page.keyboard.press("Escape");
  await expect(toolbar).toBeHidden();
  await intro.evaluate((el) => {
    const range = document.createRange();
    const text = el.firstChild;
    if (!(text instanceof Text)) throw new Error("Missing text");
    range.setStart(text, 0);
    range.setEnd(text, text.length);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await expect(page.getByRole("toolbar", { name: "Actions for the selection" })).toBeVisible();
  await intro.click();
  await expect(toolbar).toBeHidden();
});

test("a landscape spread turns in pairs, renders each character once and returns to the same spread", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 768, height: 700 });
  await library(context, [], { kind: "epub", chapter });
  await page.goto(`/#/read/${sourceId}`);
  const doc = page.locator(".reader-page .doc");
  await expect(doc).toBeVisible();
  await expect(doc).not.toHaveAttribute("data-spread");
  await showReaderTools(page);
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await page.getByRole("switch", { name: "Two pages" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(doc).toHaveAttribute("data-spread", "");
  const first = await readSpread(page);
  expect(first[0]).toContain("起点");
  expect(first[1].length).toBeGreaterThan(50);
  await expect(page.locator(".page-foot p")).toHaveText(/Pages 1–2 of about/);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".page-foot p")).toHaveText(/Pages 3–4 of about/);
  const second = await readSpread(page);
  await page.keyboard.press("ArrowLeft");
  expect(await readSpread(page)).toEqual(first);
  await page.keyboard.press("ArrowRight");
  expect(await readSpread(page)).toEqual(second);
  let read = first.join("") + second.join("");
  const next = page.locator(".page-edge.right-0");
  for (let index = 0; index < 20 && (await next.isEnabled()); index++) {
    await next.click();
    read += (await readSpread(page)).join("");
  }
  await expect(next).toBeDisabled();
  expect(read).toBe(("起点。" + story + "终点。").replace(/\s/gu, ""));
});

test("blank lines and inline code keep every visible line intact across the gutter", async ({
  page,
  context,
}) => {
  const content = Array.from({ length: 84 }, (_, index): Inline[] => [
    {
      type: "text",
      text: `${String(index)} 清晨从山顶看海，太阳还没升起，云层下面有一条金线。At dawn the mist cleared. `,
    },
    ...(index < 42
      ? [{ type: "lineBreak" as const }, { type: "lineBreak" as const }]
      : [{ type: "inlineCode" as const, text: `sea and shore ${String(index)}` }]),
    { type: "text", text: "人在海边坐了许久。" },
  ]).flat();
  const formatted: Chapter = {
    id: "morning",
    title: "有风的下午",
    blocks: [{ id: "text", type: "paragraph", content }],
  };
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.addInitScript(() => {
    window.__margentInitialPreferences = { twoPage: true, textSize: 20 };
  });
  await library(context, [], { kind: "epub", chapter: formatted });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator(".reader-page .doc")).toHaveAttribute("data-spread", "");
  let read = (await readSpread(page)).join("");
  const next = page.locator(".page-edge.right-0");
  for (let index = 0; index < 24 && (await next.isEnabled()); index++) {
    await page.keyboard.press("ArrowRight");
    read += (await readSpread(page)).join("");
  }
  await expect(next).toBeDisabled();
  expect(read).toBe(inlineText(content).replace(/\s/gu, ""));
});

test("the spread preference survives rotation and a narrower pane without moving the current passage", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1080, height: 720 });
  await library(context, [], { kind: "epub", chapter });
  await page.goto(`/#/read/${sourceId}`);
  const doc = page.locator(".reader-page .doc");
  await expect(doc).toBeVisible();
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleSpread" }));
  await expect(doc).toHaveAttribute("data-spread", "");
  await page.keyboard.press("ArrowRight");
  const position = (await readSpread(page)).join("").slice(0, 25);
  for (const size of [
    { width: 720, height: 1080 },
    { width: 515, height: 420 },
    { width: 1080, height: 720 },
  ]) {
    await page.setViewportSize(size);
    if (size.width === 1080) await expect(doc).toHaveAttribute("data-spread", "");
    else await expect(doc).not.toHaveAttribute("data-spread");
    await expect
      .poll(async () => (await readSpread(page)).join("").slice(0, 120))
      .toContain(position);
  }
  await page.setViewportSize({ width: 380, height: 800 });
  await showReaderTools(page);
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Two pages" })).toBeDisabled();
  await page.getByRole("radio", { name: "Scrolling" }).click();
  await expect(doc).not.toHaveAttribute("data-spread");
  await expect(page.getByRole("switch", { name: "Two pages" })).toHaveCount(0);
});

test("links remain interactive on the right page, including a return from another chapter", async ({
  page,
  context,
}) => {
  const links: Chapter = {
    id: "links",
    title: "Notes",
    blocks: Array.from({ length: 30 }, (_, index) => ({
      type: "paragraph",
      id: "from" + String(index),
      content: [
        { type: "text", text: text(index) },
        {
          type: "link",
          target: { kind: "location", blockId: "intro" },
          children: [{ type: "text", text: "See the coast" }],
        },
      ],
    })),
  };
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.addInitScript(() => {
    window.__margentInitialPreferences = { twoPage: true };
  });
  await library(context, [], { kind: "epub", chapter: links, otherChapters: [chapter] });
  await page.goto(`/#/read/${sourceId}`);
  const link = page.locator(".on-right-page a").first();
  await expect(link).toBeInViewport();
  const rect = await link.boundingBox();
  expect(rect?.x).toBeGreaterThan(512);
  const start = await readSpread(page);
  await link.click();
  const card = page.getByRole("complementary", { name: "Passage preview" });
  await card.getByRole("button", { name: "Go to passage" }).click();
  await expect(page.locator('[data-block="intro"]')).toBeInViewport();
  await expect(page.locator("header")).toBeHidden();
  await showReaderTools(page);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(link).toBeInViewport();
  expect(await readSpread(page)).toEqual(start);
});

test("the Android layout choice uses the unfolded window while a temporary panel is open", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 400, height: 720 });
  await page.addInitScript(() => {
    window.__margentAndroidChrome = true;
    window.__margentMobile = { postMessage: () => Promise.resolve(true) };
    window.__margentMobileChrome = {
      postMessage: (message) => {
        if ("screen" in message && message.screen === "reader") {
          document.documentElement.dataset["canSpread"] = String(message.canSpread);
          document.documentElement.dataset["twoPage"] = String(message.twoPage);
        }
      },
    };
    window.__margentReadingArea = { width: 900, height: 720, hingeGap: 72 };
  });
  await library(context, [], { kind: "epub", chapter });
  await page.goto(`/#/read/${sourceId}`);
  const root = page.locator("html");
  const doc = page.locator(".reader-page .doc");
  await expect(doc).toBeVisible();
  await expect(root).toHaveAttribute("data-can-spread", "true");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleSpread" }));
  await expect(root).toHaveAttribute("data-two-page", "true");
  await expect(doc).not.toHaveAttribute("data-spread");
  await page.setViewportSize({ width: 900, height: 720 });
  await expect(doc).toHaveAttribute("data-spread", "");
  const sides = await doc.evaluate((article) => {
    const range = document.createRange();
    range.selectNodeContents(article);
    const lines = [...range.getClientRects()].filter(
      (r) => r.width > 1 && r.height > 1 && r.x < 900 && r.width < 450,
    );
    return {
      left: Math.max(...lines.filter((r) => r.left < 450).map((r) => r.right)),
      right: Math.min(...lines.filter((r) => r.left > 450).map((r) => r.left)),
    };
  });
  expect(sides.left).toBeCloseTo(414, 0);
  expect(sides.right).toBeCloseTo(486, 0);
  await page.evaluate(() => {
    window.__margentReadingArea = { width: 900, height: 1080, hingeGap: 0 };
    window.dispatchEvent(new Event("margent-reading-area"));
  });
  await expect(root).toHaveAttribute("data-can-spread", "false");
  await expect(doc).not.toHaveAttribute("data-spread");
  await expect(root).toHaveAttribute("data-two-page", "true");
});

test("a native desktop can reveal reading tools and switch layouts without a second toolbar", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    window.__margentWindows = {
      postMessage(message) {
        if (message.command === "updateWindowsChrome" && message.state.screen === "reader") {
          const state = message.state;
          document.documentElement.dataset["readingTools"] = String(state.toolsVisible);
          document.documentElement.dataset["layoutAvailable"] = String(state.canSpread);
          document.documentElement.dataset["pageLabel"] = state.page?.label ?? "";
        }
        return Promise.resolve({});
      },
    };
  });
  await library(context, [], { kind: "epub", chapter });
  await page.goto(`/#/read/${sourceId}`);
  const root = page.locator("html");
  await expect(page.locator('[data-block="intro"]')).toBeVisible();
  await expect(root).toHaveAttribute("data-reading-tools", "false");
  await expect(root).toHaveAttribute("data-layout-available", "true");
  await page.keyboard.press("F6");
  await expect(root).toHaveAttribute("data-reading-tools", "true");
  await expect(page.locator("header, .page-foot")).toHaveCount(0);
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleSpread" }));
  await expect(root).toHaveAttribute("data-page-label", /Pages 1–2/);
  await page.locator(".page-edge.right-0").click();
  await expect(root).toHaveAttribute("data-reading-tools", "false");
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleVoice" }));
  await expect(page.getByRole("dialog", { name: "Live voice (Beta)" })).toContainText(
    "OpenAI API key",
  );
});
