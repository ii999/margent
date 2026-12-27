import {
  chapterTransfers,
  rangeChapters,
  rangeMatches,
  sectionMatches,
  type ChapterTransfers,
} from "./reading-range.js";
import { layoutTargets } from "./layout.js";
import { resolveQuote } from "./chain.js";
import type { PatchState } from "./compose.js";
import {
  blockText,
  indexLeafBlocks,
  type IndexedBlock,
  type Block,
  type Chapter,
  type HeadingLevel,
  type Inline,
  type InsertedBlock,
  type SourceVersion,
} from "./model.js";
import { blockWithOrigin } from "./origin.js";
import {
  patchOrigin,
  pointReferences,
  type Anchor,
  type ArrangementPatch,
  type Composed,
  type DetailPatch,
  type GuidePatch,
  type TracePatch,
  type ArgumentPatch,
  type OverviewPatch,
  type OrderTarget,
  type OrderSequence,
  type LayoutPatch,
  type PatchLayer,
} from "./patch.js";
import {
  chapterAnchor,
  chapterOrderAnchor,
  chapterTitleLength,
  leavesOf,
  permute,
  reorderTargets,
  sectionsOf,
  sectionBody,
  type Section,
} from "./structure.js";

type Content = DetailPatch | GuidePatch | TracePatch | ArgumentPatch | OverviewPatch;

export function arrangementId(id: string): string {
  return `arrangement:${id}`;
}

/** A fold describes the hidden unit. Its heading identifies the unit but is not evidence. */
export function isGuideFold(patch: Content): boolean {
  return patch.operation === "detail" && patch.level === "summary" && patch.trigger.kind === "goal";
}

/** Generated text is plain text with local, numbered evidence links. */
export function readingBlock(patch: Content): InsertedBlock {
  const id = arrangementId(patch.id);
  let number = 0;
  return {
    type: "callout",
    id,
    blocks: patch.points.map((point, index) => ({
      id: `${id}.${String(index)}`,
      type: "paragraph",
      content: [
        { type: "text", text: point.text },
        ...(isGuideFold(patch) ? [] : pointReferences(point)).flatMap((reference): Inline[] => [
          { type: "text", text: " " },
          {
            type: "link",
            target: { kind: "location", blockId: reference.blockId },
            children: [{ type: "text", text: `[${String(++number)}]` }],
          },
        ]),
      ],
    })),
  };
}

export function arrangementBlock(patch: Content): Block<Composed> {
  return blockWithOrigin(readingBlock(patch), patchOrigin(patch));
}

export interface ChapterOutline {
  readonly id: string;
  readonly blockIds: readonly string[];
  readonly firstTextBlockId?: string;
  readonly imageStart?: { readonly blockId: string; readonly asset: string };
  readonly characters?: number;
  readonly headings?: readonly {
    readonly blockId: string;
    readonly level: HeadingLevel;
    readonly text: string;
    readonly nested?: true;
  }[];
}

export interface Arrangement {
  /** Includes unloaded chapters when the reader is composing a window of the source. */
  readonly chapterOrder: readonly string[];
  /** Maps hidden source leaves to the summary that stands in for them. */
  readonly hiddenBy: ReadonlyMap<string, string>;
  /** Source headings in reading order, including those currently folded away. */
  readonly headingOrder: ReadonlyMap<string, readonly string[]>;
  /** Additional source bodies needed to display sections moved into each chapter. */
  readonly dependencies?: ReadonlyMap<string, readonly string[]>;
  readonly chapterGroups?: ReadonlyMap<string, string>;
  readonly transfers?: ChapterTransfers;
  /** Results kept in the layer while a different set of source runs is in the chapter. */
  readonly inactiveRanges?: ReadonlySet<string>;
}

type Segment = { readonly blocks: readonly Block[] } | { readonly patch: Content };
interface ProjectedChapter {
  readonly chapter: Chapter;
  readonly segments: readonly Segment[];
}
interface Projection extends Arrangement {
  readonly chapters: readonly ProjectedChapter[];
  readonly paragraphs: ReadonlyMap<string, DetailPatch>;
  readonly inactiveGoals: ReadonlySet<string>;
}

interface Composition {
  readonly source: SourceVersion;
  readonly outline?: readonly ChapterOutline[] | undefined;
  readonly index: ReadonlyMap<string, IndexedBlock>;
  readonly states: Map<string, PatchState>;
  readonly patches: readonly ArrangementPatch[];
  readonly reveal?: string | undefined;
  readonly isOn: (patch: ArrangementPatch) => boolean;
}

/**
 * Resolve against the source tree first, then project sibling order and detail independently.
 * A summary conceals its entire subtree, without deleting child arrangements or annotations.
 * The latest enabled detail wins for a given scope and target.
 */
export function arrange({
  source,
  outline,
  index,
  states,
  patches,
  isOn,
  reveal,
}: Composition): Projection {
  const owners = new Map<string, string>();
  if (outline) {
    for (const chapter of outline) for (const id of chapter.blockIds) owners.set(id, chapter.id);
  }
  const navigation = new Map(outline?.map((chapter) => [chapter.id, chapter]));
  const chapters = new Map(source.chapters.map((chapter) => [chapter.id, chapter]));
  const trees = new Map(source.chapters.map((chapter) => [chapter.id, sectionsOf(chapter)]));
  // An unloaded section can still be moved in the table of contents. Build its
  // sibling tree from the outline, without fetching the chapter body.
  for (const patch of patches) {
    const targets =
      patch.operation === "layout"
        ? layoutTargets(patch)
        : patch.operation === "reorder" && patch.scope === "section"
          ? [patch.anchor]
          : [];
    for (const target of targets) {
      const id = owners.get(target.blockId);
      if (!id || trees.has(id)) continue;
      const headings = navigation.get(id)?.headings;
      if (!headings) continue;
      trees.set(
        id,
        sectionsOf({
          id,
          title: "",
          blocks: headings
            .filter((heading) => !heading.nested)
            .map((heading) => ({
              type: "heading",
              id: heading.blockId,
              level: heading.level,
              content: [{ type: "text", text: heading.text }],
            })),
        }),
      );
    }
  }
  const order = new Map<readonly Section[], readonly Section[]>();
  const dependencies = new Map<string, string[]>();
  const chapterGroups = new Map<string, string>();
  const moved = new Set<string>();
  interface Incoming {
    from: string;
    section: Section;
  }
  const incoming = new Map<string, Incoming[]>();
  const beforeHeading = new Map<string, Incoming[]>();
  const hiddenBy = new Map<string, string>();
  const headingOrder = new Map<string, string[]>();
  let chapterOrder: readonly string[] = (outline ?? source.chapters).map((chapter) => chapter.id);
  const details = new Map<string, DetailPatch>();
  const guides = new Map<string, GuidePatch>();
  const spanningGuides: GuidePatch[] = [];
  const inactiveRanges = new Set<string>();
  const inactiveGoals = new Set<string>();
  const original = (id: string) => index.get(id)?.chapterId ?? owners.get(id);
  let transfers: ChapterTransfers | undefined;
  const displayedOwner = (id: string) => transfers?.owners.get(id) ?? original(id);
  const protectedByGuide = new Map<string, number>();
  const owner = (anchor: Anchor) => original(anchor.blockId);
  const resolves = (anchor: OrderTarget): boolean => {
    if (anchor.transformId !== undefined) return false;
    const id = owner(anchor);
    const block = index.get(anchor.blockId);
    if (anchor.figureAsset !== undefined) {
      if (anchor.quote !== "" || !id) return false;
      const chapter = chapters.get(id);
      const image = navigation.get(id)?.imageStart;
      return chapter
        ? block?.block.type === "figure" && block.block.asset === anchor.figureAsset
        : image?.blockId === anchor.blockId && image.asset === anchor.figureAsset;
    }
    return (
      id !== undefined &&
      (!chapters.has(id) ||
        (block !== undefined && resolveQuote(block.text, anchor.blockId, anchor).ok))
    );
  };
  const chapterTarget = (anchor: OrderTarget) => {
    const id = owner(anchor);
    if (!id) return false;
    const chapter = chapters.get(id);
    if (anchor.figureAsset !== undefined) {
      return !chapter || chapterOrderAnchor(chapter)?.blockId === anchor.blockId;
    }
    const entry = navigation.get(id);
    if (!chapter && (entry?.imageStart || entry?.characters === 0)) return false;
    const first = chapter ? chapterAnchor(chapter)?.blockId : entry?.firstTextBlockId;
    return first === undefined ? !chapter : first === anchor.blockId;
  };
  const applyOrder = (sequence: OrderSequence, enabled: boolean): boolean => {
    const targets = reorderTargets(sequence);
    if (!targets.every(resolves)) return false;
    if (sequence.scope === "chapter") {
      if (!targets.every(chapterTarget)) return false;
      const ids = targets.flatMap((anchor) => owner(anchor) ?? []);
      const next = permute(chapterOrder, ids);
      if (!next) return false;
      if (enabled) chapterOrder = next;
    } else {
      const chapterId = owner(sequence.anchor);
      if (!chapterId || targets.some((anchor) => owner(anchor) !== chapterId)) return false;
      const tree = trees.get(chapterId);
      if (!tree) return !chapters.has(chapterId);
      const siblings = tree.siblings.get(sequence.anchor.blockId);
      if (!siblings) return false;
      const requested = targets.flatMap((anchor) => tree.byHeading.get(anchor.blockId) ?? []);
      if (requested.length !== targets.length) return false;
      const next = permute(order.get(siblings) ?? siblings, requested);
      if (!next) return false;
      if (enabled) order.set(siblings, next);
    }
    return true;
  };
  const validLayout = (layout: LayoutPatch): boolean => {
    if (
      !layoutTargets(layout).every(resolves) ||
      !layout.orders.every((order) => applyOrder(order, false))
    )
      return false;
    const grouped = new Set<string>();
    for (const group of layout.groups) {
      for (const target of group.chapters) {
        const id = owner(target);
        if (!id || !chapterTarget(target) || grouped.has(id)) return false;
        grouped.add(id);
      }
    }
    const sections = new Set(layout.moves.map((m) => m.section.blockId));
    if (sections.size !== layout.moves.length) return false;
    const checked = new Set<string>();
    for (const { section, destination, before } of layout.moves) {
      const from = owner(section);
      if (!from || owner(destination) === from || !chapterTarget(destination)) return false;
      const tree = trees.get(from);
      const node = tree?.byHeading.get(section.blockId);
      if (!node || !tree) return false;
      if (!checked.has(from)) {
        const first = chapters.get(from)?.blocks[0]?.id ?? navigation.get(from)?.blockIds[0];
        if (
          tree.roots[0]?.heading.id === first &&
          tree.roots.every((root) => sections.has(root.heading.id))
        )
          return false;
        checked.add(from);
      }
      if (before) {
        const to = owner(destination);
        const target = to && trees.get(to);
        const next = target && target.byHeading.get(before.blockId);
        if (!target || !next || owner(before) !== to) return false;
        // A placement cannot point into a subtree that itself leaves this chapter.
        for (const moving of sections) {
          const ancestor = target.byHeading.get(moving);
          if (ancestor && next.start >= ancestor.start && next.start < ancestor.end) return false;
        }
      }
    }
    return true;
  };
  const layout = patches.findLast((p): p is LayoutPatch => p.operation === "layout" && isOn(p));
  const apply = (patch: ArrangementPatch, chapterId: string): boolean => {
    const { blockId } = patch.anchor;
    const chapter = chapters.get(chapterId);
    const tree = trees.get(chapterId);
    if (patch.operation === "reorder") return applyOrder(patch, isOn(patch));
    if (patch.operation === "layout") {
      if (!validLayout(patch)) return false;
      if (layout !== patch) return true;
      for (const sequence of patch.orders) applyOrder(sequence, true);
      for (const group of patch.groups)
        for (const target of group.chapters) {
          const id = owner(target);
          if (id) chapterGroups.set(id, group.name);
        }
      for (const move of patch.moves) {
        const from = owner(move.section);
        const to = owner(move.destination);
        const section = from && trees.get(from)?.byHeading.get(move.section.blockId);
        if (!section || !from || !to) continue;
        moved.add(move.section.blockId);
        const sources = dependencies.get(to) ?? [];
        if (!sources.includes(from)) sources.push(from);
        dependencies.set(to, sources);
        const placements = move.before ? beforeHeading : incoming;
        const slot = move.before?.blockId ?? to;
        const incomingSections = placements.get(slot) ?? [];
        incomingSections.push({ from, section });
        placements.set(slot, incomingSections);
      }
      if (patch.moves.length) transfers = chapterTransfers(source, patch, original, outline);
      return true;
    }
    if (
      patch.range &&
      (!patch.range.chapters.every((a) => resolves(a) && chapterTarget(a)) ||
        patch.range.transfers?.some((a) => !resolves(a)) ||
        (patch.scope === "chapter" &&
          (patch.range.chapters.length !== 1 ||
            patch.range.chapters[0]?.blockId !== patch.anchor.blockId)) ||
        (patch.scope !== "chapter" && patch.scope !== "chapters"))
    )
      return false;
    const references = patch.points.flatMap(pointReferences);
    if (!references.length || !references.every(resolves)) return false;
    if (patch.operation === "guide") {
      if (!chapterTarget(patch.anchor)) return false;
      if (
        patch.path?.steps.some((step) => {
          const point = patch.points[step.point];
          return (
            !point ||
            !resolves(step.from) ||
            !resolves(step.to) ||
            owner(step.from) !== owner(point.reference) ||
            owner(step.to) !== owner(point.reference) ||
            displayedOwner(step.from.blockId) !== displayedOwner(point.reference.blockId) ||
            displayedOwner(step.to.blockId) !== displayedOwner(point.reference.blockId)
          );
        })
      )
        return false;
      if (patch.scope === "chapters" && !patch.range) return false;
      const allowed = patch.range ? rangeChapters(patch.range, original) : new Set([chapterId]);
      if (
        patch.scope !== "document" &&
        (!allowed.has(chapterId) ||
          references.some(
            (ref) => !allowed.has((patch.range ? displayedOwner(ref.blockId) : owner(ref)) ?? ""),
          ))
      )
        return false;
      if (isOn(patch)) {
        if (patch.scope !== "chapter") spanningGuides.push(patch);
        else guides.set(chapterId, patch);
      }
      return true;
    }
    if (
      chapter &&
      (patch.scope === "chapter"
        ? !chapterTarget(patch.anchor)
        : patch.scope === "section"
          ? !tree?.byHeading.has(blockId)
          : index.get(blockId)?.block.type !== "paragraph")
    )
      return false;
    if (
      references.some(
        (reference) =>
          (patch.range ? displayedOwner(reference.blockId) : owner(reference)) !== chapterId ||
          (patch.scope === "paragraph" && reference.blockId !== blockId),
      )
    )
      return false;
    if (chapter && patch.scope === "section") {
      const section = tree?.byHeading.get(blockId);
      if (!section) return false;
      const members = new Set(
        [
          ...leavesOf(
            sectionBody(chapter.blocks, section, patch.omittedSections ? moved : undefined),
          ),
        ].map(({ id }) => id),
      );
      if (references.some((reference) => !members.has(reference.blockId))) return false;
    }
    if (isOn(patch)) {
      const key = patch.scope + ":" + blockId;
      const previous = details.get(key);
      if (previous) states.set(previous.id, { status: "off" });
      details.set(key, patch);
    }
    return true;
  };
  // A saved layout establishes a base. Later manual moves operate on its slots.
  if (layout) {
    const id = owner(layout.anchor);
    states.set(
      layout.id,
      id && resolves(layout.anchor) && apply(layout, id)
        ? { status: "arranged", blockId: layout.anchor.blockId }
        : { status: "detached", reason: { kind: "invalidArrangement" } },
    );
  }
  for (const patch of patches) {
    if (patch.operation === "detail" && patch.omittedSections) {
      if (patch.scope !== "section" || patch.omittedSections.some((a) => !resolves(a))) {
        states.set(patch.id, { status: "detached", reason: { kind: "invalidArrangement" } });
        continue;
      }
      if (!sectionMatches(patch.anchor.blockId, patch.omittedSections, transfers))
        inactiveRanges.add(patch.id);
    }
    if (!("range" in patch)) continue;
    if (
      patch.range.chapters.some((a) => !original(a.blockId)) ||
      patch.range.transfers?.some((a) => !original(a.blockId))
    )
      continue;
    if (rangeMatches(patch.range, original, transfers)) continue;
    inactiveRanges.add(patch.id);
    if (patch.operation === "guide" && patch.trigger.kind === "goal")
      inactiveGoals.add(patch.trigger.goalId);
  }
  // The canonical start can itself be a heading that has moved elsewhere.
  const displayedStart = (id: string) => {
    const chapter = chapters.get(id),
      entry = navigation.get(id);
    if (!chapter && (entry?.imageStart || entry?.characters === 0)) return;
    const first = chapter
      ? chapterAnchor(chapter)?.blockId
      : (entry?.firstTextBlockId ?? entry?.blockIds[0]);
    if (!first || !transfers?.owners.has(first)) return first;
    if (chapter) {
      for (const leaf of leavesOf(chapter.blocks))
        if (!transfers.owners.has(leaf.id) && blockText(leaf).trim()) return leaf.id;
    }
    return entry?.blockIds.find((blockId) => !transfers?.owners.has(blockId));
  };
  for (const patch of patches) {
    if (patch === layout || states.get(patch.id)?.status === "detached") continue;
    if (
      inactiveRanges.has(patch.id) ||
      (patch.trigger.kind === "goal" && inactiveGoals.has(patch.trigger.goalId))
    ) {
      states.set(patch.id, { status: "off" });
      continue;
    }
    const id = owner(patch.anchor);
    if (!id || !resolves(patch.anchor) || !apply(patch, id)) {
      states.set(patch.id, { status: "detached", reason: { kind: "invalidArrangement" } });
    } else {
      states.set(
        patch.id,
        isOn(patch) && (patch.operation !== "layout" || layout === patch)
          ? {
              status: "arranged",
              blockId:
                (patch.operation === "guide" || patch.operation === "detail") &&
                patch.scope === "chapter"
                  ? (displayedStart(id) ?? patch.anchor.blockId)
                  : patch.anchor.blockId,
            }
          : { status: "off" },
      );
    }
  }
  // A document goal travels with the start of the reading order, while its
  // citations and stored anchor keep referring to the original source.
  for (const bookGuide of spanningGuides) {
    const allowed = bookGuide.range && rangeChapters(bookGuide.range, original);
    for (const id of chapterOrder) {
      if (allowed && !allowed.has(id)) continue;
      const blockId = displayedStart(id);
      if (!blockId) continue;
      guides.set(id, bookGuide);
      states.set(bookGuide.id, { status: "arranged", blockId });
      break;
    }
  }
  for (const guide of guides.values()) {
    for (const reference of guide.points.flatMap(pointReferences))
      protectedByGuide.set(reference.blockId, guide.createdAt);
  }
  const shouldReveal = (id: string, detail: DetailPatch) =>
    id === reveal || (protectedByGuide.get(id) ?? -Infinity) > detail.createdAt;
  // Build the complete outline before projecting the loaded bodies. A moved subtree is
  // emitted exactly once, even when it lives outside the current reading window.
  for (const [id, tree] of trees) {
    const headings: string[] = [];
    const walk = (nodes: readonly Section[]) => {
      for (const node of order.get(nodes) ?? nodes) {
        if (moved.has(node.heading.id)) continue;
        for (const { section } of beforeHeading.get(node.heading.id) ?? []) {
          headings.push(section.heading.id);
          walk(section.children);
        }
        headings.push(node.heading.id);
        walk(node.children);
      }
    };
    walk(tree.roots);
    for (const { section } of incoming.get(id) ?? []) {
      headings.push(section.heading.id);
      walk(section.children);
    }
    headingOrder.set(id, headings);
  }
  function project(chapter: Chapter): ProjectedChapter {
    const { blocks } = chapter;
    const tree = trees.get(chapter.id);
    const segments: Segment[] = [];
    const guide = guides.get(chapter.id);
    if (guide) segments.push({ patch: guide });
    let chapterFold: string | undefined;
    const visit = (
      body: readonly Block[],
      start: number,
      end: number,
      children: readonly Section[],
      detail: DetailPatch | undefined,
      concealedBy?: string,
    ) => {
      if (detail?.level === "summary" && (reveal !== undefined || protectedByGuide.size > 0)) {
        const matches = (id: string) => detail !== undefined && shouldReveal(id, detail);
        const open =
          detail.scope === "chapter" && detail.range
            ? [reveal, ...protectedByGuide.keys()].some(
                (id) => id !== undefined && displayedOwner(id) === chapter.id && matches(id),
              )
            : Array.from(leavesOf(sectionBody(body, { start, end }, moved))).some((leaf) =>
                matches(leaf.id),
              );
        if (open) {
          states.set(detail.id, { status: "off" });
          detail = undefined;
        }
      }
      if (!concealedBy && detail) {
        const lead = body[start];
        if (
          lead?.type === "heading" &&
          (detail.scope === "section" || !moved.has(lead.id)) &&
          (detail.scope === "section" ||
            (detail.level === "summary" && blockText(lead) === chapter.title))
        ) {
          segments.push({ blocks: [lead] });
          start++;
        }
        segments.push({ patch: detail });
        if (detail.level === "summary") {
          concealedBy = detail.id;
          if (detail.scope === "chapter" && detail.range) chapterFold = detail.id;
        }
      }
      const until = children[0]?.start ?? end;
      if (start < until) {
        const prefix = body.slice(start, until);
        if (concealedBy) {
          for (const leaf of leavesOf(prefix)) hiddenBy.set(leaf.id, concealedBy);
        } else segments.push({ blocks: prefix });
      }
      for (const section of order.get(children) ?? children) {
        if (moved.has(section.heading.id)) continue;
        place(beforeHeading.get(section.heading.id));
        visit(
          body,
          Math.max(section.start, start),
          section.end,
          section.children,
          details.get("section:" + section.heading.id),
          concealedBy,
        );
      }
    };
    const place = (sections: readonly Incoming[] | undefined) => {
      for (const { from, section } of sections ?? []) {
        const origin = chapters.get(from);
        if (origin)
          visit(
            origin.blocks,
            section.start,
            section.end,
            section.children,
            details.get("section:" + section.heading.id),
            chapterFold,
          );
      }
    };
    const first = chapterAnchor(chapter);
    visit(
      blocks,
      0,
      blocks.length,
      tree?.roots ?? [],
      first && details.get("chapter:" + first.blockId),
    );
    place(incoming.get(chapter.id));
    // A guide or expansion belongs below the chapter's own title, even when the
    // importer uses the first heading for that title.
    const bodyIndex = segments.findIndex((segment) => "blocks" in segment);
    const body = segments[bodyIndex];
    if (bodyIndex > 0 && body && "blocks" in body) {
      const count = chapterTitleLength({ title: chapter.title, blocks: body.blocks });
      if (count) {
        const rest = body.blocks.slice(count);
        segments.splice(bodyIndex, 1, ...(rest.length ? [{ blocks: rest }] : []));
        segments.unshift({ blocks: body.blocks.slice(0, count) });
      }
    }
    return { chapter, segments };
  }
  const displayed = chapterOrder.flatMap((id) => {
    const chapter = chapters.get(id);
    return chapter ? [project(chapter)] : [];
  });
  const paragraphs = new Map<string, DetailPatch>();
  for (const detail of details.values()) {
    const id = detail.anchor.blockId;
    if (detail.scope !== "paragraph" || hiddenBy.has(id)) continue;
    if (detail.level === "summary") {
      if (shouldReveal(id, detail)) {
        states.set(detail.id, { status: "off" });
        continue;
      }
      hiddenBy.set(id, detail.id);
    }
    paragraphs.set(id, detail);
  }
  return {
    chapters: displayed,
    paragraphs,
    chapterOrder,
    headingOrder,
    dependencies,
    chapterGroups,
    ...(transfers && { transfers }),
    inactiveRanges,
    inactiveGoals,
    hiddenBy,
  };
}

/** Compute the reading material before folds, rewrites or generated prose. The
 * chapter projection and the model use the same placement of original blocks. */
export function arrangedSource(
  source: SourceVersion,
  layer: PatchLayer,
  index = indexLeafBlocks(source),
  manualOnly = false,
  outline?: readonly ChapterOutline[],
): { chapters: readonly Chapter[]; transfers?: ChapterTransfers } {
  const patches = layer.patches.filter(
    (p): p is ArrangementPatch =>
      p.kind === "arrangement" &&
      p.operation !== "detail" &&
      p.enabled &&
      (!manualOnly || p.trigger.kind !== "goal"),
  );
  if (!patches.some((p) => p.operation === "layout" || p.operation === "reorder"))
    return { chapters: source.chapters };
  const result = arrange({
    source,
    outline,
    index,
    patches,
    states: new Map(),
    isOn: () => true,
  });
  return {
    chapters: result.chapters.map(({ chapter, segments }) => ({
      ...chapter,
      blocks: segments.flatMap((s) => ("blocks" in s ? s.blocks : [])),
    })),
    ...(result.transfers && { transfers: result.transfers }),
  };
}

/** Every source ID in the arranged order, including text behind summaries. A reader can open a
 * fold in one window, or stand at a summary, while the shared layer still hides its source. */
export function unfoldedReadingOrder(
  source: SourceVersion,
  layer: PatchLayer,
  index = indexLeafBlocks(source),
): string[] {
  return visibleReadingOrder(
    source,
    { patches: layer.patches.filter((patch) => patch.operation !== "detail") },
    index,
  );
}

/** Source IDs in the order a reader encounters them, without rendering rewrites or agent text. */
export function visibleReadingOrder(
  source: SourceVersion,
  layer: PatchLayer,
  index = indexLeafBlocks(source),
): string[] {
  const patches = layer.patches
    .filter((patch) => patch.kind === "arrangement")
    .filter((patch) => patch.enabled);
  if (!patches.length) return [...index.keys()];
  const view = arrange({
    source,
    index,
    patches,
    states: new Map(),
    isOn: (patch) => patch.enabled,
  });
  const order: string[] = [];
  for (const chapter of view.chapters) {
    for (const segment of chapter.segments) {
      if ("patch" in segment) continue;
      for (const { id } of leavesOf(segment.blocks)) if (!view.hiddenBy.has(id)) order.push(id);
    }
  }
  return order;
}
