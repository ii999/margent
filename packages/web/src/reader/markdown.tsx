import type { ReactNode } from "react";
import type { Link, LinkReference, Nodes } from "mdast";
import type { StudyReference } from "@margent/document";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

export function readMarkdown(text: string) {
  return fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
}

export function render(
  node: Nodes,
  resolveLink: (
    link: Link | LinkReference,
  ) => { readonly blockId?: string; readonly quote?: StudyReference["quote"] } | undefined,
  key?: number,
): ReactNode {
  const children = () =>
    "children" in node
      ? node.children.map((child, index) => render(child, resolveLink, index))
      : undefined;
  switch (node.type) {
    case "root":
      return children();
    case "paragraph":
      return (
        <p key={key} className="blk">
          {children()}
        </p>
      );
    case "heading":
      return (
        <p key={key} className="blk">
          <strong>{children()}</strong>
        </p>
      );
    case "text":
    case "html":
      return node.value;
    case "emphasis":
      return <em key={key}>{children()}</em>;
    case "strong":
      return <strong key={key}>{children()}</strong>;
    case "delete":
      return <del key={key}>{children()}</del>;
    case "inlineCode":
      return <code key={key}>{node.value}</code>;
    case "code":
      return (
        <pre key={key} className="blk">
          <code>{node.value}</code>
        </pre>
      );
    case "break":
      return <br key={key} />;
    case "thematicBreak":
      return <hr key={key} className="blk" />;
    case "blockquote":
      return (
        <blockquote key={key} className="blk">
          {children()}
        </blockquote>
      );
    case "list":
      return node.ordered === true ? (
        <ol key={key} className="blk" start={node.start ?? 1}>
          {children()}
        </ol>
      ) : (
        <ul key={key} className="blk">
          {children()}
        </ul>
      );
    case "listItem":
      return <li key={key}>{children()}</li>;
    case "table":
      return (
        <table key={key} className="blk">
          <tbody>{children()}</tbody>
        </table>
      );
    case "tableRow":
      return <tr key={key}>{children()}</tr>;
    case "tableCell":
      return <td key={key}>{children()}</td>;
    case "link":
    case "linkReference": {
      const { blockId, quote } = resolveLink(node) ?? {};
      const label = quote ? "“" + quote.text + "”" : children();
      return blockId !== undefined ? (
        <a
          key={key}
          href={`#${blockId}`}
          data-target={blockId}
          data-location=""
          data-quote={quote?.text}
          data-offset={quote?.offset}
        >
          {label}
        </a>
      ) : (
        <span key={key}>{label}</span>
      );
    }
    case "image":
      return node.alt ?? "";
    case "definition":
    case "footnoteDefinition":
    case "footnoteReference":
    case "yaml":
      return null;
    default:
      return <span key={key}>{children()}</span>;
  }
}
