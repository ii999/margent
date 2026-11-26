import type { ExplainedTerm } from "@interleaf/protocol";
import { useLayoutEffect, useRef } from "react";
import { Button } from "../components/ui/button.js";
import { useT } from "../i18n/i18n.js";
import type { RenderContext } from "../surface/render.js";
import { placeCard } from "./AgentControls.js";
import { Blocks } from "./Conversations.js";

export function ExplanationCard({
  entry,
  range,
  sourceId,
  versionId,
  context,
  onLink,
  close,
}: {
  entry: ExplainedTerm;
  range: Range;
  sourceId: string;
  versionId: string;
  context: RenderContext;
  onLink: (link: HTMLAnchorElement) => void;
  close: () => void;
}) {
  const t = useT();
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const anchor = range.startContainer;
    const opener = document.activeElement;
    const place = () => {
      if (!anchor.isConnected) {
        close();
        return;
      }
      const { left, top } = placeCard(element, range.getBoundingClientRect());
      element.style.left = `${String(left)}px`;
      element.style.top = `${String(top)}px`;
    };
    place();
    element.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(element);
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !element.querySelector(".location-preview")) close();
    };
    window.addEventListener("keydown", dismiss);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", dismiss);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        element.contains(document.activeElement)
      )
        opener.focus({ preventScroll: true });
    };
  }, [range, close]);
  return (
    <div
      ref={card}
      tabIndex={-1}
      role="dialog"
      aria-label={t("memory.before")}
      data-author="agent"
      className="explanation-card patch-popover answer-popover"
    >
      <strong>{entry.term}</strong>
      {entry.explanations.slice(0, 3).map((item) => {
        const sameVersion = item.sourceId === sourceId && item.versionId === versionId;
        return (
          <section key={item.id} className="grid gap-1">
            <div className="text-xs text-ink2">
              {item.sourceTitle} · {t.date(item.createdAt)}
            </div>
            <Blocks
              context={context}
              blocks={item.body}
              onLink={sameVersion ? onLink : undefined}
            />
            {sameVersion && (
              <a
                className="text-xs text-agent underline"
                href={`#${item.blockId}`}
                data-location=""
                data-target={item.blockId}
                onClick={(event) => {
                  event.preventDefault();
                  onLink(event.currentTarget);
                }}
              >
                {t("memory.location")}
              </a>
            )}
          </section>
        );
      })}
      <Button variant="outline" size="sm" className="justify-self-start" onClick={close}>
        {t("action.close")}
      </Button>
    </div>
  );
}
