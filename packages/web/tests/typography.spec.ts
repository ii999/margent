import { expect, test } from "@playwright/test";
import type { Chapter } from "@margent/document";
import type { InputKind } from "@margent/protocol";
import { showReaderTools, header, library, sourceId } from "./library.js";

function sampleChapter(): Chapter {
  return {
    id: "ch-1",
    title: "Typography Sample",
    blocks: [
      {
        id: "h1",
        type: "heading",
        level: 2,
        content: [{ type: "text", text: "Section One" }],
      },
      {
        id: "p0",
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "The reader follows a passage as font choice, line height, paragraph spacing, letter tracking, and measure adjust across supported reading formats. ",
          },
        ],
      },
      {
        id: "code1",
        type: "codeListing",
        language: "typescript",
        code: "const ratio = 1.6;\nconsole.log(ratio);",
      },
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `p${String(index + 1)}`,
        type: "paragraph" as const,
        content: [
          {
            type: "text" as const,
            text: `${String(index + 1)}. The reader follows a passage in paragraph ${String(index + 2)} across supported formats in scrolling and paginated views. ${"Typography stays readable in both views. ".repeat(3)}`,
          },
        ],
      })),
    ],
  };
}

for (const kind of ["epub", "markdown", "webPage"] as const satisfies readonly InputKind[]) {
  test(`applies font, spacing, width, alignment, and reset cleanly for ${kind}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await library(
      context,
      [
        {
          ...header("note", "p0", "reader"),
          kind: "annotation",
          operation: "marginNote",
          note: [{ id: "note-p", type: "paragraph", content: [{ type: "text", text: "A note." }] }],
        },
        {
          ...header("ins", "p1", "agent"),
          kind: "annotation",
          operation: "insertBlocks",
          blocks: [
            {
              id: "ins-callout",
              type: "callout",
              blocks: [
                {
                  id: "ins-p",
                  type: "paragraph",
                  content: [{ type: "text", text: "Agent commentary stays distinct." }],
                },
              ],
            },
          ],
        },
      ],
      { kind, chapter: sampleChapter() },
    );

    await page.goto(`/#/read/${sourceId}`);
    await expect(page.locator('[data-block="p0"]')).toBeVisible();

    // Open the Aa appearance popover.
    await showReaderTools(page);
    await page.getByRole("button", { name: "Theme" }).click();
    const popover = page.getByRole("dialog", { name: "Theme" });
    await expect(popover).toBeVisible();

    // Select a sans font, loose line spacing, wide paragraph spacing, relaxed letter spacing, wide page width, and justified text.
    await popover.getByRole("radio", { name: /Avenir/u }).click();
    await popover
      .getByRole("radiogroup", { name: "Line spacing" })
      .getByRole("radio", { name: "2.0" })
      .click();
    await popover
      .getByRole("radiogroup", { name: "Paragraph spacing" })
      .getByRole("radio", { name: "Wide" })
      .click();
    await popover
      .getByRole("radiogroup", { name: "Letter spacing" })
      .getByRole("radio", { name: "Wide" })
      .click();
    await popover
      .getByRole("radiogroup", { name: "Page width" })
      .getByRole("radio", { name: "Wide" })
      .click();
    await popover
      .getByRole("radiogroup", { name: "Alignment" })
      .getByRole("radio", { name: "Justify" })
      .click();

    const styles = await page.evaluate(() => {
      const doc = document.querySelector(".doc");
      const para = document.querySelector('[data-block="p2"]');
      const code = document.querySelector('[data-block="code1"] pre, pre[data-block="code1"]');
      const agent = document.querySelector('.inserted-block[data-author="agent"] p');
      const reader = document.querySelector('.margin-note[data-author="reader"]');
      if (!doc || !para || !code || !agent || !reader) {
        throw new Error(
          `Missing rendered elements: doc=${String(Boolean(doc))} para=${String(Boolean(para))} code=${String(Boolean(code))} agent=${String(Boolean(agent))} reader=${String(Boolean(reader))}`,
        );
      }
      const docStyle = getComputedStyle(doc);
      const paraStyle = getComputedStyle(para);
      const codeStyle = getComputedStyle(code);
      const agentStyle = getComputedStyle(agent);
      return {
        fontFamily: docStyle.fontFamily,
        maxWidth: docStyle.maxWidth,
        paraFontSize: Number.parseFloat(paraStyle.fontSize),
        agentFontSize: Number.parseFloat(agentStyle.fontSize),
        lineHeight: Number.parseFloat(paraStyle.lineHeight),
        marginBottom: Number.parseFloat(paraStyle.marginBottom),
        letterSpacing: Number.parseFloat(paraStyle.letterSpacing),
        textAlign: paraStyle.textAlign,
        codeLetterSpacing: codeStyle.letterSpacing,
        agentTextAlign: agentStyle.textAlign,
        distinctAuthorFonts: new Set([
          paraStyle.fontFamily,
          agentStyle.fontFamily,
          getComputedStyle(reader).fontFamily,
        ]).size,
      };
    });

    expect(styles.fontFamily).toContain("Avenir Next");
    expect(styles.maxWidth).toBe("800px");
    expect(styles.agentFontSize).toBeCloseTo(styles.paraFontSize - 2, 1);
    expect(styles.lineHeight).toBeCloseTo(36, 0);
    expect(styles.marginBottom).toBeCloseTo(18 * 1.35, 0);
    expect(styles.letterSpacing).toBeGreaterThan(0.5);
    expect(styles.textAlign).toBe("justify");
    expect(styles.codeLetterSpacing).toBe("normal");
    expect(styles.agentTextAlign).toBe("start");
    expect(styles.distinctAuthorFonts).toBe(3);

    // Reset restores every typography property to defaults.
    await popover.getByRole("button", { name: "Reset" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-font-family", "serif");
    await expect(page.locator("html")).toHaveAttribute("data-line-height", "standard");
    await expect(page.locator("html")).toHaveAttribute("data-paragraph-spacing", "standard");
    await expect(page.locator("html")).toHaveAttribute("data-letter-spacing", "normal");
    await expect(page.locator("html")).toHaveAttribute("data-content-width", "standard");
    await expect(page.locator("html")).toHaveAttribute("data-text-align", "start");
  });
}

test("changing typography in paginated mode repaginates cleanly without clipping", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1200, height: 820 });
  await library(context, [], { kind: "epub", chapter: sampleChapter() });

  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
  await expect(page.locator(".page-foot")).toContainText("Page 1 of about");

  const initialFoot = await page.locator(".page-foot p").textContent();

  await page.evaluate(() => {
    window.margent?.preferencesChanged({
      fontFamily: "mono",
      lineHeight: "loose",
      paragraphSpacing: "wide",
      contentWidth: "narrow",
    });
  });

  await expect(page.locator("html")).toHaveAttribute("data-font-family", "mono");
  await expect(page.locator(".page-foot p")).not.toHaveText(initialFoot ?? "");

  // Advancing a page still lands cleanly inside the chapter.
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".page-foot")).toContainText("Page 2 of about");
});

test("appearance popover scrollbar hides at rest, reveals on scroll, and drags interactively", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  await library(context, [], { kind: "markdown", chapter: sampleChapter() });

  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  await showReaderTools(page);
  await page.getByRole("button", { name: "Theme" }).click();
  const popover = page.getByRole("dialog", { name: "Theme" });
  await expect(popover).toBeVisible();

  const rail = popover.locator("[data-popover-scrollbar-rail]");
  const thumb = popover.locator("[data-popover-scrollbar-thumb]");
  const viewport = popover.locator(".scrollbar-hidden");
  const railOpacity = () => rail.evaluate((el) => Number(getComputedStyle(el).opacity));
  const scrollTop = () => viewport.evaluate((el) => el.scrollTop);

  // Hidden by default at rest.
  await expect.poll(railOpacity).toBe(0);

  // Wait past the initial open settle window, then scroll to reveal the slim indicator.
  await page.waitForTimeout(220);
  await viewport.evaluate((el) => {
    el.scrollTop = 40;
  });
  await expect.poll(railOpacity).toBe(1);

  // Dragging the thumb down scrolls smoothly in the same direction.
  const thumbBox = await thumb.boundingBox();
  if (thumbBox === null) throw new Error("Missing popover scrollbar thumb");
  const startX = thumbBox.x + thumbBox.width / 2;
  const startY = thumbBox.y + thumbBox.height / 2;
  const beforeDrag = await scrollTop();
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + 140, { steps: 6 });
  await page.mouse.up();
  expect(await scrollTop()).toBeGreaterThan(beforeDrag + 100);

  // Clicking near the top of the track jumps back toward the top.
  const railBox = await rail.boundingBox();
  if (railBox === null) throw new Error("Missing popover scrollbar rail");
  await page.mouse.click(railBox.x + railBox.width / 2, railBox.y + 12);
  await expect.poll(scrollTop).toBeLessThan(30);
});

test("centers reading prose symmetrically and shifts only the minimum needed for margin notes", async ({
  page,
  context,
}) => {
  const peer = await library(context, [], { kind: "epub", chapter: sampleChapter() });

  const measure = () =>
    page.evaluate(() => {
      const container = document.querySelector<HTMLElement>(".reader-scroll");
      const doc = document.querySelector<HTMLElement>(".doc");
      const margin = document.querySelector<HTMLElement>(".patch-margin");
      if (container === null || doc === null) throw new Error("Missing reader layout elements");
      const c = container.getBoundingClientRect();
      const d = doc.getBoundingClientRect();
      const m = margin?.getBoundingClientRect();
      return {
        containerWidth: c.width,
        scrollWidth: container.scrollWidth,
        clientWidth: container.clientWidth,
        docWidth: d.width,
        leftGap: d.left - c.left,
        rightGap: c.right - d.right,
        marginRightClearance: m === undefined ? undefined : c.right - m.right,
      };
    });

  await page.setViewportSize({ width: 1120, height: 780 });
  await page.goto(`/#/read/${sourceId}`);
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "pages");
  await expect(page.locator('[data-block="p0"]')).toBeVisible();

  // Without margin notes, paginated prose is centered at the default desktop width.
  const paged1120 = await measure();
  expect(paged1120.docWidth).toBeCloseTo(680, 0);
  expect(Math.abs(paged1120.leftGap - paged1120.rightGap)).toBeLessThanOrEqual(1);
  expect(paged1120.scrollWidth).toBeLessThanOrEqual(paged1120.clientWidth);

  // Switch to scrolling mode: still centered with no right-hand void.
  await page.evaluate(() => window.margent?.preferencesChanged({ view: "scroll" }));
  await expect(page.locator(".reader-scroll")).toHaveAttribute("data-view", "scroll");
  const centered1120 = await measure();
  expect(centered1120.docWidth).toBeCloseTo(680, 0);
  expect(Math.abs(centered1120.leftGap - centered1120.rightGap)).toBeLessThanOrEqual(1);
  expect(centered1120.scrollWidth).toBeLessThanOrEqual(centered1120.clientWidth);

  // Wide measure reaches its full 800px width and stays centered when no margin notes exist.
  await page.evaluate(() => window.margent?.preferencesChanged({ contentWidth: "wide" }));
  await expect(page.locator("html")).toHaveAttribute("data-content-width", "wide");
  const wide1120 = await measure();
  expect(wide1120.docWidth).toBeCloseTo(800, 0);
  expect(Math.abs(wide1120.leftGap - wide1120.rightGap)).toBeLessThanOrEqual(1);

  // Return to standard width and add a margin note.
  await page.evaluate(() => window.margent?.preferencesChanged({ contentWidth: "standard" }));
  await expect(page.locator("html")).toHaveAttribute("data-content-width", "standard");
  expect(
    peer.apply({
      operations: [
        {
          type: "add",
          patch: {
            ...header("note-layout", "p0", "reader"),
            kind: "annotation",
            operation: "marginNote",
            note: [
              {
                id: "note-layout-p",
                type: "paragraph",
                content: [{ type: "text", text: "Note." }],
              },
            ],
          },
        },
      ],
    }).ok,
  ).toBe(true);
  await expect(page.locator('.margin-note[data-patch="note-layout"]')).toBeVisible();

  // At 1120px with a margin note, prose shifts only enough to keep 44px clearance past the note.
  const noted1120 = await measure();
  expect(noted1120.docWidth).toBeCloseTo(680, 0);
  expect(noted1120.leftGap).toBeCloseTo(156, 0);
  expect(noted1120.marginRightClearance).toBeCloseTo(44, 0);
  expect(noted1120.scrollWidth).toBeLessThanOrEqual(noted1120.clientWidth);

  // Wide measure with a margin note at 1120px still fits cleanly without horizontal overflow.
  await page.evaluate(() => window.margent?.preferencesChanged({ contentWidth: "wide" }));
  await expect(page.locator("html")).toHaveAttribute("data-content-width", "wide");
  const wideNoted1120 = await measure();
  expect(wideNoted1120.marginRightClearance).toBeCloseTo(44, 0);
  expect(wideNoted1120.scrollWidth).toBeLessThanOrEqual(wideNoted1120.clientWidth);

  // On a wide viewport (1440px), standard prose remains dead center even with a margin note.
  await page.evaluate(() => window.margent?.preferencesChanged({ contentWidth: "standard" }));
  await expect(page.locator("html")).toHaveAttribute("data-content-width", "standard");
  await page.setViewportSize({ width: 1440, height: 900 });
  const noted1440 = await measure();
  expect(noted1440.docWidth).toBeCloseTo(680, 0);
  expect(Math.abs(noted1440.leftGap - noted1440.rightGap)).toBeLessThanOrEqual(1);
  expect(noted1440.marginRightClearance).toBeGreaterThanOrEqual(44);
  expect(noted1440.scrollWidth).toBeLessThanOrEqual(noted1440.clientWidth);

  // Disabling the last margin note restores symmetric centering at 1120px.
  await page.setViewportSize({ width: 1120, height: 780 });
  expect(
    peer.apply({ operations: [{ type: "setEnabled", patchId: "note-layout", enabled: false }] }).ok,
  ).toBe(true);
  await expect(page.locator('.margin-note[data-patch="note-layout"]')).toHaveCount(0);
  await expect
    .poll(async () => {
      const m = await measure();
      return Math.abs(m.leftGap - m.rightGap);
    })
    .toBeLessThanOrEqual(1);
});
