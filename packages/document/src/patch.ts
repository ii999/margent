import type { Block, Inline, InsertedBlock } from "./model.js";
import { err, ok, type Result } from "./result.js";

/** Who wrote a patch. The source author is not an author of patches. */
export type Author = "agent" | "reader";

/** What caused a patch. A patch produced by a standing rewrite rule names the rule. */
export type Trigger =
  | { readonly kind: "conversation" }
  | { readonly kind: "rule"; readonly ruleId: string }
  | { readonly kind: "proactive" }
  | { readonly kind: "goal"; readonly goalId: string }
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

/** The level at which a rewritten code listing was checked. */
export type VerificationLevel = "syntax" | "compile" | "run";

/**
 * The outcome of verifying a rewritten code listing. Only `verified` is displayed with a check
 * mark. `unverified` means no check could decide: no toolchain for the language is installed
 * (`noToolchain`), the product has no checker for it (`noChecker`), or the listing depends on
 * packages that the sandbox cannot download (`packages`).
 */
export type Verification =
  | { readonly state: "pending" }
  | {
      readonly state: "verified";
      readonly level: VerificationLevel;
      readonly toolchain: string;
    }
  | {
      readonly state: "failed";
      readonly level: VerificationLevel;
      readonly toolchain: string;
      readonly diagnostic: string;
    }
  | {
      readonly state: "unverified";
      readonly reason: "noToolchain" | "noChecker" | "packages";
      readonly diagnostic?: string;
    };

/** Replaces the quoted passage with `replacement`, producing a derived version of the block. */
export interface RewritePatch extends PatchHeader {
  readonly kind: "transform";
  readonly operation: "rewrite";
  readonly replacement: readonly Inline[];
  /** For a code listing, the programming language of the rewritten code, which it then shows. */
  readonly language?: string;
  /** For a rewrite of a whole code listing by the agent, the outcome of verifying it. */
  readonly verification?: Verification;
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

/**
 * A short gloss on an occurrence of a term, a person, a work, or an event, which opens to a longer
 * explanation. `outside` says that the gloss draws on knowledge from outside the document.
 */
export interface GlossPatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "gloss";
  readonly compact?: true;
  readonly term: string;
  readonly short: string;
  readonly body: readonly Block[];
  readonly outside: boolean;
}

/** The answer stays hidden until the reader has attempted recall. */
export interface ExercisePatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "exercise";
  readonly question: string;
  readonly answer: string;
  readonly dueAt: number;
  readonly intervalDays: number;
  readonly attempts: number;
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
  | HighlightPatch
  | MarginNotePatch
  | InsertBlocksPatch
  | PopoverPatch
  | GlossPatch
  | ExercisePatch
  | TracePatch
  | OverviewPatch
  | ArgumentPatch
  | ConversationPatch;
/** A claim and the exact passage that supports it in the immutable source. */
export interface ReadingPoint {
  readonly text: string;
  readonly reference: Anchor;
  /** Further source paragraphs when the same claim spans a paragraph break. */
  readonly continuation?: readonly Anchor[];
}

export const TRACE_ROLES = [
  "introduction",
  "definition",
  "use",
  "development",
  "contrast",
  "example",
  "limit",
] as const;
export type TraceRole = (typeof TRACE_ROLES)[number];

/** The reader's selected term stays anchored even when the evidence spans several chapters. */
export interface TracePatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "trace";
  readonly previousVersion?: true;
  readonly points: readonly (ReadingPoint & { readonly role: TraceRole })[];
}

export const ARGUMENT_ROLES = [
  "claim",
  "premise",
  "evidence",
  "assumption",
  "inference",
  "objection",
  "counterexample",
  "reply",
  "limit",
  "gap",
  "conclusion",
] as const;
export type ArgumentRole = (typeof ARGUMENT_ROLES)[number];
export interface ArgumentPoint extends ReadingPoint {
  readonly role: ArgumentRole;
  /** Earlier steps that this one uses or addresses, numbered from one in display order. */
  readonly links: readonly number[];
}

export function validArgumentLinks(points: readonly ArgumentPoint[]): boolean {
  return points.every((point, index) => point.links.every((step) => step >= 1 && step <= index));
}

/** A selection of displayed chapters, fixed to this version. A transferred
 * heading represents the run of original blocks up to the next heading.
 * Only runs entering or leaving the selection need to be recorded. */
export interface ReadingRange {
  readonly chapters: readonly OrderTarget[];
  readonly transfers?: readonly Anchor[];
}

/** A single synthesis leaves all selected chapters readable. */
export interface OverviewPatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "overview";
  readonly range: ReadingRange;
  readonly points: readonly ReadingPoint[];
  readonly previousVersion?: true;
}

export interface ArgumentPatch extends PatchHeader {
  readonly kind: "annotation";
  readonly operation: "argument";
  readonly scope: "chapter" | "section" | "selection" | "chapters";
  readonly omittedSections?: readonly Anchor[];
  readonly range?: ReadingRange;
  readonly previousVersion?: true;
  readonly points: readonly ArgumentPoint[];
}

export function pointReferences(point: ReadingPoint): readonly Anchor[] {
  return [point.reference, ...(point.continuation ?? [])];
}

export type DetailScope = "paragraph" | "section" | "chapter";
export type DetailLevel = "summary" | "expanded";

/** A section includes its heading and descendants. A chapter starts at its first quotable leaf. */
export interface DetailPatch extends PatchHeader {
  readonly kind: "arrangement";
  readonly operation: "detail";
  readonly previousVersion?: true;
  readonly scope: DetailScope;
  /** Descendant sections placed independently when the reader requested this level. */
  readonly omittedSections?: readonly Anchor[];
  readonly range?: ReadingRange;
  readonly level: DetailLevel;
  readonly points: readonly ReadingPoint[];
}

/** Only a chapter move can target an uncaptioned illustration. Its asset identifies it across versions. */
export interface OrderTarget extends Anchor {
  readonly figureAsset?: string;
}

/** The first anchor and its successors occupy their existing sibling slots in this order. */
export interface ReorderPatch extends PatchHeader {
  readonly kind: "arrangement";
  readonly operation: "reorder";
  readonly scope: "section" | "chapter";
  readonly anchor: OrderTarget;
  readonly following: readonly OrderTarget[];
}

export type OrderSequence = Pick<ReorderPatch, "scope" | "anchor" | "following">;

/** A moved subtree still belongs to its source chapter for citations, notes and saved positions. */
export interface SectionMove {
  readonly section: Anchor;
  readonly destination: OrderTarget;
  /** Insert before a native heading of the destination, or after the chapter when absent. */
  readonly before?: Anchor;
}

export interface ChapterGroup {
  readonly name: string;
  readonly chapters: readonly OrderTarget[];
}

/** A named layout freezes the active permutations. Later edits leave it available for reuse. */
export interface LayoutPatch extends PatchHeader {
  readonly kind: "arrangement";
  readonly operation: "layout";
  readonly anchor: OrderTarget;
  readonly name?: string;
  readonly groups: readonly ChapterGroup[];
  readonly moves: readonly SectionMove[];
  readonly orders: readonly OrderSequence[];
}

/** The boundaries of an original-text excerpt. Offsets are resolved at display time. */
export interface ReadingStep {
  readonly point: number;
  readonly from: Anchor;
  readonly to: Anchor;
  readonly seconds: number;
  readonly why?: string;
  readonly prerequisite?: string;
}

export interface ReadingPath {
  readonly minutes?: number;
  readonly steps: readonly ReadingStep[];
  readonly omitted: number;
}

export interface GuidePatch extends PatchHeader {
  readonly kind: "arrangement";
  readonly operation: "guide";
  readonly previousVersion?: true;
  readonly scope: "chapter" | "document" | "chapters";
  readonly range?: ReadingRange;
  readonly goal: string;
  readonly lensId?: string;
  readonly path?: ReadingPath;
  readonly profileIds?: readonly string[];
  readonly points: readonly ReadingPoint[];
}

export type ArrangementPatch = DetailPatch | ReorderPatch | LayoutPatch | GuidePatch;
export type Patch = TransformPatch | AnnotationPatch | ArrangementPatch;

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
