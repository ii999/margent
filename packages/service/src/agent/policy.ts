// Centralized task policy for Margent's agent calls: context profile selection, reader memory
// relevance filtering, reasoning effort escalation, and answer-token sizing.
//
// Keeping these choices in one pure module prevents drift across operations, standing rewrite
// rules, conversations, and security gates, and lets callers declare domain intent rather than
// provider-specific token arithmetic.

import {
  childBlocks,
  isLeafBlock,
  type Block,
  type Inline,
  type LeafBlock,
  type SourceVersion,
} from "@margent/document";
import {
  DEFAULT_TOKEN_BUDGET_TIER,
  type Action,
  type ProfileEntry,
  type RuleParameters,
  type SelectionKind,
  type TokenBudgetTier,
} from "@margent/protocol";

export { DEFAULT_TOKEN_BUDGET_TIER, type TokenBudgetTier };

/**
 * Reasoning depth requested for a model call. Margent keeps reasoning enabled across tasks
 * (`medium` by default). Bounded sentence selection and reading plans use `low`.
 * Complex analytical and repair tasks can escalate to `high` or `xhigh`.
 */
export type ReasoningLevel = "low" | "medium" | "high" | "xhigh";

/**
 * Context assembly profile for a document-grounded model call:
 * - `local`: heading breadcrumb and immediate surrounding blocks (trimmed only on ceiling overflow).
 * - `section`: complete enclosing heading section around the target (plus earlier lineage when requested).
 * - `chapterMap`: readable TOC + complete enclosing section + targeted recall excerpts.
 * - `globalMap`: full readable text for short/medium documents, otherwise readable TOC + current section.
 */
export type ContextProfile = "local" | "section" | "chapterMap" | "globalMap";

/**
 * Default (`"medium"` tier) fallback upper token ceiling for document context assembly.
 * Within the active tier's ceiling (further bounded by the model's usable window share), each
 * task assembles its full structural/semantic context; progressive priority-based trimming
 * activates only when estimated input exceeds the budget.
 */
export const CONTEXT_FALLBACK_CEILING = 120_000;

/**
 * Per-tier token ceiling specification. `null` ceilings denote no fixed token cap (used by the
 * `"max"` tier, which sizes budgets solely from the model's maximum context window minus output
 * reservation and safety headroom).
 */
export interface TokenBudgetSpec {
  readonly contextCeiling: number | null;
  readonly contextRatio: number;
  readonly smallWindowContextRatio: number;
  readonly fullDocumentThreshold: number | null;
  readonly lineageMaxMatches: number | null;
  readonly memoryScale: number;
  readonly memoryCeiling: number | null;
  readonly memoryWindowShare: number;
  readonly readToolCeiling: number | null;
  readonly readToolWindowShare: number;
  readonly readToolMaxBlocks: number;
  readonly searchToolCeiling: number | null;
  readonly searchToolWindowShare: number;
  readonly searchToolMaxResults: number;
  readonly searchExcerptBlockTokens: number;
  readonly searchSnippetRadius: number;
  readonly newlyReadCeiling: number | null;
  readonly newlyReadWindowShare: number;
  readonly viewSliceCeiling: number | null;
  readonly viewSliceWindowShare: number;
  readonly ruleBatchTarget: number | null;
  readonly ruleBatchWindowShare: number;
  readonly ruleSingleItemCeiling: number | null;
  readonly ruleSingleItemWindowShare: number;
  readonly ruleRepairCeiling: number | null;
  readonly ruleRepairWindowShare: number;
}

export const TOKEN_BUDGET_SPECS: Readonly<Record<TokenBudgetTier, TokenBudgetSpec>> = {
  low: {
    contextCeiling: 32_000,
    contextRatio: 0.4,
    smallWindowContextRatio: 0.35,
    fullDocumentThreshold: 8_000,
    lineageMaxMatches: 5,
    memoryScale: 0.5,
    memoryCeiling: 3_000,
    memoryWindowShare: 0.05,
    readToolCeiling: 8_000,
    readToolWindowShare: 0.15,
    readToolMaxBlocks: 30,
    searchToolCeiling: 6_000,
    searchToolWindowShare: 0.12,
    searchToolMaxResults: 15,
    searchExcerptBlockTokens: 600,
    searchSnippetRadius: 400,
    newlyReadCeiling: 6_000,
    newlyReadWindowShare: 0.12,
    viewSliceCeiling: 4_000,
    viewSliceWindowShare: 0.1,
    ruleBatchTarget: 2_000,
    ruleBatchWindowShare: 0.35,
    ruleSingleItemCeiling: 32_000,
    ruleSingleItemWindowShare: 0.35,
    ruleRepairCeiling: 32_000,
    ruleRepairWindowShare: 0.4,
  },
  medium: {
    contextCeiling: CONTEXT_FALLBACK_CEILING,
    contextRatio: 0.6,
    smallWindowContextRatio: 0.5,
    fullDocumentThreshold: 24_000,
    lineageMaxMatches: 8,
    memoryScale: 1,
    memoryCeiling: 12_000,
    memoryWindowShare: 0.1,
    readToolCeiling: 32_000,
    readToolWindowShare: 0.25,
    readToolMaxBlocks: 60,
    searchToolCeiling: 24_000,
    searchToolWindowShare: 0.2,
    searchToolMaxResults: 30,
    searchExcerptBlockTokens: 1_200,
    searchSnippetRadius: 600,
    newlyReadCeiling: 24_000,
    newlyReadWindowShare: 0.2,
    viewSliceCeiling: 12_000,
    viewSliceWindowShare: 0.15,
    ruleBatchTarget: 4_000,
    ruleBatchWindowShare: 0.45,
    ruleSingleItemCeiling: CONTEXT_FALLBACK_CEILING,
    ruleSingleItemWindowShare: 0.45,
    ruleRepairCeiling: CONTEXT_FALLBACK_CEILING,
    ruleRepairWindowShare: 0.5,
  },
  high: {
    contextCeiling: 256_000,
    contextRatio: 0.75,
    smallWindowContextRatio: 0.6,
    fullDocumentThreshold: 64_000,
    lineageMaxMatches: 15,
    memoryScale: 2,
    memoryCeiling: 24_000,
    memoryWindowShare: 0.15,
    readToolCeiling: 64_000,
    readToolWindowShare: 0.4,
    readToolMaxBlocks: 120,
    searchToolCeiling: 48_000,
    searchToolWindowShare: 0.3,
    searchToolMaxResults: 60,
    searchExcerptBlockTokens: 2_400,
    searchSnippetRadius: 900,
    newlyReadCeiling: 48_000,
    newlyReadWindowShare: 0.3,
    viewSliceCeiling: 24_000,
    viewSliceWindowShare: 0.25,
    ruleBatchTarget: 8_000,
    ruleBatchWindowShare: 0.5,
    ruleSingleItemCeiling: 256_000,
    ruleSingleItemWindowShare: 0.55,
    ruleRepairCeiling: 256_000,
    ruleRepairWindowShare: 0.6,
  },
  max: {
    contextCeiling: null,
    contextRatio: 1,
    smallWindowContextRatio: 1,
    fullDocumentThreshold: null,
    lineageMaxMatches: null,
    memoryScale: 1,
    memoryCeiling: null,
    memoryWindowShare: 0.25,
    readToolCeiling: null,
    readToolWindowShare: 0.6,
    readToolMaxBlocks: 500,
    searchToolCeiling: null,
    searchToolWindowShare: 0.5,
    searchToolMaxResults: 200,
    searchExcerptBlockTokens: 6_000,
    searchSnippetRadius: 1_200,
    newlyReadCeiling: null,
    newlyReadWindowShare: 0.5,
    viewSliceCeiling: null,
    viewSliceWindowShare: 0.35,
    ruleBatchTarget: null,
    ruleBatchWindowShare: 0.5,
    ruleSingleItemCeiling: null,
    ruleSingleItemWindowShare: 0.75,
    ruleRepairCeiling: null,
    ruleRepairWindowShare: 0.8,
  },
};

export function tokenBudgetSpec(
  tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER,
): TokenBudgetSpec {
  return TOKEN_BUDGET_SPECS[tier];
}

/**
 * Tokens reserved for model output (visible answer + reasoning) within `contextWindow`.
 * Uses `maxOutputTokens` when known, capped at 35% of the window so small models whose declared
 * `maxTokens >= contextWindow` never starve input context.
 */
export function reserveOutputTokens(contextWindow: number, maxOutputTokens?: number): number {
  if (contextWindow <= 0) return 0;
  if (maxOutputTokens !== undefined && maxOutputTokens > 0) {
    return Math.min(maxOutputTokens, Math.floor(contextWindow * 0.35));
  }
  return Math.min(32_768, Math.floor(contextWindow * 0.25));
}

/**
 * Maximum usable input budget for a model window after reserving output tokens and a 10% safety
 * buffer for prompt framing and tokenizer estimation variance.
 */
export function maxWindowInputBudget(contextWindow: number, maxOutputTokens?: number): number {
  const available = Math.max(
    1,
    contextWindow - reserveOutputTokens(contextWindow, maxOutputTokens),
  );
  return Math.max(1, Math.floor(available * 0.9));
}

export interface BudgetOptions {
  readonly tier?: TokenBudgetTier;
  readonly maxOutputTokens?: number;
  readonly maxContextTokens?: number;
}

/**
 * Computes the fallback token budget for document context given `contextWindow`, the chosen
 * `tier` (default `"medium"`), `maxOutputTokens`, and an optional caller-supplied tighter cap
 * (for example, after reserving room for a rule batch or repair).
 */
export function contextBudget(contextWindow: number, options?: BudgetOptions): number {
  const tier = options?.tier ?? DEFAULT_TOKEN_BUDGET_TIER;
  const spec = TOKEN_BUDGET_SPECS[tier];
  const windowCap = maxWindowInputBudget(contextWindow, options?.maxOutputTokens);
  const ratio = contextWindow <= 16_000 ? spec.smallWindowContextRatio : spec.contextRatio;
  const fallback =
    spec.contextCeiling === null
      ? windowCap
      : Math.min(windowCap, spec.contextCeiling, Math.max(1, Math.floor(contextWindow * ratio)));
  return options?.maxContextTokens === undefined
    ? fallback
    : Math.max(0, Math.min(options.maxContextTokens, fallback));
}

/** Max readable tokens for `globalMap` to inline the full document instead of TOC + current section. */
export function fullDocumentThreshold(
  contextWindow: number,
  options?: Omit<BudgetOptions, "maxContextTokens">,
): number {
  const tier = options?.tier ?? DEFAULT_TOKEN_BUDGET_TIER;
  const spec = TOKEN_BUDGET_SPECS[tier];
  const budget = contextBudget(contextWindow, options);
  return spec.fullDocumentThreshold === null
    ? budget
    : Math.min(spec.fullDocumentThreshold, budget);
}

/** Maximum earlier term occurrences recalled by `conceptLineage` for `tier`. */
export function lineageMaxMatches(tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER): number {
  return TOKEN_BUDGET_SPECS[tier].lineageMaxMatches ?? Number.POSITIVE_INFINITY;
}

/** Token budget for reader memory under `policy` and `tier`, bounded monotonically by `max` tier. */
export function memoryBudgetTokens(
  contextWindow: number,
  policy: MemoryPolicy,
  options?: Omit<BudgetOptions, "maxContextTokens">,
): number {
  const tier = options?.tier ?? DEFAULT_TOKEN_BUDGET_TIER;
  const spec = TOKEN_BUDGET_SPECS[tier];
  const windowCap = maxWindowInputBudget(contextWindow, options?.maxOutputTokens);
  const maxCap = Math.max(1, Math.floor(windowCap * TOKEN_BUDGET_SPECS.max.memoryWindowShare));
  if (spec.memoryCeiling === null) return maxCap;
  const scaledPolicy = Math.max(1, Math.floor(policy.maxTokens * spec.memoryScale));
  return Math.min(
    maxCap,
    spec.memoryCeiling,
    scaledPolicy,
    Math.max(1, Math.floor(contextWindow * spec.memoryWindowShare)),
  );
}

/** Token and block limits for one `read_blocks` tool call, scaled to the model window and tier. */
export function readToolLimits(options?: {
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly tier?: TokenBudgetTier;
}): { readonly maxTokens: number; readonly maxBlocks: number } {
  const tier = options?.tier ?? DEFAULT_TOKEN_BUDGET_TIER;
  const spec = TOKEN_BUDGET_SPECS[tier];
  const cw = options?.contextWindow;
  if (cw === undefined) {
    if (spec.readToolCeiling === null) {
      const fallbackCap = maxWindowInputBudget(200_000, options?.maxOutputTokens);
      return {
        maxTokens: Math.max(1_000, Math.floor(fallbackCap * spec.readToolWindowShare)),
        maxBlocks: spec.readToolMaxBlocks,
      };
    }
    return { maxTokens: spec.readToolCeiling, maxBlocks: spec.readToolMaxBlocks };
  }
  const windowCap = maxWindowInputBudget(cw, options?.maxOutputTokens);
  const maxCap = Math.min(
    windowCap,
    Math.max(1_000, Math.floor(windowCap * TOKEN_BUDGET_SPECS.max.readToolWindowShare)),
  );
  const maxTokens =
    spec.readToolCeiling === null
      ? maxCap
      : Math.min(
          maxCap,
          spec.readToolCeiling,
          Math.max(1_000, Math.floor(cw * spec.readToolWindowShare)),
        );
  return { maxTokens, maxBlocks: spec.readToolMaxBlocks };
}

/** Fallback token ceiling for one `read_blocks` tool call, scaled to the model window and tier. */
export function readToolBudget(
  contextWindow?: number,
  tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER,
  maxOutputTokens?: number,
): number {
  return readToolLimits({
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    tier,
  }).maxTokens;
}

/** Token, match-count, and excerpt limits for one `search` tool call, scaled to window and tier. */
export function searchToolLimits(options?: {
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly tier?: TokenBudgetTier;
}): {
  readonly maxTokens: number;
  readonly maxResults: number;
  readonly excerptBlockTokens: number;
  readonly snippetRadius: number;
} {
  const tier = options?.tier ?? DEFAULT_TOKEN_BUDGET_TIER;
  const spec = TOKEN_BUDGET_SPECS[tier];
  const cw = options?.contextWindow;
  let maxTokens: number;
  if (cw === undefined) {
    if (spec.searchToolCeiling === null) {
      const fallbackCap = maxWindowInputBudget(200_000, options?.maxOutputTokens);
      maxTokens = Math.max(1_000, Math.floor(fallbackCap * spec.searchToolWindowShare));
    } else {
      maxTokens = spec.searchToolCeiling;
    }
  } else {
    const windowCap = maxWindowInputBudget(cw, options?.maxOutputTokens);
    const maxCap = Math.min(
      windowCap,
      Math.max(1_000, Math.floor(windowCap * TOKEN_BUDGET_SPECS.max.searchToolWindowShare)),
    );
    maxTokens =
      spec.searchToolCeiling === null
        ? maxCap
        : Math.min(
            maxCap,
            spec.searchToolCeiling,
            Math.max(1_000, Math.floor(cw * spec.searchToolWindowShare)),
          );
  }
  return {
    maxTokens,
    maxResults: spec.searchToolMaxResults,
    excerptBlockTokens: spec.searchExcerptBlockTokens,
    snippetRadius: spec.searchSnippetRadius,
  };
}

/** Fallback token ceiling for one `search` tool call, scaled to the model window and tier. */
export function searchToolBudget(
  contextWindow?: number,
  tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER,
  maxOutputTokens?: number,
): number {
  return searchToolLimits({
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    tier,
  }).maxTokens;
}

/** Fallback token ceiling for newly read fiction blocks injected on a follow-up conversation turn. */
export function newlyReadBudget(
  contextWindow: number,
  tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER,
  maxOutputTokens?: number,
): number {
  const spec = TOKEN_BUDGET_SPECS[tier];
  const windowCap = maxWindowInputBudget(contextWindow, maxOutputTokens);
  const maxCap = Math.min(
    windowCap,
    Math.max(1_000, Math.floor(windowCap * TOKEN_BUDGET_SPECS.max.newlyReadWindowShare)),
  );
  if (spec.newlyReadCeiling === null) return maxCap;
  return Math.min(
    maxCap,
    spec.newlyReadCeiling,
    Math.max(1_000, Math.floor(contextWindow * spec.newlyReadWindowShare)),
  );
}

/** Fallback token ceiling for a non-fiction current-view slice injected on a follow-up turn. */
export function viewSliceBudget(
  contextWindow: number,
  tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER,
  maxOutputTokens?: number,
): number {
  const spec = TOKEN_BUDGET_SPECS[tier];
  const windowCap = maxWindowInputBudget(contextWindow, maxOutputTokens);
  const maxCap = Math.min(
    windowCap,
    Math.max(800, Math.floor(windowCap * TOKEN_BUDGET_SPECS.max.viewSliceWindowShare)),
  );
  if (spec.viewSliceCeiling === null) return maxCap;
  return Math.min(
    maxCap,
    spec.viewSliceCeiling,
    Math.max(800, Math.floor(contextWindow * spec.viewSliceWindowShare)),
  );
}

/** Soft multi-block batch packing target for standing rewrite rules under `tier`. */
export function ruleBatchTokens(
  contextWindow: number,
  tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER,
  maxOutputTokens?: number,
): number {
  const spec = TOKEN_BUDGET_SPECS[tier];
  const windowCap = maxWindowInputBudget(contextWindow, maxOutputTokens);
  const maxCap = Math.max(1, Math.floor(windowCap * TOKEN_BUDGET_SPECS.max.ruleBatchWindowShare));
  if (spec.ruleBatchTarget === null) return maxCap;
  return Math.min(
    maxCap,
    spec.ruleBatchTarget,
    Math.max(1, Math.floor(contextWindow * spec.ruleBatchWindowShare)),
  );
}

/** Maximum single-item rendered block size accepted by a standing rewrite rule call under `tier`. */
export function ruleSingleItemCap(
  contextWindow: number,
  tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER,
  maxOutputTokens?: number,
): number {
  const spec = TOKEN_BUDGET_SPECS[tier];
  const windowCap = maxWindowInputBudget(contextWindow, maxOutputTokens);
  const maxCap = Math.max(
    1,
    Math.floor(windowCap * TOKEN_BUDGET_SPECS.max.ruleSingleItemWindowShare),
  );
  if (spec.ruleSingleItemCeiling === null) return maxCap;
  return Math.min(
    maxCap,
    spec.ruleSingleItemCeiling,
    Math.max(1, Math.floor(contextWindow * spec.ruleSingleItemWindowShare)),
  );
}

/** Maximum combined input tokens for automatic code-listing repair under `tier`. */
export function ruleRepairBudget(
  contextWindow: number,
  tier: TokenBudgetTier = DEFAULT_TOKEN_BUDGET_TIER,
  maxOutputTokens?: number,
): number {
  const spec = TOKEN_BUDGET_SPECS[tier];
  const windowCap = maxWindowInputBudget(contextWindow, maxOutputTokens);
  const maxCap = Math.max(1, Math.floor(windowCap * TOKEN_BUDGET_SPECS.max.ruleRepairWindowShare));
  if (spec.ruleRepairCeiling === null) return maxCap;
  return Math.min(
    maxCap,
    spec.ruleRepairCeiling,
    Math.max(1, Math.floor(contextWindow * spec.ruleRepairWindowShare)),
  );
}

/** High-level output surface that governs prompt format and style rules. */
export type OutputForm =
  "popover" | "inlineAnnotation" | "dropInRewrite" | "ruleJson" | "conversation";

/** Script-aware length range expressed in words (Latin) and characters (CJK). */
export interface LengthRange {
  readonly shape?: string;
  readonly minWords: number;
  readonly maxWords: number;
  readonly minCjk: number;
  readonly maxCjk: number;
}

/**
 * Unified output policy for a selection operation: landing surface, output language ownership,
 * answer token budget, placeholder target words, and optional script-aware length range.
 */
export interface OutputSpec {
  readonly form: OutputForm;
  /** Whether output uses the reader's language, preserves document prose language, or targets a code language. */
  readonly language: "reader" | "document" | "targetCode";
  readonly maxAnswerTokens: number;
  readonly targetWords: number;
  readonly lengthRange?: LengthRange;
}

/** Which slices of reader memory a call receives and the absolute token cap for them. */
export interface MemoryPolicy {
  readonly profileCategories: readonly ProfileEntry["category"][];
  readonly includeEarlierExplanations: boolean;
  readonly maxOtherTerms: number;
  readonly maxChapterPauses: number;
  readonly maxTokens: number;
}

const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const NON_CJK_WORD = /[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu;
const CJK_LANG_PREFIX = /^(?:zh|ja|ko)(?:$|[-_])/iu;

/** Rough token estimate matching `context.ts`: 1 token per 4 Latin chars, 1 per non-Latin char. */
export function estimateTextTokens(text: string): number {
  let latin = 0;
  let other = 0;
  for (const character of text) {
    if (character.charCodeAt(0) < 0x2000) latin += 1;
    else other += 1;
  }
  return Math.ceil(latin / 4) + other;
}

/**
 * Script-aware reading length in integer word-equivalents (`>= 1`).
 * Space-delimited words count as 1 unit each; CJK characters count at 1.6 characters per word.
 */
export function readingUnits(text: string): number {
  const cjkCount = text.match(CJK_SCRIPT)?.length ?? 0;
  const withoutCjk = text.replace(CJK_SCRIPT, " ");
  const wordCount = withoutCjk.match(NON_CJK_WORD)?.length ?? 0;
  return Math.max(1, Math.round(wordCount + cjkCount / 1.6));
}

/** Whether a BCP 47 language tag names a CJK script where character counts replace word counts. */
export function isCjkLanguage(tag: string | undefined): boolean {
  return tag !== undefined && CJK_LANG_PREFIX.test(tag.trim());
}

/** Human-readable script label for CJK length instructions in English prompts. */
export function cjkCharacterLabel(tag: string | undefined): string {
  const lower = tag?.trim().toLowerCase() ?? "";
  if (lower.startsWith("ja")) return "Japanese characters";
  if (lower.startsWith("ko")) return "Korean characters";
  return "Chinese characters";
}

/** Whether a text contains predominantly CJK characters. */
export function isPredominantlyCjk(text: string): boolean {
  const cjk = text.match(CJK_SCRIPT)?.length ?? 0;
  if (cjk === 0) return false;
  const nonSpace = text.replace(/\s+/gu, "").length;
  return cjk * 3 >= nonSpace;
}

/** Whether any block in `source` contains a code listing or inline code span. */
export function hasCodeBlocks(source: SourceVersion): boolean {
  const visitInlines = (inlines: readonly Inline[]): boolean =>
    inlines.some((inline) => {
      if (inline.type === "inlineCode") return true;
      if (inline.type === "emphasis" || inline.type === "strong" || inline.type === "link") {
        return visitInlines(inline.children);
      }
      return false;
    });
  const visitBlocks = (blocks: readonly Block[]): boolean =>
    blocks.some((block) => {
      if (block.type === "codeListing") return true;
      if (isLeafBlock(block)) {
        if ("content" in block) return visitInlines(block.content);
        if (block.type === "table") {
          return block.rows.some((row) => row.some((cell) => visitInlines(cell.content)));
        }
        return false;
      }
      return visitBlocks(childBlocks(block));
    });
  return source.chapters.some((chapter) => visitBlocks(chapter.blocks));
}

function lineCount(text: string): number {
  if (text === "") return 0;
  return text.split(/\r?\n/u).length;
}

// --- Selection Operations ---

const ACTION_CONTEXT_PROFILES: Readonly<Record<Action, ContextProfile>> = {
  explain: "section",
  paraphrase: "local",
  translation: "local",
  meaning: "section",
  symbols: "section",
  walkthrough: "section",
  failureAnalysis: "section",
  example: "section",
  background: "chapterMap",
  derivation: "chapterMap",
  character: "chapterMap",
};

const ACTION_OUTPUT_FORMS: Readonly<Record<Action, OutputForm>> = {
  meaning: "popover",
  symbols: "popover",
  character: "popover",
  explain: "inlineAnnotation",
  background: "inlineAnnotation",
  example: "inlineAnnotation",
  derivation: "inlineAnnotation",
  walkthrough: "inlineAnnotation",
  failureAnalysis: "inlineAnnotation",
  paraphrase: "dropInRewrite",
  translation: "dropInRewrite",
};

export function actionContextProfile(action: Action): ContextProfile {
  return ACTION_CONTEXT_PROFILES[action];
}

export function actionOutputForm(action: Action): OutputForm {
  return ACTION_OUTPUT_FORMS[action];
}

export function actionMemoryPolicy(action: Action, fiction: boolean): MemoryPolicy {
  switch (action) {
    case "meaning":
      return {
        profileCategories: ["knowledge", "style"],
        includeEarlierExplanations: true,
        maxOtherTerms: 20,
        maxChapterPauses: 0,
        maxTokens: 6_000,
      };
    case "symbols":
      return {
        profileCategories: ["knowledge", "style"],
        includeEarlierExplanations: false,
        maxOtherTerms: 15,
        maxChapterPauses: 0,
        maxTokens: 4_000,
      };
    case "character":
      return {
        profileCategories: ["style"],
        includeEarlierExplanations: false,
        maxOtherTerms: 0,
        maxChapterPauses: 0,
        maxTokens: 4_000,
      };
    case "explain":
    case "background":
      return {
        profileCategories: ["knowledge", "style"],
        includeEarlierExplanations: true,
        maxOtherTerms: 25,
        maxChapterPauses: 10,
        maxTokens: 8_000,
      };
    case "example":
      return {
        profileCategories: fiction ? ["knowledge", "style"] : ["knowledge", "style", "environment"],
        includeEarlierExplanations: false,
        maxOtherTerms: 20,
        maxChapterPauses: 0,
        maxTokens: 6_000,
      };
    case "paraphrase":
      return {
        profileCategories: ["style", "knowledge"],
        includeEarlierExplanations: false,
        maxOtherTerms: 0,
        maxChapterPauses: 0,
        maxTokens: 4_000,
      };
    case "derivation":
      return {
        profileCategories: ["knowledge", "style"],
        includeEarlierExplanations: false,
        maxOtherTerms: 20,
        maxChapterPauses: 0,
        maxTokens: 6_000,
      };
    case "walkthrough":
      return {
        profileCategories: ["knowledge", "style", "environment"],
        includeEarlierExplanations: false,
        maxOtherTerms: 15,
        maxChapterPauses: 0,
        maxTokens: 6_000,
      };
    case "translation":
      return {
        profileCategories: ["environment"],
        includeEarlierExplanations: false,
        maxOtherTerms: 0,
        maxChapterPauses: 0,
        maxTokens: 4_000,
      };
    case "failureAnalysis":
      return {
        profileCategories: ["knowledge", "environment", "style"],
        includeEarlierExplanations: false,
        maxOtherTerms: 0,
        maxChapterPauses: 0,
        maxTokens: 6_000,
      };
  }
}

export function actionReasoning(
  action: Action,
  selection: string,
  blockType: LeafBlock["type"],
): ReasoningLevel {
  const lines = lineCount(selection);
  const tokens = estimateTextTokens(selection);
  switch (action) {
    case "derivation":
      return selection.includes("\\begin{") || selection.includes("\\\\") || selection.length >= 120
        ? "xhigh"
        : "high";
    case "failureAnalysis":
      return lines >= 50 || tokens >= 500 ? "xhigh" : "high";
    case "walkthrough":
    case "translation":
      return blockType === "codeListing" && (lines >= 40 || tokens >= 400) ? "high" : "medium";
    default:
      return "medium";
  }
}

export function actionMaxAnswerTokens(action: Action, selection: string): number {
  const tokens = estimateTextTokens(selection);
  const lines = lineCount(selection);
  switch (action) {
    case "meaning":
      return 400;
    case "symbols":
      return 600;
    case "character":
      return 500;
    // Count the view description and its evidence separately from the visible prose target.
    case "explain":
      return 2_000;
    case "background":
    case "example":
      return 1_400;
    case "paraphrase":
      return Math.max(300, Math.ceil(tokens * 1.8));
    case "derivation":
      return 1_600;
    case "walkthrough":
      return Math.max(700, Math.min(2_000, lines * 35));
    case "translation":
      return Math.max(400, Math.ceil(tokens * 2.2));
    case "failureAnalysis":
      return 1_200;
  }
}

const ACTION_LANGUAGE: Readonly<Record<Action, OutputSpec["language"]>> = {
  meaning: "reader",
  symbols: "reader",
  character: "reader",
  explain: "reader",
  background: "reader",
  example: "reader",
  paraphrase: "document",
  derivation: "reader",
  walkthrough: "reader",
  translation: "targetCode",
  failureAnalysis: "reader",
};

/** Computes the complete output specification for a selection action. */
export function actionOutputSpec(
  action: Action,
  selection: string,
  options: {
    readonly selectionKind?: SelectionKind;
    readonly characterMatches?: number;
  } = {},
): OutputSpec {
  const form = actionOutputForm(action);
  const language = ACTION_LANGUAGE[action];
  const maxAnswerTokens = actionMaxAnswerTokens(action, selection);
  const units = readingUnits(selection);
  const lines = lineCount(selection);
  switch (action) {
    case "meaning":
      return {
        form,
        language,
        maxAnswerTokens,
        targetWords: 50,
        lengthRange: {
          shape: "1–2 concise sentences (3 max if disambiguating senses)",
          minWords: 30,
          maxWords: 60,
          minCjk: 45,
          maxCjk: 90,
        },
      };
    case "symbols": {
      const symbolGuess = Math.max(
        2,
        Math.min(10, new Set(selection.match(/\\[A-Za-z]+|[A-Za-z]/gu) ?? []).size),
      );
      const maxWords = Math.min(180, Math.max(50, symbolGuess * 20));
      return {
        form,
        language,
        maxAnswerTokens,
        targetWords: 90,
        lengthRange: {
          minWords: Math.max(30, Math.floor(maxWords * 0.5)),
          maxWords,
          minCjk: Math.max(45, Math.floor(maxWords * 0.75)),
          maxCjk: Math.min(260, Math.round(maxWords * 1.5)),
        },
      };
    }
    case "character": {
      const sparse = (options.characterMatches ?? 0) <= 2;
      return {
        form,
        language,
        maxAnswerTokens,
        targetWords: sparse ? 45 : 100,
        lengthRange: sparse
          ? { shape: "1–2 concise sentences", minWords: 30, maxWords: 60, minCjk: 45, maxCjk: 90 }
          : { minWords: 70, maxWords: 130, minCjk: 100, maxCjk: 200 },
      };
    }
    case "explain": {
      const compact = options.selectionKind === "word" || options.selectionKind === "character";
      return { form, language, maxAnswerTokens, targetWords: compact ? 55 : 110 };
    }
    case "background":
      return {
        form,
        language,
        maxAnswerTokens,
        targetWords: 75,
        lengthRange:
          options.selectionKind === "word"
            ? { minWords: 35, maxWords: 70, minCjk: 50, maxCjk: 100 }
            : { minWords: 50, maxWords: 95, minCjk: 70, maxCjk: 145 },
      };
    case "example":
      return {
        form,
        language,
        maxAnswerTokens,
        targetWords: 75,
        lengthRange: { minWords: 45, maxWords: 90, minCjk: 70, maxCjk: 135 },
      };
    case "paraphrase":
    case "translation":
      return { form, language, maxAnswerTokens, targetWords: units };
    case "derivation": {
      const complex =
        selection.includes("\\begin{") || selection.includes("\\\\") || selection.length >= 120;
      return {
        form,
        language,
        maxAnswerTokens,
        targetWords: complex ? 260 : 160,
        lengthRange: complex
          ? { minWords: 160, maxWords: 350, minCjk: 240, maxCjk: 500 }
          : { minWords: 100, maxWords: 220, minCjk: 150, maxCjk: 320 },
      };
    }
    case "walkthrough": {
      if (lines <= 5) {
        return {
          form,
          language,
          maxAnswerTokens,
          targetWords: 75,
          lengthRange: {
            shape: "2–3 concise sentences",
            minWords: 50,
            maxWords: 100,
            minCjk: 75,
            maxCjk: 150,
          },
        };
      }
      if (lines <= 25) {
        return {
          form,
          language,
          maxAnswerTokens,
          targetWords: 170,
          lengthRange: { minWords: 120, maxWords: 220, minCjk: 180, maxCjk: 330 },
        };
      }
      return {
        form,
        language,
        maxAnswerTokens,
        targetWords: 280,
        lengthRange: { minWords: 220, maxWords: 360, minCjk: 330, maxCjk: 540 },
      };
    }
    case "failureAnalysis": {
      const large = lines >= 40;
      return {
        form,
        language,
        maxAnswerTokens,
        targetWords: large ? 210 : 140,
        lengthRange: large
          ? { minWords: 140, maxWords: 280, minCjk: 210, maxCjk: 420 }
          : { minWords: 80, maxWords: 200, minCjk: 120, maxCjk: 300 },
      };
    }
  }
}

// --- Standing Rewrite Rules ---

export function ruleContextProfile(parameters: RuleParameters): ContextProfile {
  return parameters.kind === "gloss" ? "section" : "local";
}

export function ruleMemoryPolicy(parameters: RuleParameters): MemoryPolicy {
  switch (parameters.kind) {
    case "substitution":
      return {
        profileCategories: ["environment"],
        includeEarlierExplanations: false,
        maxOtherTerms: 0,
        maxChapterPauses: 0,
        maxTokens: 4_000,
      };
    case "codeTranslation":
      return {
        profileCategories: ["environment"],
        includeEarlierExplanations: false,
        maxOtherTerms: 0,
        maxChapterPauses: 0,
        maxTokens: 4_000,
      };
    case "gloss":
      return {
        profileCategories: ["knowledge", "style"],
        includeEarlierExplanations: false,
        maxOtherTerms: 0,
        maxChapterPauses: 0,
        maxTokens: 4_000,
      };
    case "alongside":
      return {
        profileCategories: parameters.adaptive ? ["knowledge", "style"] : ["style"],
        includeEarlierExplanations: false,
        maxOtherTerms: 0,
        maxChapterPauses: 0,
        maxTokens: 4_000,
      };
  }
}

export function ruleReasoning(
  parameters: RuleParameters,
  blocks: readonly { readonly text: string }[],
  repairDiagnostic?: string,
): ReasoningLevel {
  if (repairDiagnostic !== undefined) {
    const complexListing = blocks.some(({ text }) => lineCount(text) >= 50);
    const errorLines = repairDiagnostic
      .split(/\r?\n/u)
      .filter((line) => /\berror\b/iu.test(line)).length;
    return complexListing || errorLines >= 2 ? "xhigh" : "high";
  }
  if (parameters.kind === "codeTranslation" && blocks.some(({ text }) => lineCount(text) >= 40)) {
    return "high";
  }
  return "medium";
}

export function ruleMaxAnswerTokens(parameters: RuleParameters, batchInputTokens: number): number {
  switch (parameters.kind) {
    case "substitution":
      return Math.max(800, Math.ceil(batchInputTokens * 1.5));
    case "alongside":
      return Math.max(1_000, Math.ceil(batchInputTokens * 2.0));
    case "gloss":
    case "codeTranslation":
      return Math.max(1_200, Math.ceil(batchInputTokens * 2.2));
  }
}

// --- Conversations ---

export function conversationContextProfile(scope: "passage" | "global"): ContextProfile {
  return scope === "passage" ? "chapterMap" : "globalMap";
}

export function conversationMemoryPolicy(
  scope: "passage" | "global",
  fiction: boolean,
): MemoryPolicy {
  const categories: readonly ProfileEntry["category"][] = fiction
    ? ["knowledge", "style"]
    : ["knowledge", "style", "environment"];
  if (scope === "passage") {
    return {
      profileCategories: categories,
      includeEarlierExplanations: true,
      maxOtherTerms: 25,
      maxChapterPauses: 10,
      maxTokens: 8_000,
    };
  }
  return {
    profileCategories: categories,
    includeEarlierExplanations: false,
    maxOtherTerms: 30,
    maxChapterPauses: 15,
    maxTokens: 12_000,
  };
}

export function conversationBaseReasoning(
  scope: "passage" | "global",
  anchoredBlockType?: LeafBlock["type"],
): ReasoningLevel {
  if (scope === "global") return "high";
  if (anchoredBlockType === "formula" || anchoredBlockType === "codeListing") return "high";
  return "medium";
}

const DEEP_ANALYSIS_HINT =
  /\b(compare|contrast|synthesi[sz]e|critique|prove|derive|outline|across chapters|whole book|architecture)\b|对比|比较|综合|批判|论证|推导|证明|大纲|梳理|全书|跨章/iu;

function isComplexPrompt(message: string): boolean {
  const trimmed = message.trim();
  if (trimmed.length >= 300) return true;
  const questions = (trimmed.match(/[?？]/gu) ?? []).length;
  if (questions >= 2 && trimmed.length >= 120) return true;
  return trimmed.length >= 40 && DEEP_ANALYSIS_HINT.test(trimmed);
}

export function conversationTurnReasoning(
  scope: "passage" | "global",
  message: string,
  anchoredBlockType?: LeafBlock["type"],
): ReasoningLevel {
  const base = conversationBaseReasoning(scope, anchoredBlockType);
  if (!isComplexPrompt(message)) return base;
  return base === "high" && scope === "global" ? "xhigh" : "high";
}

// --- Gate Reviewer & Import Scanner ---

export function reviewerReasoning(itemCount: number, hasComplexQuery: boolean): ReasoningLevel {
  return itemCount >= 5 || hasComplexQuery ? "high" : "medium";
}

export function reviewerMaxAnswerTokens(itemCount: number): number {
  return 200 + 120 * itemCount;
}

export function scannerReasoning(): ReasoningLevel {
  return "medium";
}

export function scannerMaxAnswerTokens(): number {
  return 2_000;
}
