import type { MouseEvent } from "react";
import { useMemo } from "react";
import type { PreviewView } from "@margent/protocol";
import type { ViewSession } from "./views/session.js";
import { ReadingView } from "./views/ReadingView.js";
import { render, readMarkdown } from "./markdown.js";

/**
 * The Markdown of an answer that is still arriving, rendered as far as it has come. A link into
 * the document works as it does in the finished answer once its target is complete. Outside links
 * and images show only their text, because the gate decides on them when the answer is complete.
 */
export function StreamingMarkdown({
  text,
  views,
  session,
  hasLocation,
  onLink,
}: {
  text: string;
  views: readonly PreviewView[] | undefined;
  session: ViewSession | undefined;
  hasLocation: (blockId: string) => boolean;
  onLink: (link: HTMLAnchorElement) => void;
}) {
  const tree = useMemo(() => readMarkdown(text), [text]);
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
      {tree.children.map((node, index) => {
        if (session && node.type === "code" && node.lang?.toLowerCase() === "margent") {
          const block = views?.find((item) => item.offset === node.position?.start.offset)?.block;
          return block ? (
            <ReadingView id={block.id} key={block.id} view={block.view} session={session} links />
          ) : (
            <div key={index} className="view-loading" role="status">
              {session.t("view.preparing")}
            </div>
          );
        }
        return render(
          node,
          (link) => {
            if (link.type !== "link" || !link.url.startsWith("#")) return undefined;
            const blockId = link.url.slice(1);
            return hasLocation(blockId) ? { blockId } : undefined;
          },
          index,
        );
      })}
    </div>
  );
}
