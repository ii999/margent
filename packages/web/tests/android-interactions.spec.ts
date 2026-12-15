import { expect, test, type Page } from "@playwright/test";
import { library, sourceId } from "./library.js";

test.use({ viewport: { width: 336, height: 800 }, hasTouch: true });

test.beforeEach(async ({ page, context }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      __margentAndroidChrome: true,
      __margentMobile: { postMessage: () => Promise.resolve(true) },
      __margentMobileChrome: {
        postMessage: (state: {
          page?: { number: number };
          event?: string;
          preferences?: { pageTurnAnimation?: string };
        }) => {
          const dataset = document.documentElement.dataset;
          if (state.preferences) dataset["animation"] = state.preferences.pageTurnAnimation;
          if (state.page) dataset["page"] = String(state.page.number);
          if (state.event) dataset["event"] = state.event;
        },
      },
    });
  });
  await library(context, [], { kind: "epub" });
});

async function openBook(page: Page) {
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator("html")).toHaveAttribute("data-page", "1");
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
}

async function pointer(page: Page, type: string, x: number, y = 160, id = 1, selector = ".doc") {
  await page
    .locator(selector)
    .first()
    .dispatchEvent("pointer" + type, {
      pointerType: "touch",
      pointerId: id,
      isPrimary: id === 1,
      button: type === "move" ? -1 : 0,
      buttons: type === "up" ? 0 : 1,
      clientX: x,
      clientY: y,
    });
}

test("Android follows the finger, cancels multi-touch, and turns exactly once on release", async ({
  page,
}) => {
  await openBook(page);
  const root = page.locator("html");
  const preview = page.locator(".page-turn-sheet");
  await pointer(page, "down", 260);
  await pointer(page, "move", 190);
  await expect(preview).toHaveCount(1);
  expect(
    await page.locator(".reader-page").evaluate((el) => (el as HTMLElement).style.transform),
  ).toBe("translateX(-70px)");
  await pointer(page, "down", 230, 220, 2);
  await pointer(page, "up", 70);
  await pointer(page, "up", 230, 220, 2);
  await expect(preview).toHaveCount(0);
  await expect(root).toHaveAttribute("data-page", "1");

  await pointer(page, "down", 272);
  await pointer(page, "move", 96);
  await pointer(page, "up", 62);
  await expect(root).toHaveAttribute("data-page", "2");
  await expect(root).toHaveAttribute("data-event", "hideReaderChrome");
  await expect(preview).toHaveCount(0);
  await pointer(page, "down", 82);
  await pointer(page, "up", 280);
  await expect(root).toHaveAttribute("data-page", "1");

  await page.evaluate(() => window.margent?.preferencesChanged({ pageTurnAnimation: "none" }));
  await expect(root).toHaveAttribute("data-animation", "none");
  await pointer(page, "down", 242);
  await pointer(page, "move", 100);
  await expect(preview).toHaveCount(0);
  await pointer(page, "up", 100);
  await expect(root).toHaveAttribute("data-page", "2");
});

test("Android ignores vertical drags, controls and nested horizontal scrolling, and aborts a turn on resize", async ({
  page,
}) => {
  await openBook(page);
  await pointer(page, "down", 270);
  await pointer(page, "move", 262, 230);
  await pointer(page, "up", 56, 245);
  await page.locator(".doc").evaluate((doc) => {
    const scroller = document.createElement("div");
    scroller.id = "wide";
    scroller.style.cssText = "position:absolute;overflow-x:auto;width:100px";
    scroller.innerHTML = '<div style="width:400px">Wide code</div><button>Action</button>';
    doc.appendChild(scroller);
  });
  for (const selector of ["#wide", "#wide button"]) {
    await pointer(page, "down", 245, 130, 1, selector);
    await pointer(page, "move", 60, 130, 1, selector);
    await pointer(page, "up", 60, 130, 1, selector);
    await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  }
  await pointer(page, "down", 240);
  await pointer(page, "move", 75);
  await expect(page.locator(".page-turn-sheet")).toHaveCount(1);
  await page.setViewportSize({ width: 720, height: 740 });
  await expect(page.locator(".page-turn-sheet")).toHaveCount(0);
  await pointer(page, "up", 60);
  await expect(page.locator("html")).toHaveAttribute("data-page", "1");
  for (const [width, height] of [
    [320, 780],
    [840, 340],
    [720, 740],
    [1220, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() =>
        page.locator(".reader-scroll").evaluate((el) => {
          const article = el.querySelector(".doc")?.getBoundingClientRect();
          const [left, right] = Array.from(el.querySelectorAll(".page-edge"), (edge) =>
            edge.getBoundingClientRect(),
          );
          if (!article || !left || !right) return false;
          return (
            left.right <= article.left + 1 &&
            right.left >= article.right - 1 &&
            el.scrollWidth <= el.clientWidth
          );
        }),
      )
      .toBe(true);
  }
});

test("Android scrolls a wide table but turns the page over a table that fits", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Exercise WebView's native touch dispatch via Chromium");
  await openBook(page);
  await page.locator(".doc").evaluate((doc) => {
    const wrapper = document.createElement("div");
    wrapper.className = "table-wrap";
    wrapper.style.cssText = "position:absolute;inset:0 0 auto;z-index:1";
    wrapper.innerHTML = '<table style="width:700px;height:90px"><tr><td>Example</td></tr></table>';
    doc.prepend(wrapper);
  });
  const table = page.locator(".doc .table-wrap").first();
  const session = await page.context().newCDPSession(page);
  const swipe = async () => {
    const rect = await table.boundingBox();
    if (!rect) throw new Error("Missing table");
    for (let step = 0; step < 7; step++) {
      const x = rect.x + rect.width * (0.86 - step * 0.12);
      await session.send("Input.dispatchTouchEvent", {
        type: step ? "touchMove" : "touchStart",
        touchPoints: [{ x, y: rect.y + 40 }],
      });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await swipe();
  await expect.poll(() => table.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await expect(page.locator("html")).toHaveAttribute("data-page", "1");
  await table.locator("table").evaluate((el) => (el.style.width = "100%"));
  await swipe();
  await expect(page.locator("html")).toHaveAttribute("data-page", "2");
});

test("Android keeps titles beside covers on a short tabletop shelf and below them on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 840, height: 330 });
  await page.goto("/#/");
  const cover = page.locator(".source-card .source-cover").first();
  const title = page.getByRole("link", { name: "A fixed chapter" });
  await expect(title).toBeVisible();
  const layout = async () => {
    const art = await cover.boundingBox();
    const label = await title.boundingBox();
    if (!art || !label) throw new Error("Missing cover or title");
    return {
      beside: label.x > art.x + art.width,
      below: label.y >= art.y + art.height,
      bottom: label.y + label.height,
    };
  };
  await expect.poll(async () => (await layout()).beside).toBe(true);
  expect((await layout()).bottom).toBeLessThan(330 - 72);
  expect(await cover.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  await page.setViewportSize({ width: 320, height: 780 });
  await expect.poll(async () => (await layout()).below).toBe(true);
  await expect(cover.getByText("A fixed chapter")).toBeVisible();
});

test("Android pull to refresh requires a deliberate single-finger pull from the top", async ({
  page,
}) => {
  let requests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/library") requests += 1;
  });
  await page.goto("/#/");
  await expect(page.getByRole("link", { name: "A fixed chapter" })).toBeVisible();
  const initial = requests;
  const pull = async (distance: number, end: "touchend" | "touchcancel", fingers = 1) => {
    await page.locator("main").evaluate(
      (main, args) => {
        for (const type of ["touchstart", "touchmove", args.end]) {
          const event = new Event(type, { bubbles: true, cancelable: true });
          const clientY = type === "touchstart" ? 180 : 180 + args.distance;
          Object.assign(event, {
            touches: Array.from({ length: args.fingers }, () => ({ clientX: 128, clientY })),
          });
          main.dispatchEvent(event);
        }
      },
      { distance, end, fingers },
    );
  };
  await pull(28, "touchend");
  await pull(140, "touchcancel");
  await pull(140, "touchend", 2);
  await pull(115, "touchend");
  await expect.poll(() => requests).toBe(initial + 1);
  await expect(page.locator(".shelf-refresh")).toHaveAttribute("aria-hidden", "true");
});
