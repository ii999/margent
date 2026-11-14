/**
 * The HTML syntax tree that every HTML-based input converges on before conversion to blocks.
 *
 * Markdown, XHTML chapters of an EPUB file, and the main content of a web page are parsed by
 * different libraries into differently shaped trees. They are normalized here into one small
 * tree of elements and text, with lowercase tag names and attributes under their markup names,
 * so that the converter reads `class`, `epub:type`, or `data-footnote-ref` the same way whatever
 * produced the tree.
 */

import type { Element as HastElement, Root as HastRoot, RootContent as HastContent } from "hast";
import { html as htmlSchema, find } from "property-information";
import type { Root as XastRoot, RootContent as XastContent } from "xast";

export interface HtmlElement {
  readonly type: "element";
  /** Local name in lowercase, without a namespace prefix. */
  readonly tag: string;
  /** Attributes under their markup names, such as `class`, `epub:type`, or `xlink:href`. */
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly HtmlNode[];
}

export interface HtmlText {
  readonly type: "text";
  readonly value: string;
}

export type HtmlNode = HtmlElement | HtmlText;

export function element(
  tag: string,
  attrs: Record<string, string>,
  children: readonly HtmlNode[],
): HtmlElement {
  return { type: "element", tag, attrs, children };
}

function attributeValue(value: unknown, commaSeparated: boolean): string | undefined {
  if (value === null || value === undefined || value === false) {
    return undefined;
  }
  if (value === true) {
    return "";
  }
  if (Array.isArray(value)) {
    return value.map(String).join(commaSeparated ? ", " : " ");
  }
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  return undefined;
}

function hastChildren(nodes: readonly HastContent[]): HtmlNode[] {
  const out: HtmlNode[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      out.push({ type: "text", value: node.value });
    } else if (node.type === "element") {
      out.push(fromHastElement(node));
    }
  }
  return out;
}

function fromHastElement(node: HastElement): HtmlElement {
  const attrs: Record<string, string> = {};
  for (const [property, value] of Object.entries(node.properties)) {
    const info = find(htmlSchema, property);
    const text = attributeValue(value, info.commaSeparated);
    if (text !== undefined) {
      attrs[info.attribute.toLowerCase()] = text;
    }
  }
  // A template's content is not part of the document.
  const children = node.tagName === "template" ? [] : hastChildren(node.children);
  return element(localName(node.tagName), attrs, children);
}

/** Converts a hast tree, as produced by the Markdown and HTML parsers, into the shared tree. */
export function fromHast(root: HastRoot | HastElement): HtmlElement {
  if (root.type === "element") {
    return fromHastElement(root);
  }
  return element("root", {}, hastChildren(root.children));
}

function localName(name: string): string {
  const colon = name.indexOf(":");
  return (colon === -1 ? name : name.slice(colon + 1)).toLowerCase();
}

function xastChildren(nodes: readonly XastContent[]): HtmlNode[] {
  const out: HtmlNode[] = [];
  for (const node of nodes) {
    if (node.type === "text" || node.type === "cdata") {
      out.push({ type: "text", value: node.value });
    } else if (node.type === "element") {
      const attrs: Record<string, string> = {};
      for (const [name, value] of Object.entries(node.attributes)) {
        if (typeof value === "string") {
          attrs[name.toLowerCase()] = value;
        }
      }
      out.push(element(localName(node.name), attrs, xastChildren(node.children)));
    }
  }
  return out;
}

/** Converts an xast tree, as produced by the XML parser for XHTML, into the shared tree. */
export function fromXast(root: XastRoot): HtmlElement {
  return element("root", {}, xastChildren(root.children));
}

export function attr(node: HtmlElement, name: string): string | undefined {
  return node.attrs[name];
}

/** The whitespace-separated tokens of an attribute, such as the classes of an element. */
export function tokens(node: HtmlElement, name: string): readonly string[] {
  const value = node.attrs[name];
  return value === undefined ? [] : value.split(/[\s]+/u).filter((token) => token !== "");
}

export function hasClass(node: HtmlElement, name: string): boolean {
  return tokens(node, "class").includes(name);
}

/** The semantic types of an element from `epub:type` and `role`, such as `noteref` or `doc-noteref`. */
export function semanticTypes(node: HtmlElement): readonly string[] {
  return [...tokens(node, "epub:type"), ...tokens(node, "role")];
}

export function textContent(node: HtmlNode): string {
  if (node.type === "text") {
    return node.value;
  }
  let text = "";
  for (const child of node.children) {
    text += textContent(child);
  }
  return text;
}

/** Visits every element of a tree in document order, parents before children. */
export function walkElements(
  root: HtmlElement,
  visit: (node: HtmlElement, ancestors: readonly HtmlElement[]) => void,
): void {
  const ancestors: HtmlElement[] = [];
  const go = (node: HtmlElement): void => {
    visit(node, ancestors);
    ancestors.push(node);
    for (const child of node.children) {
      if (child.type === "element") {
        go(child);
      }
    }
    ancestors.pop();
  };
  go(root);
}

export function findElement(
  root: HtmlElement,
  predicate: (node: HtmlElement) => boolean,
): HtmlElement | undefined {
  if (predicate(root)) {
    return root;
  }
  for (const child of root.children) {
    if (child.type === "element") {
      const found = findElement(child, predicate);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"]/gu, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      default:
        return "&quot;";
    }
  });
}

/** Serializes a subtree as XML, which the MathML converter reads. */
export function toXml(node: HtmlNode): string {
  if (node.type === "text") {
    return escapeXml(node.value);
  }
  const attrs = Object.entries(node.attrs)
    .filter(([name]) => !name.includes(":") || name.startsWith("xml:"))
    .map(([name, value]) => ` ${name}="${escapeXml(value)}"`)
    .join("");
  const xmlns = node.tag === "math" ? ' xmlns="http://www.w3.org/1998/Math/MathML"' : "";
  return `<${node.tag}${node.tag === "math" && !("xmlns" in node.attrs) ? xmlns : ""}${attrs}>${node.children.map(toXml).join("")}</${node.tag}>`;
}
