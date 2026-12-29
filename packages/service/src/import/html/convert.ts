/**
 * Conversion of HTML syntax trees into the block model.
 *
 * Every HTML-based input, which is Markdown, the XHTML chapters of an EPUB file, and the main
 * content of a web page, reaches this module as one `HtmlDocument` per chapter. The converter
 * keeps the structure the block model can express, which is headings, paragraphs, lists,
 * quotations, code listings with their language, tables, figures, formulas, footnotes, callouts,
 * and inline formatting and links, and drops everything else: scripts, styles, forms, embedded
 * media, and every reference to a remote resource. Images become figures that name a local asset,
 * which the reader of the input has already stored.
 *
 * Links and footnote references can point into other chapters, so all chapters of a source are
 * converted together. Location links and footnote references are resolved after every chapter
 * has its block IDs.
 */

import type {
  Block,
  Chapter,
  Figure,
  Formula,
  HeadingLevel,
  Inline,
  ListItem,
  TableCell,
} from "@margent/document";
import type { IdAllocator } from "../ids.js";
import type { ImportWarning } from "../types.js";
import { codeLanguage } from "./code.js";
import { mathContent } from "./math.js";
import {
  attr,
  element,
  hasClass,
  semanticTypes,
  textContent,
  tokens,
  type HtmlElement,
  type HtmlNode,
} from "./tree.js";

/** Where a link found in a document leads. */
export type LinkResolution =
  | { readonly kind: "external"; readonly href: string }
  | { readonly kind: "location"; readonly blockId: string }
  | { readonly kind: "internal"; readonly document: string; readonly fragment?: string }
  | { readonly kind: "unresolved" };

/** The local asset that an image source was stored as, or why it could not be stored. */
export type ImageOutcome =
  | { readonly ok: true; readonly asset: string }
  | { readonly ok: false; readonly reason: string; readonly localNetwork?: true };

/** One chapter of a source as an HTML tree, with the input-specific resolution of references. */
export interface HtmlDocument {
  /** Identifies the document in links: an EPUB item path, a Markdown file path, or a page URL. */
  readonly key: string;
  /** The chapter title from a table of contents, if the input has one. */
  readonly title?: string;
  /** For a Markdown file set, the file's POSIX path relative to the content root. */
  readonly path?: string;
  readonly body: HtmlElement;
  readonly resolveLink: (href: string) => LinkResolution;
  /** The outcome of storing an image source that `imageSources` reported for this document. */
  readonly image: (src: string) => ImageOutcome;
}

export interface Conversion {
  readonly chapters: readonly Chapter[];
  /** Resolved input paths and fragments. Navigation uses the same targets as internal links. */
  readonly anchors: ReadonlyMap<string, string>;
  readonly warnings: readonly ImportWarning[];
}

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "body",
  "caption",
  "center",
  "details",
  "dialog",
  "dd",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "html",
  "li",
  "main",
  "menu",
  "nav",
  "ol",
  "p",
  "pre",
  "root",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
  "audio",
  "video",
  "iframe",
  "object",
  "embed",
  "canvas",
]);

/** Elements dropped together with their content. */
const DROPPED_TAGS = new Set([
  "head",
  "title",
  "meta",
  "link",
  "style",
  "script",
  "noscript",
  "template",
  "map",
  "area",
  "param",
  "source",
  "track",
  "button",
  "select",
  "textarea",
  "option",
  "optgroup",
  "datalist",
  "output",
  "progress",
  "meter",
  "frame",
  "frameset",
  "applet",
  "wbr",
  "base",
]);

/** Embedded content that the block model cannot hold. */
const UNSUPPORTED_TAGS = new Set(["audio", "video", "iframe", "object", "embed", "canvas"]);

/** Classes of visually hidden text, edit links, and decorative anchors. */
const DROPPED_CLASSES = [
  "sr-only",
  "visually-hidden",
  "screen-reader-text",
  "mw-editsection",
  "headerlink",
  "katex-html",
  "example-header",
  "language-name",
];

/** Classes of links that make a heading link to itself, which carry no reference. */
const SELF_ANCHOR_CLASSES = ["heading-anchor", "header-anchor", "anchor-link", "anchor"];

const CALLOUT_CLASSES = ["admonition", "notecard", "callout", "alert", "theme-admonition"];

const FOOTNOTE_TYPES = new Set(["footnote", "endnote", "rearnote", "doc-footnote", "doc-endnote"]);

const NOTEREF_CLASSES = ["footnote-ref", "fnref", "noteref", "footnote-reference", "fnanchor"];
const BACKLINK_CLASSES = ["footnote-backref", "fnback", "footnote-back"];

const GITHUB_ALERTS: Readonly<Record<string, string>> = {
  NOTE: "Note",
  TIP: "Tip",
  IMPORTANT: "Important",
  WARNING: "Warning",
  CAUTION: "Caution",
};

const SUPERSCRIPTS: Readonly<Record<string, string>> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "−": "⁻",
  "=": "⁼",
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
  i: "ⁱ",
};

const SUBSCRIPTS: Readonly<Record<string, string>> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
  "−": "₋",
  "=": "₌",
  "(": "₍",
  ")": "₎",
  a: "ₐ",
  e: "ₑ",
  o: "ₒ",
  x: "ₓ",
  h: "ₕ",
  k: "ₖ",
  l: "ₗ",
  m: "ₘ",
  n: "ₙ",
  p: "ₚ",
  s: "ₛ",
  t: "ₜ",
};

/** Whether an element and its content are left out of the converted document. */
export function isDropped(node: HtmlElement): boolean {
  if (DROPPED_TAGS.has(node.tag) && mathContent(node) === undefined) {
    return true;
  }
  if (node.tag === "input") {
    return attr(node, "type")?.toLowerCase() !== "checkbox";
  }
  if (node.tag === "rp" || node.tag.startsWith("mjx-")) {
    return node.tag !== "mjx-container";
  }
  if ("hidden" in node.attrs) {
    return true;
  }
  if (/display\s*:\s*none/iu.test(attr(node, "style") ?? "")) {
    return mathContent(node) === undefined;
  }
  if (attr(node, "aria-hidden") === "true" && mathContent(node) === undefined) {
    return true;
  }
  const classes = tokens(node, "class");
  return DROPPED_CLASSES.some((name) => classes.includes(name));
}

/** Picks the image source of an `img` element: the largest reasonable candidate it offers. */
export function imageSource(img: HtmlElement): string | undefined {
  const srcset = attr(img, "srcset") ?? attr(img, "data-srcset");
  if (srcset !== undefined) {
    let best: { url: string; score: number } | undefined;
    for (const candidate of srcset.split(/,\s+/u)) {
      const [url, descriptor = "1x"] = candidate.trim().split(/\s+/u);
      if (url === undefined || url === "") {
        continue;
      }
      const value = Number.parseFloat(descriptor);
      // Prefer the largest candidate up to twice the density or 2000 pixels wide.
      const score = descriptor.endsWith("w")
        ? value <= 2000
          ? value
          : -value
        : value <= 2
          ? value * 1000
          : -value;
      if (best === undefined || score > best.score) {
        best = { url, score };
      }
    }
    if (best !== undefined) {
      return best.url;
    }
  }
  const lazy = attr(img, "data-src") ?? attr(img, "data-original") ?? attr(img, "data-lazy-src");
  const src = attr(img, "src");
  if (lazy !== undefined && (src === undefined || src.startsWith("data:"))) {
    return lazy;
  }
  return src ?? lazy;
}

function svgImageSource(svg: HtmlElement): string | undefined {
  for (const child of svg.children) {
    if (child.type !== "element") {
      continue;
    }
    if (child.tag === "image") {
      return attr(child, "href") ?? attr(child, "xlink:href");
    }
    const nested = svgImageSource(child);
    if (nested !== undefined) {
      return nested;
    }
  }
  return undefined;
}

/**
 * The image sources a document's converted content refers to, in document order. The reader of
 * an input stores each one as an asset before conversion, which itself does no I/O.
 */
export function imageSources(body: HtmlElement): readonly string[] {
  const sources: string[] = [];
  const visit = (node: HtmlElement): void => {
    if (isDropped(node) || mathContent(node) !== undefined) {
      return;
    }
    if (node.tag === "img") {
      const src = imageSource(node);
      if (src !== undefined) {
        sources.push(src);
      }
      return;
    }
    if (node.tag === "svg") {
      const src = svgImageSource(node);
      if (src !== undefined) {
        sources.push(src);
      }
      return;
    }
    for (const child of node.children) {
      if (child.type === "element") {
        visit(child);
      }
    }
  };
  visit(body);
  return sources;
}

// Placeholders for references that are resolved after every chapter has its block IDs. They
// begin with a character that never occurs in an ID.
const PENDING = "\u0000";

interface PendingLink {
  readonly key: string;
  readonly fallbackKey: string;
  readonly document: string;
  readonly href: string;
}

/** A block that interrupts inline content, such as an image inside a paragraph. */
interface Breakout {
  readonly type: "breakout";
  readonly make: () => Block | undefined;
  /** The inline content that replaces the block where blocks cannot appear, as in a table cell. */
  readonly inline: readonly Inline[];
}

type InlineItem = Inline | Breakout | InlineContainer;

/** An inline container whose children may still hold breakouts. */
interface InlineContainer {
  readonly type: "container";
  readonly wrap: (children: readonly Inline[]) => Inline;
  readonly children: readonly InlineItem[];
}

interface FootnoteTarget {
  readonly key: string;
}

class SourceConverter {
  readonly warnings: ImportWarning[] = [];
  /** `document#id` and `document` keys to the block they lead to. */
  readonly anchors = new Map<string, string>();
  /**
   * `document#id` keys with the ID reduced to letters and digits, for fragments that another
   * generator's heading IDs spell differently, such as `resolve-conditions` for
   * `resolveconditions`.
   */
  readonly looseAnchors = new Map<string, string>();
  readonly footnoteElements = new Map<HtmlElement, FootnoteTarget>();
  readonly noteRefs = new Map<HtmlElement, FootnoteTarget>();
  /** `document#id` keys of note references, which footnotes link back to. */
  readonly backlinkTargets = new Set<string>();
  readonly footnoteIds = new Map<string, string>();
  readonly pendingLinks: PendingLink[] = [];
  private footnoteCount = 0;

  constructor(
    readonly ids: IdAllocator,
    private readonly documents: readonly HtmlDocument[],
  ) {}

  convert(): Conversion {
    this.collectFootnotes();
    const chapters: Chapter[] = [];
    for (const document of this.documents) {
      const converter = new DocumentConverter(this, document);
      const blocks = converter.convert();
      if (blocks.length === 0) {
        this.warnings.push({ kind: "emptyChapter", document: document.key });
        continue;
      }
      chapters.push({
        id: this.ids.allocate(),
        title: document.title ?? firstHeadingText(blocks) ?? "",
        ...(document.path === undefined ? {} : { path: document.path }),
        blocks,
      });
    }
    return {
      chapters: chapters.map((chapter) => ({
        ...chapter,
        blocks: chapter.blocks.map((block) => this.resolveBlock(block)),
      })),
      warnings: this.warnings,
      anchors: this.anchors,
    };
  }

  private documentByKey(key: string): HtmlDocument | undefined {
    return this.documents.find((document) => document.key === key);
  }

  /**
   * Finds the note references of every document and the footnotes they lead to, so that a
   * footnote is recognized wherever it appears, including in another chapter.
   */
  private collectFootnotes(): void {
    const indexes = new Map<string, Map<string, readonly HtmlElement[]>>();
    const indexOf = (document: HtmlDocument): Map<string, readonly HtmlElement[]> => {
      let index = indexes.get(document.key);
      if (index === undefined) {
        index = new Map();
        const path: HtmlElement[] = [];
        const visit = (node: HtmlElement): void => {
          path.push(node);
          const id = attr(node, "id") ?? (node.tag === "a" ? attr(node, "name") : undefined);
          if (id !== undefined && !index?.has(id)) {
            index?.set(id, [...path]);
          }
          for (const child of node.children) {
            if (child.type === "element") {
              visit(child);
            }
          }
          path.pop();
        };
        visit(document.body);
        indexes.set(document.key, index);
      }
      return index;
    };

    for (const document of this.documents) {
      const visit = (node: HtmlElement, ancestors: HtmlElement[]): void => {
        if (
          node.tag !== "a" &&
          semanticTypes(node).some((type) => FOOTNOTE_TYPES.has(type)) &&
          !this.footnoteElements.has(node)
        ) {
          this.footnoteElements.set(node, this.newFootnote());
        }
        if (node.tag === "a" && isNoteRef(node, ancestors)) {
          this.registerNoteRef(document, node, ancestors, indexOf);
        }
        ancestors.push(node);
        for (const child of node.children) {
          if (child.type === "element") {
            visit(child, ancestors);
          }
        }
        ancestors.pop();
      };
      visit(document.body, []);
    }
  }

  private newFootnote(): FootnoteTarget {
    this.footnoteCount += 1;
    return { key: `fn${String(this.footnoteCount)}` };
  }

  private registerNoteRef(
    document: HtmlDocument,
    anchor: HtmlElement,
    ancestors: readonly HtmlElement[],
    indexOf: (document: HtmlDocument) => Map<string, readonly HtmlElement[]>,
  ): void {
    const href = attr(anchor, "href");
    if (href === undefined) {
      return;
    }
    const resolution = document.resolveLink(href);
    if (resolution.kind !== "internal" || resolution.fragment === undefined) {
      return;
    }
    const targetDocument = this.documentByKey(resolution.document);
    if (targetDocument === undefined) {
      return;
    }
    const path = indexOf(targetDocument).get(resolution.fragment);
    if (path === undefined) {
      return;
    }
    const footnote = footnoteElement(path);
    if (footnote === undefined || footnote === anchor || ancestors.includes(footnote)) {
      return;
    }
    let target = this.footnoteElements.get(footnote);
    if (target === undefined) {
      target = this.newFootnote();
      this.footnoteElements.set(footnote, target);
    }
    this.noteRefs.set(anchor, target);
    // A footnote links back to the reference, or to an empty anchor placed right next to it.
    const parent = ancestors.at(-1);
    const siblings =
      parent === undefined ? [] : parent.children.filter((child) => child.type === "element");
    const position = siblings.indexOf(anchor);
    const neighbours = [siblings[position - 1], siblings[position + 1]].filter(
      (node): node is HtmlElement =>
        node?.type === "element" && node.tag === "a" && textContent(node).trim() === "",
    );
    for (const node of [anchor, ...ancestors.slice(-2), ...neighbours]) {
      const id = attr(node, "id") ?? attr(node, "name");
      if (id !== undefined) {
        this.backlinkTargets.add(`${document.key}#${id}`);
      }
    }
  }

  pendingLink(document: HtmlDocument, href: string, target: string, fragment?: string): string {
    const marker = `${PENDING}${String(this.pendingLinks.length)}`;
    this.pendingLinks.push({
      key: fragment === undefined ? target : `${target}#${fragment}`,
      fallbackKey: target,
      document: document.key,
      href,
    });
    return marker;
  }

  private resolveInlines(nodes: readonly Inline[]): Inline[] {
    const out: Inline[] = [];
    for (const node of nodes) {
      switch (node.type) {
        case "link": {
          const children = this.resolveInlines(node.children);
          if (node.target.kind === "location" && node.target.blockId.startsWith(PENDING)) {
            const pending = this.pendingLinks[Number(node.target.blockId.slice(1))];
            const blockId =
              pending === undefined
                ? undefined
                : (this.anchors.get(pending.key) ??
                  this.looseAnchors.get(looseKey(pending.key)) ??
                  this.anchors.get(pending.fallbackKey));
            if (blockId === undefined) {
              if (pending !== undefined) {
                this.warnings.push({
                  kind: "unresolvedLink",
                  document: pending.document,
                  href: pending.href,
                });
              }
              out.push(...children);
            } else {
              out.push({ type: "link", target: { kind: "location", blockId }, children });
            }
          } else {
            out.push({ ...node, children });
          }
          break;
        }
        case "emphasis":
        case "strong":
          out.push({ ...node, children: this.resolveInlines(node.children) });
          break;
        case "footnoteReference": {
          const blockId = this.footnoteIds.get(node.footnoteId.slice(PENDING.length));
          if (blockId !== undefined) {
            out.push({ type: "footnoteReference", footnoteId: blockId });
          }
          break;
        }
        default:
          out.push(node);
      }
    }
    return mergeText(out);
  }

  private resolveBlock(block: Block): Block {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return { ...block, content: this.resolveInlines(block.content) };
      case "figure":
        return { ...block, caption: this.resolveInlines(block.caption) };
      case "table":
        return {
          ...block,
          rows: block.rows.map((row) =>
            row.map((cell) => ({ content: this.resolveInlines(cell.content) })),
          ),
        };
      case "list":
        return {
          ...block,
          items: block.items.map((item) => ({
            blocks: item.blocks.map((child) => this.resolveBlock(child)),
          })),
        };
      case "blockQuote":
      case "footnote":
      case "callout":
        return { ...block, blocks: block.blocks.map((child) => this.resolveBlock(child)) };
      default:
        return block;
    }
  }
}

/** A `document#id` key with the ID reduced to lowercase letters and digits. */
function looseKey(key: string): string {
  const hash = key.indexOf("#");
  return hash === -1
    ? key
    : `${key.slice(0, hash)}#${key
        .slice(hash + 1)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, "")}`;
}

function firstHeadingText(blocks: readonly Block[]): string | undefined {
  for (const block of blocks) {
    if (block.type === "heading") {
      return inlinePlainText(block.content).trim();
    }
  }
  return undefined;
}

function inlinePlainText(nodes: readonly Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
        case "inlineCode":
          return node.text;
        case "inlineFormula":
          return node.tex;
        case "lineBreak":
          return " ";
        case "footnoteReference":
          return "";
        default:
          return inlinePlainText(node.children);
      }
    })
    .join("");
}

const NOTEREF_TEXT = /^[[(]?[\p{L}\p{N}*†‡§¶]{1,4}[\])]?$/u;

/** Whether a link is a reference to a footnote, by its markup or by its usual typography. */
function isNoteRef(anchor: HtmlElement, ancestors: readonly HtmlElement[]): boolean {
  const href = attr(anchor, "href");
  if (href?.includes("#") !== true) {
    return false;
  }
  const types = semanticTypes(anchor);
  if (types.includes("noteref") || types.includes("doc-noteref")) {
    return true;
  }
  if ("data-footnote-ref" in anchor.attrs) {
    return true;
  }
  const classes = tokens(anchor, "class");
  const parent = ancestors.at(-1);
  if (
    NOTEREF_CLASSES.some(
      (name) => classes.includes(name) || (parent !== undefined && hasClass(parent, name)),
    )
  ) {
    return true;
  }
  const superscript =
    parent?.tag === "sup" ||
    anchor.children.some((child) => child.type === "element" && child.tag === "sup");
  return superscript && NOTEREF_TEXT.test(textContent(anchor).trim());
}

const FOOTNOTE_BLOCK_TAGS = new Set(["p", "li", "div", "aside", "dd", "section", "blockquote"]);
const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

/**
 * The element that holds a footnote whose note reference leads to the last element of `path`:
 * that element if it is a block, otherwise the nearest block around it. A paragraph that opens
 * a wrapper marked as a footnote, as Project Gutenberg writes them, stands for the wrapper.
 */
function footnoteElement(path: readonly HtmlElement[]): HtmlElement | undefined {
  for (let index = path.length - 1; index >= 1; index--) {
    const node = path[index];
    if (node === undefined) {
      return undefined;
    }
    if (HEADING_TAGS.has(node.tag)) {
      return undefined;
    }
    if (FOOTNOTE_BLOCK_TAGS.has(node.tag)) {
      const parent = path[index - 1];
      if (
        parent !== undefined &&
        index >= 2 &&
        (parent.tag === "div" || parent.tag === "blockquote" || parent.tag === "aside") &&
        tokens(parent, "class").some((name) => /foot|note/iu.test(name)) &&
        parent.children.find((child) => child.type === "element") === node
      ) {
        return parent;
      }
      // A section or wrapper with headings of its own is a part of the text, not a note.
      if (
        (node.tag === "section" || node.tag === "div") &&
        node.children.some((child) => child.type === "element" && HEADING_TAGS.has(child.tag))
      ) {
        return undefined;
      }
      return node;
    }
  }
  return undefined;
}

function isBacklink(anchor: HtmlElement): boolean {
  const types = semanticTypes(anchor);
  return (
    types.includes("backlink") ||
    types.includes("doc-backlink") ||
    "data-footnote-backref" in anchor.attrs ||
    tokens(anchor, "class").some((name) => BACKLINK_CLASSES.includes(name))
  );
}

function hasBlockDescendant(node: HtmlElement): boolean {
  return node.children.some(
    (child) =>
      child.type === "element" &&
      !isDropped(child) &&
      (BLOCK_TAGS.has(child.tag) || hasBlockDescendant(child)),
  );
}

function isCallout(node: HtmlElement): boolean {
  if (node.tag === "aside" || semanticTypes(node).includes("note")) {
    return true;
  }
  const classes = tokens(node, "class");
  return CALLOUT_CLASSES.some((name) => classes.includes(name));
}

function scriptText(text: string, map: Readonly<Record<string, string>>): string | undefined {
  let out = "";
  for (const char of text) {
    const mapped = map[char];
    if (mapped === undefined) {
      return undefined;
    }
    out += mapped;
  }
  return out;
}

const COLLAPSIBLE = /[\t\n\f\r ]+/gu;

/** Collapses whitespace as HTML layout does: runs become one space, ends of a block are trimmed. */
function normalizeInlines(nodes: readonly Inline[]): Inline[] {
  let previousSpace = true;
  const leading = (items: readonly Inline[]): Inline[] =>
    items.flatMap((node): Inline[] => {
      switch (node.type) {
        case "text": {
          let text = node.text.replace(COLLAPSIBLE, " ");
          if (previousSpace && text.startsWith(" ")) {
            text = text.slice(1);
          }
          if (text === "") {
            return [];
          }
          previousSpace = text.endsWith(" ");
          return [{ type: "text", text }];
        }
        case "lineBreak":
          previousSpace = true;
          return [node];
        case "inlineCode": {
          const text = node.text.replace(COLLAPSIBLE, " ");
          if (text.trim() === "") {
            return [];
          }
          previousSpace = false;
          return [{ type: "inlineCode", text }];
        }
        case "inlineFormula":
          previousSpace = false;
          return [node];
        case "footnoteReference":
          return [node];
        default: {
          const children = leading(node.children);
          return children.length === 0 ? [] : [{ ...node, children }];
        }
      }
    });
  let trimNext = true;
  const trailing = (items: readonly Inline[]): Inline[] => {
    const out: Inline[] = [];
    for (let index = items.length - 1; index >= 0; index--) {
      const node = items[index];
      if (node === undefined) {
        continue;
      }
      switch (node.type) {
        case "text": {
          const text = trimNext ? node.text.replace(/ +$/u, "") : node.text;
          if (text !== "") {
            trimNext = false;
            out.push({ type: "text", text });
          }
          break;
        }
        case "lineBreak":
          trimNext = true;
          out.push(node);
          break;
        case "inlineCode":
        case "inlineFormula":
          trimNext = false;
          out.push(node);
          break;
        case "footnoteReference":
          out.push(node);
          break;
        default: {
          const children = trailing(node.children);
          if (children.length > 0) {
            out.push({ ...node, children });
          }
        }
      }
    }
    return out.reverse();
  };
  const trimmed = trailing(leading(nodes));
  // Line breaks at either end of a block display nothing.
  while (trimmed[0]?.type === "lineBreak") {
    trimmed.shift();
  }
  while (trimmed.at(-1)?.type === "lineBreak") {
    trimmed.pop();
  }
  return mergeText(trimmed);
}

function mergeText(nodes: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (node.type === "text" && last?.type === "text") {
      out[out.length - 1] = { type: "text", text: last.text + node.text };
    } else {
      out.push(node);
    }
  }
  return out;
}

function hasVisibleContent(nodes: readonly Inline[]): boolean {
  return nodes.some((node) => {
    switch (node.type) {
      case "text":
        return node.text.trim() !== "";
      case "lineBreak":
        return false;
      case "inlineCode":
      case "inlineFormula":
      case "footnoteReference":
        return true;
      default:
        return hasVisibleContent(node.children);
    }
  });
}

/** The text of a `pre` element, with `br` elements as line feeds. */
function preformattedText(node: HtmlNode): string {
  if (node.type === "text") {
    return node.value;
  }
  if (node.tag === "br") {
    return "\n";
  }
  if (isDropped(node)) {
    return "";
  }
  return node.children.map(preformattedText).join("");
}

class DocumentConverter {
  private pendingIds: string[] = [];
  private readonly assigned = new Map<string, readonly string[]>();
  private inTable = 0;
  private inFootnote = 0;

  constructor(
    private readonly source: SourceConverter,
    private readonly document: HtmlDocument,
  ) {}

  convert(): Block[] {
    const blocks = this.flow(this.document.body.children, [this.document.body]);
    const first = blocks[0];
    const last = blocks.at(-1);
    if (first !== undefined && !this.source.anchors.has(this.document.key)) {
      this.source.anchors.set(this.document.key, first.id);
    }
    if (last !== undefined) {
      // IDs after the last block, such as an empty anchor at the end, lead to the last block.
      this.assign(last.id);
    }
    return blocks;
  }

  private warn(warning: ImportWarning): void {
    this.source.warnings.push(warning);
  }

  private noteId(node: HtmlElement): void {
    const id = attr(node, "id") ?? (node.tag === "a" ? attr(node, "name") : undefined);
    if (id !== undefined && id !== "") {
      this.pendingIds.push(id);
    }
  }

  private assign(blockId: string): void {
    const assigned: string[] = [];
    for (const id of this.pendingIds) {
      const key = `${this.document.key}#${id}`;
      if (!this.source.anchors.has(key)) {
        this.source.anchors.set(key, blockId);
        assigned.push(id);
      }
      const loose = looseKey(key);
      if (!this.source.looseAnchors.has(loose)) {
        this.source.looseAnchors.set(loose, blockId);
      }
    }
    this.assigned.set(blockId, assigned);
    this.pendingIds = [];
  }

  /** Leads the pending element IDs to a block that was allocated before they were seen. */
  private attachPending(blockId: string): void {
    const earlier = this.assigned.get(blockId) ?? [];
    this.assign(blockId);
    this.assigned.set(blockId, [...earlier, ...(this.assigned.get(blockId) ?? [])]);
  }

  /** Allocates the ID of the next block and leads the pending element IDs to it. */
  private allocate(): string {
    const id = this.source.ids.allocate();
    this.assign(id);
    return id;
  }

  /** Withdraws a block that turned out to be empty; its element IDs lead to the next block. */
  private discard(blockId: string): void {
    const ids = this.assigned.get(blockId) ?? [];
    for (const id of ids) {
      const key = `${this.document.key}#${id}`;
      this.source.anchors.delete(key);
      if (this.source.looseAnchors.get(looseKey(key)) === blockId) {
        this.source.looseAnchors.delete(looseKey(key));
      }
    }
    this.pendingIds = [...ids, ...this.pendingIds];
    this.assigned.delete(blockId);
  }

  private isBlock(node: HtmlElement): boolean {
    return BLOCK_TAGS.has(node.tag) || hasBlockDescendant(node);
  }

  /** Converts a sequence of nodes that may mix blocks and inline content. */
  private flow(nodes: readonly HtmlNode[], ancestors: readonly HtmlElement[]): Block[] {
    const out: Block[] = [];
    let run: HtmlNode[] = [];
    const flush = (): void => {
      if (run.length > 0) {
        out.push(...this.paragraphs(run, ancestors));
        run = [];
      }
    };
    for (const node of nodes) {
      if (node.type === "text") {
        run.push(node);
        continue;
      }
      if (isDropped(node)) {
        this.noteId(node);
        continue;
      }
      const math = mathContent(node);
      if (math !== undefined) {
        if (math.display) {
          flush();
          this.noteId(node);
          out.push(this.formula(math.tex));
        } else {
          run.push(node);
        }
        continue;
      }
      if (this.source.footnoteElements.has(node) || this.isBlock(node)) {
        flush();
        out.push(...this.block(node, ancestors));
      } else {
        run.push(node);
      }
    }
    flush();
    return out;
  }

  private formula(tex: string): Formula {
    return { type: "formula", id: this.allocate(), tex };
  }

  private block(node: HtmlElement, ancestors: readonly HtmlElement[]): Block[] {
    this.noteId(node);
    const inner = [...ancestors, node];
    const footnote = this.source.footnoteElements.get(node);
    if (footnote !== undefined && this.inFootnote === 0) {
      return [this.footnote(node, footnote, inner)];
    }
    if (UNSUPPORTED_TAGS.has(node.tag)) {
      this.warn({ kind: "unsupportedContent", document: this.document.key, element: node.tag });
      return [];
    }
    switch (node.tag) {
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        return this.heading(node, Number(node.tag.slice(1)) as HeadingLevel, inner);
      case "p":
        return hasClass(node, "admonition-title")
          ? this.paragraphs([element("strong", {}, node.children)], inner)
          : this.paragraphs(node.children, inner);
      case "pre":
        return this.codeListing(node, ancestors);
      case "blockquote":
        return this.blockQuote(node, inner);
      case "ul":
      case "ol":
      case "menu":
        return this.list(node, inner);
      case "dl":
        return this.definitionList(node, inner);
      case "table":
        return this.table(node, inner);
      case "figure":
        return this.figure(node, inner);
      case "hr":
        return [{ type: "thematicBreak", id: this.allocate() }];
      case "details":
        return this.details(node, inner);
      case "svg":
        return this.paragraphs([node], ancestors);
      default:
        if (isCallout(node)) {
          return this.container("callout", node.children, inner);
        }
        return this.flow(node.children, inner);
    }
  }

  private container(
    type: "callout" | "blockQuote",
    children: readonly HtmlNode[],
    ancestors: readonly HtmlElement[],
    leading: () => readonly Block[] = () => [],
  ): Block[] {
    const id = this.allocate();
    const blocks = [...leading(), ...this.flow(children, ancestors)];
    if (blocks.length === 0) {
      this.discard(id);
      return [];
    }
    return [{ type, id, blocks }];
  }

  private footnote(
    node: HtmlElement,
    target: FootnoteTarget,
    ancestors: readonly HtmlElement[],
  ): Block {
    const id = this.allocate();
    this.source.footnoteIds.set(target.key, id);
    this.inFootnote += 1;
    const blocks = this.flow(node.children, ancestors);
    this.inFootnote -= 1;
    return { type: "footnote", id, blocks };
  }

  private heading(
    node: HtmlElement,
    level: HeadingLevel,
    ancestors: readonly HtmlElement[],
  ): Block[] {
    const items = this.inlines(node.children, ancestors);
    const content: InlineItem[] = [];
    const breakouts: Breakout[] = [];
    const separate = (list: readonly InlineItem[]): void => {
      for (const item of list) {
        if (item.type === "breakout") {
          breakouts.push(item);
        } else {
          content.push(item);
        }
      }
    };
    separate(items);
    const inline = normalizeInlines(flattenBreakouts(content));
    const out: Block[] = [];
    if (hasVisibleContent(inline)) {
      out.push({ type: "heading", id: this.allocate(), level, content: inline });
    }
    for (const breakout of breakouts) {
      const block = breakout.make();
      if (block !== undefined) {
        out.push(block);
      }
    }
    return out;
  }

  /** Converts inline content into paragraphs, split around the blocks that interrupt it. */
  private paragraphs(nodes: readonly HtmlNode[], ancestors: readonly HtmlElement[]): Block[] {
    const segments = splitAtBreakouts(this.inlines(nodes, ancestors));
    const out: Block[] = [];
    for (const segment of segments) {
      if (Array.isArray(segment)) {
        const content = normalizeInlines(segment);
        if (hasVisibleContent(content)) {
          out.push({ type: "paragraph", id: this.allocate(), content });
        }
      } else {
        const block = segment.make();
        if (block !== undefined) {
          out.push(block);
        }
      }
    }
    return out;
  }

  private codeListing(node: HtmlElement, ancestors: readonly HtmlElement[]): Block[] {
    const code = preformattedText(node).replace(/^\n+/u, "").replace(/\s+$/u, "");
    if (code === "") {
      return [];
    }
    const language = codeLanguage(node, ancestors);
    return [
      language === undefined
        ? { type: "codeListing", id: this.allocate(), code }
        : { type: "codeListing", id: this.allocate(), language, code },
    ];
  }

  private blockQuote(node: HtmlElement, ancestors: readonly HtmlElement[]): Block[] {
    const alert = githubAlert(node);
    if (alert !== undefined) {
      return this.container("callout", alert.children, ancestors, () => [
        {
          type: "paragraph",
          id: this.allocate(),
          content: [{ type: "strong", children: [{ type: "text", text: alert.label }] }],
        },
      ]);
    }
    return this.container("blockQuote", node.children, ancestors);
  }

  private details(node: HtmlElement, ancestors: readonly HtmlElement[]): Block[] {
    const summary = node.children.find(
      (child): child is HtmlElement => child.type === "element" && child.tag === "summary",
    );
    const rest = node.children.filter((child) => child !== summary);
    const id = this.allocate();
    const blocks: Block[] = [];
    if (summary !== undefined) {
      blocks.push(...this.paragraphs([element("strong", {}, summary.children)], ancestors));
    }
    blocks.push(...this.flow(rest, ancestors));
    if (blocks.length === 0) {
      this.discard(id);
      return [];
    }
    return [{ type: "callout", id, blocks }];
  }

  private list(node: HtmlElement, ancestors: readonly HtmlElement[]): Block[] {
    // Lists nested directly in a list, which HTML does not allow but pages contain, belong to
    // the item before them.
    const groups: HtmlNode[][] = [];
    const itemElements: (HtmlElement | undefined)[] = [];
    for (const child of node.children) {
      if (child.type === "element" && child.tag === "li") {
        groups.push([...child.children]);
        itemElements.push(child);
      } else if (child.type === "element" && !isDropped(child)) {
        if (groups.length === 0) {
          groups.push([]);
          itemElements.push(undefined);
        }
        groups.at(-1)?.push(child);
      }
    }
    if (
      itemElements.length > 0 &&
      itemElements.every((item) => item !== undefined && this.source.footnoteElements.has(item))
    ) {
      return itemElements.flatMap((item) =>
        item === undefined ? [] : this.block(item, ancestors),
      );
    }
    const id = this.allocate();
    const items: ListItem[] = [];
    groups.forEach((children, index) => {
      const item = itemElements[index];
      let blocks: Block[];
      if (item !== undefined && this.source.footnoteElements.has(item)) {
        blocks = this.block(item, ancestors);
      } else {
        if (item !== undefined) {
          this.noteId(item);
        }
        blocks = this.flow(children, item === undefined ? ancestors : [...ancestors, item]);
      }
      if (blocks.length > 0) {
        items.push({ blocks });
      }
    });
    if (items.length === 0) {
      this.discard(id);
      return [];
    }
    const start = Number.parseInt(attr(node, "start") ?? "", 10);
    const ordered = node.tag === "ol";
    return [
      ordered && Number.isInteger(start) && start !== 1
        ? { type: "list", id, ordered, start, items }
        : { type: "list", id, ordered, items },
    ];
  }

  /** A definition list becomes a list whose items begin with the term in bold. */
  private definitionList(node: HtmlElement, ancestors: readonly HtmlElement[]): Block[] {
    // `div` elements may group the terms and descriptions.
    const entries: HtmlElement[] = [];
    const collect = (parent: HtmlElement): void => {
      for (const child of parent.children) {
        if (child.type !== "element" || isDropped(child)) {
          continue;
        }
        if (child.tag === "dt" || child.tag === "dd") {
          entries.push(child);
        } else {
          this.noteId(child);
          collect(child);
        }
      }
    };
    collect(node);
    const id = this.allocate();
    const items: Block[][] = [];
    for (const entry of entries) {
      this.noteId(entry);
      if (entry.tag === "dt") {
        items.push(this.paragraphs([element("strong", {}, entry.children)], ancestors));
      } else {
        const blocks = this.flow(entry.children, [...ancestors, entry]);
        if (items.length === 0) {
          items.push([]);
        }
        items.at(-1)?.push(...blocks);
      }
    }
    const nonEmpty = items.filter((blocks) => blocks.length > 0);
    if (nonEmpty.length === 0) {
      this.discard(id);
      return [];
    }
    return [{ type: "list", id, ordered: false, items: nonEmpty.map((blocks) => ({ blocks })) }];
  }

  private table(node: HtmlElement, ancestors: readonly HtmlElement[]): Block[] {
    const rowElements: { row: HtmlElement; header: boolean }[] = [];
    const footer: { row: HtmlElement; header: boolean }[] = [];
    let caption: HtmlElement | undefined;
    let nestedTable = false;
    const collect = (parent: HtmlElement, section: string): void => {
      for (const child of parent.children) {
        if (child.type !== "element") {
          continue;
        }
        if (child.tag === "tr") {
          (section === "tfoot" ? footer : rowElements).push({
            row: child,
            header: section === "thead",
          });
        } else if (child.tag === "thead" || child.tag === "tbody" || child.tag === "tfoot") {
          collect(child, child.tag);
        } else if (child.tag === "caption") {
          caption = child;
        }
      }
    };
    collect(node, "tbody");
    const rows = [...rowElements, ...footer];
    for (const { row } of rows) {
      for (const cell of row.children) {
        if (cell.type === "element" && containsTable(cell)) {
          nestedTable = true;
        }
      }
    }
    // A table used for layout holds text, not data.
    if (nestedTable || attr(node, "role") === "presentation") {
      const cells = rows.flatMap(({ row }) =>
        row.children.filter((cell): cell is HtmlElement => cell.type === "element"),
      );
      return cells.flatMap((cell) => this.flow(cell.children, [...ancestors, cell]));
    }
    const out: Block[] = [];
    if (caption !== undefined) {
      out.push(...this.paragraphs(caption.children, ancestors));
    }
    const id = this.allocate();
    const grid: (TableCell | undefined)[][] = [];
    rows.forEach(({ row }, rowIndex) => {
      const line: (TableCell | undefined)[] = (grid[rowIndex] ??= []);
      let column = 0;
      for (const cell of row.children) {
        if (cell.type !== "element" || (cell.tag !== "td" && cell.tag !== "th")) {
          continue;
        }
        while (line[column] !== undefined) {
          column += 1;
        }
        this.noteId(cell);
        this.inTable += 1;
        const content = normalizeInlines(
          flattenBreakouts(this.cellInlines(cell.children, [...ancestors, row, cell])),
        );
        this.inTable -= 1;
        const colspan = Math.max(
          1,
          Math.min(100, Number.parseInt(attr(cell, "colspan") ?? "1", 10) || 1),
        );
        const rowspan = Math.max(
          1,
          Math.min(1000, Number.parseInt(attr(cell, "rowspan") ?? "1", 10) || 1),
        );
        line[column] = { content };
        for (let extra = 1; extra < colspan; extra++) {
          line[column + extra] = { content: [] };
        }
        for (let below = 1; below < rowspan && rowIndex + below < rows.length; below++) {
          const next = (grid[rowIndex + below] ??= []);
          for (let extra = 0; extra < colspan; extra++) {
            next[column + extra] = { content: [] };
          }
        }
        column += colspan;
      }
    });
    const tableRows = grid.map((line) =>
      Array.from({ length: line.length }, (_, index) => line[index] ?? { content: [] }),
    );
    if (tableRows.length === 0 || tableRows.every((row) => row.length === 0)) {
      this.discard(id);
      return out;
    }
    let headerRows = rowElements.filter(({ header }) => header).length;
    if (headerRows === 0) {
      for (const { row } of rows) {
        const cells = row.children.filter(
          (cell): cell is HtmlElement =>
            cell.type === "element" && (cell.tag === "td" || cell.tag === "th"),
        );
        if (cells.length > 0 && cells.every((cell) => cell.tag === "th")) {
          headerRows += 1;
        } else {
          break;
        }
      }
    }
    this.attachPending(id);
    out.push({ type: "table", id, headerRows, rows: tableRows });
    return out;
  }

  /** The content of a table cell as inline content, with its blocks separated by line breaks. */
  private cellInlines(nodes: readonly HtmlNode[], ancestors: readonly HtmlElement[]): InlineItem[] {
    const out: InlineItem[] = [];
    let run: HtmlNode[] = [];
    const separate = (): void => {
      if (out.length > 0 && out.at(-1)?.type !== "lineBreak") {
        out.push({ type: "lineBreak" });
      }
    };
    const flush = (): void => {
      if (run.length > 0) {
        out.push(...this.inlines(run, ancestors));
        run = [];
      }
    };
    for (const node of nodes) {
      if (node.type === "element" && !isDropped(node) && this.isBlock(node)) {
        flush();
        this.noteId(node);
        if (node.tag === "pre") {
          separate();
          out.push({ type: "inlineCode", text: preformattedText(node).trim() });
        } else {
          const inner = this.cellInlines(node.children, [...ancestors, node]);
          if (inner.length > 0) {
            separate();
            out.push(...inner);
          }
        }
        continue;
      }
      if (run.length === 0 && out.length > 0 && node.type === "element") {
        separate();
      }
      run.push(node);
    }
    flush();
    return out;
  }

  private figure(node: HtmlElement, ancestors: readonly HtmlElement[]): Block[] {
    const captionElement = node.children.find(
      (child): child is HtmlElement => child.type === "element" && child.tag === "figcaption",
    );
    const body = node.children.filter((child) => child !== captionElement);
    const blocks = this.flow(body, ancestors);
    if (captionElement === undefined) {
      return blocks;
    }
    this.noteId(captionElement);
    const caption = normalizeInlines(
      flattenBreakouts(this.inlines(captionElement.children, ancestors)),
    );
    if (!hasVisibleContent(caption)) {
      return blocks;
    }
    const lastFigure = blocks.findLastIndex((block) => block.type === "figure");
    const figure = blocks[lastFigure];
    if (figure?.type === "figure") {
      this.attachPending(figure.id);
      blocks[lastFigure] = { ...figure, caption };
      return blocks;
    }
    return [...blocks, { type: "paragraph", id: this.allocate(), content: caption }];
  }

  /**
   * A figure that breaks out of the surrounding inline content, or the image's alternative text in
   * its place when the image cannot be shown there.
   */
  private image(src: string, alt: string): InlineItem[] {
    const outcome = this.document.image(src);
    const altText: Inline[] = alt.trim() === "" ? [] : [{ type: "text", text: alt }];
    if (this.inTable > 0) {
      this.warn({ kind: "imageInTable", document: this.document.key, src });
      return altText;
    }
    if (!outcome.ok) {
      this.warn(
        outcome.localNetwork === true
          ? { kind: "imageOnLocalNetwork", document: this.document.key, src }
          : {
              kind: "imageUnavailable",
              document: this.document.key,
              src,
              reason: outcome.reason,
            },
      );
      return altText;
    }
    const figure: Breakout = {
      type: "breakout",
      make: (): Figure => ({
        type: "figure",
        id: this.allocate(),
        asset: outcome.asset,
        alt: alt.trim(),
        caption: [],
      }),
      inline: altText,
    };
    return [figure];
  }

  /** Converts inline content. Blocks inside it, such as images, are returned as breakouts. */
  private inlines(nodes: readonly HtmlNode[], ancestors: readonly HtmlElement[]): InlineItem[] {
    const out: InlineItem[] = [];
    for (const node of nodes) {
      if (node.type === "text") {
        out.push({ type: "text", text: node.value });
        continue;
      }
      if (isDropped(node)) {
        this.noteId(node);
        continue;
      }
      this.noteId(node);
      const inner = [...ancestors, node];
      const math = mathContent(node);
      if (math !== undefined) {
        const inline: Inline = { type: "inlineFormula", tex: math.tex };
        out.push(
          math.display
            ? { type: "breakout", make: () => this.formula(math.tex), inline: [inline] }
            : inline,
        );
        continue;
      }
      const noteRef = this.source.noteRefs.get(node);
      if (noteRef !== undefined) {
        out.push({ type: "footnoteReference", footnoteId: `${PENDING}${noteRef.key}` });
        continue;
      }
      if (this.source.footnoteElements.has(node) || (this.isBlock(node) && node.tag !== "svg")) {
        // Block content inside inline content, such as a `div` in a link.
        const blocks = (): Block[] => this.block(node, ancestors);
        out.push({
          type: "breakout",
          make: () => {
            const made = blocks();
            return made.length === 1
              ? made[0]
              : made.length === 0
                ? undefined
                : { type: "callout", id: this.allocate(), blocks: made };
          },
          inline: [],
        });
        continue;
      }
      switch (node.tag) {
        case "em":
        case "i":
        case "cite":
        case "dfn":
        case "var":
          out.push(
            wrapInline(
              (children) => ({ type: "emphasis", children }),
              this.inlines(node.children, inner),
            ),
          );
          break;
        case "strong":
        case "b":
          out.push(
            wrapInline(
              (children) => ({ type: "strong", children }),
              this.inlines(node.children, inner),
            ),
          );
          break;
        case "code":
        case "kbd":
        case "samp":
        case "tt":
          out.push({ type: "inlineCode", text: textContent(node) });
          break;
        case "a":
          out.push(...this.link(node, inner));
          break;
        case "br":
          out.push({ type: "lineBreak" });
          break;
        case "img": {
          const src = imageSource(node);
          if (src !== undefined) {
            out.push(...this.image(src, attr(node, "alt") ?? ""));
          }
          break;
        }
        case "svg": {
          const src = svgImageSource(node);
          if (src === undefined) {
            this.warn({ kind: "unsupportedContent", document: this.document.key, element: "svg" });
          } else {
            out.push(...this.image(src, attr(node, "aria-label") ?? ""));
          }
          break;
        }
        case "q":
          out.push({ type: "text", text: "“" }, ...this.inlines(node.children, inner), {
            type: "text",
            text: "”",
          });
          break;
        case "sup":
        case "sub": {
          const text = textContent(node);
          const onlyText = node.children.every((child) => child.type === "text");
          const mapped = onlyText
            ? scriptText(text.trim(), node.tag === "sup" ? SUPERSCRIPTS : SUBSCRIPTS)
            : undefined;
          if (mapped === undefined) {
            out.push(...this.inlines(node.children, inner));
          } else {
            out.push({ type: "text", text: mapped });
          }
          break;
        }
        case "ruby":
          out.push(...this.ruby(node, inner));
          break;
        case "input":
          out.push({ type: "text", text: "checked" in node.attrs ? "[x] " : "[ ] " });
          break;
        default:
          if (UNSUPPORTED_TAGS.has(node.tag)) {
            this.warn({
              kind: "unsupportedContent",
              document: this.document.key,
              element: node.tag,
            });
          } else {
            out.push(...this.inlines(node.children, inner));
          }
      }
    }
    return out;
  }

  private link(node: HtmlElement, ancestors: readonly HtmlElement[]): InlineItem[] {
    const href = attr(node, "href")?.trim();
    if (href === undefined || href === "" || /^javascript:/iu.test(href)) {
      return this.inlines(node.children, ancestors);
    }
    if (isBacklink(node)) {
      return [];
    }
    if (tokens(node, "class").some((name) => SELF_ANCHOR_CLASSES.includes(name))) {
      return this.inlines(node.children, ancestors);
    }
    const resolution = this.document.resolveLink(href);
    if (resolution.kind === "unresolved") {
      this.warn({ kind: "unresolvedLink", document: this.document.key, href });
      return this.inlines(node.children, ancestors);
    }
    if (
      resolution.kind === "internal" &&
      this.inFootnote > 0 &&
      resolution.fragment !== undefined &&
      this.source.backlinkTargets.has(`${resolution.document}#${resolution.fragment}`)
    ) {
      return [];
    }
    const children = this.inlines(node.children, ancestors);
    if (resolution.kind === "external") {
      const target = { kind: "external" as const, href: resolution.href };
      return [wrapInline((inner) => ({ type: "link", target, children: inner }), children)];
    }
    if (resolution.kind === "location") {
      return [
        wrapInline((inner) => ({ type: "link", target: resolution, children: inner }), children),
      ];
    }
    const marker = this.source.pendingLink(
      this.document,
      href,
      resolution.document,
      resolution.fragment,
    );
    const target = { kind: "location" as const, blockId: marker };
    return [wrapInline((inner) => ({ type: "link", target, children: inner }), children)];
  }

  /** Ruby annotations follow their base text in parentheses unless the markup supplies them. */
  private ruby(node: HtmlElement, ancestors: readonly HtmlElement[]): InlineItem[] {
    const hasParentheses = node.children.some(
      (child) => child.type === "element" && child.tag === "rp",
    );
    const out: InlineItem[] = [];
    for (const child of node.children) {
      if (child.type === "element" && child.tag === "rp") {
        out.push({ type: "text", text: textContent(child) });
      } else if (child.type === "element" && child.tag === "rt" && !hasParentheses) {
        out.push({ type: "text", text: "(" }, ...this.inlines(child.children, ancestors), {
          type: "text",
          text: ")",
        });
      } else {
        out.push(...this.inlines([child], ancestors));
      }
    }
    return out;
  }
}

function containsTable(node: HtmlElement): boolean {
  return node.children.some(
    (child) => child.type === "element" && (child.tag === "table" || containsTable(child)),
  );
}

function githubAlert(
  node: HtmlElement,
): { readonly label: string; readonly children: readonly HtmlNode[] } | undefined {
  const firstIndex = node.children.findIndex((child) => child.type === "element");
  const first = node.children[firstIndex];
  if (first?.type !== "element" || first.tag !== "p") {
    return undefined;
  }
  const textIndex = first.children.findIndex((child) => child.type === "text");
  const text = first.children[textIndex];
  if (text?.type !== "text") {
    return undefined;
  }
  const match = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/iu.exec(text.value);
  const label = match?.[1] === undefined ? undefined : GITHUB_ALERTS[match[1].toUpperCase()];
  if (match === null || label === undefined) {
    return undefined;
  }
  const paragraph = element(first.tag, first.attrs, [
    ...first.children.slice(0, textIndex),
    { type: "text", value: text.value.slice(match[0].length) },
    ...first.children.slice(textIndex + 1),
  ]);
  return {
    label,
    children: [
      ...node.children.slice(0, firstIndex),
      paragraph,
      ...node.children.slice(firstIndex + 1),
    ],
  };
}

function isInline(item: InlineItem): item is Inline {
  return item.type !== "breakout" && item.type !== "container";
}

function wrapInline(
  wrap: (children: readonly Inline[]) => Inline,
  children: readonly InlineItem[],
): InlineItem {
  if (children.every(isInline)) {
    return wrap(children);
  }
  return { type: "container", wrap, children };
}

/**
 * Lifts breakouts out of inline content: the result alternates between runs of inline content
 * and breakouts, and formatting around a breakout continues on both sides of it.
 */
function splitAtBreakouts(items: readonly InlineItem[]): (Inline[] | Breakout)[] {
  const segments: (Inline[] | Breakout)[] = [[]];
  const current = (): Inline[] => {
    const last = segments.at(-1);
    if (Array.isArray(last)) {
      return last;
    }
    const fresh: Inline[] = [];
    segments.push(fresh);
    return fresh;
  };
  for (const item of items) {
    if (item.type === "breakout") {
      segments.push(item);
    } else if (item.type === "container") {
      const inner = splitAtBreakouts(item.children);
      for (const segment of inner) {
        if (Array.isArray(segment)) {
          if (segment.length > 0) {
            current().push(item.wrap(segment));
          }
        } else {
          segments.push(segment);
        }
      }
    } else {
      current().push(item);
    }
  }
  return segments.filter((segment) => !Array.isArray(segment) || segment.length > 0);
}

/** Replaces breakouts with their inline form, for places where blocks cannot appear. */
function flattenBreakouts(items: readonly InlineItem[]): Inline[] {
  return items.flatMap((item): Inline[] => {
    if (item.type === "breakout") {
      return [...item.inline];
    }
    if (item.type === "container") {
      const children = flattenBreakouts(item.children);
      return children.length === 0 ? [] : [item.wrap(children)];
    }
    return [item];
  });
}

/** Converts the chapters of one source. Block and chapter IDs come from `ids`. */
export function convertDocuments(documents: readonly HtmlDocument[], ids: IdAllocator): Conversion {
  return new SourceConverter(ids, documents).convert();
}
