import {
  arrange,
  arrangementBlock,
  readingBlock,
  type Arrangement,
  type ChapterOutline,
} from "./arrangement.js";
import { analyzeLayer, resolveInStructure, type DetachReason } from "./chain.js";
import {
  isLeafBlock,
  type InsertedBlock,
  type Block,
  type LeafBlock,
  type SourceVersion,
} from "./model.js";
import { blocksWithOrigin } from "./origin.js";
import {
  patchOrigin,
  pointReferences,
  validArgumentLinks,
  SOURCE_ORIGIN,
  type Composed,
  type ReadingRange,
  type Anchor,
  type DetailPatch,
  type Origin,
  type Patch,
  type PatchLayer,
} from "./patch.js";
import { chapterTitleLength } from "./structure.js";
import { rangeChapters, rangeMatches, sectionMatches } from "./reading-range.js";
import type { TextRange } from "./quote.js";

export interface ComposeOptions {
  /** The full source outline when only some chapter bodies are available. */
  readonly outline?: readonly ChapterOutline[];
  /** Reveal the source behind covering summaries for a local navigation request. */
  readonly reveal?: string;
  /**
   * Local overrides of whether patches are switched on, by patch ID. Peek and comparison use them
   * to show a view that differs from the shared layer without changing it.
   */
  readonly enabled?: ReadonlyMap<string, boolean>;
}

/** How a patch takes part in the composed document. */
export type PatchState =
  | { readonly status: "arranged"; readonly blockId: string }
  /** A transform whose result is displayed, alone or under later transforms of its chain. */
  | { readonly status: "active"; readonly blockId: string }
  /** An annotation displayed at `range` of the displayed text of its block. */
  | {
      readonly status: "attached";
      readonly blockId: string;
      readonly range: TextRange;
      readonly atSelection?: true;
    }
  /** A patch that is switched off. */
  | { readonly status: "off" }
  /** A transform that is switched on but follows the switched-off transform `switchedOff`. */
  | { readonly status: "inactive"; readonly blockId: string; readonly switchedOff: string }
  /**
   * An annotation that is switched on but not displayed, because the transform text it quotes is
   * not displayed (`transformOff`), or because the transform `transformId` rewrote the passage it
   * quotes (`rewritten`). It is shown as an indicator in the margin of its block.
   */
  | {
      readonly status: "collapsed";
      readonly blockId: string;
      readonly reason: "transformOff" | "rewritten";
      readonly transformId: string;
    }
  /** A patch whose anchor or dependency does not resolve. It stays in the layer. */
  | { readonly status: "detached"; readonly reason: DetachReason };

/** An annotation displayed on a range of the displayed text of a block. */
export type Decoration = {
  readonly patchId: string;
  readonly origin: Origin;
  readonly blockId: string;
  readonly range: TextRange;
} & (
  | { readonly type: "highlight" }
  | { readonly type: "marginNote"; readonly note: readonly Block<Composed>[] }
  | { readonly type: "popover"; readonly body: readonly Block<Composed>[] }
  | {
      readonly type: "gloss";
      readonly term: string;
      readonly short: string;
      readonly body: readonly Block<Composed>[];
      readonly outside: boolean;
    }
  | { readonly type: "conversation"; readonly conversationId: string }
);

/** A rewrite of `[start, end)` of one version of a block into a text of `length` characters. */
export interface TextEdit {
  readonly patchId: string;
  readonly start: number;
  readonly end: number;
  readonly length: number;
}

/** How the displayed text of a leaf block derives from its source text. */
export interface BlockMapping {
  readonly sourceLength: number;
  readonly displayedLength: number;
  /** The displayed rewrites in chain order, each relative to the text the previous one produced. */
  readonly edits: readonly TextEdit[];
}

export interface ComposedChapter {
  readonly id: string;
  readonly title: string;
  /** For a Markdown file set, the file's POSIX path relative to the content root. */
  readonly path?: string;
  readonly origin: Origin;
  readonly blocks: readonly Block<Composed>[];
}

export interface ComposedDocument extends Arrangement {
  readonly sourceId: string;
  readonly chapters: readonly ComposedChapter[];
  /** Annotations displayed on their ranges, in layer order. */
  readonly decorations: readonly Decoration[];
  /** The state of every patch of the layer, in layer order. */
  readonly patches: ReadonlyMap<string, PatchState>;
  /** The mapping of every leaf block of the source, by block ID. */
  readonly mappings: ReadonlyMap<string, BlockMapping>;
}

/**
 * Composes the displayed document from a source version and a patch layer. The function is pure
 * and deterministic, so the service and every client compose the same document from the same
 * inputs.
 *
 * A leaf block is displayed in the version produced by the longest prefix of its transform chain
 * whose transforms are all switched on. Annotations are displayed after or on their block when
 * the text they quote is displayed unchanged; inserted blocks follow their block in layer order.
 */
export function compose(
  source: SourceVersion,
  layer: PatchLayer,
  options: ComposeOptions = {},
): ComposedDocument {
  const structure = analyzeLayer(source, layer);
  const isOn = (patch: Patch): boolean => options.enabled?.get(patch.id) ?? patch.enabled;
  const states = new Map<string, PatchState>(
    [...structure.detachedTransforms].map(([id, reason]) => [id, { status: "detached", reason }]),
  );
  const displayedIndex = new Map<string, number>();
  const displayedBlocks = new Map<string, LeafBlock<Composed>>();
  const mappings = new Map<string, BlockMapping>();

  for (const [blockId, indexed] of structure.blocks) {
    const chain = structure.chain(blockId);
    if (chain === undefined) continue;
    const { links } = chain;
    const firstOffIndex = links.findIndex((link) => !isOn(link.patch));
    const displayed = firstOffIndex === -1 ? links.length : firstOffIndex;
    for (const [index, link] of links.entries()) {
      const firstOff = links[displayed];
      if (index < displayed) states.set(link.patch.id, { status: "active", blockId });
      else if (!isOn(link.patch) || firstOff === undefined)
        states.set(link.patch.id, { status: "off" });
      else
        states.set(link.patch.id, { status: "inactive", blockId, switchedOff: firstOff.patch.id });
    }
    const shown = links.slice(0, displayed);
    displayedIndex.set(blockId, displayed);
    displayedBlocks.set(blockId, shown.at(-1)?.block ?? chain.source);
    mappings.set(blockId, {
      sourceLength: indexed.text.length,
      displayedLength: shown.at(-1)?.text.length ?? indexed.text.length,
      edits: shown.map((link) => ({ patchId: link.patch.id, ...link.range, length: link.length })),
    });
  }

  const arrangements = layer.patches.filter((patch) => patch.kind === "arrangement");
  const projection = arrangements.length
    ? arrange({
        source,
        outline: options.outline,
        reveal: options.reveal,
        index: structure.blocks,
        states,
        patches: arrangements,
        isOn,
      })
    : undefined;
  const inactiveRanges = new Set(projection?.inactiveRanges);
  let knownBlocks: Map<string, string> | undefined;
  const owner = (id: string) => {
    const chapter = structure.blocks.get(id)?.chapterId;
    if (chapter || !options.outline) return chapter;
    knownBlocks ??= new Map(
      options.outline.flatMap((c) => c.blockIds.map((block) => [block, c.id] as const)),
    );
    return knownBlocks.get(id);
  };
  const insertions = new Map<string, { blocks: readonly InsertedBlock[]; origin: Origin }[]>();
  const introductions = new Map<string, Block<Composed>[]>();
  function inRange(range: ReadingRange, anchors: readonly Anchor[]) {
    const ids = rangeChapters(range, owner);
    return anchors.every((a) =>
      ids.has(projection?.transfers?.owners.get(a.blockId) ?? owner(a.blockId) ?? ""),
    );
  }
  const decorations: Decoration[] = [];
  for (const patch of layer.patches) {
    if (patch.kind !== "annotation") continue;
    if (patch.trigger.kind === "goal" && projection?.inactiveGoals.has(patch.trigger.goalId)) {
      states.set(patch.id, { status: "off" });
      continue;
    }
    if (patch.operation === "argument" && patch.omittedSections) {
      if (
        patch.scope !== "section" ||
        patch.omittedSections.some(
          (a) =>
            !owner(a.blockId) ||
            (structure.blocks.has(a.blockId) && !resolveInStructure(structure, a).ok),
        )
      ) {
        states.set(patch.id, { status: "detached", reason: { kind: "invalidArrangement" } });
        continue;
      }
      if (!sectionMatches(patch.anchor.blockId, patch.omittedSections, projection?.transfers)) {
        inactiveRanges.add(patch.id);
        states.set(patch.id, { status: "off" });
        continue;
      }
    }
    if ("range" in patch) {
      const anchors = [...patch.range.chapters, ...(patch.range.transfers ?? [])];
      if (
        anchors.some(
          (a) =>
            !owner(a.blockId) ||
            (structure.blocks.has(a.blockId) &&
              !("figureAsset" in a && a.figureAsset) &&
              !resolveInStructure(structure, a).ok),
        )
      ) {
        states.set(patch.id, { status: "detached", reason: { kind: "invalidArrangement" } });
        continue;
      }
      if (!rangeMatches(patch.range, owner, projection?.transfers)) {
        inactiveRanges.add(patch.id);
        states.set(patch.id, { status: "off" });
        continue;
      }
      if (!inRange(patch.range, [patch.anchor, ...patch.points.flatMap(pointReferences)])) {
        states.set(patch.id, { status: "detached", reason: { kind: "invalidArrangement" } });
        continue;
      }
    }
    if (
      patch.operation === "argument" &&
      ((patch.scope === "chapters" && !patch.range) || !validArgumentLinks(patch.points))
    ) {
      states.set(patch.id, { status: "detached", reason: { kind: "invalidArrangement" } });
      continue;
    }
    let resolved = resolveInStructure(structure, patch.anchor);
    if (resolved.ok && "points" in patch) {
      for (const reference of patch.points.flatMap(pointReferences)) {
        // A window can verify membership without loading the other chapters' text.
        if (options.outline && !structure.blocks.has(reference.blockId)) {
          if (owner(reference.blockId)) continue;
        }
        const citation = resolveInStructure(structure, reference);
        if (!citation.ok) {
          resolved = citation;
          break;
        }
      }
    }
    if (!resolved.ok) {
      states.set(patch.id, {
        status: "detached",
        reason: { kind: "unresolved", error: resolved.error },
      });
      continue;
    }
    if (!isOn(patch)) {
      states.set(patch.id, { status: "off" });
      continue;
    }
    const { blockId, transformId } = patch.anchor;
    const links = structure.chain(blockId)?.links ?? [];
    const displayed = displayedIndex.get(blockId) ?? 0;
    const { version } = resolved.value;
    if (version > displayed && transformId !== undefined) {
      states.set(patch.id, { status: "collapsed", blockId, reason: "transformOff", transformId });
      continue;
    }
    let range: TextRange | undefined = resolved.value.range;
    for (const link of links.slice(version, displayed)) {
      if (range.end <= link.range.start) continue;
      if (range.start >= link.range.end) {
        const shift = link.length - (link.range.end - link.range.start);
        range = { start: range.start + shift, end: range.end + shift };
        continue;
      }
      states.set(patch.id, {
        status: "collapsed",
        blockId,
        reason: "rewritten",
        transformId: link.patch.id,
      });
      range = undefined;
      break;
    }
    if (range === undefined) continue;
    states.set(patch.id, {
      status: "attached",
      blockId,
      range,
      ...("points" in patch && { atSelection: true as const }),
    });
    const origin = patchOrigin(patch);
    const placement = { patchId: patch.id, origin, blockId, range };
    switch (patch.operation) {
      case "overview":
      case "argument":
      case "trace":
      case "exercise":
      case "insertBlocks": {
        const chapterId = projection?.transfers?.owners.get(blockId) ?? owner(blockId);
        if (
          chapterId &&
          (patch.operation === "overview" ||
            (patch.operation === "argument" &&
              (patch.scope === "chapter" || patch.scope === "chapters")))
        ) {
          const before = introductions.get(chapterId) ?? [];
          before.push(arrangementBlock(patch));
          introductions.set(chapterId, before);
          break;
        }
        const blocks: readonly InsertedBlock[] =
          patch.operation === "insertBlocks"
            ? patch.blocks
            : "points" in patch
              ? [readingBlock(patch)]
              : [
                  {
                    type: "callout",
                    id: "exercise:" + patch.id,
                    blocks: [
                      {
                        type: "paragraph",
                        id: "question:" + patch.id,
                        content: [{ type: "text", text: patch.question }],
                      },
                    ],
                  },
                ];
        const list = insertions.get(blockId) ?? [];
        list.push({ blocks, origin });
        insertions.set(blockId, list);
        break;
      }
      case "highlight":
        decorations.push({ ...placement, type: "highlight" });
        break;
      case "marginNote":
        decorations.push({
          ...placement,
          type: "marginNote",
          note: blocksWithOrigin(patch.note, origin),
        });
        break;
      case "popover":
        decorations.push({
          ...placement,
          type: "popover",
          body: blocksWithOrigin(patch.body, origin),
        });
        break;
      case "gloss":
        decorations.push({
          ...placement,
          type: "gloss",
          term: patch.term,
          short: patch.short,
          body: blocksWithOrigin(patch.body, origin),
          outside: patch.outside,
        });
        break;
      case "conversation":
        decorations.push({
          ...placement,
          type: "conversation",
          conversationId: patch.conversationId,
        });
        break;
    }
  }

  const composeBlocks = (
    blocks: readonly Block[],
    paragraph?: (id: string) => DetailPatch | undefined,
  ): Block<Composed>[] =>
    blocks.flatMap((block): Block<Composed>[] => {
      if (isLeafBlock(block)) {
        const detail = paragraph?.(block.id);
        if (detail?.level === "summary") return [arrangementBlock(detail)];
        const displayed = displayedBlocks.get(block.id);
        const inserted = (insertions.get(block.id) ?? []).flatMap((patch) =>
          blocksWithOrigin(patch.blocks, patch.origin),
        );
        if (detail) inserted.unshift(arrangementBlock(detail));
        return displayed === undefined ? inserted : [displayed, ...inserted];
      }
      if (block.type === "list") {
        return [
          {
            ...block,
            origin: SOURCE_ORIGIN,
            items: block.items.map((item) => ({
              ...item,
              origin: SOURCE_ORIGIN,
              blocks: composeBlocks(item.blocks, paragraph),
            })),
          },
        ];
      }
      return [{ ...block, origin: SOURCE_ORIGIN, blocks: composeBlocks(block.blocks, paragraph) }];
    });

  const chapters = projection
    ? projection.chapters.map(({ chapter, segments }) => ({
        ...chapter,
        origin: SOURCE_ORIGIN,
        blocks: segments.flatMap((segment) =>
          "blocks" in segment
            ? composeBlocks(segment.blocks, (id) => projection.paragraphs.get(id))
            : [arrangementBlock(segment.patch)],
        ),
      }))
    : source.chapters.map((chapter) => ({
        ...chapter,
        origin: SOURCE_ORIGIN,
        blocks: composeBlocks(chapter.blocks),
      }));
  // Keep an analysis with its displayed chapter even when a separate summary
  // has folded the first source paragraph. Split EPUB titles stay together.
  for (const chapter of chapters) {
    const entries = introductions.get(chapter.id);
    if (!entries) continue;
    const at = chapterTitleLength(chapter) || (chapter.blocks[0]?.type === "heading" ? 1 : 0);
    chapter.blocks.splice(at, 0, ...entries);
  }
  const hiddenBy = projection?.hiddenBy ?? new Map<string, string>();
  return {
    sourceId: source.id,
    chapterOrder:
      projection?.chapterOrder ?? (options.outline ?? source.chapters).map(({ id }) => id),
    headingOrder: projection?.headingOrder ?? new Map<string, string[]>(),
    ...(projection?.dependencies && { dependencies: projection.dependencies }),
    ...(projection?.chapterGroups && { chapterGroups: projection.chapterGroups }),
    ...(projection?.transfers && { transfers: projection.transfers }),
    ...(inactiveRanges.size && { inactiveRanges }),
    hiddenBy,
    chapters,
    decorations:
      hiddenBy.size > 0 ? decorations.filter((entry) => !hiddenBy.has(entry.blockId)) : decorations,
    patches: new Map(
      layer.patches.map((patch): [string, PatchState] => {
        const state = states.get(patch.id);
        if (state === undefined) throw new Error(`Patch ${patch.id} received no state.`);
        return [patch.id, state];
      }),
    ),
    mappings,
  };
}
