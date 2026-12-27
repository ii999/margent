import type { ChapterOutline } from "./arrangement.js";
import { blockText, indexLeafBlocks, type IndexedBlock, type SourceVersion } from "./model.js";
import type { Anchor, GuidePatch, LayoutPatch, ReadingRange } from "./patch.js";
import { blockAnchor, chapterOrderAnchor, leavesOf } from "./structure.js";

type Owner = (id: string) => string | undefined;
export interface ChapterTransfers {
  /** Only blocks whose displayed chapter differs from their source. */
  readonly owners: ReadonlyMap<string, string>;
  /** Each ancestor loses the independently placed subtree, up to the nearest moved root. */
  readonly omissions: ReadonlyMap<string, readonly string[]>;
  readonly headings: readonly { id: string; from: string; to: string }[];
}

/** A heading starts a run of source leaves. Moving a parent moves every run
 * in its subtree unless that child has an explicit destination of its own.
 * The navigation outline has enough information to do this without loading text. */
export function chapterTransfers(
  source: SourceVersion,
  layout: LayoutPatch | undefined,
  original: Owner,
  outline?: readonly ChapterOutline[],
): ChapterTransfers {
  const owners = new Map<string, string>();
  const omissions = new Map<string, string[]>();
  const headings: { id: string; from: string; to: string }[] = [];
  if (!layout?.moves.length) return { owners, headings, omissions };
  const destinations = new Map<string, string>();
  const affected = new Set<string>();
  for (const move of layout.moves) {
    const from = original(move.section.blockId),
      to = original(move.destination.blockId);
    if (!from || !to) continue;
    destinations.set(move.section.blockId, to);
    affected.add(from);
  }
  const loaded = new Map(source.chapters.map((c) => [c.id, c]));
  for (const entry of outline ?? source.chapters) {
    const from = entry.id;
    if (!affected.has(from)) continue;
    const chapter = loaded.get(from);
    const levels = new Map<string, number>();
    const titled = new Set<string>();
    if (chapter) {
      for (const block of chapter.blocks)
        if (block.type === "heading") {
          levels.set(block.id, block.level);
          if (blockText(block).trim()) titled.add(block.id);
        }
    } else if ("headings" in entry) {
      for (const h of entry.headings ?? [])
        if (!h.nested) {
          levels.set(h.blockId, h.level);
          if (h.text.trim()) titled.add(h.blockId);
        }
    }
    const stack: { id: string; level: number; to: string | undefined }[] = [];
    const ids = chapter
      ? Array.from(leavesOf(chapter.blocks), (leaf) => leaf.id)
      : "blockIds" in entry
        ? entry.blockIds
        : [];
    for (const id of ids) {
      const level = levels.get(id);
      if (level !== undefined) {
        while ((stack.at(-1)?.level ?? 0) >= level) stack.pop();
        const destination = destinations.get(id);
        if (destination) {
          for (let i = stack.length - 1; i >= 0; i--) {
            const parent = stack[i];
            if (!parent) break;
            const list = omissions.get(parent.id) ?? [];
            list.push(id);
            omissions.set(parent.id, list);
            if (destinations.has(parent.id)) break;
          }
        }
        stack.push({ id, level, to: destination ?? stack.at(-1)?.to });
      }
      const to = stack.at(-1)?.to;
      if (!to) continue;
      owners.set(id, to);
      if (titled.has(id)) headings.push({ id, from, to });
    }
  }
  return { owners, headings, omissions };
}

export function sectionMatches(
  heading: string,
  omitted: readonly Anchor[],
  transfers?: ChapterTransfers,
): boolean {
  const actual = transfers?.omissions.get(heading) ?? [];
  return actual.length === omitted.length && omitted.every((a, i) => a.blockId === actual[i]);
}

export function sameOmissions(a: readonly Anchor[] | undefined, b: readonly Anchor[] | undefined) {
  const left = a ?? [],
    right = b ?? [];
  return (
    left.length === right.length && left.every((anchor, i) => anchor.blockId === right[i]?.blockId)
  );
}

export function rangeChapters(range: ReadingRange, original: Owner): Set<string> {
  return new Set(range.chapters.flatMap((a) => original(a.blockId) ?? []));
}

/** Only crossing the boundary of the selection changes the material it covers. */
function crossing(ids: ReadonlySet<string>, transfers?: ChapterTransfers) {
  return transfers?.headings.filter((h) => ids.has(h.from) !== ids.has(h.to)) ?? [];
}

export function captureRange(
  source: SourceVersion,
  ids: ReadonlySet<string>,
  transfers?: ChapterTransfers,
  leaves: ReadonlyMap<string, IndexedBlock> = indexLeafBlocks(source),
): ReadingRange {
  const chapters = source.chapters.flatMap((chapter) =>
    ids.has(chapter.id) ? (chapterOrderAnchor(chapter) ?? []) : [],
  );
  const changed: Anchor[] = [];
  for (const { id } of crossing(ids, transfers)) {
    const leaf = leaves.get(id);
    const anchor = leaf && blockAnchor(leaf.block);
    if (!anchor) throw new Error("A transferred heading has no source anchor.");
    changed.push(anchor);
  }
  return { chapters, ...(changed.length && { transfers: changed }) };
}

export function rangeMatches(
  range: ReadingRange,
  original: Owner,
  transfers?: ChapterTransfers,
): boolean {
  const selected = rangeChapters(range, original);
  if (!selected.size || selected.size !== range.chapters.length) return false;
  const expected = new Set(range.transfers?.map((a) => a.blockId));
  const actual = crossing(selected, transfers);
  return expected.size === actual.length && actual.every((h) => expected.has(h.id));
}

export function sameRange(a: ReadingRange | undefined, b: ReadingRange | undefined) {
  if (!a || !b) return a === b;
  const same = (left: readonly Anchor[], right: readonly Anchor[]) => {
    const ids = new Set(left.map((r) => r.blockId));
    return left.length === right.length && right.every((r) => ids.has(r.blockId));
  };
  return same(a.chapters, b.chapters) && same(a.transfers ?? [], b.transfers ?? []);
}

export function guideIncludes(
  guide: GuidePatch,
  chapterId: string | undefined,
  original: Owner,
): boolean {
  if (guide.scope === "document") return true;
  if (!chapterId) return false;
  return (guide.range?.chapters ?? [guide.anchor]).some((a) => original(a.blockId) === chapterId);
}
