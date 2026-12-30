import type { Chapter } from "@margent/document";
import { expect, test } from "@playwright/test";
import { WindowsChromeState } from "@margent/protocol";
import { Check } from "typebox/value";
import { showReaderTools, library, sourceId } from "./library.js";

declare global {
  interface Window {
    testWindowsChrome?: WindowsChromeState;
    testWindowsStates?: WindowsChromeState[];
    testWindowsCredentialCalls?: (string | null)[];
    testWindowCommands?: string[];
    testReveals?: unknown[];
  }
}

test("Windows native library and reader receive snapshots and drive the shared reading surface", async ({
  context,
  page,
}) => {
  const chapter: Chapter = {
    id: "one",
    title: "First chapter",
    blocks: Array.from({ length: 32 }, (_, index) => ({
      id: `line-${String(index)}`,
      type: "paragraph",
      content: [
        { type: "text", text: "First chapter content with mixed 中文 and English. ".repeat(9) },
      ],
    })),
  };
  await library(context, [], {
    kind: "epub",
    chapter,
    otherChapters: [
      {
        id: "two",
        title: "Second chapter",
        blocks: [
          { id: "heading", type: "heading", level: 1, content: [{ type: "text", text: "第二章" }] },
        ],
      },
    ],
  });
  await page.addInitScript(() => {
    window.testWindowsCredentialCalls = [];
    window.testWindowsStates = [];
    window.__margentWindows = {
      postMessage(message) {
        if (message.command === "updateWindowsChrome") {
          window.testWindowsChrome = message.state;
          window.testWindowsStates?.push(message.state);
        }
        if (message.command === "openCredentials") {
          window.testWindowsCredentialCalls?.push(message.provider ?? null);
        }
        return Promise.resolve(message.command === "getPreferences" ? { view: "scroll" } : null);
      },
    };
  });
  const snapshot = () => page.evaluate(() => window.testWindowsChrome);
  await page.goto("/#/");
  await expect.poll(snapshot).toMatchObject({
    screen: "library",
    showSetup: true,
    emptyLibrary: false,
    size: "medium",
    rows: [{ id: sourceId, coverColor: expect.stringMatching(/^#[\da-f]{6}$/iu) }],
  });
  await expect(page.getByRole("link", { name: "A fixed chapter" })).toHaveCount(0);
  await page.evaluate(() => window.margent?.dispatchAction({ type: "openFind", query: "中文" }));
  await expect(page.getByRole("searchbox")).toHaveValue("中文");
  await page.keyboard.press("Escape");
  await expect.poll(snapshot).toMatchObject({ showWebDialog: false });
  await page.evaluate(() => window.margent?.dispatchAction({ type: "openLibrarySettings" }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await expect(settings).toHaveCSS("background-color", "rgb(250, 248, 243)");
  const combo = (name: string) => settings.getByRole("combobox", { name, exact: true });
  const pickOption = async (name: string, optionLabel: string) => {
    const trigger = combo(name);
    await expect(trigger.locator("svg.preference-select-chevron")).toBeVisible();
    await trigger.click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();
    await listbox.getByRole("option", { name: optionLabel, exact: true }).click();
  };
  const themeGroup = settings.getByRole("radiogroup", { name: "Theme", exact: true });
  await expect(themeGroup.getByRole("radio")).toHaveCount(4);
  await themeGroup.getByRole("radio", { name: "Sepia", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "sepia");
  await expect(settings).toHaveCSS("background-color", "rgb(244, 236, 220)");
  await themeGroup.getByRole("radio", { name: "OLED", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "oled");
  await expect(settings).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await themeGroup.getByRole("radio", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(settings).toHaveCSS("background-color", "rgb(24, 23, 21)");
  await settings
    .getByRole("radiogroup", { name: "Accent color", exact: true })
    .getByRole("radio", { name: "Forest", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "forest");
  await settings
    .getByRole("radiogroup", { name: "Agent annotations", exact: true })
    .getByRole("radio", { name: "Match accent", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-agent-color", "match");
  await pickOption("Layout", "List");
  await expect.poll(snapshot).toMatchObject({ layout: "list" });
  const typography = settings.locator(".typography-settings");
  await expect(typography.getByRole("combobox")).toHaveCount(5);
  const fontGroup = typography.getByRole("radiogroup", { name: "Font", exact: true });
  await expect(fontGroup.getByRole("radio")).toHaveCount(5);
  await expect(fontGroup.getByRole("radio", { name: /Cambria/u })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await fontGroup.getByRole("radio", { name: /Georgia/u }).click();
  await expect(page.locator("html")).toHaveAttribute("data-font-family", "charter");
  await fontGroup.getByRole("radio", { name: /Cambria/u }).click();
  const spacing = typography.getByRole("combobox", { name: "Line spacing" });
  await spacing.click();
  await page.getByRole("listbox").getByRole("option", { name: "1.8", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-line-height", "relaxed");
  await expect.poll(snapshot).toMatchObject({ showWebDialog: true, settingsOpen: true });
  await expect(settings).toHaveCSS("border-radius", "0px");
  expect(await settings.boundingBox()).toMatchObject({ x: 0, y: 0 });
  await settings.getByRole("tab", { name: "Models" }).click();
  await expect(settings.getByText(/Windows Credential Manager/u)).toBeVisible();
  await settings.getByRole("button", { name: "Manage providers" }).click();
  await settings.getByRole("button", { name: "Add OpenAI-compatible endpoint" }).click();
  await expect
    .poll(() => page.evaluate(() => window.testWindowsCredentialCalls))
    .toEqual([null, "endpoint"]);
  await settings.getByRole("tab", { name: "Budget & Safety" }).click();
  await pickOption("Budget mode", "Low budget");
  await expect(settings.getByRole("switch", { name: "Scan imported sources" })).toBeVisible();
  await settings.getByText("Advanced", { exact: true }).click();
  await pickOption("Token limits", "High");
  await expect(combo("Token limits")).toContainText("High");
  await settings.getByRole("tab", { name: "Insights & Usage" }).click();
  await pickOption("Period", "Dates");
  await expect(settings.getByLabel("From", { exact: true })).toBeVisible();
  await page.evaluate(() => window.margent?.dispatchAction({ type: "dismissLibraryPane" }));
  await expect.poll(snapshot).toMatchObject({ showWebDialog: false });

  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "setLibraryFilter", filter: "docs" }),
  );
  await expect.poll(snapshot).toMatchObject({ screen: "library", filter: "docs", rows: [] });
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "setLibraryFilter", filter: "books" }),
  );
  await expect.poll(snapshot).toMatchObject({ screen: "library", rows: [{ id: sourceId }] });
  await page.evaluate(
    (id) => window.margent?.dispatchAction({ type: "showSourceDetails", sourceId: id }),
    sourceId,
  );
  await expect.poll(snapshot).toMatchObject({ showWebDialog: true, settingsOpen: false });
  const inspector = page.getByRole("dialog", { name: "A fixed chapter" });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole("switch", { name: "My writing" })).toBeVisible();
  const fiction = inspector.getByRole("switch", { name: "Fiction" });
  await fiction.hover();
  const checked = await fiction.getAttribute("aria-checked");
  await page.mouse.down();
  await expect(fiction).toHaveAttribute("aria-checked", checked ?? "false");
  expect(await fiction.evaluate((el) => getComputedStyle(el, "::after").width)).toBe("12px");
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await expect(fiction).toHaveAttribute("aria-checked", checked ?? "false");
  let failWrite!: () => void;
  const pendingWrite = new Promise<void>((resolve) => {
    failWrite = resolve;
  });
  await page.route(
    "**/api/sources/*/fiction",
    async (route) => {
      await pendingWrite;
      await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    },
    { times: 1 },
  );
  await fiction.click();
  await expect(fiction).toBeChecked();
  await expect(fiction).toBeDisabled();
  failWrite();
  await expect(fiction).not.toBeChecked();
  await expect(fiction).toBeEnabled();
  await expect(inspector.getByRole("alert")).toHaveText("Could not save the change. Try again.");
  await fiction.click();
  await expect(fiction).toBeEnabled();
  await expect(fiction).toBeChecked();
  await inspector.getByRole("button", { name: "Open", exact: true }).click();
  await expect.poll(snapshot).toMatchObject({
    screen: "reader",
    ready: true,
    chapterId: "one",
    view: "scroll",
    chapters: [{ id: "one" }, { id: "two", headings: [{ blockId: "heading", text: "第二章" }] }],
  });
  await expect(page.locator(".doc").first()).toHaveCSS("font-family", /Cambria/u);

  await page.evaluate(() => window.margent?.dispatchAction({ type: "setView", view: "pages" }));
  await expect.poll(snapshot).toMatchObject({ view: "pages", page: { canTurnForward: true } });
  await expect(page.locator(".page-foot")).toHaveCount(0);
  await page.keyboard.press("Control+f");
  await expect.poll(snapshot).toMatchObject({ overlayOpen: true });
  await page.keyboard.press("Escape");
  await expect.poll(snapshot).toMatchObject({ overlayOpen: false });
  await page.keyboard.down("Control");
  await page.keyboard.down("k");
  await page.keyboard.down("k");
  await page.keyboard.up("k");
  await page.keyboard.up("Control");
  await expect.poll(snapshot).toMatchObject({ overlayOpen: true });
  await page.keyboard.press("Escape");
  await expect.poll(snapshot).toMatchObject({ overlayOpen: false });
  await page.evaluate(() => window.margent?.dispatchAction({ type: "turnPage", direction: 1 }));
  await expect.poll(snapshot).toMatchObject({ page: { canTurnBack: true } });
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "openChapter", chapterId: "two", blockId: "heading" }),
  );
  await expect.poll(snapshot).toMatchObject({ chapterId: "two", overlayOpen: false });
  await expect(page.getByRole("heading", { name: "第二章" })).toBeVisible();

  // Verify overlayOpen hides native bottom pagination during modals, and FloatingChat clears the 52px bottom pagination bar.
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleChat" }));
  const chat = page.locator(".chat-panel");
  await expect(chat).toBeVisible();
  const viewportHeight = page.viewportSize()?.height ?? 720;
  await expect
    .poll(async () => {
      const box = await chat.boundingBox();
      return box === null ? Infinity : box.y + box.height;
    })
    .toBeLessThanOrEqual(viewportHeight - 54);
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleChat" }));

  // Verify narrow paginated viewports shrink .page-edge so it never occludes prose.
  await page.setViewportSize({ width: 540, height: 720 });
  const proseRight = await page.evaluate(() => {
    const doc = document.querySelector(".doc");
    const edge = document.querySelector(".page-edge.right-0");
    if (!doc || !edge) return null;
    return {
      docRight: doc.getBoundingClientRect().right,
      edgeLeft: edge.getBoundingClientRect().left,
    };
  });
  expect(proseRight).not.toBeNull();
  expect(proseRight?.docRight ?? 0).toBeLessThanOrEqual((proseRight?.edgeLeft ?? 0) + 1);

  // Verify Settings modal reports overlayOpen: true and has zero horizontal overflow or card overlap even at 380px width.
  await page.setViewportSize({ width: 380, height: 720 });
  await page.evaluate(() => window.margent?.dispatchAction({ type: "openLibrarySettings" }));
  await expect.poll(snapshot).toMatchObject({ overlayOpen: true });
  const readerSettings = page.getByRole("dialog", { name: "Settings" });
  await expect(readerSettings).toBeVisible();
  await expect(readerSettings.getByRole("tab", { name: "General" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const geometryCheck = await readerSettings.evaluate((dialog) => {
    const panel = dialog.querySelector<HTMLElement>('[role="tabpanel"]');
    const title = dialog.querySelector<HTMLElement>(".margent-dialog-title");
    const closeBtn = dialog.querySelector<HTMLElement>("button[aria-label='Close']");
    const radios = Array.from(dialog.querySelectorAll<HTMLElement>('[role="radio"]'));
    const dialogRect = dialog.getBoundingClientRect();
    const outOfBounds = radios.some((el) => {
      const r = el.getBoundingClientRect();
      return r.left < dialogRect.left - 1 || r.right > dialogRect.right + 1;
    });
    let radioOverlap = false;
    for (let i = 0; i < radios.length; i++) {
      const a = radios[i]?.getBoundingClientRect();
      if (!a) continue;
      for (let j = i + 1; j < radios.length; j++) {
        const b = radios[j]?.getBoundingClientRect();
        if (!b) continue;
        if (
          a.left < b.right - 0.5 &&
          a.right > b.left + 0.5 &&
          a.top < b.bottom - 0.5 &&
          a.bottom > b.top + 0.5
        ) {
          radioOverlap = true;
        }
      }
    }
    const titleRect = title?.getBoundingClientRect();
    const closeRect = closeBtn?.getBoundingClientRect();
    const titleHitsClose =
      titleRect !== undefined &&
      closeRect !== undefined &&
      titleRect.right > closeRect.left &&
      titleRect.top < closeRect.bottom &&
      titleRect.bottom > closeRect.top;
    return {
      panelOverflowX: panel ? panel.scrollWidth - panel.clientWidth : 0,
      outOfBounds,
      radioOverlap,
      titleHitsClose,
    };
  });
  expect(geometryCheck).toEqual({
    panelOverflowX: 0,
    outOfBounds: false,
    radioOverlap: false,
    titleHitsClose: false,
  });
  await readerSettings.getByRole("button", { name: "Close" }).click();
  await expect.poll(snapshot).toMatchObject({ overlayOpen: false });

  const states = await page.evaluate(() => window.testWindowsStates ?? []);
  expect(new Set(states.map((state) => state.screen))).toEqual(new Set(["library", "reader"]));
  expect(states.filter((state) => !Check(WindowsChromeState, state))).toEqual([]);
});

test("non-prose scrollbars hide at rest, reveal slim on scroll, widen while dragging, and leave ReadingScrubber untouched", async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 980, height: 430 });
  const chapter: Chapter = {
    id: "one",
    title: "First chapter",
    blocks: Array.from({ length: 28 }, (_, index) => ({
      id: `p-${String(index)}`,
      type: "paragraph",
      content: [
        { type: "text", text: "Scrollable prose paragraph for scrubber verification. ".repeat(10) },
      ],
    })),
  };
  await library(context, [], { kind: "epub", chapter });
  await page.addInitScript(() => {
    window.__margentWindows = {
      postMessage(message) {
        return Promise.resolve(message.command === "getPreferences" ? { view: "scroll" } : null);
      },
    };
  });

  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p-0"]')).toBeVisible();

  // Main prose progress bar (ReadingScrubber) stays active and scrolling .reader-scroll never spawns an overlay scrollbar.
  await showReaderTools(page);
  await expect(page.getByRole("slider", { name: "Reading progress" })).toBeVisible();
  await page.locator(".reader-scroll").evaluate((el) => {
    el.scrollTop = 180;
  });
  await page.waitForTimeout(80);
  await expect(page.locator('[data-overlay-scrollbar-rail][data-visible="true"]')).toHaveCount(0);

  // Open Settings modal at 430px viewport height so [role="tabpanel"] overflows vertically.
  await page.mouse.move(24, 24);
  await page.evaluate(() => window.margent?.dispatchAction({ type: "openLibrarySettings" }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  const panel = settings.locator('[role="tabpanel"]');
  await expect(panel).toBeVisible();

  const initialMetrics = await panel.evaluate((el) => ({
    scrollbarWidth: getComputedStyle(el).scrollbarWidth,
    clientWidth: el.clientWidth,
    maxScroll: el.scrollHeight - el.clientHeight,
  }));
  expect(initialMetrics.scrollbarWidth).toBe("none");
  expect(initialMetrics.maxScroll).toBeGreaterThan(80);

  // Hidden at rest before any scroll or rail hover.
  await expect(page.locator('[data-overlay-scrollbar-rail="y"][data-visible="true"]')).toHaveCount(
    0,
  );

  // Reveal slim 3px thumb on scroll without shifting clientWidth.
  await panel.evaluate((el) => {
    el.scrollTop = 44;
  });
  const rail = page.locator('[data-overlay-scrollbar-rail="y"]');
  const thumb = page.locator('[data-overlay-scrollbar-thumb="y"]');
  await expect(rail).toHaveAttribute("data-visible", "true");
  await expect.poll(() => rail.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);

  const slimWidth = await thumb.evaluate((el) => el.getBoundingClientRect().width);
  expect(slimWidth).toBeCloseTo(3, 0);
  expect(await panel.evaluate((el) => el.clientWidth)).toBe(initialMetrics.clientWidth);

  // Hovering and dragging the thumb widens it (~7px), scrolls 1:1, and never dismisses the modal.
  const thumbBox = await thumb.boundingBox();
  if (thumbBox === null) throw new Error("Missing overlay scrollbar thumb");
  const grabX = thumbBox.x + thumbBox.width / 2;
  const grabY = thumbBox.y + thumbBox.height / 2;

  await page.mouse.move(grabX, grabY);
  await page.mouse.down();
  await expect(rail).toHaveAttribute("data-dragging", "true");
  await expect
    .poll(() => thumb.evaluate((el) => el.getBoundingClientRect().width))
    .toBeGreaterThanOrEqual(6.5);

  const beforeDragTop = await panel.evaluate((el) => el.scrollTop);
  await page.mouse.move(grabX, grabY + 95, { steps: 6 });
  const afterDragTop = await panel.evaluate((el) => el.scrollTop);
  expect(afterDragTop).toBeGreaterThan(beforeDragTop + 60);
  expect(await panel.evaluate((el) => el.clientWidth)).toBe(initialMetrics.clientWidth);
  await expect(settings).toBeVisible();

  await page.mouse.up();
  await page.mouse.move(24, 24);

  // Auto-hides back to invisible after idle timeout.
  await expect
    .poll(
      async () => {
        const count = await page
          .locator('[data-overlay-scrollbar-rail="y"][data-visible="true"]')
          .count();
        return count;
      },
      { timeout: 2500 },
    )
    .toBe(0);

  // Open a PreferenceSelect trigger and verify uniform 1px borders (no 2px bottom accent underline).
  const firstSelect = page.locator(".margent-dialog-content button.preference-select").first();
  await firstSelect.click();
  await expect(firstSelect).toHaveAttribute("data-state", "open");
  const selectBorders = await firstSelect.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      top: s.borderTopWidth,
      bottom: s.borderBottomWidth,
      topColor: s.borderTopColor,
      bottomColor: s.borderBottomColor,
    };
  });
  expect(selectBorders.bottom).toBe("1px");
  expect(selectBorders.bottom).toBe(selectBorders.top);
  expect(selectBorders.bottomColor).toBe(selectBorders.topColor);
  await page.keyboard.press("Escape");
  await expect(firstSelect).toHaveAttribute("data-state", "closed");
});

test("the Windows pager leaves both columns readable when the tools come and go", async ({
  context,
  page,
}) => {
  await library(context, [], {
    kind: "epub",
    chapter: {
      id: "one",
      title: "First chapter",
      blocks: Array.from({ length: 12 }, (_, n) => ({
        type: "paragraph",
        id: "text-" + String(n),
        content: [
          { type: "text", text: "The compiler infers a lifetime for the reference. ".repeat(10) },
        ],
      })),
    },
  });
  await page.setViewportSize({ width: 710, height: 550 });
  await page.addInitScript(() => {
    window.__margentWindows = {
      postMessage(message) {
        if (message.command === "updateWindowsChrome") window.testWindowsChrome = message.state;
        return Promise.resolve(
          message.command === "getPreferences" ? { view: "pages", twoPage: false } : null,
        );
      },
    };
  });
  await page.goto("/#/read/" + sourceId);
  const snapshot = () => page.evaluate(() => window.testWindowsChrome);
  const article = page.locator(".reader-page .doc").first();
  const margin = () =>
    article.evaluate((doc) => {
      const height = parseFloat(getComputedStyle(doc).getPropertyValue("--page-height"));
      return window.innerHeight - doc.getBoundingClientRect().top - height;
    });
  await expect
    .poll(snapshot)
    .toMatchObject({ ready: true, view: "pages", page: { canTurnForward: true } });
  await expect.poll(margin).toBeGreaterThanOrEqual(52);
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleSpread" }));
  await expect(article).toHaveAttribute("data-spread", "");
  await expect.poll(margin).toBeGreaterThanOrEqual(52);
  await showReaderTools(page);
  await expect(page.locator(".paper-canvas")).toHaveAttribute("data-native-pagination", "true");
  const before = await snapshot();
  const reserved = await margin();
  await page.evaluate(() => window.margent?.dispatchAction({ type: "toggleReaderTools" }));
  await expect(page.locator(".paper-canvas")).not.toHaveAttribute("data-native-pagination", "true");
  expect(await margin()).toBe(reserved);
  if (before?.screen !== "reader") throw new Error("Missing Windows reader snapshot");
  await expect.poll(snapshot).toMatchObject({ page: before.page });
  await page.evaluate(() => window.margent?.dispatchAction({ type: "turnPage", direction: 1 }));
  await expect.poll(snapshot).toMatchObject({ page: { canTurnBack: true } });
  await expect.poll(margin).toBeGreaterThanOrEqual(52);
});

test("Windows forwards window commands once and supports direct access to provider and phone settings", async ({
  context,
  page,
}) => {
  const id = "gemini-4-carbon";
  const providers = [
    { id: "google", name: "Google", agreed: true, hasCredential: true },
    { id: "plan-google", name: "Google AI", subscription: true, agreed: true, hasCredential: true },
    { id: "plan-openai", name: "ChatGPT", subscription: true, agreed: false, hasCredential: false },
  ];
  await library(context, [], {
    agent: {
      providers,
      model: { provider: "plan-google", id },
      chosen: { provider: "plan-openai", id: "gpt-6.2-sol" },
      models: providers
        .slice(0, 2)
        .map((p) => ({ provider: p.id, id, name: "Gemini 4 Carbon", contextWindow: 128000 })),
      refusedEndpoints: [],
    },
  });
  await page.setViewportSize({ width: 680, height: 520 });
  await page.addInitScript(() => {
    window.testWindowCommands = [];
    window.testReveals = [];
    window.testWindowsCredentialCalls = [];
    window.__margentWindows = {
      postMessage(message) {
        if (message.command === "updateWindowsChrome") window.testWindowsChrome = message.state;
        if (message.command === "windowCommand") window.testWindowCommands?.push(message.action);
        if (message.command === "revealLibrary")
          return Promise.resolve(window.testReveals?.push(message) === 2);
        if (message.command === "openCredentials")
          window.testWindowsCredentialCalls?.push(message.provider ?? null);
        return Promise.resolve(null);
      },
    };
  });
  await page.goto("/#/");
  await expect
    .poll(() => page.evaluate(() => window.testWindowsChrome))
    .toMatchObject({ screen: "library", showSetup: false });
  await page.keyboard.down("Control");
  for (const key of ["n", "w", "q"]) {
    await page.keyboard.down(key);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
  }
  await page.keyboard.up("Control");
  expect(await page.evaluate(() => window.testWindowCommands)).toEqual([
    "newWindow",
    "closeWindow",
    "quit",
  ]);
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("tab", { name: "General" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const reveal = settings.getByRole("button", { name: "Show in File Explorer" });
  await reveal.click();
  await expect(settings.getByRole("alert")).toContainText("library folder");
  await reveal.click();
  await expect(settings.getByRole("alert")).not.toBeVisible();
  expect(await page.evaluate(() => window.testReveals)).toEqual([
    { command: "revealLibrary" },
    { command: "revealLibrary" },
  ]);
  await page.evaluate(() => window.margent?.dispatchAction({ type: "dismissLibraryPane" }));
  await expect(settings).not.toBeVisible();
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "openLibrarySettings", section: "models" }),
  );
  await expect(settings.getByRole("tab", { name: "Models & Credentials" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const picker = settings.getByRole("combobox", { name: "Model", exact: true });
  await expect(picker).toContainText("Google AI (subscription) · Gemini 4 Carbon");
  await expect(settings.getByText(/chosen model .* is unavailable/u)).toBeVisible();
  const cards = settings
    .locator("li.settings-row")
    .filter({ hasText: /Google AI|ChatGPT|Google/u });
  await expect(cards).toHaveCount(3);
  await expect(cards.first()).toContainText("Google AI");
  await page.evaluate(() => window.margent?.subscriptionWarningsChanged(["plan-google", "google"]));
  await expect(cards.first()).toContainText("Sign-in required");
  await expect(cards.last()).toContainText("API key added");
  await page.evaluate(() => window.margent?.subscriptionWarningsChanged([]));
  await expect(cards.first()).toContainText("Signed in");
  expect(
    await cards.evaluateAll((elements) =>
      elements.every(
        (row) => row.scrollHeight <= row.clientHeight + 1 && row.scrollWidth <= row.clientWidth + 1,
      ),
    ),
  ).toBe(true);
  await settings.getByRole("button", { name: "Sign in again", exact: true }).click();
  await settings.getByRole("button", { name: "Sign in", exact: true }).click();
  expect(await page.evaluate(() => window.testWindowsCredentialCalls)).toEqual([
    "plan-google",
    "plan-openai",
  ]);
  await page.evaluate(() => window.margent?.dispatchAction({ type: "dismissLibraryPane" }));
  await expect(settings).not.toBeVisible();
  await page.evaluate(() =>
    window.margent?.dispatchAction({ type: "openLibrarySettings", section: "phones" }),
  );
  await expect(settings.getByRole("tab", { name: "Mobile" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("Windows can mark individual writing files and multiple folders without duplicating paths", async ({
  page,
  context,
}) => {
  await library(context);
  await page.addInitScript(() => {
    let cancel = true;
    window.__margentWindows = {
      postMessage(message) {
        if (message.command === "updateWindowsChrome") window.testWindowsChrome = message.state;
        if (message.command === "chooseFiles") {
          if (cancel) {
            cancel = false;
            return Promise.resolve([]);
          }
          return Promise.resolve(["C:\\Drafts\\我的文章.md", "C:\\Drafts\\two.txt"]);
        }
        if (message.command === "chooseFolder")
          return Promise.resolve(["C:\\Books\\My writing", "C:\\Notes"]);
        return Promise.resolve(null);
      },
    };
  });
  await page.goto("/#/");
  await page.waitForFunction(() => window.testWindowsChrome?.screen === "library");
  const open = () =>
    page.evaluate(() =>
      window.margent?.dispatchAction({ type: "openLibrarySettings", section: "safety" }),
    );
  await open();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const files = settings.getByRole("button", { name: "Add files" });
  const folders = settings.getByRole("button", { name: "Add a folder" });
  const remove = (path: string) =>
    settings.getByRole("button", { name: "Remove " + path, exact: true });
  await files.click();
  await expect(settings.getByText("No files or folders are marked.")).toBeVisible();
  await files.click();
  await files.click();
  await folders.click();
  await expect(remove("C:\\Drafts\\我的文章.md")).toHaveCount(1);
  await expect(remove("C:\\Books\\My writing")).toHaveCount(1);
  await expect(remove("C:\\Notes")).toHaveCount(1);
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/own-writing") &&
      response.request().method() === "PUT" &&
      !(response.request().postData() ?? "").includes("two.txt"),
  );
  await remove("C:\\Drafts\\two.txt").click();
  await saved;
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(settings).not.toBeVisible();
  await open();
  await expect(remove("C:\\Drafts\\我的文章.md")).toBeVisible();
  await expect(remove("C:\\Notes")).toBeVisible();
  await expect(remove("C:\\Drafts\\two.txt")).toHaveCount(0);
});
