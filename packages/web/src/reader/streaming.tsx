import type { MouseEvent, ReactNode } from "react";
import { useMemo } from "react";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/**
 * The Markdown of an answer that is still arriving, rendered as far as it has come. A link into
 * the document works as it does in the finished answer once its target is complete. Outside links
 * and images show only their text, because the gate decides on them when the answer is complete.
 */
export function StreamingMarkdown({
  text,
  hasLocation,
  onLink,
}: {
  text: string;
  hasLocation: (blockId: string) => boolean;
  onLink: (link: HTMLAnchorElement) => void;
}) {
  const tree = useMemo(
    () => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }),
    [text],
  );
  return (
    <div
      className="patch-content"
      onClick={(event: MouseEvent<HTMLDivElement>) => {
        const link = event.target instanceof Element ? event.target.closest("a") : null;
        if (link === null) return;
        event.preventDefault();
        event.stopPropagation();
        onLink(link);
      }}
    >
      {render(tree, hasLocation)}
    </div>
  );
}

function render(node: Nodes, hasLocation: (blockId: string) => boolean, key?: number): ReactNode {
  const children = () =>
    "children" in node
      ? node.children.map((child, index) => render(child, hasLocation, index))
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
    case "link": {
      const blockId = node.url.startsWith("#") ? node.url.slice(1) : undefined;
      return blockId !== undefined && hasLocation(blockId) ? (
        <a key={key} href={node.url} data-target={blockId} data-location="">
          {children()}
        </a>
      ) : (
        <span key={key}>{children()}</span>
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
