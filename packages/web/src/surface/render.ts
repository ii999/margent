/**
 * Renders the blocks of a chapter as DOM elements.
 *
 * Every block becomes an element with the class `blk` and its ID in `data-block`; leaf blocks also
 * carry `data-leaf`. The text nodes of a leaf block, read in document order, spell out its
 * plain-text projection, except for inline content whose display differs from its projection:
 * such an element carries the length of its projection in `data-len`, and its own text is not
 * counted. Positions in the view therefore map to offsets in the source text.
 */

import {
  blockText,
  chartFromTable,
  inlineText,
  isLeafBlock,
  type Block,
  type Blocked,
  type BlockedReason,
  type Chapter,
  type Inline,
  type LeafBlock,
  type MaterialEncoding,
  type ProtectedMaterial,
} from "@margent/document";

import { viewElement } from "../reader/views/ReadingView.js";
import type { ViewSession } from "../reader/views/session.js";

export interface RenderContext {
  readonly views?: ViewSession;
  readonly viewLinks?: boolean;
  /** The address of an asset of the source version. */
  readonly assetUrl: (name: string) => string;
  /** The address of an image that the service fetched for agent output. */
  readonly fetchedUrl?: (asset: string) => string;
  /** The label of a code listing's language, such as "Rust". */
  readonly languageLabel: (language: string) => string;
  /** The label of a chip for a blocked outside link. */
  readonly blockedLinkLabel?: string;
  /** The label of a chip for a blocked outside image. */
  readonly blockedImageLabel?: string;
  /** The BCP 47 language of the source, when it declares one. */
  readonly language?: string;
}

/** A blocked outside link or image chip in the rendered document or a popover. */
export interface BlockedChip {
  readonly element: HTMLElement;
  readonly kind: "link" | "image";
  readonly itemId: string;
  readonly address: string;
  readonly reason: BlockedReason;
  readonly patchId?: string;
}

export interface RenderedChapter {
  readonly element: HTMLElement;
  /** The plain-text projection of every leaf block, by block ID, in document order. */
  readonly leafText: ReadonlyMap<string, string>;
}

export function renderChapter(chapter: Chapter, context: RenderContext): RenderedChapter {
  const leafText = new Map<string, string>();
  const element = document.createElement("article");
  element.className = "doc";
  if (context.language !== undefined) {
    element.lang = context.language;
  }
  appendChapterContent(element, chapter, context, leafText);
  return { element, leafText };
}

/**
 * Renders every chapter of a document in continuous vertical order for the scrolling view,
 * wrapping each chapter in a `<section class="doc-chapter" data-chapter="...">`.
 */
export function renderChapters(
  chapters: readonly Chapter[],
  context: RenderContext,
): RenderedChapter {
  const leafText = new Map<string, string>();
  const element = document.createElement("article");
  element.className = "doc";
  element.dataset["view"] = "scroll";
  if (context.language !== undefined) {
    element.lang = context.language;
  }
  for (const chapter of chapters) {
    const section = document.createElement("section");
    section.className = "doc-chapter";
    section.dataset["chapter"] = chapter.id;
    appendChapterContent(section, chapter, context, leafText);
    element.append(section);
  }
  return { element, leafText };
}

function appendChapterContent(
  target: HTMLElement,
  chapter: Chapter,
  context: RenderContext,
  leafText: Map<string, string>,
): void {
  const footnoteNumbers = new Map<string, number>();
  collectFootnotes(chapter.blocks, footnoteNumbers);
  const renderer = new Renderer(context, footnoteNumbers, leafText);
  const title = document.createElement("h1");
  title.className = "chapter-title";
  title.textContent = chapter.title;
  // The chapter title repeats the first heading in many sources; it is shown only when it differs.
  const first = chapter.blocks[0];
  if (chapter.title !== "" && !(first?.type === "heading" && blockText(first) === chapter.title)) {
    target.append(title);
  }
  for (const block of chapter.blocks) {
    target.append(renderer.block(block));
  }
}

function collectFootnotes(blocks: readonly Block[], numbers: Map<string, number>): void {
  for (const block of blocks) {
    if (block.type === "footnote") {
      numbers.set(block.id, numbers.size + 1);
    }
    if (!isLeafBlock(block)) {
      collectFootnotes(
        block.type === "list" ? block.items.flatMap((item) => item.blocks) : block.blocks,
        numbers,
      );
    }
  }
}

class Renderer {
  readonly #context: RenderContext;
  readonly #footnotes: ReadonlyMap<string, number>;
  readonly #leafText: Map<string, string>;

  constructor(
    context: RenderContext,
    footnotes: ReadonlyMap<string, number>,
    leafText: Map<string, string>,
  ) {
    this.#context = context;
    this.#footnotes = footnotes;
    this.#leafText = leafText;
  }

  block(block: Block): HTMLElement {
    const element = isLeafBlock(block) ? this.#leaf(block) : this.#container(block);
    element.classList.add("blk");
    element.dataset["block"] = block.id;
    markOrigin(element, block);
    return element;
  }

  #leaf(block: LeafBlock): HTMLElement {
    this.#leafText.set(block.id, blockText(block));
    const element = this.#leafElement(block);
    element.dataset["leaf"] = "";
    return element;
  }

  #leafElement(block: LeafBlock): HTMLElement {
    switch (block.type) {
      case "paragraph": {
        const element = document.createElement("p");
        this.#inlines(element, block.content);
        return element;
      }
      case "heading": {
        const element = document.createElement(`h${String(block.level)}`);
        this.#inlines(element, block.content);
        return element;
      }
      case "codeListing": {
        const element = document.createElement("div");
        if (block.language !== undefined) {
          const label = document.createElement("span");
          label.className = "code-language";
          label.textContent = this.#context.languageLabel(block.language);
          label.dataset["len"] = "0";
          element.append(label);
        }
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = block.code;
        pre.append(code);
        element.append(pre);
        return element;
      }
      case "figure": {
        const element = document.createElement("figure");
        if (block.blocked !== undefined) {
          const box = document.createElement("div");
          box.className = "blocked-figure";
          box.dataset["len"] = "0";
          box.append(
            blockedChip(
              "image",
              block.blocked,
              block.fetchedFrom ?? "",
              this.#context.blockedImageLabel ?? "Outside image · blocked",
              0,
              block,
            ),
          );
          if (block.alt !== "") {
            const alt = document.createElement("span");
            alt.className = "blocked-figure-alt";
            alt.textContent = block.alt;
            box.append(alt);
          }
          element.append(box);
        } else {
          const image = document.createElement("img");
          image.src =
            block.fetchedFrom !== undefined && block.asset !== ""
              ? (this.#context.fetchedUrl ?? this.#context.assetUrl)(block.asset)
              : this.#context.assetUrl(block.asset);
          image.alt = block.alt;
          image.loading = "lazy";
          image.decoding = "async";
          element.append(image);
        }
        if (block.caption.length > 0) {
          const caption = document.createElement("figcaption");
          this.#inlines(caption, block.caption);
          element.append(caption);
        }
        return element;
      }
      case "table": {
        const element = document.createElement("div");
        element.className = "table-wrap";
        const table = document.createElement("table");
        // The projection separates cells with a tab and rows with a newline. An empty row has no
        // cell to carry its newline, so separators wait for the next cell.
        let separators = 0;
        block.rows.forEach((row, rowIndex) => {
          const tr = document.createElement("tr");
          if (rowIndex > 0) separators += 1;
          row.forEach((cell, cellIndex) => {
            const td = document.createElement(rowIndex < block.headerRows ? "th" : "td");
            this.#inlines(td, cell.content);
            if (cellIndex > 0) separators += 1;
            if (separators > 0) {
              td.prepend(separator(separators));
              separators = 0;
            }
            tr.append(td);
          });
          table.append(tr);
        });
        element.append(table);
        const session = this.#context.views;
        if (session && block.rows.length > block.headerRows) {
          const title = session.t("view.explore");
          const chart = chartFromTable(block, { title });
          if (chart.ok && block.rows.every((row) => row.length === chart.value.columns.length + 1))
            table.classList.add("numeric-table");
          if (
            chart.ok &&
            "origin" in block &&
            typeof block.origin === "object" &&
            block.origin &&
            "author" in block.origin &&
            block.origin.author === "source"
          ) {
            const details = document.createElement("details");
            details.className = "table-chart";
            details.dataset["len"] = "0";
            const summary = document.createElement("summary");
            summary.textContent = title;
            details.append(summary);
            details.addEventListener("toggle", () => {
              if (details.open && !summary.nextElementSibling)
                details.append(
                  viewElement(
                    { type: "readingView", id: `table:${block.id}`, view: chart.value },
                    session,
                    true,
                  ),
                );
            });
            element.append(details);
          }
        }
        return element;
      }
      case "readingView": {
        const wrapper = document.createElement("div");
        wrapper.className = "view-block";
        if (this.#context.views)
          wrapper.append(
            viewElement(block, this.#context.views, this.#context.viewLinks !== false),
          );
        else wrapper.textContent = block.view.title;
        return wrapper;
      }
      case "formula": {
        const element = document.createElement("div");
        element.className = "formula";
        element.append(formula(block.tex, true));
        return element;
      }
      case "thematicBreak":
        return document.createElement("hr");
    }
  }

  #container(block: Exclude<Block, LeafBlock>): HTMLElement {
    switch (block.type) {
      case "list": {
        const element = document.createElement(block.ordered ? "ol" : "ul");
        if (block.ordered && block.start !== undefined) {
          element.setAttribute("start", String(block.start));
        }
        for (const item of block.items) {
          const li = document.createElement("li");
          for (const child of item.blocks) {
            li.append(this.block(child));
          }
          element.append(li);
        }
        return element;
      }
      case "blockQuote":
        return this.#wrap(document.createElement("blockquote"), block.blocks);
      case "callout": {
        const element = document.createElement("aside");
        element.className = "callout";
        return this.#wrap(element, block.blocks);
      }
      case "footnote": {
        const element = document.createElement("div");
        element.className = "footnote";
        element.dataset["number"] = String(this.#footnotes.get(block.id) ?? "");
        return this.#wrap(element, block.blocks);
      }
    }
  }

  #wrap(element: HTMLElement, blocks: readonly Block[]): HTMLElement {
    for (const child of blocks) {
      element.append(this.block(child));
    }
    return element;
  }

  #inlines(parent: HTMLElement, nodes: readonly Inline[]): void {
    for (const node of nodes) {
      const rendered = this.#inline(node);
      if (
        "origin" in node &&
        typeof node.origin === "object" &&
        node.origin !== null &&
        "author" in node.origin &&
        node.origin.author !== "source"
      ) {
        const span = document.createElement("span");
        markOrigin(span, node);
        span.append(rendered);
        parent.append(span);
      } else parent.append(rendered);
    }
  }

  #inline(node: Inline): Node {
    switch (node.type) {
      case "text":
        return document.createTextNode(node.text);
      case "emphasis": {
        const element = document.createElement("em");
        this.#inlines(element, node.children);
        return element;
      }
      case "strong": {
        const element = document.createElement("strong");
        this.#inlines(element, node.children);
        return element;
      }
      case "inlineCode": {
        const element = document.createElement("code");
        element.textContent = node.text;
        return element;
      }
      case "link": {
        if (node.target.kind === "external" && node.target.blocked !== undefined) {
          return blockedChip(
            "link",
            node.target.blocked,
            node.target.href,
            this.#context.blockedLinkLabel ?? "Outside link · blocked",
            inlineText(node.children).length,
            node,
          );
        }
        const element = document.createElement("a");
        if (node.target.kind === "external") {
          element.href = node.target.href;
          element.dataset["external"] = "";
          element.rel = "noreferrer";
          element.title = node.target.href;
        } else {
          element.href = `#${node.target.blockId}`;
          element.dataset["target"] = node.target.blockId;
          element.dataset["location"] = "";
        }
        this.#inlines(element, node.children);
        return element;
      }
      case "footnoteReference": {
        const element = document.createElement("sup");
        element.className = "fnref";
        element.dataset["len"] = "0";
        const link = document.createElement("a");
        link.href = `#${node.footnoteId}`;
        link.dataset["target"] = node.footnoteId;
        link.textContent = String(this.#footnotes.get(node.footnoteId) ?? "*");
        element.append(link);
        return element;
      }
      case "lineBreak": {
        const element = document.createElement("br");
        element.dataset["len"] = "1";
        return element;
      }
      case "inlineFormula":
        return formula(node.tex, false);
    }
  }
}

function markOrigin(element: HTMLElement, node: object): void {
  if (
    !("origin" in node) ||
    typeof node.origin !== "object" ||
    node.origin === null ||
    !("author" in node.origin)
  )
    return;
  element.dataset["author"] = String(node.origin.author);
  if ("patchId" in node.origin) element.dataset["patch"] = String(node.origin.patchId);
}

/** A formula, rendered by KaTeX when it first comes near the view. */
export function formula(tex: string, display: boolean): HTMLElement {
  const element = document.createElement("span");
  element.className = "math";
  element.dataset["len"] = String(tex.length);
  element.dataset["tex"] = tex;
  if (display) {
    element.dataset["display"] = "";
  }
  element.textContent = tex;
  return element;
}

/** An invisible stand-in for a separator of the projection that has no text in the view. */
function separator(length: number): HTMLElement {
  const element = document.createElement("span");
  element.dataset["len"] = String(length);
  element.hidden = true;
  return element;
}

function blockedChip(
  kind: "link" | "image",
  blocked: Blocked,
  address: string,
  labelText: string,
  projectionLength: number,
  originNode: object,
): HTMLButtonElement {
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "blocked-chip";
  chip.dataset["len"] = String(projectionLength);
  chip.dataset["blockedKind"] = kind;
  chip.dataset["blockedId"] = blocked.id;
  chip.dataset["blockedAddress"] = address;
  chip.dataset["blockedBy"] = blocked.reason.by;
  if (blocked.reason.by === "policy") {
    chip.dataset["blockedMaterial"] = blocked.reason.material;
    chip.dataset["blockedEncoding"] = blocked.reason.encoding;
  } else if (blocked.reason.by === "reviewer") {
    chip.dataset["blockedExplanation"] = blocked.reason.explanation;
  }
  markOrigin(chip, originNode);
  chip.append(lockIcon(), document.createTextNode(labelText));
  return chip;
}

function lockIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const rect = document.createElementNS(ns, "rect");
  rect.setAttribute("width", "18");
  rect.setAttribute("height", "11");
  rect.setAttribute("x", "3");
  rect.setAttribute("y", "11");
  rect.setAttribute("rx", "2");
  rect.setAttribute("ry", "2");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M7 11V7a5 5 0 0 1 10 0v4");
  svg.append(rect, path);
  return svg;
}

function isProtectedMaterial(value: string | undefined): value is ProtectedMaterial {
  return (
    value === "notes" || value === "otherDocument" || value === "conversation" || value === "memory"
  );
}

function isMaterialEncoding(value: string | undefined): value is MaterialEncoding {
  return value === "plain" || value === "percent" || value === "base64" || value === "hex";
}

export function readBlockedChip(target: Element): BlockedChip | undefined {
  const chip =
    target.closest<HTMLElement>(".blocked-chip") ??
    target.closest<HTMLElement>(".blocked-figure")?.querySelector<HTMLElement>(".blocked-chip") ??
    null;
  if (chip === null) return undefined;
  const kind = chip.dataset["blockedKind"];
  const itemId = chip.dataset["blockedId"];
  const address = chip.dataset["blockedAddress"];
  const by = chip.dataset["blockedBy"];
  if ((kind !== "link" && kind !== "image") || itemId === undefined || address === undefined) {
    return undefined;
  }
  let reason: BlockedReason;
  if (by === "policy") {
    const material = chip.dataset["blockedMaterial"];
    const encoding = chip.dataset["blockedEncoding"];
    if (!isProtectedMaterial(material) || !isMaterialEncoding(encoding)) return undefined;
    reason = { by: "policy", material, encoding };
  } else if (by === "reviewer") {
    reason = { by: "reviewer", explanation: chip.dataset["blockedExplanation"] ?? "" };
  } else if (by === "reviewUnavailable") {
    reason = { by: "reviewUnavailable" };
  } else {
    return undefined;
  }
  const patchId =
    chip.dataset["patch"] ?? chip.closest<HTMLElement>("[data-patch]")?.dataset["patch"];
  return {
    element: chip,
    kind,
    itemId,
    address,
    reason,
    ...(patchId === undefined ? {} : { patchId }),
  };
}
