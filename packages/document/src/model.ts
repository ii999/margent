import type { ReadingViewBlock } from "./reading-view.js";

/**
 * The block model of a source version.
 *
 * Every node type takes a type parameter `X` for extra fields that each node carries. Source
 * content leaves it at `unknown`, which adds nothing; composed content adds the node's origin.
 * One family of types therefore describes both the immutable source and the displayed document.
 */

export interface TextRun {
  readonly type: "text";
  readonly text: string;
}

export interface Emphasis<X = unknown> {
  readonly type: "emphasis";
  readonly children: readonly Inline<X>[];
}

export interface Strong<X = unknown> {
  readonly type: "strong";
  readonly children: readonly Inline<X>[];
}

export interface InlineCode {
  readonly type: "inlineCode";
  readonly text: string;
}

/** Where the reader's material was found in an outside address that the policy module denied. */
export type ProtectedMaterial = "notes" | "otherDocument" | "conversation" | "memory";

/** The form in which the policy module found protected material in an address. */
export type MaterialEncoding = "plain" | "percent" | "base64" | "hex";

/**
 * Why the gate on untrusted content denied an action in agent output: the policy module found the
 * reader's material in the address, the reviewer judged that the action does not serve the reader's
 * request, or the review could not be completed.
 */
export type BlockedReason =
  | {
      readonly by: "policy";
      readonly material: ProtectedMaterial;
      readonly encoding: MaterialEncoding;
    }
  | { readonly by: "reviewer"; readonly explanation: string }
  | { readonly by: "reviewUnavailable" };

/** A denied action in agent output. `id` identifies it within its patch or popover. */
export interface Blocked {
  readonly id: string;
  readonly reason: BlockedReason;
}

/**
 * A link to an outside address, or a location link to a block of the same source. An outside link
 * in agent output that the gate denied carries `blocked` and is shown as blocked until the reader
 * allows it.
 */
export type LinkTarget =
  | { readonly kind: "external"; readonly href: string; readonly blocked?: Blocked }
  | { readonly kind: "location"; readonly blockId: string };

export interface Link<X = unknown> {
  readonly type: "link";
  readonly target: LinkTarget;
  readonly children: readonly Inline<X>[];
}

/** A reference to the footnote block whose ID is `footnoteId`. */
export interface FootnoteReference {
  readonly type: "footnoteReference";
  readonly footnoteId: string;
}

export interface LineBreak {
  readonly type: "lineBreak";
}

export interface InlineFormula {
  readonly type: "inlineFormula";
  readonly tex: string;
}

export type Inline<X = unknown> = X &
  (
    | TextRun
    | Emphasis<X>
    | Strong<X>
    | InlineCode
    | Link<X>
    | FootnoteReference
    | LineBreak
    | InlineFormula
  );

export interface Paragraph<X = unknown> {
  readonly type: "paragraph";
  readonly id: string;
  readonly content: readonly Inline<X>[];
}

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export interface Heading<X = unknown> {
  readonly type: "heading";
  readonly id: string;
  readonly level: HeadingLevel;
  readonly content: readonly Inline<X>[];
}

export interface CodeListing {
  readonly type: "codeListing";
  readonly id: string;
  readonly language?: string;
  readonly code: string;
}

/**
 * An image. `asset` is the path of the local copy among the source version's assets, or, when
 * `fetchedFrom` names the outside address of an image in agent output, among the images the
 * service fetched for the source. An outside image that the gate denied carries `blocked` and an
 * empty `asset`, and is fetched only when the reader allows it.
 */
export interface Figure<X = unknown> {
  readonly type: "figure";
  readonly id: string;
  readonly asset: string;
  readonly alt: string;
  readonly caption: readonly Inline<X>[];
  readonly fetchedFrom?: string;
  readonly blocked?: Blocked;
}

export type TableCell<X = unknown> = X & { readonly content: readonly Inline<X>[] };

/** A table whose first `headerRows` rows are header rows. */
export interface Table<X = unknown> {
  readonly type: "table";
  readonly id: string;
  readonly headerRows: number;
  readonly rows: readonly (readonly TableCell<X>[])[];
}

/** Displayed mathematics on a line of its own, as TeX source. */
export interface Formula {
  readonly type: "formula";
  readonly id: string;
  readonly tex: string;
}

export interface ThematicBreak {
  readonly type: "thematicBreak";
  readonly id: string;
}

export type ListItem<X = unknown> = X & { readonly blocks: readonly Block<X>[] };

export interface List<X = unknown> {
  readonly type: "list";
  readonly id: string;
  readonly ordered: boolean;
  /** The number of the first item of an ordered list that does not start at 1. */
  readonly start?: number;
  readonly items: readonly ListItem<X>[];
}

export interface BlockQuote<X = unknown> {
  readonly type: "blockQuote";
  readonly id: string;
  readonly blocks: readonly Block<X>[];
}

/** A footnote. Inline content refers to it by its block ID. */
export interface Footnote<X = unknown> {
  readonly type: "footnote";
  readonly id: string;
  readonly blocks: readonly Block<X>[];
}

/** A set-off aside, such as an explanation the agent inserts or an admonition in documentation. */
export interface Callout<X = unknown> {
  readonly type: "callout";
  readonly id: string;
  readonly blocks: readonly Block<X>[];
}

/** A block that holds text directly. Only leaf blocks have a plain-text projection. */
export type LeafBlock<X = unknown> = X &
  (
    | Paragraph<X>
    | Heading<X>
    | CodeListing
    | Figure<X>
    | Table<X>
    | Formula
    | ReadingViewBlock
    | ThematicBreak
  );

/** A block that holds other blocks. */
export type ContainerBlock<X = unknown> = X & (List<X> | BlockQuote<X> | Footnote<X> | Callout<X>);

export type Block<X = unknown> = LeafBlock<X> | ContainerBlock<X>;

/** The blocks a patch may insert into the document. */
export type InsertedBlock<X = unknown> = X &
  (Callout<X> | Figure<X> | Table<X> | CodeListing | ReadingViewBlock);

export interface Chapter {
  readonly id: string;
  readonly title: string;
  /** For a Markdown file set, the file's POSIX path relative to the content root. */
  readonly path?: string;
  readonly blocks: readonly Block[];
}

/** One imported version of a source. Block IDs are unique within the version. */
export interface SourceVersion {
  readonly id: string;
  readonly chapters: readonly Chapter[];
}

/** Separates the cells of a table row in the plain-text projection. */
export const TABLE_CELL_SEPARATOR = "\t";
/** Separates the rows of a table in the plain-text projection. */
export const TABLE_ROW_SEPARATOR = "\n";

export function isLeafBlock<X>(block: Block<X>): block is LeafBlock<X> {
  switch (block.type) {
    case "list":
    case "blockQuote":
    case "footnote":
    case "callout":
      return false;
    default:
      return true;
  }
}

/** The length of an inline node in the plain-text projection. */
export function inlineLength<X>(node: Inline<X>): number {
  switch (node.type) {
    case "text":
    case "inlineCode":
      return node.text.length;
    case "inlineFormula":
      return node.tex.length;
    case "lineBreak":
      return 1;
    case "footnoteReference":
      return 0;
    case "emphasis":
    case "strong":
    case "link":
      return node.children.reduce((sum, child) => sum + inlineLength(child), 0);
  }
}

/** The plain-text projection of inline content. */
export function inlineText<X>(nodes: readonly Inline<X>[]): string {
  let text = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "inlineCode":
        text += node.text;
        break;
      case "inlineFormula":
        text += node.tex;
        break;
      case "lineBreak":
        text += "\n";
        break;
      case "footnoteReference":
        break;
      case "emphasis":
      case "strong":
      case "link":
        text += inlineText(node.children);
        break;
    }
  }
  return text;
}

/** The plain-text projection of a leaf block: the text that anchors quote. */
export function blockText<X>(block: LeafBlock<X>): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlineText(block.content);
    case "codeListing":
      return block.code;
    case "figure":
      return inlineText(block.caption);
    case "table":
      return block.rows
        .map((row) => row.map((cell) => inlineText(cell.content)).join(TABLE_CELL_SEPARATOR))
        .join(TABLE_ROW_SEPARATOR);
    case "formula":
      return block.tex;
    case "readingView":
      return block.view.title;
    case "thematicBreak":
      return "";
  }
}

/** The child blocks of a container block, with list items flattened in order. */
export function childBlocks<X>(block: ContainerBlock<X>): readonly Block<X>[] {
  return block.type === "list" ? block.items.flatMap((item) => item.blocks) : block.blocks;
}

/** A leaf block of a source version together with its plain-text projection. */
export interface IndexedBlock {
  readonly chapterId: string;
  readonly block: LeafBlock;
  readonly text: string;
}

function collectLeaves(
  chapterId: string,
  blocks: readonly Block[],
  into: Map<string, IndexedBlock>,
): void {
  for (const block of blocks) {
    if (isLeafBlock(block)) {
      into.set(block.id, { chapterId, block, text: blockText(block) });
    } else {
      collectLeaves(chapterId, childBlocks(block), into);
    }
  }
}

/** Indexes the leaf blocks of a source version by ID. Iteration follows document order. */
export function indexLeafBlocks(source: SourceVersion): ReadonlyMap<string, IndexedBlock> {
  const index = new Map<string, IndexedBlock>();
  for (const chapter of source.chapters) {
    collectLeaves(chapter.id, chapter.blocks, index);
  }
  return index;
}
