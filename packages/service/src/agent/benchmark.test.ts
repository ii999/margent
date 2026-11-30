// Quantitative token-budget verification against real books in `corpus/epub/` and a multi-section
// technical Markdown guide at `contextWindow = 1_000_000`.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { blockText, indexLeafBlocks, type SourceVersion } from "@interleaf/document";
import { describe, expect, it } from "vitest";
import { importSource } from "../import/index.js";
import { BATCH_BLOCKS, BATCH_TOKENS } from "../rules/rules.js";
import { assembleContext, estimateTokens, renderLeaf } from "./context.js";
import {
  actionContextProfile,
  actionOutputForm,
  CONTEXT_FALLBACK_CEILING,
  conversationContextProfile,
  ruleContextProfile,
} from "./policy.js";
import { conversationSystemPrompt, ruleSystemPrompt, systemPrompt } from "./prompts.js";

const CORPUS_EPUB = fileURLToPath(new URL("../../corpus/epub/", import.meta.url));
const CONTEXT_WINDOW = 1_000_000;

async function loadEpub(filename: string): Promise<{ source: SourceVersion; title: string }> {
  const result = await importSource(
    { kind: "path", path: path.join(CORPUS_EPUB, filename) },
    { versionId: `bench-${filename}`, ownWriting: [], importedAt: 1 },
  );
  if (!result.ok) {
    throw new Error(`Failed to import ${filename}: ${result.error.kind}`);
  }
  return { source: result.value.version, title: result.value.metadata.title };
}

function fullBookTokens(source: SourceVersion): number {
  const leaves = [...indexLeafBlocks(source).values()];
  return leaves.reduce((sum, leaf) => sum + estimateTokens(renderLeaf(leaf.block)) + 1, 0);
}

function middleParagraphId(source: SourceVersion): string {
  const leaves = [...indexLeafBlocks(source).values()].filter(
    (leaf) => leaf.block.type === "paragraph" && leaf.text.length >= 120,
  );
  const middle = leaves[Math.floor(leaves.length / 2)];
  if (middle === undefined) throw new Error("Expected a middle paragraph.");
  return middle.block.id;
}

describe("lean context token benchmarks on real EPUBs and technical docs", () => {
  it.each(["ricardo-principles.epub", "mill-on-liberty.epub"] as const)(
    "bounds every task profile tightly on %s with a 1M context window",
    async (filename) => {
      const { source, title } = await loadEpub(filename);
      const baselineTokens = fullBookTokens(source);
      expect(baselineTokens).toBeGreaterThan(40_000);

      const targetBlockId = middleParagraphId(source);
      const leaves = [...indexLeafBlocks(source).values()];
      const targetIndex = leaves.findIndex((leaf) => leaf.block.id === targetBlockId);
      const targetChapter = leaves[targetIndex]?.chapterId;
      // Match `Rules.#batch`: same chapter, <= BATCH_BLOCKS, and <= BATCH_TOKENS.
      const batch: typeof leaves = [];
      let batchTokens = 0;
      for (let i = targetIndex; i < leaves.length && batch.length < BATCH_BLOCKS; i += 1) {
        const leaf = leaves[i];
        if (leaf === undefined || leaf.chapterId !== targetChapter) break;
        if (leaf.block.type !== "paragraph") continue;
        const cost = estimateTokens(blockText(leaf.block));
        if (batch.length > 0 && batchTokens + cost > BATCH_TOKENS) break;
        batch.push(leaf);
        batchTokens += cost;
      }
      const batchIds = new Set(batch.map((leaf) => leaf.block.id));

      // 1. Local operations (paraphrase / translation): structurally lean (target + immediate neighbors)
      const localCtx = assembleContext({
        sourceId: filename,
        source,
        title,
        fiction: false,
        selectionBlockId: targetBlockId,
        profile: actionContextProfile("paraphrase"),
        contextWindow: CONTEXT_WINDOW,
      });
      const localDocTokens = estimateTokens(localCtx.documentContext);
      const localSysTokens = estimateTokens(
        systemPrompt(title, localCtx, { form: actionOutputForm("paraphrase"), fiction: false }),
      );
      expect(localDocTokens).toBeLessThan(baselineTokens * 0.05);
      expect(localSysTokens).toBeLessThanOrEqual(CONTEXT_FALLBACK_CEILING);

      // 2. Section operations (meaning with concept lineage): full enclosing section without low cap
      const sectionCtx = assembleContext({
        sourceId: filename,
        source,
        title,
        fiction: false,
        selectionBlockId: targetBlockId,
        profile: actionContextProfile("meaning"),
        contextWindow: CONTEXT_WINDOW,
        lineageTerm: filename.includes("ricardo") ? "value" : "liberty",
      });
      const sectionTotal =
        estimateTokens(sectionCtx.documentContext) + estimateTokens(sectionCtx.lineage);
      expect(sectionTotal).toBeGreaterThanOrEqual(localDocTokens);
      expect(sectionTotal).toBeLessThanOrEqual(CONTEXT_FALLBACK_CEILING);
      expect(sectionTotal).toBeLessThan(baselineTokens * 0.4);

      // 3. ChapterMap operations (background / passage conversation): full TOC + enclosing section
      const chapterMapCtx = assembleContext({
        sourceId: filename,
        source,
        title,
        fiction: false,
        selectionBlockId: targetBlockId,
        profile: conversationContextProfile("passage"),
        contextWindow: CONTEXT_WINDOW,
      });
      const chapterMapTokens = estimateTokens(chapterMapCtx.documentContext);
      expect(chapterMapTokens).toBeLessThanOrEqual(CONTEXT_FALLBACK_CEILING);
      expect(chapterMapTokens).toBeLessThan(baselineTokens * 0.45);
      expect(chapterMapCtx.documentContext).toContain("<contents>");

      // 4. GlobalMap conversation: never dumps whole 100k-word book; sends readable TOC + current section
      const globalMapCtx = assembleContext({
        sourceId: filename,
        source,
        title,
        fiction: false,
        selectionBlockId: targetBlockId,
        positionBlockId: targetBlockId,
        profile: conversationContextProfile("global"),
        contextWindow: CONTEXT_WINDOW,
      });
      const globalDocTokens = estimateTokens(globalMapCtx.documentContext);
      expect(globalDocTokens).toBeLessThanOrEqual(CONTEXT_FALLBACK_CEILING);
      expect(globalMapCtx.fullDocumentIncluded).toBe(false);
      expect(globalDocTokens).toBeLessThan(baselineTokens * 0.45);
      expect(
        estimateTokens(
          conversationSystemPrompt(title, globalMapCtx.documentContext, {
            scope: "global",
            fiction: false,
          }),
        ),
      ).toBeLessThanOrEqual(CONTEXT_FALLBACK_CEILING + 1_000);

      // 5. Local rule batch (alongside): structurally scoped around batch without whole-book dump
      const localRuleCtx = assembleContext({
        sourceId: filename,
        source,
        title,
        fiction: false,
        selectionBlockId: batch[0]?.block.id ?? targetBlockId,
        batchEndBlockId: batch.at(-1)?.block.id ?? targetBlockId,
        profile: ruleContextProfile({ kind: "alongside", mode: "paraphrase" }),
        contextWindow: CONTEXT_WINDOW,
        excludeBlockIds: batchIds,
      });
      expect(estimateTokens(localRuleCtx.documentContext) + batchTokens).toBeLessThan(
        baselineTokens * 0.25,
      );
      expect(estimateTokens(ruleSystemPrompt(title, localRuleCtx, false))).toBeLessThanOrEqual(
        CONTEXT_FALLBACK_CEILING,
      );

      // 6. Gloss rule batch (section profile): complete enclosing section without artificial choke
      const glossRuleCtx = assembleContext({
        sourceId: filename,
        source,
        title,
        fiction: false,
        selectionBlockId: batch[0]?.block.id ?? targetBlockId,
        batchEndBlockId: batch.at(-1)?.block.id ?? targetBlockId,
        profile: ruleContextProfile({ kind: "gloss", subjects: ["terms"] }),
        contextWindow: CONTEXT_WINDOW,
        excludeBlockIds: batchIds,
      });
      expect(estimateTokens(glossRuleCtx.documentContext) + batchTokens).toBeLessThanOrEqual(
        CONTEXT_FALLBACK_CEILING,
      );
      expect(estimateTokens(glossRuleCtx.documentContext) + batchTokens).toBeLessThan(
        baselineTokens * 0.45,
      );
    },
  );

  it("keeps technical multi-section Markdown docs lean across code walkthrough and failure analysis", () => {
    const technicalSource: SourceVersion = {
      id: "tech-guide",
      chapters: Array.from({ length: 12 }, (_, chapterIndex) => ({
        id: `ch${String(chapterIndex)}`,
        title: `Chapter ${String(chapterIndex + 1)}: Systems`,
        blocks: [
          {
            id: `ch${String(chapterIndex)}.h1`,
            type: "heading" as const,
            level: 2 as const,
            content: [
              { type: "text" as const, text: `Pipeline Stage ${String(chapterIndex + 1)}` },
            ],
          },
          ...Array.from({ length: 10 }, (_, blockIndex) =>
            blockIndex === 4
              ? {
                  id: `ch${String(chapterIndex)}.code`,
                  type: "codeListing" as const,
                  language: "typescript",
                  code: Array.from(
                    { length: 24 },
                    (_, line) =>
                      `const step${String(line)} = computeStage(${String(line)}, payload);`,
                  ).join("\n"),
                }
              : {
                  id: `ch${String(chapterIndex)}.p${String(blockIndex)}`,
                  type: "paragraph" as const,
                  content: [
                    {
                      type: "text" as const,
                      text: `Detailed architecture note ${String(chapterIndex)}-${String(blockIndex)} describing queues, retries, backpressure, and state transitions across workers. `.repeat(
                        6,
                      ),
                    },
                  ],
                },
          ),
        ],
      })),
    };

    const baseline = fullBookTokens(technicalSource);
    expect(baseline).toBeGreaterThan(20_000);

    const translationCtx = assembleContext({
      sourceId: "tech",
      source: technicalSource,
      title: "Systems Guide",
      fiction: false,
      selectionBlockId: "ch5.code",
      profile: actionContextProfile("translation"),
      contextWindow: CONTEXT_WINDOW,
    });
    expect(estimateTokens(translationCtx.documentContext)).toBeLessThanOrEqual(2_500);

    const failureCtx = assembleContext({
      sourceId: "tech",
      source: technicalSource,
      title: "Systems Guide",
      fiction: false,
      selectionBlockId: "ch5.code",
      profile: actionContextProfile("failureAnalysis"),
      contextWindow: CONTEXT_WINDOW,
    });
    expect(estimateTokens(failureCtx.documentContext)).toBeLessThanOrEqual(4_000);
    expect(failureCtx.documentContext).toContain("[ch5.code]");
    expect(failureCtx.documentContext).not.toContain("[ch0.p0]");
  });
});
