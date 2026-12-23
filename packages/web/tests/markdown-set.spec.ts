import type { Chapter } from "@margent/document";
import { expect, test } from "@playwright/test";
import { showReaderTools, library, sourceId } from "./library.js";

const docChapter = (
  id: string,
  title: string,
  path: string,
  sectionHeading: string,
  body: string,
): Chapter => ({
  id,
  title,
  path,
  blocks: [
    { id: `${id}-h1`, type: "heading", level: 1, content: [{ type: "text", text: title }] },
    { id: `${id}-p1`, type: "paragraph", content: [{ type: "text", text: body }] },
    {
      id: `${id}-h2`,
      type: "heading",
      level: 2,
      content: [{ type: "text", text: sectionHeading }],
    },
    {
      id: `${id}-p2`,
      type: "paragraph",
      content: [{ type: "text", text: `Detailed notes for ${title}.` }],
    },
  ],
});

const readme = docChapter(
  "md-readme",
  "Welcome",
  "README.md",
  "Quick Overview",
  "Welcome to the documentation folder.",
);
const install = docChapter(
  "md-install",
  "Installation",
  "guide/installation.md",
  "Prerequisites",
  "Install dependencies before starting.",
);
const hmr = docChapter(
  "md-hmr",
  "Hot Module Replacement",
  "guide/api/hmr.md",
  "Client Hooks",
  "Hot module replacement updates code live.",
);
const config = docChapter(
  "md-config",
  "Build Options",
  "config/build.md",
  "Target Output",
  "Configure the build output format.",
);

test("multi-file Markdown folders render one file at a time with a folder-grouped file selector and footer navigation", async ({
  context,
  page,
}) => {
  await library(context, [], {
    kind: "markdownSet",
    chapter: readme,
    otherChapters: [install, hmr, config],
  });

  await page.goto(`/#/read/${sourceId}`);

  // Only the active file is rendered in the reading surface (not concatenated with later files).
  await expect(page.locator('.doc-chapter[data-chapter="md-readme"]')).toBeVisible();
  await expect(page.locator(".doc-chapter")).toHaveCount(1);
  await expect(page.locator('[data-block="md-install-p1"]')).toHaveCount(0);

  // Bottom navigation moves to the next file and keeps single-file isolation.
  const fileNav = page.getByRole("navigation", { name: "File navigation" });
  await expect(fileNav).toBeVisible();
  await expect(fileNav.getByRole("button", { name: /Previous file/ })).toHaveCount(0);
  await fileNav.getByRole("button", { name: /Next file.*Installation/ }).click();

  await expect(page.locator('.doc-chapter[data-chapter="md-install"]')).toBeVisible();
  await expect(page.locator(".doc-chapter")).toHaveCount(1);
  await expect(page.locator('[data-block="md-readme-p1"]')).toHaveCount(0);

  // Header shows the active file switcher and opens the folder-grouped file tree.
  await showReaderTools(page);
  const switcher = page.getByRole("button", { name: "Switch file" });
  await expect(switcher).toContainText("Installation");
  await expect(switcher).toContainText("guide/installation.md");
  await switcher.click();

  const nav = page.getByRole("navigation", { name: "Contents" });
  await expect(nav).toBeVisible();
  // Active file's heading is visible, while non-current files' headings stay collapsed.
  await expect(nav.getByRole("button", { name: "Prerequisites", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Client Hooks", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("button", { name: "Target Output", exact: true })).toHaveCount(0);

  // Folders can collapse and expand, and filtering matches relative paths.
  const guideFolder = nav.getByRole("button", { name: /guide\b/ }).first();
  await expect(guideFolder).toHaveAttribute("aria-expanded", "true");
  await guideFolder.click();
  await expect(guideFolder).toHaveAttribute("aria-expanded", "false");
  await expect(nav.getByRole("button", { name: /Hot Module Replacement/ })).toHaveCount(0);

  const filterInput = nav.getByRole("searchbox");
  await filterInput.fill("api/hmr");
  await expect(nav.getByRole("button", { name: /Hot Module Replacement/ })).toBeVisible();
  await nav.getByRole("button", { name: /Hot Module Replacement/ }).click();

  await expect(page.locator('.doc-chapter[data-chapter="md-hmr"]')).toBeVisible();
  await expect(page.locator(".doc-chapter")).toHaveCount(1);
  await expect(switcher).toContainText("Hot Module Replacement");
  await expect(switcher).toContainText("guide/api/hmr.md");

  // Command palette (Cmd+K) searches and switches files by relative path.
  await page.keyboard.press("Meta+k");
  const palette = page.getByRole("dialog", { name: "Commands" });
  await expect(palette).toBeVisible();
  await palette.getByRole("searchbox").fill("config/build");
  await palette.getByRole("button", { name: /Build Options/ }).click();
  await expect(page.locator('.doc-chapter[data-chapter="md-config"]')).toBeVisible();
  await expect(page.locator(".doc-chapter")).toHaveCount(1);
});
