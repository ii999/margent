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
  type OrderTarget,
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
  type Section,
} from "./structure.js";

type Content = DetailPatch | GuidePatch;

export function arrangementId(id: string): string {
  return `arrangement:${id}`;
}

/** A fold describes the hidden unit. Its heading identifies the unit but is not evidence. */
export function isGuideFold(patch: Content): boolean {
  return patch.operation === "detail" && patch.level === "summary" && patch.trigger.kind === "goal";
}

/** Generated text is plain text with local, numbered evidence links. */
export function arrangementBlock(patch: Content): Block<Composed> {
  const id = arrangementId(patch.id);
  let number = 0;
  return blockWithOrigin(
    {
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
    },
    patchOrigin(patch),
  );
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
}

type Segment = { readonly blocks: readonly Block[] } | { readonly patch: Content };
interface ProjectedChapter {
  readonly chapter: Chapter;
  readonly segments: readonly Segment[];
}
interface Projection extends Arrangement {
  readonly chapters: readonly ProjectedChapter[];
  readonly paragraphs: ReadonlyMap<string, DetailPatch>;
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
    if (patch.operation !== "reorder" || patch.scope !== "section") continue;
    const id = owners.get(patch.anchor.blockId);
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
  const order = new Map<readonly Section[], readonly Section[]>();
  const hiddenBy = new Map<string, string>();
  const headingOrder = new Map<string, string[]>();
  let chapterOrder: readonly string[] = (outline ?? source.chapters).map((chapter) => chapter.id);
  const details = new Map<string, DetailPatch>();
  const guides = new Map<string, GuidePatch>();
  let bookGuide: GuidePatch | undefined;
  const protectedByGuide = new Map<string, number>();
  const owner = (anchor: Anchor) =>
    index.get(anchor.blockId)?.chapterId ?? owners.get(anchor.blockId);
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
  const apply = (patch: ArrangementPatch, chapterId: string): boolean => {
    const { blockId } = patch.anchor;
    const chapter = chapters.get(chapterId);
    const tree = trees.get(chapterId);
    if (patch.operation === "reorder") {
      const targets = reorderTargets(patch);
      if (!targets.every(resolves)) return false;
      if (patch.scope === "chapter") {
        if (!targets.every(chapterTarget)) return false;
        const ids = targets.flatMap((anchor) => owner(anchor) ?? []);
        const next = permute(chapterOrder, ids);
        if (!next) return false;
        if (isOn(patch)) chapterOrder = next;
      } else {
        if (targets.some((anchor) => owner(anchor) !== chapterId)) return false;
        if (!tree) return true;
        const siblings = tree.siblings.get(blockId);
        if (!siblings) return false;
        const requested = targets.flatMap((anchor) => tree.byHeading.get(anchor.blockId) ?? []);
        if (requested.length !== targets.length) return false;
        const next = permute(order.get(siblings) ?? siblings, requested);
        if (!next) return false;
        if (isOn(patch)) order.set(siblings, next);
      }
      return true;
    }
    const references = patch.points.flatMap(pointReferences);
    if (!references.length || !references.every(resolves)) return false;
    if (patch.operation === "guide") {
      if (!chapterTarget(patch.anchor)) return false;
      if (
        patch.scope === "chapter" &&
        references.some((reference) => owner(reference) !== chapterId)
      )
        return false;
      if (isOn(patch)) {
        if (patch.scope === "document") bookGuide = patch;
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
          owner(reference) !== chapterId ||
          (patch.scope === "paragraph" && reference.blockId !== blockId),
      )
    )
      return false;
    if (chapter && patch.scope === "section") {
      const section = tree?.byHeading.get(blockId);
      if (!section) return false;
      const members = new Set(
        [...leavesOf(chapter.blocks.slice(section.start, section.end))].map(({ id }) => id),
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
  for (const patch of patches) {
    const id = owner(patch.anchor);
    if (!id || !resolves(patch.anchor) || !apply(patch, id)) {
      states.set(patch.id, { status: "detached", reason: { kind: "invalidArrangement" } });
    } else {
      states.set(
        patch.id,
        isOn(patch) ? { status: "arranged", blockId: patch.anchor.blockId } : { status: "off" },
      );
    }
  }
  // A document goal travels with the start of the reading order, while its
  // citations and stored anchor keep referring to the original source.
  if (bookGuide) {
    for (const id of chapterOrder) {
      const chapter = chapters.get(id);
      const entry = navigation.get(id);
      if (!chapter && (entry?.imageStart || entry?.characters === 0)) continue;
      const blockId = chapter
        ? chapterAnchor(chapter)?.blockId
        : (entry?.firstTextBlockId ?? entry?.blockIds[0]);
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
  for (const [id, tree] of trees) {
    if (chapters.has(id)) continue;
    const headings: string[] = [];
    const walk = (peers: readonly Section[]) => {
      for (const node of order.get(peers) ?? peers) {
        headings.push(node.heading.id);
        walk(node.children);
      }
    };
    walk(tree.roots);
    headingOrder.set(id, headings);
  }
  function project(chapter: Chapter): ProjectedChapter {
    const { blocks } = chapter;
    const headings: string[] = [];
    const tree = trees.get(chapter.id);
    const segments: Segment[] = [];
    const guide = guides.get(chapter.id);
    if (guide) segments.push({ patch: guide });
    const add = (from: number, to: number) => {
      if (from < to) segments.push({ blocks: blocks.slice(from, to) });
    };
    const visit = (
      start: number,
      end: number,
      children: readonly Section[],
      detail: DetailPatch | undefined,
      concealed: boolean,
    ) => {
      if (detail?.level === "summary" && (reveal !== undefined || protectedByGuide.size > 0)) {
        for (const leaf of leavesOf(blocks.slice(start, end))) {
          if (shouldReveal(leaf.id, detail)) {
            states.set(detail.id, { status: "off" });
            detail = undefined;
            break;
          }
        }
      }
      const hide = concealed || detail?.level === "summary";
      if (!concealed && detail) {
        const lead = blocks[start];
        if (
          lead?.type === "heading" &&
          (detail.scope === "section" || (hide && blockText(lead) === chapter.title))
        ) {
          add(start, start + 1);
          start++;
        }
        segments.push({ patch: detail });
        if (hide) {
          for (const leaf of leavesOf(blocks.slice(start, end))) hiddenBy.set(leaf.id, detail.id);
        }
      }
      if (!hide) add(start, children[0]?.start ?? end);
      for (const section of order.get(children) ?? children) {
        headings.push(section.heading.id);
        visit(
          Math.max(section.start, start),
          section.end,
          section.children,
          details.get("section:" + section.heading.id),
          hide,
        );
      }
    };
    const first = chapterAnchor(chapter);
    visit(
      0,
      blocks.length,
      tree?.roots ?? [],
      first && details.get("chapter:" + first.blockId),
      false,
    );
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
    headingOrder.set(chapter.id, headings);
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
    hiddenBy,
  };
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
