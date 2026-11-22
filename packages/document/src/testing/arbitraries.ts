/**
 * fast-check generators and helpers shared by the tests of this package. Generated sources use a
 * small vocabulary with repeated words, typographic punctuation, and varied whitespace, so that
 * quotations are often ambiguous and tolerant matching is exercised.
 */

import fc from "fast-check";
import { createAnchor } from "../anchor.js";
import { analyzeLayer, versionText } from "../chain.js";
import type { ComposedDocument } from "../compose.js";
import {
  indexLeafBlocks,
  type Block,
  type Chapter,
  type HeadingLevel,
  type Inline,
  type SourceVersion,
} from "../model.js";
import {
  createLayer,
  emptyLayer,
  type Anchor,
  type Author,
  type Composed,
  type Patch,
  type PatchLayer,
} from "../patch.js";
import { applyTransaction } from "../transaction.js";

const WORDS = [
  "alpha",
  "beta",
  "gamma",
  "the",
  "cat",
  "it’s",
  "“quoted”",
  "a-b",
  "x—y",
  "x = 1",
  "été",
];
const SPACES = [" ", " ", " ", "  ", " ", "\n"];

export const textArb: fc.Arbitrary<string> = fc
  .array(fc.tuple(fc.constantFrom(...WORDS), fc.constantFrom(...SPACES)), {
    minLength: 1,
    maxLength: 8,
  })
  .map((parts) =>
    parts
      .map(([word, space]) => word + space)
      .join("")
      .trimEnd(),
  );

const leafInlineArb: fc.Arbitrary<Inline> = fc.oneof(
  { weight: 6, arbitrary: textArb.map((text): Inline => ({ type: "text", text })) },
  { weight: 1, arbitrary: textArb.map((text): Inline => ({ type: "inlineCode", text })) },
  { weight: 1, arbitrary: fc.constant<Inline>({ type: "lineBreak" }) },
  {
    weight: 1,
    arbitrary: fc.constant<Inline>({ type: "footnoteReference", footnoteId: "note" }),
  },
  { weight: 1, arbitrary: fc.constant<Inline>({ type: "inlineFormula", tex: "x^2" }) },
);

const inlineArb: fc.Arbitrary<Inline> = fc.oneof(
  { weight: 4, arbitrary: leafInlineArb },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        fc.constantFrom("emphasis" as const, "strong" as const),
        fc.array(leafInlineArb, { minLength: 1, maxLength: 3 }),
      )
      .map(([type, children]): Inline => ({ type, children })),
  },
  {
    weight: 1,
    arbitrary: fc.array(leafInlineArb, { minLength: 1, maxLength: 3 }).map((children): Inline => ({
      type: "link",
      target: { kind: "external", href: "https://example.org/" },
      children,
    })),
  },
);

export const inlinesArb: fc.Arbitrary<Inline[]> = fc.array(inlineArb, {
  minLength: 1,
  maxLength: 4,
});

/** Blocks without IDs; `assignIds` gives them unique IDs. */
const leafBlockArb: fc.Arbitrary<Block> = fc.oneof(
  {
    weight: 6,
    arbitrary: inlinesArb.map((content): Block => ({ type: "paragraph", id: "", content })),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.constantFrom<HeadingLevel>(1, 2, 3, 4, 5, 6), inlinesArb)
      .map(([level, content]): Block => ({ type: "heading", id: "", level, content })),
  },
  {
    weight: 1,
    arbitrary: textArb.map((code): Block => ({
      type: "codeListing",
      id: "",
      language: "ts",
      code,
    })),
  },
  {
    weight: 1,
    arbitrary: inlinesArb.map((caption): Block => ({
      type: "figure",
      id: "",
      asset: "images/a.png",
      alt: "A figure",
      caption,
    })),
  },
  {
    weight: 1,
    arbitrary: fc
      .array(
        fc.array(
          inlinesArb.map((content) => ({ content })),
          { minLength: 1, maxLength: 3 },
        ),
        { minLength: 1, maxLength: 3 },
      )
      .map((rows): Block => ({ type: "table", id: "", headerRows: 1, rows })),
  },
  {
    weight: 1,
    arbitrary: fc.constant<Block>({ type: "formula", id: "", tex: "e^{i\\pi} + 1 = 0" }),
  },
  { weight: 1, arbitrary: fc.constant<Block>({ type: "thematicBreak", id: "" }) },
);

const blockArb: fc.Arbitrary<Block> = fc.oneof(
  { weight: 6, arbitrary: leafBlockArb },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        fc.boolean(),
        fc.array(fc.array(leafBlockArb, { minLength: 1, maxLength: 2 }), {
          minLength: 1,
          maxLength: 3,
        }),
      )
      .map(([ordered, items]): Block => ({
        type: "list",
        id: "",
        ordered,
        items: items.map((blocks) => ({ blocks })),
      })),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        fc.constantFrom("blockQuote" as const, "footnote" as const, "callout" as const),
        fc.array(leafBlockArb, { minLength: 1, maxLength: 3 }),
      )
      .map(([type, blocks]): Block => ({ type, id: "", blocks })),
  },
);

/** Gives every block of the chapters a unique ID that starts with `prefix`. */
export function assignIds(chapters: readonly Chapter[], prefix: string): Chapter[] {
  let next = 0;
  const id = (): string => `${prefix}${String(next++)}`;
  const assign = (block: Block): Block => {
    switch (block.type) {
      case "list":
        return {
          ...block,
          id: id(),
          items: block.items.map((item) => ({ blocks: item.blocks.map(assign) })),
        };
      case "blockQuote":
      case "footnote":
      case "callout":
        return { ...block, id: id(), blocks: block.blocks.map(assign) };
      default:
        return { ...block, id: id() };
    }
  };
  return chapters.map((chapter) => ({ ...chapter, blocks: chapter.blocks.map(assign) }));
}

export const sourceArb: fc.Arbitrary<SourceVersion> = fc
  .array(fc.array(blockArb, { minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 3 })
  .map((chapters) => ({
    id: "v1",
    chapters: assignIds(
      chapters.map((blocks, index) => ({
        id: `c${String(index)}`,
        title: `Chapter ${String(index)}`,
        blocks,
      })),
      "b",
    ),
  }));

const OPERATIONS = [
  "rewrite",
  "highlight",
  "marginNote",
  "insertBlocks",
  "popover",
  "gloss",
] as const;

export interface PatchIntent {
  readonly block: number;
  readonly start: number;
  readonly length: number;
  readonly operation: (typeof OPERATIONS)[number];
  readonly onTransform: boolean;
  readonly enabled: boolean;
  readonly pinned: boolean;
  readonly author: Author;
  readonly replacement: Inline[];
}

const intentArb: fc.Arbitrary<PatchIntent> = fc.record({
  block: fc.nat(),
  start: fc.nat(),
  length: fc.integer({ min: 1, max: 40 }),
  // Rewrites weigh double so that chains stay frequent among the six operations.
  operation: fc.oneof(
    { weight: 2, arbitrary: fc.constant("rewrite" as const) },
    ...OPERATIONS.filter((operation) => operation !== "rewrite").map((operation) => ({
      weight: 1,
      arbitrary: fc.constant(operation),
    })),
  ),
  onTransform: fc.boolean(),
  enabled: fc.boolean(),
  pinned: fc.boolean(),
  author: fc.constantFrom<Author>("agent", "reader"),
  replacement: fc.oneof(
    { weight: 4, arbitrary: textArb.map((text): Inline[] => [{ type: "text", text }]) },
    { weight: 1, arbitrary: inlinesArb },
  ),
});

function patchFor(id: string, createdAt: number, anchor: Anchor, intent: PatchIntent): Patch {
  const header = {
    id,
    anchor,
    author: intent.author,
    trigger:
      intent.author === "reader"
        ? { kind: "readerAction" as const }
        : { kind: "rule" as const, ruleId: "rule-1" },
    pinned: intent.pinned,
    enabled: intent.enabled,
    createdAt,
  };
  const paragraph: Block = { type: "paragraph", id: `${id}-p`, content: intent.replacement };
  switch (intent.operation) {
    case "rewrite":
      return {
        ...header,
        kind: "transform",
        operation: "rewrite",
        replacement: intent.replacement,
      };
    case "highlight":
      return { ...header, kind: "annotation", operation: "highlight" };
    case "marginNote":
      return { ...header, kind: "annotation", operation: "marginNote", note: [paragraph] };
    case "popover":
      return { ...header, kind: "annotation", operation: "popover", body: [paragraph] };
    case "gloss":
      return {
        ...header,
        kind: "annotation",
        operation: "gloss",
        term: anchor.quote,
        short: "a short gloss",
        body: [paragraph],
        outside: intent.pinned,
      };
    case "insertBlocks":
      return {
        ...header,
        kind: "annotation",
        operation: "insertBlocks",
        blocks: [
          { type: "callout", id: `${id}-c`, blocks: [paragraph] },
          { type: "codeListing", id: `${id}-code`, code: "let x = 1;" },
        ],
      };
  }
}

/**
 * Builds a layer by adding one patch per intent through transactions. Rewrites extend the chain
 * of their block, and annotations quote either the source or the head of the chain. Intents
 * that do not yield a valid selection are skipped.
 */
export function buildLayer(source: SourceVersion, intents: readonly PatchIntent[]): PatchLayer {
  const leaves = [...indexLeafBlocks(source).values()].filter((leaf) => leaf.text.trim() !== "");
  let layer = emptyLayer;
  const heads = new Map<string, string>();
  for (const [index, intent] of intents.entries()) {
    const leaf = leaves[intent.block % Math.max(1, leaves.length)];
    if (leaf === undefined) break;
    const blockId = leaf.block.id;
    const head = heads.get(blockId);
    const transformId = intent.operation === "rewrite" || intent.onTransform ? head : undefined;
    const structure = analyzeLayer(source, layer);
    const version =
      transformId === undefined
        ? 0
        : (structure.chain(blockId)?.links.findIndex((link) => link.patch.id === transformId) ??
            -2) + 1;
    if (version < 0) continue;
    const text = versionText(structure, blockId, version);
    if (text.trim() === "") continue;
    const start = intent.start % text.length;
    const end = Math.min(text.length, start + intent.length);
    const created = createAnchor(source, layer, {
      blockId,
      ...(transformId === undefined ? {} : { transformId }),
      start,
      end,
    });
    if (!created.ok) continue;
    const patch = patchFor(`p${String(index)}`, 1000 + index, created.value.anchor, intent);
    const applied = applyTransaction(layer, { operations: [{ type: "add", patch }] });
    if (!applied.ok) continue;
    layer = applied.value.layer;
    if (patch.kind === "transform") heads.set(blockId, patch.id);
  }
  return layer;
}

/** A layer that also holds patches whose dependencies are missing or whose quotations are absent. */
export function withBrokenPatches(source: SourceVersion, layer: PatchLayer): PatchLayer {
  const [blockId = "none"] = indexLeafBlocks(source).keys();
  const header = {
    author: "agent" as const,
    trigger: { kind: "proactive" as const },
    pinned: false,
    enabled: true,
  };
  const broken: Patch[] = [
    {
      ...header,
      id: "broken-dependency",
      createdAt: 5000,
      kind: "annotation",
      operation: "highlight",
      anchor: { blockId, transformId: "missing", quote: "alpha" },
    },
    {
      ...header,
      id: "broken-quote",
      createdAt: 5001,
      kind: "annotation",
      operation: "highlight",
      anchor: { blockId, quote: "zzz-not-present" },
    },
    {
      ...header,
      id: "broken-block",
      createdAt: 5002,
      kind: "transform",
      operation: "rewrite",
      replacement: [{ type: "text", text: "x" }],
      anchor: { blockId: "no-such-block", quote: "alpha" },
    },
  ];
  const created = createLayer([...layer.patches, ...broken]);
  if (!created.ok) throw new Error("Broken patches reuse an ID of the layer.");
  return created.value;
}

export const layerArb = (source: SourceVersion): fc.Arbitrary<PatchLayer> =>
  fc.array(intentArb, { maxLength: 12 }).map((intents) => buildLayer(source, intents));

export const sourceAndLayerArb: fc.Arbitrary<{ source: SourceVersion; layer: PatchLayer }> =
  sourceArb.chain((source) => layerArb(source).map((layer) => ({ source, layer })));

/** A later version of a source: blocks kept, dropped, duplicated, or edited, with new IDs. */
export const nextVersionArb = (source: SourceVersion): fc.Arbitrary<SourceVersion> =>
  fc
    .array(fc.constantFrom("keep", "keep", "keep", "drop", "duplicate", "append"), {
      minLength: 20,
      maxLength: 20,
    })
    .chain((actions) =>
      fc.tuple(fc.constant(actions), fc.boolean(), textArb).map(([choices, reverse, extra]) => {
        let position = 0;
        const action = (): string => choices[position++ % choices.length] ?? "keep";
        const chapters = source.chapters.map((chapter) => ({
          ...chapter,
          blocks: chapter.blocks.flatMap((block): Block[] => {
            switch (action()) {
              case "drop":
                return [];
              case "duplicate":
                return [block, block];
              case "append":
                return block.type === "paragraph"
                  ? [{ ...block, content: [...block.content, { type: "text", text: ` ${extra}` }] }]
                  : [block];
              default:
                return [block];
            }
          }),
        }));
        return {
          id: "v2",
          chapters: assignIds(reverse ? [...chapters].reverse() : chapters, "n"),
        };
      }),
    );

/** Removes the origin of every node, leaving the model content. */
export function stripOrigins(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripOrigins);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "origin")
      .map(([key, child]) => [key, stripOrigins(child)]),
  );
}

/** The source version that a composed document shows, with origins removed. */
export function composedContent(composed: ComposedDocument): unknown {
  return {
    id: composed.sourceId,
    chapters: composed.chapters.map((chapter) =>
      stripOrigins({ id: chapter.id, title: chapter.title, blocks: chapter.blocks }),
    ),
  };
}

/** Calls `visit` with every node of composed content: blocks, list items, cells, inline nodes. */
export function visitNodes(
  blocks: readonly Block<Composed>[],
  visit: (node: Composed) => void,
): void {
  const inlines = (nodes: readonly Inline<Composed>[]): void => {
    for (const node of nodes) {
      visit(node);
      if (node.type === "emphasis" || node.type === "strong" || node.type === "link")
        inlines(node.children);
    }
  };
  for (const block of blocks) {
    visit(block);
    switch (block.type) {
      case "paragraph":
      case "heading":
        inlines(block.content);
        break;
      case "figure":
        inlines(block.caption);
        break;
      case "table":
        for (const row of block.rows) {
          for (const cell of row) {
            visit(cell);
            inlines(cell.content);
          }
        }
        break;
      case "list":
        for (const item of block.items) {
          visit(item);
          visitNodes(item.blocks, visit);
        }
        break;
      case "blockQuote":
      case "footnote":
      case "callout":
        visitNodes(block.blocks, visit);
        break;
      default:
        break;
    }
  }
}
