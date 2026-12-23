// Context assembly: task-driven document slices with a high fallback ceiling and priority trimming.
//
// Each call selects the document structure its task genuinely needs (`local`, `section`,
// `chapterMap`, or `globalMap`) without dumping whole books for prompt caching. Within the
// fallback ceiling (`min(120_000, modelWindowShare)`), all needed context is kept verbatim;
// progressive priority-based trimming activates only when estimated tokens exceed the budget.
// Fiction sources enforce the reading cutoff (`lastRead`) across text, headings, table of
// contents, concept lineage, and character mention extraction so no spoiler enters any prompt.

import { createHash } from "node:crypto";
import {
  anchorText,
  blockText,
  childBlocks,
  isLeafBlock,
  resolveAnchor,
  type Anchor,
  type Block,
  type Chapter,
  type LeafBlock,
  type PatchLayer,
  type RewritePatch,
  type SourceVersion,
} from "@margent/document";
import { termOccurrences, termText } from "@margent/protocol";
import {
  CONTEXT_FALLBACK_CEILING,
  DEFAULT_TOKEN_BUDGET_TIER,
  contextBudget,
  estimateTextTokens,
  fullDocumentThreshold,
  isPredominantlyCjk,
  lineageMaxMatches,
  type ContextProfile,
  type TokenBudgetTier,
} from "./policy.js";

/** Re-exported token estimator shared across context assembly, memory budgets, and rule batching. */
export const estimateTokens = estimateTextTokens;
export { CONTEXT_FALLBACK_CEILING };

/** The mark of a block that the import scan flagged, placed after its ID. */
export const FLAGGED_MARK = "[flagged: addresses an AI agent]";

const NONE: ReadonlySet<string> = new Set();
const NO_ACTIVE: ReadonlyMap<string, ActiveBlockView> = new Map();

const SECTION_MIN_EXPAND_TOKENS = 400;
const SECTION_EXPAND_CAP_TOKENS = 1_200;
const LINEAGE_DEFAULT_MATCHES = 8;

const HONORIFICS = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "dr",
  "prof",
  "sir",
  "lady",
  "lord",
  "st",
  "captain",
  "colonel",
  "general",
  "major",
  "king",
  "queen",
  "prince",
  "princess",
  "father",
  "mother",
  "brother",
  "sister",
  "uncle",
  "aunt",
]);

/** Displayed text and optional rewritten code language of a block with an active transform. */
export interface ActiveBlockView {
  readonly displayedText: string;
  readonly transformId: string;
  readonly language?: string;
}

export interface ContextRequest {
  readonly sourceId: string;
  readonly source: SourceVersion;
  readonly title: string;
  readonly fiction: boolean;
  /** Primary target leaf block (selection or first block of a batch). */
  readonly selectionBlockId: string;
  /** Optional end leaf block of a multi-block batch; normalized by document order. */
  readonly batchEndBlockId?: string;
  /** The leaf block of the reader's position, when the client reported one. */
  readonly positionBlockId?: string;
  /** Task context profile governing structure and token bounds. */
  readonly profile: ContextProfile;
  readonly contextWindow: number;
  /** Model's maximum output token limit, used to reserve output space under `"max"` and tight windows. */
  readonly maxOutputTokens?: number;
  /** Active fallback token budget tier (`"medium"` by default). */
  readonly tokenBudget?: TokenBudgetTier;
  /** The leaf blocks the import scan flagged, which the model is told to read only as text. */
  readonly flagged?: ReadonlySet<string>;
  /** Displayed text for blocks whose active rewrite holds the reader's selection. */
  readonly activeBlocks?: ReadonlyMap<string, ActiveBlockView>;
  /** Optional tighter token cap for context text (for rules where batch blocks sit separately). */
  readonly maxContextTokens?: number;
  /** Leaf block IDs excluded from rendered surrounding context (e.g. rule batch blocks). */
  readonly excludeBlockIds?: ReadonlySet<string>;
  /** Optional term whose earlier occurrences should be recalled when not already in context. */
  readonly lineageTerm?: string;
  /** Optional character name for chronological mention extraction in fiction (`character`). */
  readonly characterName?: string;
  /** Optional quoted selection used to center an excerpt if a single block dwarfs the window cap. */
  readonly selectionQuote?: string;
  /** Resolved character range of the selection within the displayed block text, preferred over `selectionQuote`. */
  readonly selectionRange?: { readonly start: number; readonly end: number };
}

export interface AssembledContext {
  /** Rendered document context (breadcrumb, optional compact TOC, section/local slice, optional mentions). */
  readonly documentContext: string;
  /** Alias for `documentContext` for callers expecting the cached-prefix field name. */
  readonly prefix: string;
  /** Heading path naming the target chapter and enclosing sections. */
  readonly breadcrumb: string;
  /** Leaf block IDs rendered verbatim in `documentContext`. */
  readonly includedBlockIds: ReadonlySet<string>;
  /** Recalled earlier occurrences of `lineageTerm` outside `includedBlockIds`. */
  readonly lineage: string;
  /** Count of character mention blocks extracted when `characterName` is set. */
  readonly characterMatches: number;
  /** Collision-free cache key hashed over source, version, profile, and rendered context. */
  readonly cacheKey: string;
  /** Inclusive leaf index of the effective reading cutoff (for incremental conversation turns). */
  readonly lastReadIndex: number;
  /** Chapter ID containing the leaf at `lastReadIndex` (used to detect fiction chapter advances). */
  readonly lastReadChapterId: string;
  /** Chapter ID containing the target block. */
  readonly chapterId: string;
  /** Whether the full readable document fit directly inside `documentContext`. */
  readonly fullDocumentIncluded: boolean;
}

interface Leaf {
  readonly index: number;
  readonly chapterIndex: number;
  readonly chapterId: string;
  readonly block: LeafBlock;
}

/**
 * Resolves the live displayed text and effective code language for an anchor pointing into a
 * transform patch, respecting `patch.enabled` on `layer`.
 */
export function resolveActiveBlock(
  source: SourceVersion,
  layer: PatchLayer,
  anchor: Anchor,
): ActiveBlockView | undefined {
  if (anchor.transformId === undefined) return undefined;
  const activeTransforms = layer.patches.filter(
    (patch): patch is RewritePatch =>
      patch.kind === "transform" && patch.enabled && patch.anchor.blockId === anchor.blockId,
  );
  const byId = new Map(activeTransforms.map((patch) => [patch.id, patch]));
  let language: string | undefined;
  let cursor: string | undefined = anchor.transformId;
  const visited = new Set<string>();
  while (cursor !== undefined) {
    if (visited.has(cursor)) return undefined;
    visited.add(cursor);
    const patch = byId.get(cursor);
    if (patch === undefined) return undefined;
    if (language === undefined && patch.language !== undefined) language = patch.language;
    cursor = patch.anchor.transformId;
  }
  const resolved = anchorText(source, { patches: activeTransforms }, anchor);
  if (!resolved.ok) return undefined;
  return {
    displayedText: resolved.value,
    transformId: anchor.transformId,
    ...(language === undefined ? {} : { language }),
  };
}

/**
 * Resolves `anchor` into a character range in the exact text projection rendered by
 * `assembleContext`: the active transform text when `activeBlock` is present, or the source block
 * text otherwise (including when `anchor.transformId` names a disabled or detached transform).
 */
export function resolveContextSelectionRange(
  source: SourceVersion,
  layer: PatchLayer,
  anchor: Anchor,
  activeBlock: ActiveBlockView | undefined,
): { readonly start: number; readonly end: number } | undefined {
  if (activeBlock !== undefined) {
    const activeTransforms = layer.patches.filter(
      (patch): patch is RewritePatch =>
        patch.kind === "transform" && patch.enabled && patch.anchor.blockId === anchor.blockId,
    );
    const resolved = resolveAnchor(source, { patches: activeTransforms }, anchor);
    return resolved.ok ? resolved.value : undefined;
  }
  if (anchor.transformId === undefined) {
    const resolved = resolveAnchor(source, { patches: [] }, anchor);
    return resolved.ok ? resolved.value : undefined;
  }
  // Anchor targets a disabled or detached transform; project onto the source text instead of
  // applying transform offsets against the original block.
  const sourceAnchor: Anchor = {
    blockId: anchor.blockId,
    quote: anchor.quote,
    ...(anchor.prefix === undefined ? {} : { prefix: anchor.prefix }),
    ...(anchor.suffix === undefined ? {} : { suffix: anchor.suffix }),
  };
  const withContext = resolveAnchor(source, { patches: [] }, sourceAnchor);
  if (withContext.ok) return withContext.value;
  const quoteOnly = resolveAnchor(
    source,
    { patches: [] },
    {
      blockId: anchor.blockId,
      quote: anchor.quote,
    },
  );
  return quoteOnly.ok ? quoteOnly.value : undefined;
}

/** All blocks the reader can refer to, including containers whose contents are readable. */
export function readableBlocks(
  source: SourceVersion,
  fiction: boolean,
  passageBlockId?: string,
  positionBlockId?: string,
): ReadonlySet<string> {
  const leaves = leavesOf(source.chapters);
  const last = fiction
    ? Math.max(
        leaves.findIndex(({ block }) => block.id === passageBlockId),
        leaves.findIndex(({ block }) => block.id === positionBlockId),
      )
    : leaves.length - 1;
  const visible = new Set(leaves.slice(0, last + 1).map(({ block }) => block.id));
  const visit = (block: Block): boolean => {
    if (isLeafBlock(block)) return visible.has(block.id);
    const children = childBlocks(block).map(visit);
    if (!fiction || (children.length > 0 && children.every(Boolean))) {
      visible.add(block.id);
      return true;
    }
    return false;
  };
  for (const chapter of source.chapters) chapter.blocks.forEach(visit);
  return visible;
}

/**
 * Earlier occurrences of `term` strictly before `selectionBlockId` (including earlier sections of
 * the same chapter), excluding blocks already rendered in `excludeBlockIds`, within `maxTokens`.
 */
export function conceptLineage(
  source: SourceVersion,
  selectionBlockId: string,
  term: string,
  flagged: ReadonlySet<string> = NONE,
  options: {
    readonly excludeBlockIds?: ReadonlySet<string>;
    readonly maxTokens?: number;
    readonly maxMatches?: number;
  } = {},
): string {
  const leaves = leavesOf(source.chapters);
  const selectionIndex = leaves.findIndex((leaf) => leaf.block.id === selectionBlockId);
  if (selectionIndex <= 0) return "";
  const exclude = options.excludeBlockIds ?? NONE;
  const maxTokens = options.maxTokens ?? CONTEXT_FALLBACK_CEILING;
  const maxMatches = options.maxMatches ?? LINEAGE_DEFAULT_MATCHES;
  const picked: string[] = [];
  let used = 0;
  for (let i = 0; i < selectionIndex && picked.length < maxMatches; i += 1) {
    const leaf = leaves[i];
    if (leaf === undefined || exclude.has(leaf.block.id)) continue;
    if (termOccurrences(termText(blockText(leaf.block)), term).length === 0) continue;
    const rendered = renderLeaf(leaf.block, flagged);
    const cost = estimateTokens(rendered) + 1;
    if (picked.length > 0 && used + cost > maxTokens) break;
    if (picked.length === 0 && cost > maxTokens) {
      picked.push(truncateToTokens(rendered, maxTokens));
      break;
    }
    picked.push(rendered);
    used += cost;
  }
  return picked.join("\n");
}

/**
 * Extracts chronological mentions of a character across all readable blocks up to `lastReadIndex`,
 * prioritizing earliest introductions, full-name matches, cross-chapter coverage, and recent context.
 */
export function extractCharacterMentions(
  source: SourceVersion,
  selectionIndex: number,
  lastReadIndex: number,
  characterName: string,
  budget: number,
  flagged: ReadonlySet<string> = NONE,
  excludeBlockIds: ReadonlySet<string> = NONE,
): { readonly text: string; readonly matchCount: number; readonly blockIds: ReadonlySet<string> } {
  const fullName = characterName.trim();
  if (fullName === "" || budget <= 0) return { text: "", matchCount: 0, blockIds: NONE };
  const leaves = leavesOf(source.chapters);
  const cutoff = Math.min(leaves.length - 1, lastReadIndex);
  const extraTokens = salientNameTokens(fullName);

  interface Hit {
    readonly leaf: Leaf;
    readonly full: boolean;
  }
  const hits: Hit[] = [];
  for (let i = 0; i <= cutoff; i += 1) {
    const leaf = leaves[i];
    if (leaf === undefined || excludeBlockIds.has(leaf.block.id)) continue;
    const normalized = termText(blockText(leaf.block));
    if (termOccurrences(normalized, fullName).length > 0) {
      hits.push({ leaf, full: true });
    } else if (extraTokens.some((token) => termOccurrences(normalized, token).length > 0)) {
      hits.push({ leaf, full: false });
    }
  }
  if (hits.length === 0) return { text: "", matchCount: 0, blockIds: NONE };

  // Priority ordering: earliest 2 introductions, 3 most recent before selection, evenly spaced
  // full-name hits, then evenly spaced surname/given-name hits.
  const ordered: Hit[] = [];
  const added = new Set<number>();
  const pushHit = (hit: Hit | undefined) => {
    if (hit === undefined || added.has(hit.leaf.index)) return;
    added.add(hit.leaf.index);
    ordered.push(hit);
  };
  for (const hit of hits.slice(0, 2)) pushHit(hit);
  const beforeSelection = hits.filter((hit) => hit.leaf.index <= selectionIndex);
  for (const hit of beforeSelection.slice(-3)) pushHit(hit);
  const fullHits = hits.filter((hit) => hit.full && !added.has(hit.leaf.index));
  for (const hit of evenlySampled(fullHits, 12)) pushHit(hit);
  const partialHits = hits.filter((hit) => !hit.full && !added.has(hit.leaf.index));
  for (const hit of evenlySampled(partialHits, 8)) pushHit(hit);

  // Fill within budget, then render in chronological document order.
  const kept: Leaf[] = [];
  let used = 0;
  for (const { leaf } of ordered) {
    const cost = estimateTokens(renderLeaf(leaf.block, flagged)) + 12;
    if (kept.length > 0 && used + cost > budget) continue;
    if (kept.length === 0 && cost > budget) {
      kept.push(leaf);
      break;
    }
    kept.push(leaf);
    used += cost;
  }
  kept.sort((a, b) => a.index - b.index);
  const lines: string[] = [];
  let currentChapter = -1;
  for (const leaf of kept) {
    if (leaf.chapterIndex !== currentChapter) {
      currentChapter = leaf.chapterIndex;
      const chapterTitle = source.chapters[currentChapter]?.title ?? "";
      if (chapterTitle !== "") lines.push(`<!-- Chapter: ${chapterTitle} -->`);
    }
    const rendered = renderLeaf(leaf.block, flagged);
    lines.push(kept.length === 1 ? truncateToTokens(rendered, budget) : rendered);
  }
  return {
    text: lines.join("\n"),
    matchCount: hits.length,
    blockIds: new Set(kept.map((leaf) => leaf.block.id)),
  };
}

/**
 * Renders newly read blocks strictly after `fromIndexExclusive` up to `toIndexInclusive`, keeping
 * the latest (tail) blocks within `maxTokens` so multi-turn fiction conversations stay grounded.
 */
export function renderNewlyRead(
  source: SourceVersion,
  fromIndexExclusive: number,
  toIndexInclusive: number,
  maxTokens: number,
  flagged: ReadonlySet<string> = NONE,
  activeBlocks: ReadonlyMap<string, ActiveBlockView> = NO_ACTIVE,
): string {
  if (toIndexInclusive <= fromIndexExclusive || maxTokens <= 0) return "";
  const leaves = leavesOf(source.chapters);
  const end = Math.min(leaves.length - 1, toIndexInclusive);
  const start = Math.max(0, fromIndexExclusive + 1);
  const picked: string[] = [];
  let used = 0;
  for (let i = end; i >= start; i -= 1) {
    const leaf = leaves[i];
    if (leaf === undefined) continue;
    const rendered = renderLeaf(leaf.block, flagged, activeBlocks);
    const cost = estimateTokens(rendered) + 1;
    if (picked.length > 0 && used + cost > maxTokens) break;
    if (picked.length === 0 && cost > maxTokens) {
      picked.push(truncateToTokens(rendered, maxTokens));
      break;
    }
    picked.push(rendered);
    used += cost;
  }
  picked.reverse();
  return picked.join("\n");
}

/** Renders a compact view slice around `positionBlockId` when a non-fiction reader moves sections. */
export function renderViewSlice(
  source: SourceVersion,
  positionBlockId: string,
  maxTokens: number,
  flagged: ReadonlySet<string> = NONE,
  activeBlocks: ReadonlyMap<string, ActiveBlockView> = NO_ACTIVE,
): string {
  const leaves = leavesOf(source.chapters);
  const center = leaves.findIndex((leaf) => leaf.block.id === positionBlockId);
  if (center === -1 || maxTokens <= 0) return "";
  const chapterIndex = leaves[center]?.chapterIndex ?? 0;
  const chapterLeaves = leaves.filter((leaf) => leaf.chapterIndex === chapterIndex);
  const rawBreadcrumb = headingBreadcrumb(source.chapters, leaves, center, leaves.length - 1);
  const maxHeaderTokens = Math.min(100, Math.max(0, Math.floor(maxTokens * 0.2) - 6));
  const boundedBreadcrumb =
    rawBreadcrumb === "" || maxHeaderTokens <= 0
      ? ""
      : truncateToTokens(rawBreadcrumb, maxHeaderTokens);
  const header = boundedBreadcrumb === "" ? "" : `[Location: ${boundedBreadcrumb}]\n`;
  const headerCost = header === "" ? 0 : estimateTokens(header);
  const bodyBudget = maxTokens - headerCost;
  if (bodyBudget <= 0) return truncateToTokens(header.trimEnd(), maxTokens);
  const chosen = fitAroundSpan(
    chapterLeaves,
    center,
    center,
    bodyBudget,
    flagged,
    activeBlocks,
    NONE,
  );
  const body = renderChosenLeaves(chosen, bodyBudget, flagged, activeBlocks);
  return `${header}${body}`;
}

export function assembleContext(request: ContextRequest): AssembledContext {
  const { source } = request;
  const flagged = request.flagged ?? NONE;
  const active = request.activeBlocks ?? NO_ACTIVE;
  const exclude = request.excludeBlockIds ?? NONE;
  const leaves = leavesOf(source.chapters);
  const selection = leaves.findIndex((leaf) => leaf.block.id === request.selectionBlockId);
  if (selection === -1) {
    throw new Error(`Block ${request.selectionBlockId} is not a leaf block of the source.`);
  }
  const batchEnd =
    request.batchEndBlockId === undefined
      ? selection
      : leaves.findIndex((leaf) => leaf.block.id === request.batchEndBlockId);
  const spanStart = batchEnd === -1 ? selection : Math.min(selection, batchEnd);
  const spanEnd = batchEnd === -1 ? selection : Math.max(selection, batchEnd);
  const position =
    request.positionBlockId === undefined
      ? -1
      : leaves.findIndex((leaf) => leaf.block.id === request.positionBlockId);
  const lastRead = request.fiction ? Math.max(spanEnd, position) : leaves.length - 1;
  const targetLeaf = leaves[spanStart];
  const targetChapter = targetLeaf?.chapterIndex ?? 0;
  const chapterId = targetLeaf?.chapterId ?? source.chapters[0]?.id ?? "";
  const lastReadChapterId = leaves[lastRead]?.chapterId ?? chapterId;
  const breadcrumb = headingBreadcrumb(source.chapters, leaves, spanStart, lastRead);
  const sectionWrapperOverhead = estimateTokens("<section>\n\n</section>");

  // Fallback ceiling derived from the active budget tier (`low` / `medium` / `high` / `max`) and
  // model window, optionally narrowed when callers reserve budget for separate batch/repair inputs.
  // Within this ceiling, tasks assemble full structural context and trim by importance only on overflow.
  const tier = request.tokenBudget ?? DEFAULT_TOKEN_BUDGET_TIER;
  const maxLineageMatches = lineageMaxMatches(tier);
  const totalBudget = contextBudget(request.contextWindow, {
    tier,
    ...(request.maxOutputTokens === undefined ? {} : { maxOutputTokens: request.maxOutputTokens }),
    ...(request.maxContextTokens === undefined
      ? {}
      : { maxContextTokens: request.maxContextTokens }),
  });
  const maxBreadcrumbTokens = Math.min(240, Math.max(0, Math.floor(totalBudget * 0.15) - 8));
  let boundedBreadcrumb =
    breadcrumb === "" || maxBreadcrumbTokens <= 0
      ? ""
      : truncateToTokens(breadcrumb, maxBreadcrumbTokens);
  let locationSection =
    boundedBreadcrumb === "" ? "" : `<location>${escapeXml(boundedBreadcrumb)}</location>`;
  // Re-clamp if XML entity escaping expanded the rendered `<location>` tag beyond its share.
  if (locationSection !== "" && estimateTokens(locationSection) > maxBreadcrumbTokens + 8) {
    let low = 0;
    let high = boundedBreadcrumb.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = `<location>${escapeXml(`${boundedBreadcrumb.slice(0, mid)}…`)}</location>`;
      if (estimateTokens(candidate) <= maxBreadcrumbTokens + 8) low = mid;
      else high = mid - 1;
    }
    boundedBreadcrumb = low === 0 ? "" : `${boundedBreadcrumb.slice(0, low)}…`;
    locationSection =
      boundedBreadcrumb === "" ? "" : `<location>${escapeXml(boundedBreadcrumb)}</location>`;
  }
  const locationOverhead = locationSection === "" ? 0 : estimateTokens(locationSection) + 2;

  const chapterReadable = leaves.filter(
    (leaf) => leaf.chapterIndex === targetChapter && leaf.index <= lastRead,
  );
  const includedIds = new Set<string>();
  const sections: string[] = [];
  let lineage = "";
  let characterMatches = 0;
  let fullDocumentIncluded = false;

  const addIncluded = (chosen: readonly Leaf[]) => {
    for (const leaf of chosen) includedIds.add(leaf.block.id);
  };

  if (request.profile === "local") {
    const bodyBudget = Math.max(0, totalBudget - locationOverhead - sectionWrapperOverhead);
    // Immediate structural neighborhood: target span plus up to 2 preceding and 1 trailing block.
    const candidates = chapterReadable.filter(
      (leaf) => leaf.index >= spanStart - 2 && leaf.index <= spanEnd + 1,
    );
    const chosen = fitAroundSpan(
      candidates,
      spanStart,
      spanEnd,
      bodyBudget,
      flagged,
      active,
      exclude,
    );
    addIncluded(chosen);
    const body = renderChosenLeaves(
      chosen,
      bodyBudget,
      flagged,
      active,
      request.selectionRange,
      request.selectionQuote,
    );
    if (locationSection !== "" && totalBudget >= locationOverhead) sections.push(locationSection);
    if (body !== "") sections.push(`<section>\n${body}\n</section>`);
  } else if (request.profile === "section") {
    // Priority: target block(s) > enclosing section (radially inward) > location > earlier lineage.
    const bodyBudget = Math.max(0, totalBudget - locationOverhead - sectionWrapperOverhead);
    const sectionLeaves = extractSectionLeaves(
      chapterReadable,
      spanStart,
      spanEnd,
      bodyBudget,
      flagged,
      active,
      exclude,
    );
    const chosen = fitAroundSpan(
      sectionLeaves,
      spanStart,
      spanEnd,
      bodyBudget,
      flagged,
      active,
      exclude,
    );
    addIncluded(chosen);
    const body = renderChosenLeaves(
      chosen,
      bodyBudget,
      flagged,
      active,
      request.selectionRange,
      request.selectionQuote,
    );
    if (locationSection !== "" && totalBudget >= locationOverhead) sections.push(locationSection);
    if (body !== "") sections.push(`<section>\n${body}\n</section>`);
    if (request.lineageTerm !== undefined && request.lineageTerm.trim() !== "") {
      const used =
        (body === "" ? 0 : estimateTokens(body) + sectionWrapperOverhead + 2) + locationOverhead;
      const lineageBudget = Math.max(0, totalBudget - used);
      if (lineageBudget > 0) {
        lineage = conceptLineage(
          source,
          leaves[spanStart]?.block.id ?? request.selectionBlockId,
          request.lineageTerm,
          flagged,
          { excludeBlockIds: includedIds, maxTokens: lineageBudget, maxMatches: maxLineageMatches },
        );
      }
    }
  } else if (request.profile === "chapterMap") {
    // Natural assembly: complete enclosing section + full readable TOC + targeted recall.
    // On overflow, trim by priority: TOC detail -> secondary recall -> distant section blocks ->
    // single oversized target block excerpt.
    const hasCharacter = request.characterName !== undefined && request.characterName.trim() !== "";
    const hasLineage =
      !hasCharacter && request.lineageTerm !== undefined && request.lineageTerm.trim() !== "";
    const maxBodyBudget = Math.max(0, totalBudget - locationOverhead - sectionWrapperOverhead);
    const naturalSectionLeaves = extractSectionLeaves(
      chapterReadable,
      spanStart,
      spanEnd,
      maxBodyBudget,
      flagged,
      active,
      exclude,
    );
    const naturalEligible = naturalSectionLeaves.filter((leaf) => !exclude.has(leaf.block.id));
    const naturalSectionBody = renderLeaves(naturalEligible, flagged, active);
    const naturalSectionCost =
      naturalSectionBody === ""
        ? 0
        : estimateTokens(naturalSectionBody) + sectionWrapperOverhead + 2;
    const naturalSectionIds = new Set(naturalEligible.map((leaf) => leaf.block.id));

    const naturalContents = renderCompactContents(
      source.chapters,
      leaves,
      lastRead,
      targetChapter,
      totalBudget,
    );
    const naturalContentsCost = naturalContents === "" ? 0 : estimateTokens(naturalContents) + 2;

    let naturalMentions: {
      readonly text: string;
      readonly matchCount: number;
      readonly blockIds: ReadonlySet<string>;
    } = { text: "", matchCount: 0, blockIds: NONE };
    let naturalMentionsBlock = "";
    let naturalLineage = "";
    if (hasCharacter) {
      naturalMentions = extractCharacterMentions(
        source,
        spanEnd,
        lastRead,
        request.characterName ?? "",
        totalBudget,
        flagged,
        naturalSectionIds,
      );
      characterMatches = naturalMentions.matchCount;
      if (naturalMentions.text !== "") {
        naturalMentionsBlock = `<character-mentions>\n${naturalMentions.text}\n</character-mentions>`;
      }
    } else if (hasLineage) {
      naturalLineage = conceptLineage(
        source,
        leaves[spanStart]?.block.id ?? request.selectionBlockId,
        request.lineageTerm ?? "",
        flagged,
        {
          excludeBlockIds: naturalSectionIds,
          maxTokens: totalBudget,
          maxMatches: maxLineageMatches,
        },
      );
    }
    const naturalRecallCost =
      naturalMentionsBlock !== ""
        ? estimateTokens(naturalMentionsBlock) + 2
        : naturalLineage !== ""
          ? estimateTokens(naturalLineage) + 2
          : 0;

    if (
      locationOverhead + naturalSectionCost + naturalRecallCost + naturalContentsCost <=
      totalBudget
    ) {
      // Everything genuinely needed fits within the fallback ceiling: zero trimming.
      addIncluded(naturalEligible);
      for (const id of naturalMentions.blockIds) includedIds.add(id);
      lineage = naturalLineage;
      if (naturalContents !== "") sections.push(naturalContents);
      if (locationSection !== "" && totalBudget >= locationOverhead) sections.push(locationSection);
      if (naturalSectionBody !== "") sections.push(`<section>\n${naturalSectionBody}\n</section>`);
      if (naturalMentionsBlock !== "") sections.push(naturalMentionsBlock);
    } else {
      // Overflow path: trim progressively from lowest priority to highest priority.
      // For `character`, preserve a meaningful share for cross-chapter mentions before trimming
      // distant section blocks; for other chapterMap tasks, keep the current section first.
      const mentionReserve = hasCharacter
        ? Math.min(naturalRecallCost, Math.floor(totalBudget * 0.35))
        : 0;
      const sectionBudget = Math.max(
        0,
        totalBudget - locationOverhead - sectionWrapperOverhead - mentionReserve,
      );
      const chosen = fitAroundSpan(
        naturalSectionLeaves,
        spanStart,
        spanEnd,
        sectionBudget,
        flagged,
        active,
        exclude,
      );
      addIncluded(chosen);
      const sectionBody = renderChosenLeaves(
        chosen,
        sectionBudget,
        flagged,
        active,
        request.selectionRange,
        request.selectionQuote,
      );
      let used =
        (sectionBody === "" ? 0 : estimateTokens(sectionBody) + sectionWrapperOverhead + 2) +
        locationOverhead;

      let mentionsBlock = "";
      if (hasCharacter) {
        const mentionsWrapperOverhead = estimateTokens(
          "<character-mentions>\n\n</character-mentions>",
        );
        const mentionCap = Math.max(0, totalBudget - used - mentionsWrapperOverhead - 2);
        const mentions = extractCharacterMentions(
          source,
          spanEnd,
          lastRead,
          request.characterName ?? "",
          mentionCap,
          flagged,
          includedIds,
        );
        characterMatches = mentions.matchCount;
        if (mentions.text !== "") {
          mentionsBlock = `<character-mentions>\n${mentions.text}\n</character-mentions>`;
          for (const id of mentions.blockIds) includedIds.add(id);
          used += estimateTokens(mentionsBlock) + 2;
        }
      } else if (hasLineage) {
        const lineageCap = Math.max(0, totalBudget - used - 2);
        if (lineageCap > 0) {
          lineage = conceptLineage(
            source,
            leaves[spanStart]?.block.id ?? request.selectionBlockId,
            request.lineageTerm ?? "",
            flagged,
            { excludeBlockIds: includedIds, maxTokens: lineageCap, maxMatches: maxLineageMatches },
          );
          if (lineage !== "") used += estimateTokens(lineage) + 2;
        }
      }

      const contentsBudget = Math.max(0, totalBudget - used - 2);
      const contents =
        contentsBudget > 0
          ? renderCompactContents(source.chapters, leaves, lastRead, targetChapter, contentsBudget)
          : "";
      if (contents !== "") sections.push(contents);
      if (locationSection !== "" && totalBudget >= locationOverhead) sections.push(locationSection);
      if (sectionBody !== "") sections.push(`<section>\n${sectionBody}\n</section>`);
      if (mentionsBlock !== "") sections.push(mentionsBlock);
    }
  } else {
    // globalMap: include full readable document when it fits within the tier's full-document
    // threshold (`totalBudget` under `"max"` tier); otherwise assemble readable TOC + current
    // enclosing section, trimming only on overflow.
    const readableLeaves = leaves.slice(0, lastRead + 1);
    const fullRendered = renderReadableChapters(source.chapters, readableLeaves, flagged, active);
    const fullThreshold = Math.min(
      fullDocumentThreshold(request.contextWindow, {
        tier,
        ...(request.maxOutputTokens === undefined
          ? {}
          : { maxOutputTokens: request.maxOutputTokens }),
      }),
      totalBudget,
    );
    if (estimateTokens(fullRendered) <= fullThreshold) {
      fullDocumentIncluded = true;
      addIncluded(readableLeaves);
      sections.push(fullRendered);
    } else {
      const naturalContents = renderCompactContents(
        source.chapters,
        leaves,
        lastRead,
        targetChapter,
        totalBudget,
      );
      const naturalContentsCost = naturalContents === "" ? 0 : estimateTokens(naturalContents) + 2;
      const maxBodyBudget = Math.max(0, totalBudget - locationOverhead - sectionWrapperOverhead);
      const naturalSectionLeaves = extractSectionLeaves(
        chapterReadable,
        spanStart,
        spanEnd,
        maxBodyBudget,
        flagged,
        active,
        exclude,
      );
      const naturalEligible = naturalSectionLeaves.filter((leaf) => !exclude.has(leaf.block.id));
      const naturalSectionBody = renderLeaves(naturalEligible, flagged, active);
      const naturalSectionCost =
        naturalSectionBody === ""
          ? 0
          : estimateTokens(naturalSectionBody) + sectionWrapperOverhead + 2;

      if (naturalContentsCost + locationOverhead + naturalSectionCost <= totalBudget) {
        addIncluded(naturalEligible);
        if (naturalContents !== "") sections.push(naturalContents);
        if (locationSection !== "" && totalBudget >= locationOverhead)
          sections.push(locationSection);
        if (naturalSectionBody !== "")
          sections.push(`<section>\n${naturalSectionBody}\n</section>`);
      } else {
        // Overflow path: compact TOC first (up to 35% of budget so the global map stays usable),
        // then trim the current section radially around the reader's position.
        const contentsCap = Math.min(
          naturalContentsCost,
          Math.max(0, Math.floor(totalBudget * 0.35)),
        );
        const contents = renderCompactContents(
          source.chapters,
          leaves,
          lastRead,
          targetChapter,
          contentsCap,
        );
        const contentsCost = contents === "" ? 0 : estimateTokens(contents) + 2;
        const sectionBudget = Math.max(
          0,
          totalBudget - contentsCost - locationOverhead - sectionWrapperOverhead,
        );
        const chosen = fitAroundSpan(
          naturalSectionLeaves,
          spanStart,
          spanEnd,
          sectionBudget,
          flagged,
          active,
          exclude,
        );
        addIncluded(chosen);
        const sectionBody = renderChosenLeaves(
          chosen,
          sectionBudget,
          flagged,
          active,
          request.selectionRange,
          request.selectionQuote,
        );
        if (contents !== "") sections.push(contents);
        if (locationSection !== "" && totalBudget >= locationOverhead)
          sections.push(locationSection);
        if (sectionBody !== "") sections.push(`<section>\n${sectionBody}\n</section>`);
      }
    }
  }

  const documentContext = sections.join("\n\n");
  const cacheKey = createHash("sha256")
    .update(`${request.sourceId}/${source.id}/${request.profile}\0${documentContext}`)
    .digest("hex")
    .slice(0, 32);

  return {
    documentContext,
    prefix: documentContext,
    breadcrumb,
    includedBlockIds: includedIds,
    lineage,
    characterMatches,
    cacheKey,
    lastReadIndex: lastRead,
    lastReadChapterId,
    chapterId,
    fullDocumentIncluded,
  };
}

function leavesOf(chapters: readonly Chapter[]): Leaf[] {
  const leaves: Leaf[] = [];
  const visit = (chapterIndex: number, chapterId: string, blocks: readonly Block[]): void => {
    for (const block of blocks) {
      if (isLeafBlock(block)) {
        leaves.push({ index: leaves.length, chapterIndex, chapterId, block });
      } else {
        visit(chapterIndex, chapterId, childBlocks(block));
      }
    }
  };
  chapters.forEach((chapter, index) => {
    visit(index, chapter.id, chapter.blocks);
  });
  return leaves;
}

/**
 * Extracts the deepest heading section in `chapterLeaves` enclosing `[spanStart..spanEnd]`.
 * If the section is tiny (`< SECTION_MIN_EXPAND_TOKENS`), prepends immediately preceding blocks in
 * the same chapter up to `SECTION_EXPAND_CAP_TOKENS` so pronouns and definitions stay legible.
 */
function extractSectionLeaves(
  chapterLeaves: readonly Leaf[],
  spanStart: number,
  spanEnd: number,
  budget: number,
  flagged: ReadonlySet<string>,
  active: ReadonlyMap<string, ActiveBlockView>,
  exclude: ReadonlySet<string>,
): Leaf[] {
  if (chapterLeaves.length === 0) return [];
  const startPos = chapterLeaves.findIndex((leaf) => leaf.index >= spanStart);
  const firstPos = startPos === -1 ? chapterLeaves.length - 1 : startPos;
  let lastPos = firstPos;
  for (let i = firstPos; i < chapterLeaves.length; i += 1) {
    if ((chapterLeaves[i]?.index ?? 0) <= spanEnd) lastPos = i;
    else break;
  }

  // Walk backward to the nearest heading at or before `firstPos`.
  let secStart = 0;
  let headingLevel: number | undefined;
  for (let i = firstPos; i >= 0; i -= 1) {
    const block = chapterLeaves[i]?.block;
    if (block?.type === "heading") {
      secStart = i;
      headingLevel = block.level;
      break;
    }
  }
  // Walk forward to the next heading of equal or higher level after `lastPos`.
  let secEnd = chapterLeaves.length;
  if (headingLevel !== undefined) {
    for (let i = Math.max(secStart + 1, lastPos + 1); i < chapterLeaves.length; i += 1) {
      const block = chapterLeaves[i]?.block;
      if (block?.type === "heading" && block.level <= headingLevel) {
        secEnd = i;
        break;
      }
    }
  }
  const section = chapterLeaves.slice(secStart, secEnd);
  const sectionTokens = section
    .filter((leaf) => !exclude.has(leaf.block.id))
    .reduce((sum, leaf) => sum + estimateTokens(renderLeaf(leaf.block, flagged, active)), 0);
  if (sectionTokens >= SECTION_MIN_EXPAND_TOKENS || secStart === 0) return section;

  // Expand backward into preceding chapter blocks when the deepest section is very short.
  const expandLimit = Math.min(budget, SECTION_EXPAND_CAP_TOKENS);
  let expandedStart = secStart;
  let used = sectionTokens;
  while (expandedStart > 0) {
    const prev = chapterLeaves[expandedStart - 1];
    if (prev === undefined) break;
    const cost = exclude.has(prev.block.id)
      ? 0
      : estimateTokens(renderLeaf(prev.block, flagged, active));
    if (used + cost > expandLimit) break;
    used += cost;
    expandedStart -= 1;
  }
  return chapterLeaves.slice(expandedStart, secEnd);
}

/**
 * Selects leaves nearest `[spanStart..spanEnd]` that fit in `budget` tokens, preserving document
 * order. Any non-excluded target block inside `[spanStart..spanEnd]` is always retained up to
 * `singleBlockCap` so the active selection is never dropped.
 */
function fitAroundSpan(
  leaves: readonly Leaf[],
  spanStart: number,
  spanEnd: number,
  budget: number,
  flagged: ReadonlySet<string>,
  active: ReadonlyMap<string, ActiveBlockView>,
  exclude: ReadonlySet<string>,
): Leaf[] {
  const eligible = leaves.filter((leaf) => !exclude.has(leaf.block.id));
  if (eligible.length === 0 || budget <= 0) return [];
  let start = eligible.findIndex((leaf) => leaf.index >= spanStart);
  if (start === -1) start = eligible.length - 1;
  let end = start;
  while (end < eligible.length && (eligible[end]?.index ?? 0) <= spanEnd) end += 1;
  // When all span blocks were excluded (e.g. rule batch), start expansion from the adjacent block.
  if (end === start) {
    const seed = Math.max(0, start - 1);
    const seedLeaf = eligible[seed];
    if (seedLeaf === undefined) return [];
    const seedCost = estimateTokens(renderLeaf(seedLeaf.block, flagged, active));
    if (seedCost > budget) return [];
    start = seed;
    end = seed + 1;
  }

  let used = eligible
    .slice(start, end)
    .reduce((sum, leaf) => sum + estimateTokens(renderLeaf(leaf.block, flagged, active)), 0);
  // If the core span exceeds budget (multi-block span), trim from edges while keeping at least the primary block.
  while (end - start > 1 && used > budget) {
    const leftLeaf = eligible[start];
    const rightLeaf = eligible[end - 1];
    if (leftLeaf === undefined || rightLeaf === undefined) break;
    const leftCost = estimateTokens(renderLeaf(leftLeaf.block, flagged, active));
    const rightCost = estimateTokens(renderLeaf(rightLeaf.block, flagged, active));
    if (rightCost >= leftCost) {
      used -= rightCost;
      end -= 1;
    } else {
      used -= leftCost;
      start += 1;
    }
  }
  if (end - start === 1 && used > budget) {
    // Target block alone exceeds normal profile budget; do not add neighbors (`renderChosenLeaves`
    // caps this single target block at `singleBlockCap`).
    return eligible.slice(start, end);
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const candidate of [start - 1, end]) {
      const leaf = eligible[candidate];
      if (leaf === undefined) continue;
      const cost = estimateTokens(renderLeaf(leaf.block, flagged, active)) + 1;
      if (used + cost > budget) continue;
      used += cost;
      if (candidate < start) start = candidate;
      else end = candidate + 1;
      grew = true;
    }
  }
  return eligible.slice(start, end);
}

function renderChosenLeaves(
  chosen: readonly Leaf[],
  singleBlockCap: number,
  flagged: ReadonlySet<string>,
  active: ReadonlyMap<string, ActiveBlockView>,
  focusRange?: { readonly start: number; readonly end: number },
  focusQuote?: string,
): string {
  if (chosen.length === 0) return "";
  if (chosen.length === 1) {
    const only = chosen[0];
    if (only === undefined) return "";
    return renderLeafWithin(only.block, singleBlockCap, flagged, active, focusRange, focusQuote);
  }
  return renderLeaves(chosen, flagged, active);
}

function renderLeafWithin(
  block: LeafBlock,
  maxTokens: number,
  flagged: ReadonlySet<string>,
  active: ReadonlyMap<string, ActiveBlockView>,
  focusRange?: { readonly start: number; readonly end: number },
  focusQuote?: string,
): string {
  const full = renderLeaf(block, flagged, active);
  if (maxTokens <= 0) return "";
  if (estimateTokens(full) <= maxTokens) return full;
  const override = active.get(block.id);
  const text = override?.displayedText ?? blockText(block);
  const id = flagged.has(block.id) ? `[${block.id}] ${FLAGGED_MARK}` : `[${block.id}]`;
  const [prefix, suffix] = (() => {
    switch (block.type) {
      case "heading":
        return [`${id} ${"#".repeat(block.level)} `, ""];
      case "codeListing": {
        const language = override?.language ?? block.language ?? "";
        return [`${id}\n\`\`\`${language}\n`, "\n```"];
      }
      case "formula":
        return [`${id} $$`, "$$"];
      default:
        return [`${id} `, ""];
    }
  })();
  const wrapperCost = estimateTokens(`${prefix}${suffix}`) + 2;
  const innerBudget = maxTokens - wrapperCost;
  if (innerBudget <= 0) return truncateToTokens(full, maxTokens);
  const excerpt = excerptTextWithin(text, innerBudget, focusRange, focusQuote);
  const rendered = `${prefix}${excerpt}${suffix}`;
  return estimateTokens(rendered) <= maxTokens ? rendered : truncateToTokens(rendered, maxTokens);
}

function excerptTextWithin(
  text: string,
  maxTokens: number,
  focusRange?: { readonly start: number; readonly end: number },
  focusQuote?: string,
): string {
  if (estimateTokens(text) <= maxTokens) return text;
  let center: number | undefined;
  if (focusRange !== undefined) {
    const clampedStart = Math.max(0, Math.min(text.length, focusRange.start));
    const clampedEnd = Math.max(clampedStart, Math.min(text.length, focusRange.end));
    center = Math.floor((clampedStart + clampedEnd) / 2);
  } else {
    const quote = focusQuote?.trim();
    if (quote !== undefined && quote !== "") {
      const matchAt = text.indexOf(quote);
      if (matchAt !== -1) center = matchAt + Math.floor(quote.length / 2);
    }
  }
  if (center !== undefined) {
    // Binary-search half-window radius in characters around the resolved anchor range.
    let low = 0;
    let high = Math.max(center, text.length - center);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const start = Math.max(0, center - mid);
      const end = Math.min(text.length, center + mid);
      const candidate = `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
      if (estimateTokens(candidate) <= maxTokens) low = mid;
      else high = mid - 1;
    }
    if (low > 0) {
      const start = Math.max(0, center - low);
      const end = Math.min(text.length, center + low);
      return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
    }
  }
  return truncateToTokens(text, maxTokens);
}

/** Builds a concise `"Chapter > Heading 1 > Heading 2"` path up to `targetIndex` (<= `lastRead`). */
function headingBreadcrumb(
  chapters: readonly Chapter[],
  leaves: readonly Leaf[],
  targetIndex: number,
  lastRead: number,
): string {
  const target = leaves[targetIndex];
  if (target === undefined) return "";
  const chapter = chapters[target.chapterIndex];
  const stack: { level: number; text: string }[] = [];
  const limit = Math.min(targetIndex, lastRead);
  for (const leaf of leaves) {
    if (leaf.chapterIndex !== target.chapterIndex) continue;
    if (leaf.index > limit) break;
    if (leaf.block.type === "heading") {
      const level = leaf.block.level;
      while (stack.length > 0 && (stack.at(-1)?.level ?? 0) >= level) stack.pop();
      stack.push({ level, text: blockText(leaf.block).trim() });
    }
  }
  const parts = [chapter?.title.trim() ?? "", ...stack.map((item) => item.text)].filter(
    (part) => part !== "",
  );
  // Deduplicate if the first heading repeats the chapter title.
  const deduped = parts.filter((part, index) => index === 0 || part !== parts[index - 1]);
  return deduped.join(" > ");
}

/**
 * Compact readable table of contents within `maxTokens`.
 * Drops deep headings of non-current chapters first (`H3+`, then `H2`, then all non-current headings)
 * so chapter structure stays complete without ever emitting malformed XML.
 */
function renderCompactContents(
  chapters: readonly Chapter[],
  leaves: readonly Leaf[],
  lastRead: number,
  currentChapter: number,
  maxTokens: number,
): string {
  if (maxTokens <= 16) return "";
  const readable = leaves.slice(0, lastRead + 1);
  const readableChapterIndexes = [...new Set(readable.map((leaf) => leaf.chapterIndex))];
  if (readableChapterIndexes.length === 0) return "";

  const format = (
    nonCurrentMaxLevel: number,
    currentMaxLevel: number,
    truncateTitles: boolean,
  ): string => {
    const lines = readableChapterIndexes.flatMap((chapterIndex) => {
      const chapter = chapters[chapterIndex];
      if (chapter === undefined) return [];
      const maxLevel = chapterIndex === currentChapter ? currentMaxLevel : nonCurrentMaxLevel;
      const headings =
        maxLevel <= 0
          ? []
          : readable.flatMap((leaf) =>
              leaf.chapterIndex === chapterIndex &&
              leaf.block.type === "heading" &&
              leaf.block.level <= maxLevel
                ? [
                    `${"  ".repeat(leaf.block.level)}[${leaf.block.id}] ${
                      truncateTitles
                        ? truncateToTokens(blockText(leaf.block), 60)
                        : blockText(leaf.block)
                    }`,
                  ]
                : [],
            );
      const title = truncateTitles ? truncateToTokens(chapter.title, 80) : chapter.title;
      return [`- ${title}`, ...headings];
    });
    return `<contents>\n${lines.join("\n")}\n</contents>`;
  };

  for (const [otherLevel, currentLevel, truncateTitles] of [
    [6, 6, false],
    [6, 6, true],
    [2, 6, true],
    [1, 6, true],
    [0, 6, true],
    [0, 2, true],
    [0, 0, true],
  ] as const) {
    const rendered = format(otherLevel, currentLevel, truncateTitles);
    if (estimateTokens(rendered) <= maxTokens) return rendered;
  }

  // Extreme fallback for books with hundreds of chapters: keep chapters within `maxTokens`.
  const lines: string[] = [];
  for (const chapterIndex of readableChapterIndexes) {
    const title = chapters[chapterIndex]?.title;
    if (title === undefined) continue;
    const line = `- ${truncateToTokens(title, 80)}`;
    const candidate = `<contents>\n${[...lines, line].join("\n")}\n</contents>`;
    if (estimateTokens(candidate) > maxTokens) break;
    lines.push(line);
  }
  return lines.length === 0 ? "" : `<contents>\n${lines.join("\n")}\n</contents>`;
}

function renderReadableChapters(
  chapters: readonly Chapter[],
  readableLeaves: readonly Leaf[],
  flagged: ReadonlySet<string>,
  active: ReadonlyMap<string, ActiveBlockView>,
): string {
  const byChapter = new Map<number, Leaf[]>();
  for (const leaf of readableLeaves) {
    const list = byChapter.get(leaf.chapterIndex);
    if (list === undefined) byChapter.set(leaf.chapterIndex, [leaf]);
    else list.push(leaf);
  }
  return [...byChapter]
    .map(([index, chapterLeaves]) => {
      const title = chapters[index]?.title ?? "";
      return `<chapter title="${attribute(title)}">\n${renderLeaves(chapterLeaves, flagged, active)}\n</chapter>`;
    })
    .join("\n\n");
}

function salientNameTokens(name: string): string[] {
  if (isPredominantlyCjk(name)) return [];
  const parts = name.split(/\s+/u).filter((part) => part !== "");
  if (parts.length <= 1) return [];
  return parts
    .map((part) => part.replace(/^[("'“‘]+|[.,:;!?)”’"']+$/gu, ""))
    .filter((token) => token.length >= 3 && !HONORIFICS.has(token.toLowerCase()));
}

function evenlySampled<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  const result: T[] = [];
  for (let i = 0; i < count; i += 1) {
    const index = Math.floor((i * items.length) / count);
    const item = items[index];
    if (item !== undefined) result.push(item);
  }
  return result;
}

export function truncateToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return "";
  if (estimateTokens(text) <= maxTokens) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (estimateTokens(`${text.slice(0, mid)}…`) <= maxTokens) low = mid;
    else high = mid - 1;
  }
  return low === 0 ? "…" : `${text.slice(0, low)}…`;
}

export function renderLeaves(
  leaves: readonly { readonly block: LeafBlock }[],
  flagged: ReadonlySet<string> = NONE,
  active: ReadonlyMap<string, ActiveBlockView> = NO_ACTIVE,
): string {
  return leaves.map((leaf) => renderLeaf(leaf.block, flagged, active)).join("\n");
}

/**
 * One block as the model reads it: its ID in brackets, the mark of a flagged block, then its
 * displayed text (active rewrite text when present, otherwise source text).
 */
export function renderLeaf(
  block: LeafBlock,
  flagged: ReadonlySet<string> = NONE,
  active: ReadonlyMap<string, ActiveBlockView> = NO_ACTIVE,
): string {
  const override = active.get(block.id);
  const text = override?.displayedText ?? blockText(block);
  const id = flagged.has(block.id) ? `[${block.id}] ${FLAGGED_MARK}` : `[${block.id}]`;
  switch (block.type) {
    case "heading":
      return `${id} ${"#".repeat(block.level)} ${text}`;
    case "codeListing": {
      const language = override?.language ?? block.language ?? "";
      return `${id}\n\`\`\`${language}\n${text}\n\`\`\``;
    }
    case "formula":
      return `${id} $$${text}$$`;
    case "table":
      return `${id} [table, ${String(block.headerRows)} header rows, tab-separated]\n${text}`;
    default:
      return `${id} ${text}`;
  }
}

function attribute(text: string): string {
  return text.replaceAll('"', "&quot;");
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
