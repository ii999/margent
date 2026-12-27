// The move of a source's patch layer and standing rewrite rules to a new version of the source.
//
// Patches keep their IDs and are relocated by their quoted text. Rules are copied under new IDs,
// so that the records of the new version add to the log and leave the earlier version as it was.
// A rule result moves with its rule when all of its patches re-anchor to one block; its record is
// copied there, and the scheduler computes it again only when the block's input changed. The other
// results leave the new layer, and the patches anchored to them move to the text below.

import { createHash } from "node:crypto";
import {
  applyTransaction,
  arrangedSource,
  rangeMatches,
  childBlocks,
  compose,
  indexLeafBlocks,
  isLeafBlock,
  mapLeafBlocks,
  moveLayer,
  unitBlocks,
  leavesOf,
  type Block,
  type Patch,
  type PatchLayer,
  type SourceVersion,
} from "@margent/document";
import { inRuleScope, type Rule, type RuleScope } from "@margent/protocol";
import { changeTransaction, ruleInput } from "../rules/chain.js";
import { DECISION_LIMIT, type RuleSet, type UnstampedRuleRecord } from "./rule-records.js";

export interface PlannedMove {
  /** The layer of the new version. */
  readonly layer: PatchLayer;
  /** The rule records of the new version, in the order in which they are stamped. */
  readonly records: readonly UnstampedRuleRecord[];
  /** The patches of the new layer that are attached and detached in the new version. */
  readonly reanchored: number;
  readonly detached: number;
  /** The rules of the earlier version whose scope has no counterpart in the new version. */
  readonly rulesLeft: number;
}

export interface MoveInput {
  readonly previous: SourceVersion;
  readonly next: SourceVersion;
  /** The layer of `previous`. */
  readonly layer: PatchLayer;
  readonly ruleSet: RuleSet;
  /**
   * The ID of the copy of a rule, glossary entry, or decision in `next`. It is derived from the
   * original's ID, so every writer that moves the same layer writes the same records.
   */
  readonly copyId?: (kind: "rule" | "entry" | "decision", id: string) => string;
}

/** A version-4 UUID derived from `next`'s ID, the kind of the copy, and the original's ID. */
export function derivedCopyId(versionId: string) {
  return (kind: string, id: string): string => {
    const hex = createHash("sha256").update(`${versionId}\u0000${kind}\u0000${id}`).digest("hex");
    const variant = ((parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
}

function ruleOf(patch: Patch): string | undefined {
  return patch.trigger.kind === "rule" ? patch.trigger.ruleId : undefined;
}

/** The chapter of `next` that holds most of the mapped leaf blocks of each chapter of `previous`. */
function mapChapters(
  previous: SourceVersion,
  next: SourceVersion,
  blocks: ReadonlyMap<string, string>,
): Map<string, string> {
  const chapterOf = new Map<string, string>();
  for (const chapter of next.chapters) collectChapter(chapter.id, chapter.blocks, chapterOf);
  const counts = new Map<string, Map<string, number>>();
  const previousChapters = new Map<string, string>();
  for (const chapter of previous.chapters)
    collectChapter(chapter.id, chapter.blocks, previousChapters);
  for (const [from, to] of blocks) {
    const source = previousChapters.get(from);
    const target = chapterOf.get(to);
    if (source === undefined || target === undefined) continue;
    const byTarget = counts.get(source) ?? new Map<string, number>();
    byTarget.set(target, (byTarget.get(target) ?? 0) + 1);
    counts.set(source, byTarget);
  }
  const mapping = new Map<string, string>();
  for (const [source, byTarget] of counts) {
    let best: [string, number] | undefined;
    for (const entry of byTarget) if (best === undefined || entry[1] > best[1]) best = entry;
    if (best !== undefined) mapping.set(source, best[0]);
  }
  return mapping;
}

function collectChapter(
  chapterId: string,
  blocks: readonly Block[],
  into: Map<string, string>,
): void {
  for (const block of blocks) {
    into.set(block.id, chapterId);
    if (!isLeafBlock(block)) collectChapter(chapterId, childBlocks(block), into);
  }
}

function mapScope(
  scope: RuleScope,
  blocks: ReadonlyMap<string, string>,
  chapters: ReadonlyMap<string, string>,
): RuleScope | undefined {
  switch (scope.kind) {
    case "document":
      return scope;
    case "passages": {
      const blockIds = [...new Set(scope.blockIds.flatMap((id) => blocks.get(id) ?? []))];
      return blockIds.length ? { kind: "passages", blockIds } : undefined;
    }
    case "chapter": {
      const chapterId = chapters.get(scope.chapterId);
      return chapterId === undefined ? undefined : { kind: "chapter", chapterId };
    }
    case "block": {
      const blockId = blocks.get(scope.blockId);
      return blockId === undefined ? undefined : { kind: "block", blockId };
    }
  }
}

/** Plans the move of a source's layer and rules from one version to the next. */
export function planMove({
  previous,
  next,
  layer,
  ruleSet,
  copyId = derivedCopyId(next.id),
}: MoveInput): PlannedMove {
  const blocks = mapLeafBlocks(previous, next);
  const chapters = mapChapters(previous, next, blocks);
  const prevLeaves = indexLeafBlocks(previous);
  const nextLeaves = indexLeafBlocks(next);
  const prevRules = ruleSet.rules.filter((rule) => rule.versionId === previous.id);
  const prevPositions = new Map(prevRules.map((rule, index) => [rule.id, index]));
  const positionOf = (id: string) => prevPositions.get(id);

  // Rules, under new IDs. Rules are ordered by creation time and then by ID, so copies created in
  // the same millisecond are a millisecond apart, in the order of the originals.
  const rules = new Map<string, Rule>();
  let rulesLeft = 0;
  let created = -Infinity;
  for (const rule of prevRules) {
    const scope = mapScope(rule.scope, blocks, chapters);
    if (scope === undefined) {
      rulesLeft += 1;
      continue;
    }
    created = Math.max(rule.createdAt, created + 1);
    rules.set(rule.id, {
      ...rule,
      id: copyId("rule", rule.id),
      versionId: next.id,
      scope,
      createdAt: created,
    });
  }
  const inScopeTarget = (ruleId: string, oldBlockId: string): string | undefined => {
    const copy = rules.get(ruleId);
    const target = blocks.get(oldBlockId);
    if (copy === undefined || target === undefined) return undefined;
    const leaf = nextLeaves.get(target);
    return leaf !== undefined && inRuleScope(leaf, copy.scope) ? target : undefined;
  };
  const sameInput = (
    ruleId: string,
    oldBlockId: string,
    newBlockId: string,
    nextLayer: PatchLayer,
  ): boolean => {
    const prevLeaf = prevLeaves.get(oldBlockId);
    const nextLeaf = nextLeaves.get(newBlockId);
    const position = prevPositions.get(ruleId);
    if (prevLeaf === undefined || nextLeaf === undefined || position === undefined) return false;
    return (
      ruleInput(previous, layer, prevLeaf.block, position, positionOf).text ===
      ruleInput(next, nextLayer, nextLeaf.block, position, positionOf).text
    );
  };
  const results = [...rules.keys()].flatMap((ruleId) => ruleSet.results(previous.id, ruleId));

  // The unpinned results that cannot move: those of rules left behind, those whose block no longer
  // lies in the rule's mapped scope, and those whose patches do not all re-anchor to one block
  // with the same rule input text. Removing one moves the patches on it to the text below, which
  // can change where a result above it lands or what input it sees, so the set grows until stable.
  const ruleSetIds = new Set(prevRules.map((rule) => rule.id));
  const stale = new Set<string>(
    layer.patches
      .filter((patch) => {
        const ruleId = ruleOf(patch);
        return (
          !patch.pinned &&
          ruleId !== undefined &&
          ruleSetIds.has(ruleId) &&
          inScopeTarget(ruleId, patch.anchor.blockId) === undefined
        );
      })
      .map((patch) => patch.id),
  );
  let moved: ReturnType<typeof moveLayer>;
  let base: PatchLayer;
  const landing = new Map<string, string>();
  for (;;) {
    base = withoutPatches(previous, layer, stale);
    moved = moveLayer(base, next);
    landing.clear();
    let grew = false;
    for (const result of results) {
      if (result.outcome !== "modified") continue;
      const found = result.patchIds.map((id) =>
        moved.layer.patches.find((patch) => patch.id === id),
      );
      const patches = found.filter((patch): patch is Patch => patch !== undefined);
      const target = inScopeTarget(result.ruleId, result.blockId);
      // A result moves whole, onto the block in scope whose input text is the text it was computed
      // from, and only while it cites no glossary entry that lost to another writer's.
      if (
        target !== undefined &&
        patches.length > 0 &&
        patches.length === found.length &&
        !result.glossary.some((id) => ruleSet.losingEntries.has(id)) &&
        patches.every(
          (patch) =>
            moved.results.get(patch.id)?.outcome === "reanchored" &&
            patch.anchor.blockId === target,
        ) &&
        sameInput(result.ruleId, result.blockId, target, moved.layer)
      ) {
        landing.set(`${result.ruleId}\u0000${result.blockId}`, target);
        continue;
      }
      for (const patch of patches) {
        if (patch.pinned || stale.has(patch.id)) continue;
        stale.add(patch.id);
        grew = true;
      }
    }
    if (!grew) break;
  }

  // A surviving heading alone cannot establish that an old synopsis covers a revised section.
  // Retain the old result for inspection but leave new text visible and generate a fresh view
  // on request. A reading goal can depend on evidence anywhere in the source.
  const oldPatches = new Map(base.patches.map((item) => [item.id, item]));
  const transfers = base.patches.some((p) => p.operation === "detail" && p.range?.transfers);
  const beforeLayout = transfers ? arrangedSource(previous, base, prevLeaves) : undefined;
  const afterLayout = transfers ? arrangedSource(next, moved.layer, nextLeaves) : undefined;
  const unchangedUnit = (patch: Patch): boolean => {
    if (patch.operation !== "detail") return true;
    const old = oldPatches.get(patch.id);
    if (!old) return false;
    const from = previous.chapters.find(
      ({ id }) => id === prevLeaves.get(old.anchor.blockId)?.chapterId,
    );
    const to = next.chapters.find(
      ({ id }) => id === nextLeaves.get(patch.anchor.blockId)?.chapterId,
    );
    if (!from || !to) return false;
    const checkMembership = patch.scope === "chapter" && patch.range?.transfers;
    if (
      checkMembership &&
      (!beforeLayout ||
        !afterLayout ||
        old.operation !== "detail" ||
        !old.range ||
        !rangeMatches(old.range, (id) => prevLeaves.get(id)?.chapterId, beforeLayout.transfers) ||
        !rangeMatches(patch.range, (id) => nextLeaves.get(id)?.chapterId, afterLayout.transfers))
    )
      return false;
    const a = checkMembership
      ? beforeLayout?.chapters.find((c) => c.id === from.id)?.blocks
      : unitBlocks(from, patch.scope, old.anchor.blockId);
    const b = checkMembership
      ? afterLayout?.chapters.find((c) => c.id === to.id)?.blocks
      : unitBlocks(to, patch.scope, patch.anchor.blockId);
    if (!a || !b) return false;
    const before = [...leavesOf(a)];
    const after = [...leavesOf(b)];
    return (
      before.length === after.length &&
      before.every((leaf, i) => blocks.get(leaf.id) === after[i]?.id)
    );
  };
  // The moved layer, with rule patches naming the copies of their rules.
  const finalLayer: PatchLayer = {
    patches: moved.layer.patches.map((patch) => {
      if (
        patch.trigger.kind === "goal" ||
        patch.operation === "trace" ||
        patch.operation === "overview" ||
        patch.operation === "argument" ||
        !unchangedUnit(patch)
      ) {
        return "points" in patch
          ? { ...patch, enabled: false, previousVersion: true }
          : { ...patch, enabled: false };
      }
      const ruleId = ruleOf(patch);
      const copy = ruleId === undefined ? undefined : rules.get(ruleId);
      return copy === undefined || patch.trigger.kind !== "rule"
        ? patch
        : ({ ...patch, trigger: { ...patch.trigger, ruleId: copy.id } } as Patch);
    }),
  };

  // Rule records: the rules, their results and exclusions, the glossary, and decisions.
  const records: UnstampedRuleRecord[] = [];
  for (const rule of rules.values()) records.push({ kind: "rule", rule });
  const entryIds = new Map<string, string>();
  const glossary: UnstampedRuleRecord[] = [];
  // The glossary belongs to the version: an entry whose rule stays behind still sets the rendering
  // of its term for the rules that moved, and keeps naming the rule that wrote it.
  for (const entry of ruleSet.glossaryEntries(previous.id)) {
    const copy = rules.get(entry.ruleId);
    const id = copyId("entry", entry.id);
    entryIds.set(entry.id, id);
    glossary.push({
      kind: "glossaryEntry",
      id,
      versionId: next.id,
      purpose: entry.purpose,
      term: entry.term,
      rendering: entry.rendering,
      ruleId: copy?.id ?? entry.ruleId,
      blockId: blocks.get(entry.blockId) ?? entry.blockId,
      ...(entry.untrustedContext === undefined ? {} : { untrustedContext: entry.untrustedContext }),
    });
  }
  records.push(...glossary);
  for (const result of results) {
    const copy = rules.get(result.ruleId);
    if (copy === undefined) continue;
    const candidate =
      result.outcome === "modified"
        ? landing.get(`${result.ruleId}\u0000${result.blockId}`)
        : inScopeTarget(result.ruleId, result.blockId);
    const blockId =
      candidate !== undefined &&
      (result.outcome === "modified" ||
        sameInput(result.ruleId, result.blockId, candidate, moved.layer))
        ? candidate
        : undefined;
    if (blockId === undefined || result.glossary.some((id) => ruleSet.losingEntries.has(id)))
      continue;
    records.push({
      kind: "ruleResult",
      ruleId: copy.id,
      versionId: next.id,
      blockId,
      key: result.key,
      outcome: result.outcome,
      patchIds: result.patchIds,
      ...(result.message === undefined ? {} : { message: result.message }),
      glossary: result.glossary.flatMap((id) => {
        const mapped = entryIds.get(id);
        return mapped === undefined ? [] : [mapped];
      }),
    });
  }
  for (const [ruleId, copy] of rules) {
    for (const blockId of ruleSet.exclusions(previous.id, ruleId)) {
      const mapped = inScopeTarget(ruleId, blockId);
      if (mapped !== undefined)
        records.push({
          kind: "ruleExcluded",
          ruleId: copy.id,
          versionId: next.id,
          blockId: mapped,
        });
    }
    // Oldest first, so that their stamps keep their order.
    for (const decision of [...ruleSet.decisions(previous.id, ruleId)]
      .slice(0, DECISION_LIMIT)
      .reverse()) {
      records.push({
        kind: "ruleDecision",
        id: copyId("decision", decision.id),
        versionId: next.id,
        ruleId: copy.id,
        text: decision.text,
        ...(decision.untrustedContext === undefined
          ? {}
          : { untrustedContext: decision.untrustedContext }),
      });
    }
  }

  const states = compose(next, finalLayer).patches;
  let detached = 0;
  for (const patch of finalLayer.patches)
    if (states.get(patch.id)?.status === "detached") detached += 1;
  return {
    layer: finalLayer,
    records,
    reanchored: finalLayer.patches.length - detached,
    detached,
    rulesLeft,
  };
}

/** `layer` without the patches of `remove`, the patches on them moved to the text below. */
function withoutPatches(
  source: SourceVersion,
  layer: PatchLayer,
  remove: ReadonlySet<string>,
): PatchLayer {
  if (remove.size === 0) return layer;
  const transaction = changeTransaction(source, layer, {
    put: [],
    remove: layer.patches.filter((patch) => remove.has(patch.id)),
  });
  const applied = applyTransaction(layer, transaction);
  if (!applied.ok)
    throw new Error(
      `Moving the layer produced a rejected operation: ${applied.error.reason.kind}.`,
    );
  return applied.value.layer;
}
