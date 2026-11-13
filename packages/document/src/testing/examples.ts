/** Builders for the example-based tests of this package. */

import type { Block, SourceVersion } from "../model.js";
import type {
  Anchor,
  HighlightPatch,
  InsertBlocksPatch,
  MarginNotePatch,
  RewritePatch,
} from "../patch.js";

export function paragraph(id: string, text: string): Block {
  return { type: "paragraph", id, content: [{ type: "text", text }] };
}

/** A source version with one chapter of paragraphs, given as `[id, text]` pairs. */
export function sourceOf(...paragraphs: readonly (readonly [string, string])[]): SourceVersion {
  return {
    id: "v1",
    chapters: [
      { id: "c1", title: "Chapter", blocks: paragraphs.map(([id, text]) => paragraph(id, text)) },
    ],
  };
}

const header = {
  author: "agent" as const,
  trigger: { kind: "conversation" as const },
  pinned: false,
  enabled: true,
};

let clock = 0;

export function rewrite(id: string, anchor: Anchor, text: string): RewritePatch {
  return {
    ...header,
    id,
    anchor,
    createdAt: ++clock,
    kind: "transform",
    operation: "rewrite",
    replacement: [{ type: "text", text }],
  };
}

export function highlight(id: string, anchor: Anchor): HighlightPatch {
  return {
    ...header,
    author: "reader",
    trigger: { kind: "readerAction" },
    id,
    anchor,
    createdAt: ++clock,
    kind: "annotation",
    operation: "highlight",
  };
}

export function marginNote(id: string, anchor: Anchor, text: string): MarginNotePatch {
  return {
    ...header,
    id,
    anchor,
    createdAt: ++clock,
    kind: "annotation",
    operation: "marginNote",
    note: [paragraph(`${id}-p`, text)],
  };
}

export function insertBlocks(id: string, anchor: Anchor, text: string): InsertBlocksPatch {
  return {
    ...header,
    id,
    anchor,
    createdAt: ++clock,
    kind: "annotation",
    operation: "insertBlocks",
    blocks: [{ type: "callout", id: `${id}-c`, blocks: [paragraph(`${id}-p`, text)] }],
  };
}
