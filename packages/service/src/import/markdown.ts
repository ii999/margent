/**
 * Parsing of Markdown into the shared HTML tree.
 *
 * The parser follows CommonMark with the GitHub extensions (tables, task lists, strikethrough,
 * autolinks, footnotes), TeX mathematics between dollar signs, and front matter. Documentation
 * sets add two notations for admonitions: container directives (`:::note`), used by
 * Docusaurus and VitePress, and Python-Markdown's indented blocks (`!!! note`), used by MkDocs.
 * Both become callouts. Headings receive the IDs GitHub gives them, so that links to `#section`
 * resolve.
 */

import GithubSlugger from "github-slugger";
import type { Root as HastRoot } from "hast";
import { raw } from "hast-util-raw";
import type { Heading, Nodes, Paragraph, Parent, Root, RootContent, Text } from "mdast";
import { directiveFromMarkdown } from "mdast-util-directive";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { toHast } from "mdast-util-to-hast";
import { toString } from "mdast-util-to-string";
import { directive } from "micromark-extension-directive";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { parse as parseYaml } from "yaml";
import { fromHast, type HtmlElement } from "./html/tree.js";

export interface MarkdownDocument {
  readonly body: HtmlElement;
  /** The title from front matter, or the text of the first level-1 heading. */
  readonly title?: string;
  readonly authors: readonly string[];
  readonly language?: string;
}

const ADMONITION = /^(\s*)(?:!!!|\?\?\?\+?)[ \t]+([A-Za-z][\w-]*)(?:[ \t]+"(.*)")?[ \t]*$/u;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/u;

function escapeAttribute(value: string): string {
  return value.replace(/["\\]/gu, (char) => `\\${char}`);
}

/**
 * Rewrites Python-Markdown admonitions, which are a line `!!! type "Title"` followed by content
 * indented by four spaces, as container directives, which the parser understands. Fenced code
 * is left alone.
 */
export function rewriteAdmonitions(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const fenceMatch = FENCE.exec(line);
    if (fence !== undefined) {
      out.push(line);
      if (fenceMatch?.[1]?.startsWith(fence) === true) {
        fence = undefined;
      }
      continue;
    }
    if (fenceMatch?.[1] !== undefined) {
      fence = fenceMatch[1];
      out.push(line);
      continue;
    }
    const match = ADMONITION.exec(line);
    if (match === null) {
      out.push(line);
      continue;
    }
    const indent = match[1] ?? "";
    const type = match[2] ?? "note";
    const title = match[3];
    const body: string[] = [];
    let next = index + 1;
    const inner = `${indent}    `;
    while (next < lines.length) {
      const candidate = lines[next] ?? "";
      if (candidate.trim() === "") {
        body.push("");
      } else if (candidate.startsWith(inner) || candidate.startsWith(`${indent}\t`)) {
        body.push(
          candidate.startsWith(inner)
            ? candidate.slice(inner.length)
            : candidate.slice(indent.length + 1),
        );
      } else {
        break;
      }
      next += 1;
    }
    while (body.at(-1) === "") {
      body.pop();
      next -= 1;
    }
    const content = rewriteAdmonitions(body.join("\n"));
    const innerFence = Math.max(
      2,
      ...[...content.matchAll(/^\s*(:{3,})/gmu)].map((m) => m[1]?.length ?? 0),
    );
    const colons = ":".repeat(innerFence + 1);
    const titleAttribute = title === undefined ? "" : ` title="${escapeAttribute(title)}"`;
    out.push(`${indent}${colons}admonition{type="${type}"${titleAttribute}}`);
    out.push(...content.split("\n").map((part) => (part === "" ? "" : `${indent}${part}`)));
    out.push(`${indent}${colons}`);
    index = next - 1;
  }
  return out.join("\n");
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function isParent(node: Nodes): node is Parent & Nodes {
  return "children" in node;
}

/** Applies the product's handling of directives, headings, and front matter to the tree. */
function transform(
  tree: Root,
  source: string,
): { title?: string; authors: string[]; language?: string } {
  const slugger = new GithubSlugger();
  const meta: { title?: string; authors: string[]; language?: string } = { authors: [] };
  let firstHeading: string | undefined;

  const sourceText = (node: Nodes): string => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return start === undefined || end === undefined ? toString(node) : source.slice(start, end);
  };

  const visit = (parent: Parent & Nodes): void => {
    const children: RootContent[] = [];
    for (const child of parent.children as RootContent[]) {
      // TOML front matter carries no metadata the importer reads.
      if ((child.type as string) === "toml") {
        continue;
      }
      switch (child.type) {
        case "yaml": {
          readFrontMatter(child.value, meta);
          continue;
        }
        case "heading": {
          handleHeading(child);
          break;
        }
        case "containerDirective": {
          const attributes = child.attributes ?? {};
          const type = child.name === "admonition" ? (attributes["type"] ?? "note") : child.name;
          const label = child.children.find(
            (part): part is Paragraph =>
              part.type === "paragraph" &&
              (part.data as { directiveLabel?: boolean } | undefined)?.directiveLabel === true,
          );
          const titleText =
            attributes["title"] ?? (label === undefined ? capitalize(type) : undefined);
          const rest = child.children.filter((part) => part !== label);
          const title: Paragraph | undefined =
            label !== undefined
              ? { ...label, data: { hProperties: { className: ["admonition-title"] } } }
              : titleText === undefined || titleText === ""
                ? undefined
                : {
                    type: "paragraph",
                    children: [{ type: "text", value: titleText }],
                    data: { hProperties: { className: ["admonition-title"] } },
                  };
          const callout: RootContent = {
            type: "blockquote",
            children: [...(title === undefined ? [] : [title]), ...rest] as typeof child.children,
            data: { hName: "aside", hProperties: { className: ["admonition", type] } },
          };
          visit(callout);
          children.push(callout);
          continue;
        }
        case "leafDirective": {
          children.push({
            type: "paragraph",
            children: [{ type: "text", value: sourceText(child) }],
          });
          continue;
        }
        case "textDirective": {
          const text: Text = { type: "text", value: sourceText(child) };
          children.push(text);
          continue;
        }
        default:
          break;
      }
      if (isParent(child)) {
        visit(child);
      }
      children.push(child);
    }
    (parent as { children: RootContent[] }).children = children;
  };

  const handleHeading = (heading: Heading): void => {
    let id: string | undefined;
    const last = heading.children.at(-1);
    if (last?.type === "text") {
      const match = /\s*\{#([\w.:-]+)\}\s*$/u.exec(last.value);
      if (match !== null) {
        id = match[1];
        last.value = last.value.slice(0, match.index);
      }
    }
    const text = toString(heading).trim();
    id ??= slugger.slug(text);
    heading.data = { ...heading.data, hProperties: { ...heading.data?.hProperties, id } };
    if (heading.depth === 1 && firstHeading === undefined) {
      firstHeading = text;
    }
  };

  visit(tree);
  if (firstHeading !== undefined) {
    meta.title ??= firstHeading;
  }
  return meta;
}

function readFrontMatter(
  value: string,
  meta: { title?: string; authors: string[]; language?: string },
): void {
  let data: unknown;
  try {
    data = parseYaml(value, { logLevel: "silent" });
  } catch {
    // Front matter that is not valid YAML contributes no metadata; the text is still imported.
    return;
  }
  if (typeof data !== "object" || data === null) {
    return;
  }
  const record = data as Record<string, unknown>;
  if (typeof record["title"] === "string" && record["title"].trim() !== "") {
    meta.title = record["title"].trim();
  }
  const author = record["author"] ?? record["authors"];
  if (typeof author === "string") {
    meta.authors.push(author);
  } else if (Array.isArray(author)) {
    meta.authors.push(...author.filter((entry): entry is string => typeof entry === "string"));
  }
  const language = record["lang"] ?? record["language"];
  if (typeof language === "string") {
    meta.language = language;
  }
}

export function parseMarkdown(text: string): MarkdownDocument {
  const source = rewriteAdmonitions(text.replace(/\r\n?/gu, "\n"));
  const tree = fromMarkdown(source, {
    extensions: [gfm(), math(), frontmatter(["yaml", "toml"]), directive()],
    mdastExtensions: [
      gfmFromMarkdown(),
      mathFromMarkdown(),
      frontmatterFromMarkdown(["yaml", "toml"]),
      directiveFromMarkdown(),
    ],
  });
  const meta = transform(tree, source);
  const hast = raw(toHast(tree, { allowDangerousHtml: true })) as HastRoot;
  return {
    body: fromHast(hast),
    ...(meta.title === undefined ? {} : { title: meta.title }),
    authors: meta.authors,
    ...(meta.language === undefined ? {} : { language: meta.language }),
  };
}
