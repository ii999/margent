import type { Block, Inline, InsertedBlock } from "./model.js";
import { err, ok, type Result } from "./result.js";

/** Who wrote a patch. The source author is not an author of patches. */
export type Author = "agent" | "reader";

/** What caused a patch. A patch produced by a standing rewrite rule names the rule. */
export type Trigger =
  | { readonly kind: "conversation" }
  | { readonly kind: "rule"; readonly ruleId: string }
  | { readonly kind: "proactive" }
  | { readonly kind: "readerAction" };

/**
 * The location a patch refers to: a leaf block and a quotation of its text, after the W3C
 * TextQuoteSelector. Without `transformId` the quotation is taken from the source text of the
 * block; with it, from the text that the transform patch `transformId` produces for the block.
 */
export interface Anchor {
  readonly blockId: string;
  readonly transformId?: string;
  readonly quote: string;
  readonly prefix?: string;
  readonly suffix?: string;
}

interface PatchHeader {
  readonly id: string;
  readonly anchor: Anchor;
  readonly author: Author;
  readonly trigger: Trigger;
  readonly pinned: boolean;
  /** Whether the patch is switched on in the shared layer. */
  readonly enabled: boolean;
  /** Milliseconds since the Unix epoch. */
  readonly createdAt: number;
}

/** Replaces the quoted passage with `replacement`, producing a derived version of the block. */
export interface RewritePatch extends PatchHeader {
  readonly kind: "transform";
  readonly operation: "rewrite";
  readonly replacement: readonly Inline[];
}

export interface HighlightPatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "highlight";
}

/** A note in the margin beside the quoted passage. */
export interface MarginNotePatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "marginNote";
  readonly note: readonly Block[];
}

/** Blocks displayed after the anchor's block, such as an explanation of the quoted passage. */
export interface InsertBlocksPatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "insertBlocks";
  readonly blocks: readonly InsertedBlock[];
}

/** A popover on the quoted passage that the reader has kept. */
export interface PopoverPatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "popover";
  readonly body: readonly Block[];
}

/** Anchors a conversation to a passage. Its messages are stored separately. */
export interface ConversationPatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "conversation";
  readonly author: "reader";
  readonly trigger: { readonly kind: "conversation" };
  readonly conversationId: string;
}

export type TransformPatch = RewritePatch;
export type AnnotationPatch =
  HighlightPatch | MarginNotePatch | InsertBlocksPatch | PopoverPatch | ConversationPatch;
export type Patch = TransformPatch | AnnotationPatch;

/**
 * The patches applied to one source version, ordered by creation time and then by ID. The order
 * is canonical, so two layers with the same patches are deeply equal, and it decides the order in
 * which annotations on one block are displayed.
 */
export interface PatchLayer {
  readonly patches: readonly Patch[];
}

/** The author of a node of the displayed document, and the patch that produced it, if any. */
export type Origin =
  { readonly author: "source" } | { readonly author: Author; readonly patchId: string };

/** The extension that every node of a composed document carries. */
export interface Composed {
  readonly origin: Origin;
}

export const SOURCE_ORIGIN: Origin = { author: "source" };

export function patchOrigin(patch: Patch): Origin {
  return { author: patch.author, patchId: patch.id };
}

export const emptyLayer: PatchLayer = { patches: [] };

export function comparePatches(a: Patch, b: Patch): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * Builds a layer from patches in any order, such as patches loaded from storage. Patch IDs must
 * be unique. Dependencies are not checked: a patch whose dependency is missing is reported as
 * detached by composition.
 */
export function createLayer(
  patches: readonly Patch[],
): Result<PatchLayer, { readonly kind: "duplicatePatch"; readonly patchId: string }> {
  const seen = new Set<string>();
  for (const patch of patches) {
    if (seen.has(patch.id)) return err({ kind: "duplicatePatch", patchId: patch.id });
    seen.add(patch.id);
  }
  return ok({ patches: [...patches].sort(comparePatches) });
}
