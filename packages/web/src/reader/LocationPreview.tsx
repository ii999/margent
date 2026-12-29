/** A passage of the document shown where a link to it was followed, without leaving the page. */

import type { ReadingSearchHit } from "@margent/protocol";
import { blockText, isLeafBlock, matchQuote, type Anchor } from "@margent/document";
import { useEffect, useMemo, useState, type RefObject } from "react";
import { isSourceRemoved } from "../api.js";
import { Button } from "../components/ui/button.js";
import { useT } from "../i18n/i18n.js";
import type { RenderContext } from "../surface/render.js";
import type { ChapterWindow } from "./chapter-window.js";
import { Blocks } from "./Conversations.js";
import { indexLocations, type BlockLocation } from "./locations.js";
import { PassageExcerpt } from "./PassageExcerpt.js";

/** The passage in a preview. */
export interface PreviewPassage {
  readonly blockId: string;
  readonly match?: ReadingSearchHit;
  readonly quote?: string;
  readonly quoteOffset?: number;
  readonly selector?: Anchor;
  readonly unitTitle?: string;
}

/** An open preview and the place that shows it. */
export interface OpenPreview extends PreviewPassage {
  /** The element inserted after the link's paragraph or message. */
  readonly origin?: HTMLElement;
  /** The side of the page view, where an inserted element would push text past the page. */
  readonly pageSide?: "left" | "right" | "center";
  /** The conversation and message that the preview belongs to. */
  readonly conversationId?: string;
  readonly messageId?: string;
}

/** The passage that a link to a block refers to, with the quotation that the link carries. */
export function linkedPassage(blockId: string, link: HTMLAnchorElement): PreviewPassage {
  const quote = link.dataset["quote"] ?? /^“([\s\S]+)”$/u.exec(link.textContent)?.[1];
  if (!quote) return { blockId };
  const offset = Number(link.dataset["offset"]);
  const { prefix, suffix, unit } = link.dataset;
  return {
    blockId,
    quote,
    ...(unit && { unitTitle: link.title }),
    ...((prefix ?? suffix) && {
      selector: { blockId, quote, ...(prefix && { prefix }), ...(suffix && { suffix }) },
    }),
    ...(Number.isSafeInteger(offset) && { quoteOffset: offset }),
  };
}

/**
 * Where to preview the target of a link outside another preview. An inline preview inserts its
 * element into the document. Returns undefined for a link that is in no paragraph or message.
 */
export function placePreview(
  link: HTMLAnchorElement,
): Pick<OpenPreview, "origin"> | Pick<OpenPreview, "pageSide"> | undefined {
  // Inserting a preview after a paginated block would push it past the page clip.
  const page = link.closest('.doc[data-view="pages"]');
  if (page && !link.closest(".patch-popover, .margin-note")) {
    if (!page.hasAttribute("data-spread")) return { pageSide: "center" };
    const bounds = page.getBoundingClientRect();
    const onRight = link.getBoundingClientRect().left > bounds.left + bounds.width / 2;
    return { pageSide: onRight ? "right" : "left" };
  }
  const owner =
    link.closest(".chat-message, .answer-popover, .patch-popover, .margin-note") ??
    link.closest("[data-leaf], [data-block]");
  if (!owner) return undefined;
  const origin = document.createElement("div");
  origin.dataset["len"] = "0";
  if (owner.matches(".answer-popover,.patch-popover")) owner.append(origin);
  else
    (owner.closest(".patch-row") && !owner.closest(".patch-margin")
      ? owner.closest(".patch-row")
      : owner
    )?.after(origin);
  return { origin };
}

export function LocationPreview({
  passage,
  locations,
  chapters,
  chapterOf,
  single,
  context,
  onLink,
  onJump,
  onClose,
  onSourceRemoved,
}: {
  passage: PreviewPassage;
  /** The blocks of the loaded chapters. The preview reads any other chapter itself. */
  locations: ReadonlyMap<string, BlockLocation>;
  chapters: RefObject<ChapterWindow | undefined>;
  chapterOf: ReadonlyMap<string, string>;
  /** Shows only the passage, without the paragraphs around it. */
  single: boolean;
  context: RenderContext;
  onLink: (link: HTMLAnchorElement) => void;
  onJump: (blockId: string, offset: number) => void;
  onClose: () => void;
  onSourceRemoved: () => void;
}) {
  const t = useT();
  const { blockId } = passage;
  const loaded = locations.get(blockId);
  const [result, setResult] = useState<{ blockId: string; location?: BlockLocation }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const reader = chapters.current;
    if (loaded || !reader) return;
    const id = chapterOf.get(blockId);
    if (!id) {
      setResult({ blockId });
      return;
    }
    let current = true;
    void reader.read(id).then(
      (chapter) => {
        const location = indexLocations({ id: reader.outline.versionId, chapters: [chapter] }).get(
          blockId,
        );
        if (current) setResult({ blockId, ...(location && { location }) });
      },
      (error: unknown) => {
        if (!current) return;
        if (isSourceRemoved(error)) onSourceRemoved();
        else {
          console.warn("Could not read a passage preview", id, error);
          setResult({ blockId });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [blockId, loaded, chapters, chapterOf, attempt, onSourceRemoved]);
  const target = loaded ?? (result?.blockId === blockId ? result.location : undefined);
  // Blocks replaces its DOM when the slice changes. Replacing it during a scroll can clamp
  // WebKit's scroll offset to the shorter document without the preview.
  const blocks = useMemo(() => {
    if (!target) return [];
    const { siblings, index } = target;
    return single
      ? siblings.slice(index, index + 1)
      : siblings.slice(Math.max(0, index - 1), index + 2);
  }, [target, single]);

  if (!target)
    return (
      <aside className="location-preview" role="status" aria-label={t("chat.preview")}>
        {result?.blockId === blockId ? (
          <>
            <span>{t("reader.previewFailed")}</span>
            <Button
              size="sm"
              onClick={() => {
                setResult(undefined);
                setAttempt((value) => value + 1);
              }}
            >
              {t("reader.retryChapter")}
            </Button>
          </>
        ) : (
          t("reader.loadingPassage")
        )}
        <Button size="sm" onClick={onClose}>
          {t("action.close")}
        </Button>
      </aside>
    );

  const excerpt = quotedExcerpt(passage, target);
  return (
    <aside className="location-preview" aria-label={t("chat.preview")} data-len="0">
      <strong className="mb-1 block text-[12.5px] font-semibold text-ink">
        {passage.unitTitle ?? target.chapter.title}
      </strong>
      {excerpt ? (
        <PassageExcerpt {...excerpt} />
      ) : (
        <Blocks blocks={blocks} context={context} onLink={onLink} />
      )}
      <div className="mt-2.5 flex gap-2">
        {!passage.match && (
          <Button
            size="sm"
            variant="prominent"
            className="h-7 rounded-full px-3 text-[12px]"
            onClick={() => {
              onJump(blockId, excerpt?.selection.start ?? 0);
            }}
          >
            {t("chat.go")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="h-7 rounded-full px-2.5 text-[12px]"
          onClick={onClose}
        >
          {t("action.close")}
        </Button>
      </div>
    </aside>
  );
}

/** The quoted text in its paragraph, or undefined when the paragraph does not contain it. */
function quotedExcerpt(passage: PreviewPassage, { siblings, index }: BlockLocation) {
  const block = siblings[index];
  const quote = passage.match?.match ?? passage.quote;
  if (!quote || !block || !isLeafBlock(block)) return undefined;
  const text = blockText(block);
  const start = passage.match?.offset ?? passage.quoteOffset ?? find(text, quote, passage.selector);
  if (start === undefined || start < 0 || !text.startsWith(quote, start)) return undefined;
  return { block, text, selection: { start, end: start + quote.length } };
}

function find(text: string, quote: string, selector: Anchor | undefined): number | undefined {
  if (!selector) return text.indexOf(quote);
  const found = matchQuote(text, selector);
  return found.kind === "found" ? found.range.start : undefined;
}
