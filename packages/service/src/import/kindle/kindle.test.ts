/**
 * End-to-end tests for DRM-free AZW3, MOBI, and AZW import through `importSource` and `Library`.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Block, Inline } from "@margent/document";
import { describe, expect, test } from "vitest";
import { extractCoverFromOriginal, importSource, type ImportOptions } from "../index.js";
import { HybridClock } from "../../library/clock.js";
import { FileStorage } from "../../library/file-storage.js";
import { Installation } from "../../library/installation.js";
import { Library } from "../../library/library.js";
import {
  buildDualFormatFixture,
  buildKf8Fixture,
  buildMobi6Fixture,
} from "../testing/kindle-fixture.js";

const options: ImportOptions = {
  versionId: "v",
  importedAt: 1_700_000_000_000,
  ownWriting: [],
  fetch: () => Promise.reject(new Error("no network in this test")),
};

// Minimal valid 1x1 PNG image.
const PNG_1X1 = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const UNSAFE_SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10">' +
    "<script>alert(1)</script>" +
    '<image xlink:href="kindle:embed:0001?mime=image/png" width="1" height="1"/>' +
    "</svg>",
);

async function writeTempBook(name: string, bytes: Uint8Array): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "margent-kindle-"));
  const file = path.join(folder, name);
  await writeFile(file, bytes);
  return file;
}

function collectInlines(blocks: readonly Block[]): Inline[] {
  const out: Inline[] = [];
  const visitInline = (items: readonly Inline[]): void => {
    for (const item of items) {
      out.push(item);
      if ("children" in item && Array.isArray(item.children)) {
        visitInline(item.children);
      }
    }
  };
  const visitBlocks = (list: readonly Block[]): void => {
    for (const block of list) {
      if ("content" in block && Array.isArray(block.content)) {
        visitInline(block.content);
      }
      if ("blocks" in block && Array.isArray(block.blocks)) {
        visitBlocks(block.blocks);
      }
      if (block.type === "list") {
        for (const item of block.items) {
          visitBlocks(item.blocks);
        }
      }
    }
  };
  visitBlocks(blocks);
  return out;
}

describe("MOBI6 import", () => {
  test("splits chapters by pagebreak, resolves filepos links/footnotes, and loads recindex images", async () => {
    const part1 =
      '<html><body><h1>Chapter One</h1><p>Read <a filepos="__CH2__">Chapter Two</a> and note<sup><a filepos="__FN1__">1</a></sup>.</p><img recindex="00001" alt="Diagram"/>';
    const breakTag = "<mbp:pagebreak/>";
    const part2Prefix = "<h1>Chapter Two</h1><p>Second chapter body.</p>";
    const fnHtml = '<p id="fn1">Footnote explanation text.</p><mbp:pagebreak/></body></html>';

    // Compute exact UTF-8 byte offsets after placeholder substitution.
    const placeholderLen = 10;
    const ch2Pos = new TextEncoder().encode(
      part1
        .replace("__CH2__", "0".repeat(placeholderLen))
        .replace("__FN1__", "0".repeat(placeholderLen)) + breakTag,
    ).byteLength;
    const fnPos = ch2Pos + new TextEncoder().encode(part2Prefix).byteLength;
    const html =
      part1
        .replace("__CH2__", String(ch2Pos).padStart(placeholderLen, "0"))
        .replace("__FN1__", String(fnPos).padStart(placeholderLen, "0")) +
      breakTag +
      part2Prefix +
      fnHtml;

    const bytes = buildMobi6Fixture({
      html,
      compression: 2,
      extraDataFlags: 0x03,
      images: [PNG_1X1],
      exth: {
        title: "Sample Mobi6",
        authors: ["Ada Lovelace"],
        subjects: ["Detective stories"],
        language: "en-US",
      },
      ncx: [
        { pos: 0, length: ch2Pos, label: "One", depth: 0 },
        { pos: ch2Pos, length: fnPos - ch2Pos + fnHtml.length, label: "Two", depth: 0 },
      ],
    });
    const file = await writeTempBook("sample.mobi", bytes);
    const result = await importSource({ kind: "path", path: file }, options);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { version, metadata, assets, warnings } = result.value;
    expect(metadata.kind).toBe("mobi");
    expect(metadata.title).toBe("Sample Mobi6");
    expect(metadata.authors).toEqual(["Ada Lovelace"]);
    expect(metadata.language).toBe("en-US");
    expect(metadata.fiction).toBe(true);
    expect(warnings).toEqual([]);
    expect(assets).toHaveLength(1);
    expect(assets[0]?.mediaType).toBe("image/png");
    expect(version.chapters.map((chapter) => chapter.title)).toEqual(["One", "Two"]);

    const ch1Inlines = collectInlines(version.chapters[0]?.blocks ?? []);
    const locationLinks = ch1Inlines.filter(
      (item) => item.type === "link" && item.target.kind === "location",
    );
    expect(locationLinks.length).toBeGreaterThanOrEqual(1);
    expect(version.chapters[0]?.blocks.some((block) => block.type === "figure")).toBe(true);
    expect(version.chapters[1]?.blocks.some((block) => block.type === "footnote")).toBe(true);
  });

  test("decodes Windows-1252 MOBI6 text and splits chapters by NCX when pagebreaks are absent", async () => {
    const ch1 = "<html><body><h1>Caf\u00e9</h1><p>First part.</p>";
    const ch2 = "<h1>Na\u00efve</h1><p>Second part.</p></body></html>";
    const ch2Offset = ch1.length; // single-byte Windows-1252
    const bytes = buildMobi6Fixture({
      html: ch1 + ch2,
      encoding: 1252,
      compression: 1,
      localeCode: 0x040c,
      ncx: [
        { pos: 0, length: ch2Offset, label: "Premi\u00e8re", depth: 0 },
        { pos: ch2Offset, length: ch2.length, label: "Deuxi\u00e8me", depth: 0 },
      ],
    });
    const file = await writeTempBook("french.mobi", bytes);
    const result = await importSource({ kind: "path", path: file }, options);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.metadata.language).toBe("fr-FR");
    expect(result.value.version.chapters.map((chapter) => chapter.title)).toEqual([
      "Première",
      "Deuxième",
    ]);
    const firstHeading = result.value.version.chapters[0]?.blocks[0];
    expect(
      firstHeading?.type === "heading" &&
        firstHeading.content[0]?.type === "text" &&
        firstHeading.content[0].text,
    ).toBe("Café");
  });
});

describe("KF8 (AZW3), dual-format MOBI, and AZW import", () => {
  test("assembles KF8 SKEL+FRAG sections, resolves kindle:pos links, and sanitizes kindle:embed/flow SVG", async () => {
    const bytes = buildKf8Fixture({
      sections: [
        {
          skeleton: "<html><body></body></html>",
          fragments: [
            {
              insertOffset: 12,
              content:
                '<h1>Intro</h1><p>Jump to <a href="kindle:pos:fid:0001:off:0000000000">Target</a>.</p>' +
                '<img src="kindle:embed:0001?mime=image/png" srcset="../images/logo-2x.png 2x" alt="Logo"/>' +
                '<img src="kindle:flow:0001?mime=image/svg+xml" alt="Vector"/>',
            },
          ],
          tocTitle: "Introduction",
        },
        {
          skeleton: "<html><body></body></html>",
          fragments: [
            {
              insertOffset: 12,
              content: "<h1>Target Section</h1><p>Destination paragraph.</p>",
            },
          ],
          tocTitle: "Target Section",
        },
      ],
      extraFlows: [UNSAFE_SVG],
      images: [PNG_1X1],
      extraDataFlags: 0x03,
      exth: {
        title: "Modern KF8",
        authors: ["Grace Hopper"],
        language: "en",
      },
    });
    const file = await writeTempBook("modern.azw3", bytes);
    const result = await importSource({ kind: "path", path: file }, options);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { version, metadata, assets, warnings } = result.value;
    expect(metadata.kind).toBe("azw3");
    expect(metadata.title).toBe("Modern KF8");
    expect(metadata.authors).toEqual(["Grace Hopper"]);
    expect(warnings).toEqual([]);
    expect(version.chapters.map((chapter) => chapter.title)).toEqual([
      "Introduction",
      "Target Section",
    ]);
    expect(assets).toHaveLength(2);
    const svgAsset = assets.find((asset) => asset.mediaType === "image/svg+xml");
    expect(svgAsset).toBeDefined();
    if (svgAsset !== undefined) {
      const svgText = new TextDecoder().decode(svgAsset.bytes);
      expect(svgText).not.toContain("<script");
      expect(svgText).toContain("data:image/png;base64,");
    }

    const ch1Links = collectInlines(version.chapters[0]?.blocks ?? []).filter(
      (item) => item.type === "link" && item.target.kind === "location",
    );
    expect(ch1Links).toHaveLength(1);
    const targetBlockId =
      ch1Links[0]?.type === "link" && ch1Links[0].target.kind === "location"
        ? ch1Links[0].target.blockId
        : undefined;
    expect(targetBlockId).toBe(version.chapters[1]?.blocks[0]?.id);
  });

  test("prefers KF8 stream with relative pointers and shared primary images in dual-format .mobi", async () => {
    const bytes = buildDualFormatFixture({
      mobi6: {
        html: "<html><body><p>Legacy MOBI6 fallback text</p></body></html>",
        images: [PNG_1X1],
        exth: { title: "Combo Title" },
      },
      kf8: {
        sections: [
          {
            skeleton: "<html><body></body></html>",
            fragments: [
              {
                insertOffset: 12,
                content:
                  '<h1>KF8 Chapter</h1><p>Rich KF8 content.</p><img src="kindle:embed:0001?mime=image/png" alt="Shared"/>',
              },
            ],
            tocTitle: "KF8 Chapter",
          },
          {
            skeleton: "<html><body></body></html>",
            fragments: [{ insertOffset: 12, content: "<h1>Second KF8</h1><p>More content.</p>" }],
            tocTitle: "Second KF8",
          },
        ],
      },
    });
    const file = await writeTempBook("combo.mobi", bytes);
    const result = await importSource({ kind: "path", path: file }, options);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.metadata.kind).toBe("mobi");
    expect(result.value.warnings).toEqual([]);
    expect(result.value.version.chapters.map((chapter) => chapter.title)).toEqual([
      "KF8 Chapter",
      "Second KF8",
    ]);
    expect(result.value.assets).toHaveLength(1);
    expect(result.value.assets[0]?.mediaType).toBe("image/png");
    const bodyText = JSON.stringify(result.value.version.chapters);
    expect(bodyText).toContain("Rich KF8 content.");
    expect(bodyText).not.toContain("Legacy MOBI6 fallback text");
  });

  test("classifies .azw by inner container: KF8-only as azw3, MOBI6 or dual-format as mobi", async () => {
    const kf8Only = buildKf8Fixture({
      sections: [{ skeleton: "<html><body><p>Pure KF8</p></body></html>" }],
    });
    const mobi6Only = buildMobi6Fixture({ html: "<html><body><p>Pure MOBI6</p></body></html>" });
    const dual = buildDualFormatFixture({
      mobi6: { html: "<html><body><p>M6</p></body></html>" },
      kf8: { sections: [{ skeleton: "<html><body><p>KF8</p></body></html>" }] },
    });

    const r1 = await importSource(
      { kind: "path", path: await writeTempBook("kf8.azw", kf8Only) },
      options,
    );
    const r2 = await importSource(
      { kind: "path", path: await writeTempBook("mobi6.azw", mobi6Only) },
      options,
    );
    const r3 = await importSource(
      { kind: "path", path: await writeTempBook("dual.azw", dual) },
      options,
    );

    expect(r1.ok && r1.value.metadata.kind).toBe("azw3");
    expect(r2.ok && r2.value.metadata.kind).toBe("mobi");
    expect(r3.ok && r3.value.metadata.kind).toBe("mobi");
  });

  test("extracts Kindle covers from EXTH 201 and falls back to EXTH 202 thumbnail", async () => {
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
      0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60,
      0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x05, 0x00, 0x01, 0xa5, 0xf6, 0x45, 0x40, 0x00, 0x00,
      0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
    const withCover = buildKf8Fixture({
      sections: [{ skeleton: "<html><body><p>Covered</p></body></html>" }],
      images: [jpg, png],
      exth: { title: "Covered Book", coverOffset: 0, thumbOffset: 1 },
    });
    const imported = await importSource(
      { kind: "path", path: await writeTempBook("covered.azw3", withCover) },
      options,
    );
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.value.metadata.cover).toMatch(/^[0-9a-f]{32}\.jpg$/u);
    expect(extractCoverFromOriginal("azw3", withCover)?.name).toBe(imported.value.metadata.cover);

    const thumbOnly = buildMobi6Fixture({
      html: "<html><body><p>Thumbnail only</p></body></html>",
      images: [new TextEncoder().encode("FLIS"), png],
      exth: { title: "Thumb Book", coverOffset: 0, thumbOffset: 1 },
    });
    const importedThumb = await importSource(
      { kind: "path", path: await writeTempBook("thumb.mobi", thumbOnly) },
      options,
    );
    expect(importedThumb.ok).toBe(true);
    if (!importedThumb.ok) return;
    expect(importedThumb.value.metadata.cover).toMatch(/^[0-9a-f]{32}\.png$/u);
    expect(extractCoverFromOriginal("mobi", thumbOnly)?.name).toBe(
      importedThumb.value.metadata.cover,
    );
  });
});

describe("Library persistence and update behavior for AZW3/MOBI", () => {
  test("stores AZW3 in Library with observed=false and supports manual update checks", async () => {
    const dataRoot = await mkdtemp(path.join(tmpdir(), "margent-lib-kindle-"));
    const installation = await Installation.open(dataRoot);
    const storage = new FileStorage(installation.settings.library, installation.writerId);
    await storage.initialize();
    const library = new Library({ storage, installation, clock: new HybridClock() });
    const bookPath = await writeTempBook(
      "book.azw3",
      buildKf8Fixture({
        sections: [{ skeleton: "<html><body><h1>V1</h1><p>First edition.</p></body></html>" }],
        exth: { title: "Edition Book" },
      }),
    );

    const imported = await library.import({ kind: "path", path: bookPath });
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.source.kind).toBe("azw3");
    expect(imported.source.observed).toBe(false);

    const unchanged = await library.checkOrigin(imported.source.id);
    expect(unchanged).toEqual({ outcome: "unchanged" });

    // Replace file on disk with a revised edition and verify checkOrigin detects the change.
    await writeFile(
      bookPath,
      buildKf8Fixture({
        sections: [{ skeleton: "<html><body><h1>V2</h1><p>Second edition.</p></body></html>" }],
        exth: { title: "Edition Book" },
      }),
    );
    const checked = await library.checkOrigin(imported.source.id);
    expect(checked?.outcome).toBe("changed");
    if (checked?.outcome === "changed") {
      await library.publishVersion(imported.source.id, checked.update);
      const sources = await library.list();
      const updated = sources.find((item) => item.id === imported.source.id);
      expect(updated?.versionCount).toBe(2);
      expect(updated?.kind).toBe("azw3");
    }
  });
});
