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
  isLeafBlock,
  type Block,
  type Chapter,
  type Inline,
  type LeafBlock,
} from "@interleaf/document";

export interface RenderContext {
  /** The address of an asset of the source version. */
  readonly assetUrl: (name: string) => string;
  /** The label of a code listing's language, such as "Rust". */
  readonly languageLabel: (language: string) => string;
  /** The BCP 47 language of the source, when it declares one. */
  readonly language?: string;
}

export interface RenderedChapter {
  readonly element: HTMLElement;
  /** The plain-text projection of every leaf block, by block ID, in document order. */
  readonly leafText: ReadonlyMap<string, string>;
}

export function renderChapter(chapter: Chapter, context: RenderContext): RenderedChapter {
  const footnoteNumbers = new Map<string, number>();
  collectFootnotes(chapter.blocks, footnoteNumbers);
  const leafText = new Map<string, string>();
  const renderer = new Renderer(context, footnoteNumbers, leafText);

  const element = document.createElement("article");
  element.className = "doc";
  if (context.language !== undefined) {
    element.lang = context.language;
  }
  const title = document.createElement("h1");
  title.className = "chapter-title";
  title.textContent = chapter.title;
  // The chapter title repeats the first heading in many sources; it is shown only when it differs.
  const first = chapter.blocks[0];
  if (chapter.title !== "" && !(first?.type === "heading" && blockText(first) === chapter.title)) {
    element.append(title);
  }
  for (const block of chapter.blocks) {
    element.append(renderer.block(block));
  }
  return { element, leafText };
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
        const image = document.createElement("img");
        image.src = this.#context.assetUrl(block.asset);
        image.alt = block.alt;
        image.loading = "lazy";
        image.decoding = "async";
        element.append(image);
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
        return element;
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
        const element = document.createElement("a");
        if (node.target.kind === "external") {
          element.href = node.target.href;
          element.dataset["external"] = "";
          element.rel = "noreferrer";
          element.title = node.target.href;
        } else {
          element.href = `#${node.target.blockId}`;
          element.dataset["target"] = node.target.blockId;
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
function formula(tex: string, display: boolean): HTMLElement {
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
