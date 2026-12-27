import {
  chapterTransfers,
  guideIncludes,
  rangeMatches,
  sameRange,
  sameOmissions,
  sectionMatches,
  type ChapterTransfers,
} from "./reading-range.js";
import { activeLayout, applyLayout } from "./layout.js";
import { leavesOf, sectionsOf, sectionBody } from "./structure.js";
import { indexLeafBlocks, type SourceVersion } from "./model.js";
import type {
  DetailPatch,
  DetailScope,
  ExercisePatch,
  GuidePatch,
  Patch,
  PatchLayer,
} from "./patch.js";
import type { PatchOperation, Transaction } from "./transaction.js";

export interface DetailTarget {
  readonly blockId: string;
  readonly scope: DetailScope;
}

/** A detail belongs to its entire source unit, even while a rewrite changes its wording. */
export function detailsFor(layer: PatchLayer, target: DetailTarget): DetailPatch[] {
  return layer.patches.filter(
    (patch): patch is DetailPatch =>
      patch.operation === "detail" &&
      patch.scope === target.scope &&
      patch.anchor.blockId === target.blockId,
  );
}

export function switchPatches(patches: readonly Patch[], enabled: boolean): PatchOperation[] {
  return patches
    .filter((patch) => patch.enabled !== enabled)
    .map((patch) => ({
      type: "setEnabled",
      patchId: patch.id,
      enabled,
    }));
}

/** Keep both generated levels cached but show only the selected level. */
export function chooseDetail(
  layer: PatchLayer,
  target: DetailTarget,
  chosen?: DetailPatch,
  context?: {
    source: SourceVersion;
    original?: (id: string) => string | undefined;
    transfers?: ChapterTransfers | undefined;
  },
): Transaction {
  const matches = detailsFor(layer, target);
  const index = context && !context.original ? indexLeafBlocks(context.source) : undefined;
  const original = context?.original ?? ((id: string) => index?.get(id)?.chapterId);
  const transfers = context?.transfers;
  const applies = (patch: DetailPatch) => {
    if (!context)
      return (
        !chosen ||
        (sameOmissions(patch.omittedSections, chosen.omittedSections) &&
          (!patch.range || !chosen.range || sameRange(patch.range, chosen.range)))
      );
    if (patch.range) return rangeMatches(patch.range, original, transfers);
    return (
      !patch.omittedSections ||
      sectionMatches(patch.anchor.blockId, patch.omittedSections, transfers)
    );
  };
  const operations = switchPatches(
    matches.filter((patch) => patch.id !== chosen?.id && applies(patch)),
    false,
  );
  // Opening a descendant only affects the folds that contain it in the current layout.
  if (context && target.scope !== "chapter") {
    const owner = original(target.blockId);
    const display = transfers?.owners.get(target.blockId) ?? owner;
    const chapter = context.source.chapters.find((c) => c.id === owner);
    const tree = chapter && sectionsOf(chapter);
    const covering = layer.patches.filter((patch) => {
      if (
        patch.operation !== "detail" ||
        !patch.enabled ||
        patch.level !== "summary" ||
        !applies(patch)
      )
        return false;
      const id = patch.anchor.blockId;
      if (patch.scope === "chapter") return original(id) === display;
      if (patch.scope !== "section" || target.blockId === id) return false;
      const section = tree?.byHeading.get(id);
      if (!chapter || !section) return false;
      const body = sectionBody(chapter.blocks, section, new Set(transfers?.omissions.get(id)));
      for (const leaf of leavesOf(body)) if (leaf.id === target.blockId) return true;
      return false;
    });
    operations.push(...switchPatches(covering, false));
  }
  if (chosen) {
    if (matches.some((patch) => patch.id === chosen.id))
      operations.push(...switchPatches([chosen], true));
    else operations.push({ type: "add", patch: chosen });
  }
  return { operations };
}

export function goalPatches(layer: PatchLayer, id: string): Patch[] {
  return layer.patches.filter(({ trigger }) => trigger.kind === "goal" && trigger.goalId === id);
}

/** A chapter goal only supersedes goals affecting the same chapter. */
export function overlappingGoals(layer: PatchLayer, guide: GuidePatch): Patch[] {
  const targets = new Set((guide.range?.chapters ?? [guide.anchor]).map((a) => a.blockId));
  const previous = new Set(
    layer.patches.flatMap((entry) => {
      if (entry.operation !== "guide" || entry.id === guide.id || entry.trigger.kind !== "goal")
        return [];
      return guide.scope === "document" ||
        entry.scope === "document" ||
        (entry.range?.chapters ?? [entry.anchor]).some((a) => targets.has(a.blockId))
        ? [entry.trigger.goalId]
        : [];
    }),
  );
  return layer.patches.filter(
    (entry) => entry.enabled && entry.trigger.kind === "goal" && previous.has(entry.trigger.goalId),
  );
}

/** Send new arrangements after existing ones even if two devices have different clocks. */
export function arrangementTime(layer: PatchLayer, now: number): number {
  const last = layer.patches.findLast((patch) => patch.kind === "arrangement");
  return last ? Math.max(now, last.createdAt + 1) : now;
}

/** Undoing a guide includes its highlights, summaries and reading-order changes. */
export function toggleReadingPatch(layer: PatchLayer, patch: Patch): Transaction {
  if (patch.operation === "layout" && !patch.enabled) return applyLayout(layer, patch);
  if (patch.operation === "detail") {
    if (patch.enabled) return { operations: switchPatches([patch], false) };
    return chooseDetail(layer, { scope: patch.scope, blockId: patch.anchor.blockId }, patch);
  }
  if (patch.operation === "guide" && patch.trigger.kind === "goal") {
    const group = goalPatches(layer, patch.trigger.goalId);
    const operations = patch.enabled ? [] : switchPatches(overlappingGoals(layer, patch), false);
    operations.push(...switchPatches(group, !patch.enabled));
    return { operations };
  }
  return { operations: [{ type: "setEnabled", patchId: patch.id, enabled: !patch.enabled }] };
}

/** Resolve the profile by reference so edits or removal take effect on the next reading request. */
export function guideProfile(
  layer: PatchLayer,
  leaves: ReadonlyMap<string, { readonly chapterId: string }>,
  chapterId: string | undefined,
  source: SourceVersion,
  blockId?: string,
): readonly string[] | undefined {
  const original = (id: string) => leaves.get(id)?.chapterId;
  const layout = activeLayout(layer);
  const transfers = layout?.moves.length ? chapterTransfers(source, layout, original) : undefined;
  const displayed = (blockId && transfers?.owners.get(blockId)) ?? chapterId;
  const active = layer.patches.findLast(
    (patch) =>
      patch.operation === "guide" &&
      patch.enabled &&
      guideIncludes(patch, displayed, original) &&
      (!patch.range || rangeMatches(patch.range, original, transfers)),
  );
  return active?.operation === "guide" ? active.profileIds : undefined;
}

/** A missed answer returns in ten minutes. Successful recalls graduate from one day to longer intervals. */
export function rateExercise(patch: ExercisePatch, remembered: boolean, now: number): Transaction {
  const intervalDays = !remembered
    ? 0
    : patch.intervalDays === 0
      ? 1
      : patch.intervalDays === 1
        ? 3
        : Math.min(365, patch.intervalDays * 2);
  const dueAt = now + (intervalDays ? intervalDays * 86400000 : 600000);
  return {
    operations: [
      {
        type: "replace",
        expected: patch,
        patch: { ...patch, attempts: patch.attempts + 1, intervalDays, dueAt },
      },
    ],
  };
}
