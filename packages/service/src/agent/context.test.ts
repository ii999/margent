import type { Chapter, PatchLayer, SourceVersion } from "@interleaf/document";
import { describe, expect, it } from "vitest";
import {
  assembleContext,
  conceptLineage,
  estimateTokens,
  renderNewlyRead,
  renderViewSlice,
  resolveActiveBlock,
  type ContextRequest,
} from "./context.js";

function chapter(index: number, paragraphs: number, prefix = "Text"): Chapter {
  return {
    id: `c${String(index)}`,
    title: `Chapter ${String(index)}`,
    blocks: Array.from({ length: paragraphs }, (_, paragraph) => ({
      type: "paragraph" as const,
      id: `c${String(index)}p${String(paragraph)}`,
      content: [
        {
          type: "text" as const,
          text: `${prefix} of chapter ${String(index)} part ${String(paragraph)}.`,
        },
      ],
    })),
  };
}

const source: SourceVersion = { id: "v", chapters: [chapter(1, 5), chapter(2, 5), chapter(3, 5)] };

function request(overrides: Partial<ContextRequest>): ContextRequest {
  return {
    sourceId: "s",
    source,
    title: "Book",
    fiction: false,
    selectionBlockId: "c2p2",
    profile: "section",
    contextWindow: 1_000_000,
    ...overrides,
  };
}

describe("lean context assembly", () => {
  it("keeps local profile tight around the target with breadcrumb and excludes batch blocks when requested", () => {
    const context = assembleContext(request({ profile: "local", selectionBlockId: "c2p2" }));
    expect(context.breadcrumb).toBe("Chapter 2");
    expect(context.documentContext).toContain("[c2p0]");
    expect(context.documentContext).toContain("[c2p2]");
    expect(context.documentContext).toContain("[c2p3]");
    expect(context.documentContext).not.toContain("[c2p4]");
    expect(context.documentContext).not.toContain("[c1p0]");
    expect(context.documentContext).not.toContain("[c3p0]");

    // Descending batch order (zone 3) normalizes span bounds and excludes batch IDs.
    const batch = assembleContext(
      request({
        profile: "local",
        selectionBlockId: "c2p3",
        batchEndBlockId: "c2p1",
        excludeBlockIds: new Set(["c2p1", "c2p2", "c2p3"]),
      }),
    );
    expect(batch.documentContext).toContain("[c2p0]");
    expect(batch.documentContext).toContain("[c2p4]");
    expect(batch.documentContext).not.toContain("[c2p2]");
  });

  it("extracts the enclosing heading section and recalls same-chapter earlier lineage", () => {
    const filler = "Details about the architecture and implementation notes. ".repeat(35);
    const structured: SourceVersion = {
      id: "v",
      chapters: [
        {
          id: "c1",
          title: "Concurrency",
          blocks: [
            { type: "heading", id: "h1", level: 2, content: [{ type: "text", text: "Channels" }] },
            {
              type: "paragraph",
              id: "p1",
              content: [
                { type: "text", text: `A semaphore controls concurrent access. ${filler}` },
              ],
            },
            { type: "heading", id: "h2", level: 2, content: [{ type: "text", text: "Pools" }] },
            {
              type: "paragraph",
              id: "p2",
              content: [
                { type: "text", text: `Worker pools rely on the semaphore above. ${filler}` },
              ],
            },
            { type: "heading", id: "h3", level: 2, content: [{ type: "text", text: "Shutdown" }] },
            {
              type: "paragraph",
              id: "p3",
              content: [{ type: "text", text: `Graceful drain closes listeners. ${filler}` }],
            },
          ],
        },
      ],
    };

    const context = assembleContext(
      request({
        source: structured,
        selectionBlockId: "p2",
        profile: "section",
        lineageTerm: "semaphore",
      }),
    );
    expect(context.breadcrumb).toBe("Concurrency > Pools");
    expect(context.documentContext).toContain("[p2]");
    expect(context.documentContext).not.toContain("[p1]");
    expect(context.documentContext).not.toContain("[p3]");
    expect(context.lineage).toContain("[p1]");
    expect(context.lineage).not.toContain("[p2]");
  });

  it("extracts fiction character mentions chronologically up to the reading cutoff without spoilers", () => {
    const novel: SourceVersion = {
      id: "v",
      chapters: [
        {
          id: "c1",
          title: "Arrival",
          blocks: [
            {
              type: "paragraph",
              id: "c1p0",
              content: [{ type: "text", text: "Elizabeth Bennet arrived at Netherfield Hall." }],
            },
            {
              type: "paragraph",
              id: "c1p1",
              content: [{ type: "text", text: "The rain poured all afternoon." }],
            },
            {
              type: "paragraph",
              id: "c1p2",
              content: [{ type: "text", text: "Elizabeth spoke sharply to Mr. Darcy." }],
            },
          ],
        },
        {
          id: "c2",
          title: "The Ball",
          blocks: [
            { type: "heading", id: "c2h0", level: 2, content: [{ type: "text", text: "Dance" }] },
            {
              type: "paragraph",
              id: "c2p0",
              content: [{ type: "text", text: "Elizabeth Bennet declined the invitation." }],
            },
            {
              type: "heading",
              id: "c2h1",
              level: 2,
              content: [{ type: "text", text: "Betrayal" }],
            },
            {
              type: "paragraph",
              id: "c2p1",
              content: [{ type: "text", text: "Elizabeth Bennet uncovered Wickham's secret." }],
            },
          ],
        },
        {
          id: "c3",
          title: "Future Chapter",
          blocks: [
            {
              type: "paragraph",
              id: "c3p0",
              content: [{ type: "text", text: "Elizabeth Bennet married in the finale." }],
            },
          ],
        },
      ],
    };

    const context = assembleContext(
      request({
        source: novel,
        fiction: true,
        selectionBlockId: "c2p0",
        positionBlockId: "c2p0",
        profile: "chapterMap",
        characterName: "Elizabeth Bennet",
      }),
    );
    expect(context.documentContext).toContain("Arrival");
    expect(context.documentContext).toContain("[c1p0]");
    expect(context.documentContext).toContain("[c1p2]");
    expect(context.documentContext).toContain("[c2p0]");
    expect(context.documentContext).not.toContain("Betrayal");
    expect(context.documentContext).not.toContain("Wickham");
    expect(context.documentContext).not.toContain("Future Chapter");
    expect(context.documentContext).not.toContain("married");
    expect(context.characterMatches).toBeGreaterThanOrEqual(2);
  });

  it("assembles full structural context within the 120k ceiling and trims by priority only on overflow", () => {
    const longParagraph =
      "Economic theory examines capital allocation across markets and nations. ".repeat(25);
    const huge: SourceVersion = {
      id: "big",
      chapters: Array.from({ length: 15 }, (_, c) => ({
        id: `c${String(c)}`,
        title: `Chapter ${String(c)}`,
        blocks: Array.from({ length: 20 }, (_, p) => ({
          type: "paragraph" as const,
          id: `c${String(c)}p${String(p)}`,
          content: [
            { type: "text" as const, text: `Ch ${String(c)} P ${String(p)}: ${longParagraph}` },
          ],
        })),
      })),
    };

    const local = assembleContext(
      request({ source: huge, selectionBlockId: "c7p10", profile: "local" }),
    );
    const section = assembleContext(
      request({ source: huge, selectionBlockId: "c7p10", profile: "section" }),
    );
    const chapterMap = assembleContext(
      request({ source: huge, selectionBlockId: "c7p10", profile: "chapterMap" }),
    );
    const globalMap = assembleContext(
      request({ source: huge, selectionBlockId: "c7p10", profile: "globalMap" }),
    );

    // Local stays naturally focused on target + immediate neighbors without needing a tiny hard cap.
    expect(local.documentContext).toContain("[c7p8]");
    expect(local.documentContext).toContain("[c7p10]");
    expect(local.documentContext).toContain("[c7p11]");
    expect(local.documentContext).not.toContain("[c7p0]");
    // Full ~9k-token enclosing chapter/section fits inside the 120k fallback ceiling untouched.
    expect(estimateTokens(section.documentContext)).toBeGreaterThan(5_000);
    expect(section.documentContext).toContain("[c7p0]");
    expect(section.documentContext).toContain("[c7p19]");
    expect(chapterMap.documentContext).toContain("<contents>");
    expect(chapterMap.documentContext).toContain("[c7p0]");
    expect(chapterMap.documentContext).toContain("[c7p19]");
    // Whole 15-chapter book (>24k tokens) is NOT dumped in globalMap.
    expect(globalMap.fullDocumentIncluded).toBe(false);
    expect(globalMap.documentContext).toContain("<contents>");
    expect(globalMap.documentContext).not.toContain("[c0p0]");

    // On a tight 8k window (4,000-token fallback budget), overflow triggers priority trimming:
    // TOC detail and distant blocks trim while preserving the target block within budget.
    const trimmedChapterMap = assembleContext(
      request({
        source: huge,
        selectionBlockId: "c7p10",
        profile: "chapterMap",
        contextWindow: 8_000,
      }),
    );
    expect(estimateTokens(trimmedChapterMap.documentContext)).toBeLessThanOrEqual(4_000);
    expect(trimmedChapterMap.documentContext).toContain("[c7p10]");
    expect(trimmedChapterMap.documentContext).not.toContain("[c7p0]");

    // Distinct trimmed selections inside the same large chapter produce distinct cacheKeys.
    const earlier = assembleContext(
      request({ source: huge, selectionBlockId: "c7p1", profile: "section", contextWindow: 8_000 }),
    );
    const later = assembleContext(
      request({
        source: huge,
        selectionBlockId: "c7p18",
        profile: "section",
        contextWindow: 8_000,
      }),
    );
    expect(earlier.cacheKey).not.toBe(later.cacheKey);

    // Even on a 1M context window, a monolithic >120k chapter is capped at the 120k fallback ceiling.
    const megaParagraph = "Dense archival technical prose covering distributed consensus. ".repeat(
      200,
    );
    const mega: SourceVersion = {
      id: "mega",
      chapters: [
        {
          id: "c0",
          title: "Monolithic Chapter",
          blocks: Array.from({ length: 60 }, (_, p) => ({
            type: "paragraph" as const,
            id: `m${String(p)}`,
            content: [{ type: "text" as const, text: `Block ${String(p)}: ${megaParagraph}` }],
          })),
        },
      ],
    };
    const megaSection = assembleContext(
      request({
        source: mega,
        selectionBlockId: "m30",
        profile: "section",
        contextWindow: 1_000_000,
      }),
    );
    expect(estimateTokens(megaSection.documentContext)).toBeLessThanOrEqual(120_000);
    expect(megaSection.documentContext).toContain("[m30]");
  });

  it("includes tiny readable documents directly in globalMap without needing search tools", () => {
    const context = assembleContext(request({ profile: "globalMap", selectionBlockId: "c2p2" }));
    expect(context.fullDocumentIncluded).toBe(true);
    expect(context.documentContext).toContain("[c1p0]");
    expect(context.documentContext).toContain("[c3p4]");
  });

  it("projects active transform text and rewritten code language while ignoring disabled transforms", () => {
    const codeSource: SourceVersion = {
      id: "v",
      chapters: [
        {
          id: "c1",
          title: "Examples",
          blocks: [
            {
              type: "codeListing",
              id: "code1",
              language: "python",
              code: "def add(a, b):\n    return a + b",
            },
          ],
        },
      ],
    };
    const enabledLayer: PatchLayer = {
      patches: [
        {
          id: "t1",
          kind: "transform",
          operation: "rewrite",
          anchor: { blockId: "code1", quote: "def add(a, b):\n    return a + b" },
          author: "agent",
          trigger: { kind: "readerAction" },
          pinned: false,
          enabled: true,
          createdAt: 1,
          language: "rust",
          replacement: [{ type: "text", text: "fn add(a: i32, b: i32) -> i32 { a + b }" }],
        },
      ],
    };
    const active = resolveActiveBlock(codeSource, enabledLayer, {
      blockId: "code1",
      transformId: "t1",
      quote: "fn add",
    });
    expect(active).toEqual({
      displayedText: "fn add(a: i32, b: i32) -> i32 { a + b }",
      transformId: "t1",
      language: "rust",
    });

    const context = assembleContext(
      request({
        source: codeSource,
        selectionBlockId: "code1",
        profile: "local",
        ...(active === undefined ? {} : { activeBlocks: new Map([["code1", active]]) }),
      }),
    );
    expect(context.documentContext).toContain("```rust");
    expect(context.documentContext).toContain("fn add(a: i32, b: i32)");
    expect(context.documentContext).not.toContain("def add");

    const disabledLayer: PatchLayer = {
      patches: enabledLayer.patches.map((patch) => ({ ...patch, enabled: false })),
    };
    expect(
      resolveActiveBlock(codeSource, disabledLayer, {
        blockId: "code1",
        transformId: "t1",
        quote: "fn add",
      }),
    ).toBeUndefined();
  });

  it("renders newly read fiction tail blocks within budget and skips when position did not advance", () => {
    expect(renderNewlyRead(source, 5, 5, 500)).toBe("");
    const tail = renderNewlyRead(source, 0, 4, 25);
    expect(tail).toContain("[c1p4]");
    expect(tail).not.toContain("[c1p0]");
  });

  it("caps conceptLineage by token budget and excludes blocks already in context", () => {
    const lineage = conceptLineage(source, "c3p2", "chapter", new Set(), {
      excludeBlockIds: new Set(["c1p0"]),
      maxTokens: 25,
    });
    expect(lineage).not.toContain("[c1p0]");
    expect(lineage).toContain("[c1p1]");
    expect(estimateTokens(lineage)).toBeLessThanOrEqual(25);
  });

  it("caps oversized single blocks within half the model window and bounds renderViewSlice strictly", () => {
    const filler = "const item = compute(value, accumulator);\n".repeat(400);
    const quote = "const targetNeedle = verifyInvariant(state);";
    const hugeSource: SourceVersion = {
      id: "huge-block",
      chapters: [
        {
          id: "c1",
          title: "Huge Listing",
          blocks: [
            {
              type: "codeListing",
              id: "big",
              language: "ts",
              code: `${filler}${quote}\n${filler}`,
            },
          ],
        },
      ],
    };

    const localCtx = assembleContext(
      request({
        source: hugeSource,
        selectionBlockId: "big",
        profile: "local",
        contextWindow: 8_000,
        selectionQuote: quote,
      }),
    );
    expect(estimateTokens(localCtx.documentContext)).toBeLessThanOrEqual(4_000);
    expect(localCtx.documentContext).toContain(quote);
    expect(localCtx.documentContext).toContain("```ts");

    const viewSlice = renderViewSlice(hugeSource, "big", 1_200);
    expect(estimateTokens(viewSlice)).toBeLessThanOrEqual(1_200);

    // Repeated text separated by >30k chars centers on the resolved selectionRange, not first index.
    const repeatPhrase = "const value = compute(x);";
    const earlyMarker = "EARLY_SCOPE_MARKER";
    const lateMarker = "LATE_SCOPE_MARKER";
    const hugeRepeatedCode = `// ${earlyMarker}\n${repeatPhrase}\n${"const pad = next();\n".repeat(1_500)}// ${lateMarker}\n${repeatPhrase}\n`;
    const secondStart = hugeRepeatedCode.lastIndexOf(repeatPhrase);
    const repeatedSource: SourceVersion = {
      id: "repeat-huge",
      chapters: [
        {
          id: "c1",
          title: `Verbose Imported Title ${"word ".repeat(3_000)}`,
          blocks: [
            {
              type: "codeListing",
              id: "rep",
              language: "ts",
              code: hugeRepeatedCode,
            },
          ],
        },
      ],
    };
    const rangedCtx = assembleContext(
      request({
        source: repeatedSource,
        selectionBlockId: "rep",
        profile: "chapterMap",
        contextWindow: 8_000,
        selectionQuote: repeatPhrase,
        selectionRange: { start: secondStart, end: secondStart + repeatPhrase.length },
      }),
    );
    expect(estimateTokens(rangedCtx.documentContext)).toBeLessThanOrEqual(4_000);
    expect(rangedCtx.documentContext).toContain(lateMarker);
    expect(rangedCtx.documentContext).not.toContain(earlyMarker);
  });

  it("applies the four token budget tiers from tight low caps up to output-reserved model max", () => {
    // ~45k-token multi-chapter document: exceeds low (8k) and medium (24k) full-doc thresholds,
    // fits within high (64k) and max (model window minus output reserve).
    const mediumLongDoc: SourceVersion = {
      id: "medium-long",
      chapters: Array.from({ length: 15 }, (_, c) => ({
        id: `c${String(c)}`,
        title: `Chapter ${String(c + 1)}`,
        blocks: Array.from({ length: 20 }, (_, p) => ({
          type: "paragraph" as const,
          id: `c${String(c)}p${String(p)}`,
          content: [
            {
              type: "text" as const,
              text: `Chapter ${String(c + 1)} paragraph ${String(p)} discusses fiscal structure, monetary supply, and institutional incentives in extended detail. `.repeat(
                4,
              ),
            },
          ],
        })),
      })),
    };

    const lowGlobal = assembleContext(
      request({
        source: mediumLongDoc,
        selectionBlockId: "c7p5",
        profile: "globalMap",
        contextWindow: 1_000_000,
        maxOutputTokens: 65_536,
        tokenBudget: "low",
      }),
    );
    expect(lowGlobal.fullDocumentIncluded).toBe(false);
    expect(estimateTokens(lowGlobal.documentContext)).toBeLessThanOrEqual(32_000);

    const mediumGlobal = assembleContext(
      request({
        source: mediumLongDoc,
        selectionBlockId: "c7p5",
        profile: "globalMap",
        contextWindow: 1_000_000,
        maxOutputTokens: 65_536,
        tokenBudget: "medium",
      }),
    );
    expect(mediumGlobal.fullDocumentIncluded).toBe(false);

    const highGlobal = assembleContext(
      request({
        source: mediumLongDoc,
        selectionBlockId: "c7p5",
        profile: "globalMap",
        contextWindow: 1_000_000,
        maxOutputTokens: 65_536,
        tokenBudget: "high",
      }),
    );
    expect(highGlobal.fullDocumentIncluded).toBe(true);
    expect(highGlobal.documentContext).toContain("[c0p0]");
    expect(highGlobal.documentContext).toContain("[c14p19]");

    // ~150k-token monolithic section: medium trims to 120k, while max keeps it intact on a 1M model.
    const hugeSection: SourceVersion = {
      id: "huge-section-tiers",
      chapters: [
        {
          id: "mono",
          title: "Monolithic Chapter",
          blocks: Array.from({ length: 1_500 }, (_, i) => ({
            type: "paragraph" as const,
            id: `m${String(i)}`,
            content: [
              {
                type: "text" as const,
                text: `Monolithic paragraph ${String(i)} with sustained exposition across archival sources, historical ledgers, and comparative commentary. `.repeat(
                  3,
                ),
              },
            ],
          })),
        },
      ],
    };

    const mediumSection = assembleContext(
      request({
        source: hugeSection,
        selectionBlockId: "m750",
        profile: "section",
        contextWindow: 1_000_000,
        maxOutputTokens: 65_536,
        tokenBudget: "medium",
      }),
    );
    expect(estimateTokens(mediumSection.documentContext)).toBeLessThanOrEqual(120_000);
    expect(mediumSection.documentContext).not.toContain("[m0]");

    const maxSection = assembleContext(
      request({
        source: hugeSection,
        selectionBlockId: "m750",
        profile: "section",
        contextWindow: 1_000_000,
        maxOutputTokens: 65_536,
        tokenBudget: "max",
      }),
    );
    expect(estimateTokens(maxSection.documentContext)).toBeGreaterThan(120_000);
    expect(maxSection.documentContext).toContain("[m0]");
    expect(maxSection.documentContext).toContain("[m1499]");
  });
});
