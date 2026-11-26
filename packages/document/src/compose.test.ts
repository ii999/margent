import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compose, type ComposedDocument } from "./compose.js";
import { blockText, type LeafBlock } from "./model.js";
import { createLayer, emptyLayer, type Composed, type PatchLayer } from "./patch.js";
import {
  composedContent,
  sourceAndLayerArb,
  sourceArb,
  stripOrigins,
  visitNodes,
  withBrokenPatches,
} from "./testing/arbitraries.js";
import {
  highlight,
  insertBlocks,
  marginNote,
  paragraph,
  rewrite,
  sourceOf,
} from "./testing/examples.js";
import { applyTransaction } from "./transaction.js";

function layerOf(...patches: Parameters<typeof createLayer>[0]): PatchLayer {
  const created = createLayer(patches);
  if (!created.ok) throw new Error(`Duplicate patch ${created.error.patchId}`);
  return created.value;
}

function allOrigins(composed: ComposedDocument): Composed[] {
  const nodes: Composed[] = [...composed.chapters];
  for (const chapter of composed.chapters) visitNodes(chapter.blocks, (node) => nodes.push(node));
  for (const decoration of composed.decorations) {
    nodes.push(decoration);
    if (decoration.type === "marginNote") visitNodes(decoration.note, (node) => nodes.push(node));
    if (decoration.type === "popover") visitNodes(decoration.body, (node) => nodes.push(node));
  }
  return nodes;
}

function displayedBlock(composed: ComposedDocument, id: string): LeafBlock<Composed> {
  for (const chapter of composed.chapters) {
    for (const block of chapter.blocks) {
      if (block.id === id) return block as LeafBlock<Composed>;
    }
  }
  throw new Error(`Block ${id} is not displayed.`);
}

describe("compose", () => {
  it("places a passage conversation on its anchor and hides it when switched off", () => {
    const source = sourceOf(["p", "alpha beta"]);
    const patch = {
      ...highlight("thread", { blockId: "p", quote: "beta" }),
      operation: "conversation",
      author: "reader",
      trigger: { kind: "conversation" },
      conversationId: "chat",
    } as const;
    expect(compose(source, layerOf(patch)).decorations).toEqual([
      {
        type: "conversation",
        conversationId: "chat",
        patchId: "thread",
        origin: { author: "reader", patchId: "thread" },
        blockId: "p",
        range: { start: 6, end: 10 },
      },
    ]);
    const hidden = compose(source, layerOf({ ...patch, enabled: false }));
    expect(hidden.decorations).toEqual([]);
    expect(hidden.patches.get(patch.id)).toEqual({ status: "off" });
  });

  it("equals the source with an empty layer", () => {
    fc.assert(
      fc.property(sourceArb, (source) => {
        const composed = compose(source, emptyLayer);
        expect(composedContent(composed)).toEqual(source);
        expect(composed.decorations).toEqual([]);
        expect(allOrigins(composed).every((node) => node.origin.author === "source")).toBe(true);
      }),
    );
  });

  it("equals the source with every patch switched off, in the layer or by local override", () => {
    fc.assert(
      fc.property(sourceAndLayerArb, ({ source, layer }) => {
        const broken = withBrokenPatches(source, layer);
        const off = new Map(broken.patches.map((patch) => [patch.id, false]));
        const switchedOff = layerOf(
          ...broken.patches.map((patch) => ({ ...patch, enabled: false })),
        );
        for (const composed of [
          compose(source, broken, { enabled: off }),
          compose(source, switchedOff),
        ]) {
          expect(composedContent(composed)).toEqual(source);
          expect(composed.decorations).toEqual([]);
          expect(allOrigins(composed).every((node) => node.origin.author === "source")).toBe(true);
        }
      }),
    );
  });

  it("names the author of every node, and the patch of every node a patch produced", () => {
    fc.assert(
      fc.property(sourceAndLayerArb, ({ source, layer }) => {
        const composed = compose(source, withBrokenPatches(source, layer));
        for (const node of allOrigins(composed)) {
          const { origin } = node;
          if (origin.author === "source") continue;
          const patch = layer.patches.find((candidate) => candidate.id === origin.patchId);
          expect(patch?.author).toBe(origin.author);
          expect(["active", "attached"]).toContain(composed.patches.get(origin.patchId)?.status);
        }
        expect([...composed.patches.keys()]).toEqual(
          withBrokenPatches(source, layer).patches.map((patch) => patch.id),
        );
      }),
    );
  });

  it("reports every patch the layer holds and never attaches a collapsed or detached patch", () => {
    fc.assert(
      fc.property(sourceAndLayerArb, ({ source, layer }) => {
        const composed = compose(source, withBrokenPatches(source, layer));
        const hidden = [...composed.patches]
          .filter(([, state]) => state.status !== "active" && state.status !== "attached")
          .map(([id]) => id);
        const shown = new Set(
          allOrigins(composed).flatMap((node) =>
            node.origin.author === "source" ? [] : [node.origin.patchId],
          ),
        );
        for (const id of hidden) expect(shown.has(id)).toBe(false);
        expect(composed.patches.get("broken-dependency")).toEqual({
          status: "detached",
          reason: {
            kind: "unresolved",
            error: { kind: "transformNotFound", transformId: "missing" },
          },
        });
        expect(composed.patches.get("broken-block")?.status).toBe("detached");
      }),
    );
  });

  it("marks rewritten text with the patch and keeps the rest attributed to the source", () => {
    const source = sourceOf(["p1", "The quick brown fox."]);
    const composed = compose(
      source,
      layerOf(rewrite("t1", { blockId: "p1", quote: "quick brown" }, "slow red")),
    );
    const block = displayedBlock(composed, "p1");
    expect(blockText(block)).toBe("The slow red fox.");
    expect(block.origin).toEqual({ author: "agent", patchId: "t1" });
    expect(stripOrigins(block)).toEqual({
      type: "paragraph",
      id: "p1",
      content: [
        { type: "text", text: "The " },
        { type: "text", text: "slow red" },
        { type: "text", text: " fox." },
      ],
    });
    if (block.type !== "paragraph") throw new Error("paragraph expected");
    expect(block.content.map((node) => node.origin)).toEqual([
      { author: "source" },
      { author: "agent", patchId: "t1" },
      { author: "source" },
    ]);
  });

  it("keeps the formatting of the node a rewrite lies inside", () => {
    const source = {
      id: "v1",
      chapters: [
        {
          id: "c",
          title: "C",
          blocks: [
            {
              type: "paragraph" as const,
              id: "p",
              content: [
                { type: "text" as const, text: "See " },
                {
                  type: "emphasis" as const,
                  children: [{ type: "text" as const, text: "very old" }],
                },
                { type: "footnoteReference" as const, footnoteId: "n1" },
                { type: "text" as const, text: " text." },
              ],
            },
          ],
        },
      ],
    };
    const composed = compose(source, layerOf(rewrite("t", { blockId: "p", quote: "old" }, "new")));
    expect(stripOrigins(displayedBlock(composed, "p"))).toMatchObject({
      content: [
        { type: "text", text: "See " },
        { type: "emphasis", children: [{ text: "very " }, { text: "new" }] },
        { type: "footnoteReference", footnoteId: "n1" },
        { type: "text", text: " text." },
      ],
    });
  });

  describe("a transform chain", () => {
    const source = sourceOf(["p1", "Alpha beta gamma delta."]);
    const layer = layerOf(
      rewrite("t1", { blockId: "p1", quote: "beta gamma" }, "BETA GAMMA"),
      rewrite("t2", { blockId: "p1", transformId: "t1", quote: "GAMMA" }, "G"),
      highlight("h-source", { blockId: "p1", quote: "delta" }),
      highlight("h-rewritten", { blockId: "p1", quote: "gamma" }),
      highlight("h1", { blockId: "p1", transformId: "t1", quote: "BETA" }),
      marginNote("n2", { blockId: "p1", transformId: "t2", quote: "BETA G" }, "Note"),
      insertBlocks("i2", { blockId: "p1", transformId: "t2", quote: "G delta" }, "Explanation"),
    );

    it("displays the last transform and attaches annotations to its text", () => {
      const composed = compose(source, layer);
      expect(blockText(displayedBlock(composed, "p1"))).toBe("Alpha BETA G delta.");
      expect(composed.patches.get("t1")).toEqual({ status: "active", blockId: "p1" });
      expect(composed.patches.get("t2")).toEqual({ status: "active", blockId: "p1" });
      expect(composed.patches.get("h-source")).toEqual({
        status: "attached",
        blockId: "p1",
        range: { start: 13, end: 18 },
      });
      expect(composed.patches.get("h-rewritten")).toEqual({
        status: "collapsed",
        blockId: "p1",
        reason: "rewritten",
        transformId: "t1",
      });
      expect(composed.patches.get("h1")).toEqual({
        status: "attached",
        blockId: "p1",
        range: { start: 6, end: 10 },
      });
      expect(composed.patches.get("n2")?.status).toBe("attached");
      expect(composed.chapters[0]?.blocks.map((block) => block.origin)).toEqual([
        { author: "agent", patchId: "t2" },
        { author: "agent", patchId: "i2" },
      ]);
    });

    it("switching the first transform off deactivates the rest and collapses its dependents", () => {
      const applied = applyTransaction(layer, {
        operations: [{ type: "setEnabled", patchId: "t1", enabled: false }],
      });
      if (!applied.ok) throw new Error("rejected");
      const composed = compose(source, applied.value.layer);
      expect(composedContent(composed)).toEqual(source);
      expect(composed.patches.get("t1")).toEqual({ status: "off" });
      expect(composed.patches.get("t2")).toEqual({
        status: "inactive",
        blockId: "p1",
        switchedOff: "t1",
      });
      expect(composed.patches.get("h1")).toMatchObject({
        status: "collapsed",
        reason: "transformOff",
        transformId: "t1",
      });
      expect(composed.patches.get("n2")).toMatchObject({
        status: "collapsed",
        reason: "transformOff",
        transformId: "t2",
      });
      expect(composed.patches.get("i2")).toMatchObject({ status: "collapsed", transformId: "t2" });
      expect(composed.patches.get("h-rewritten")?.status).toBe("attached");
      expect(composed.decorations.map((decoration) => decoration.patchId)).toEqual([
        "h-source",
        "h-rewritten",
      ]);
      expect(composed.chapters[0]?.blocks).toHaveLength(1);
    });

    it("peeks at an earlier version through a local override without changing the layer", () => {
      const composed = compose(source, layer, { enabled: new Map([["t2", false]]) });
      expect(blockText(displayedBlock(composed, "p1"))).toBe("Alpha BETA GAMMA delta.");
      expect(composed.patches.get("h1")?.status).toBe("attached");
      expect(composed.patches.get("n2")?.status).toBe("collapsed");
      expect(layer.patches.every((patch) => patch.enabled)).toBe(true);
    });

    it("reports a transform with the same base as an earlier one as detached", () => {
      const conflicting = layerOf(
        ...layer.patches,
        rewrite("t3", { blockId: "p1", quote: "Alpha" }, "A"),
      );
      expect(compose(source, conflicting).patches.get("t3")).toEqual({
        status: "detached",
        reason: { kind: "chainConflict", patchId: "t1" },
      });
    });

    it("reports the dependents of a removed transform as detached", () => {
      const applied = applyTransaction(layer, { operations: [{ type: "remove", patchId: "t1" }] });
      if (!applied.ok) throw new Error("rejected");
      const states = compose(source, applied.value.layer).patches;
      expect(states.get("t2")).toEqual({
        status: "detached",
        reason: { kind: "unresolved", error: { kind: "transformNotFound", transformId: "t1" } },
      });
      expect(states.get("n2")).toEqual({
        status: "detached",
        reason: { kind: "unresolved", error: { kind: "transformDetached", transformId: "t2" } },
      });
    });
  });

  it("detaches a rewrite that a table cell boundary or a code listing's text cannot take", () => {
    const source = {
      id: "v1",
      chapters: [
        {
          id: "c",
          title: "C",
          blocks: [
            {
              type: "table" as const,
              id: "t",
              headerRows: 1,
              rows: [
                [
                  { content: [{ type: "text" as const, text: "left" }] },
                  { content: [{ type: "text" as const, text: "right" }] },
                ],
              ],
            },
            { type: "codeListing" as const, id: "code", code: "let x = 1;" },
          ],
        },
      ],
    };
    const emphasized = {
      ...rewrite("r2", { blockId: "code", quote: "x" }, ""),
      replacement: [
        { type: "emphasis" as const, children: [{ type: "text" as const, text: "y" }] },
      ],
    };
    const composed = compose(
      source,
      layerOf(
        rewrite("r1", { blockId: "t", quote: "left\tright" }, "both"),
        emphasized,
        rewrite("r3", { blockId: "t", quote: "right" }, "RIGHT"),
      ),
    );
    expect(composed.patches.get("r1")).toEqual({
      status: "detached",
      reason: { kind: "rewriteFailed", error: { kind: "rangeSpansCells" } },
    });
    expect(composed.patches.get("r2")).toEqual({
      status: "detached",
      reason: { kind: "rewriteFailed", error: { kind: "replacementNotPlainText" } },
    });
    expect(composed.patches.get("r3")).toMatchObject({
      status: "detached",
      reason: { kind: "chainConflict" },
    });
  });

  it("gives a rewritten code listing the rewrite's language, and shows a gloss as a decoration", () => {
    const source = {
      id: "v1",
      chapters: [
        {
          id: "c",
          title: "C",
          blocks: [
            { type: "codeListing" as const, id: "code", language: "python", code: "print(1)" },
            paragraph("p", "The borrow checker rejects it."),
          ],
        },
      ],
    };
    const translated = {
      ...rewrite("r1", { blockId: "code", quote: "print(1)" }, 'fn main() { println!("1"); }'),
      language: "rust",
      verification: { state: "pending" as const },
    };
    const gloss = {
      ...highlight("g1", { blockId: "p", quote: "borrow checker" }),
      author: "agent" as const,
      trigger: { kind: "rule" as const, ruleId: "rule-1" },
      operation: "gloss" as const,
      term: "borrow checker",
      short: "Rust's check of references",
      body: [paragraph("g1-p", "The part of the compiler that checks references.")],
      outside: true,
    };
    const composed = compose(source, layerOf(translated, gloss));
    const [listing] = composed.chapters[0]?.blocks ?? [];
    expect(listing).toMatchObject({
      type: "codeListing",
      language: "rust",
      code: 'fn main() { println!("1"); }',
    });
    expect(composed.decorations).toContainEqual(
      expect.objectContaining({
        patchId: "g1",
        type: "gloss",
        term: "borrow checker",
        short: "Rust's check of references",
        outside: true,
        range: { start: 4, end: 18 },
      }),
    );
  });

  it("rewrites the quoted text of a table that has an empty row", () => {
    const source = {
      id: "v1",
      chapters: [
        {
          id: "c",
          title: "C",
          blocks: [
            {
              type: "table" as const,
              id: "t",
              headerRows: 0,
              rows: [[], [{ content: [{ type: "text" as const, text: "ABC" }] }]],
            },
          ],
        },
      ],
    };
    const composed = compose(source, layerOf(rewrite("r", { blockId: "t", quote: "B" }, "X")));
    expect(composed.patches.get("r")).toEqual({ status: "active", blockId: "t" });
    expect(blockText(displayedBlock(composed, "t"))).toBe("\nAXC");
  });
});
