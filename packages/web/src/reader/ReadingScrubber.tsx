import type { Patch } from "@margent/document";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useT } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";

export interface ScrubberMarker {
  readonly id: string;
  readonly ratio: number;
  readonly author: "reader" | "agent";
}

export interface ScrubberChapter {
  readonly id: string;
  readonly title: string;
}

/**
 * Interactive right-edge reading progress scrubber replacing the native scrollbar in scrolling
 * mode. Rests as a quiet 3px bar with reader/agent patch markers; widens on hover, focus, or drag
 * with a draggable thumb handle and live position preview, and supports direct click-to-jump,
 * 1:1 pointer dragging, and keyboard scrubbing.
 */
export function ReadingScrubber({
  containerRef,
  blockIds,
  chapters = [],
  patches,
  visible,
}: {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly blockIds: readonly string[];
  readonly chapters?: readonly ScrubberChapter[];
  readonly patches: readonly Patch[];
  readonly visible: boolean;
}) {
  const t = useT();
  const trackRef = useRef<HTMLDivElement>(null);
  const [progress, setProgress] = useState(0);
  const [overflows, setOverflows] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [hoverRatio, setHoverRatio] = useState<number | undefined>();
  const [dragging, setDragging] = useState(false);
  const [focused, setFocused] = useState(false);
  const [previewChapter, setPreviewChapter] = useState<string | undefined>();

  const chapterTitles = useMemo(
    () => new Map(chapters.map((chapter) => [chapter.id, chapter.title])),
    [chapters],
  );

  const markers = useMemo((): readonly ScrubberMarker[] => {
    if (blockIds.length === 0) return [];
    const indexById = new Map(blockIds.map((id, index) => [id, index]));
    const denom = Math.max(1, blockIds.length - 1);
    const seen = new Set<string>();
    const list: ScrubberMarker[] = [];
    for (const patch of patches) {
      if (!patch.enabled) continue;
      const index = indexById.get(patch.anchor.blockId);
      if (index === undefined) continue;
      const ratio = index / denom;
      const bucket = `${patch.author}:${String(Math.round(ratio * 40))}`;
      if (seen.has(bucket)) continue;
      seen.add(bucket);
      list.push({ id: patch.id, ratio, author: patch.author });
    }
    return list;
  }, [blockIds, patches]);

  const chapterAtRatio = useCallback(
    (ratio: number): string | undefined => {
      if (chapters.length <= 1) return undefined;
      const container = containerRef.current;
      if (container === null) return undefined;
      const sections = container.querySelectorAll<HTMLElement>(".doc-chapter[data-chapter]");
      if (sections.length === 0) return undefined;
      const containerTop = container.getBoundingClientRect().top;
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const targetScrollTop = ratio * maxScroll + 80;
      let matched: string | undefined;
      for (const section of sections) {
        const id = section.dataset["chapter"];
        if (id === undefined) continue;
        const top = section.getBoundingClientRect().top - containerTop + container.scrollTop;
        if (matched === undefined || top <= targetScrollTop) {
          matched = id;
        } else {
          break;
        }
      }
      return matched === undefined ? undefined : chapterTitles.get(matched);
    },
    [chapters.length, chapterTitles, containerRef],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!visible || container === null) return;
    const sync = (): void => {
      const maxScroll = container.scrollHeight - container.clientHeight;
      setOverflows(maxScroll > 40);
      setProgress(maxScroll > 0 ? Math.min(1, Math.max(0, container.scrollTop / maxScroll)) : 0);
    };
    sync();
    const frame = requestAnimationFrame(sync);
    container.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    const content = container.firstElementChild;
    if (content instanceof Element) observer.observe(content);
    return () => {
      cancelAnimationFrame(frame);
      container.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [containerRef, visible, blockIds]);

  const ratioForClientY = (clientY: number): number => {
    const track = trackRef.current;
    if (track === null) return 0;
    const rect = track.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientY - rect.top) / Math.max(1, rect.height)));
  };

  const scrollToRatio = (ratio: number): void => {
    const container = containerRef.current;
    if (container === null) return;
    const clamped = Math.min(1, Math.max(0, ratio));
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    container.scrollTop = clamped * maxScroll;
    setProgress(clamped);
    setPreviewChapter(chapterAtRatio(clamped));
  };

  if (!visible || !overflows) return null;

  const active = hovered || dragging || focused;
  const indicatorRatio = dragging ? progress : (hoverRatio ?? progress);
  const showTooltip = (hovered && hoverRatio !== undefined) || dragging;
  const percent = Math.round(indicatorRatio * 100);

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label={t("reader.scrubber")}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
      aria-valuetext={`${String(Math.round(progress * 100))}%`}
      tabIndex={0}
      className={cn(
        "fixed top-[74px] right-1.5 bottom-7 z-20 flex w-5 touch-none justify-end pr-1 select-none focus-visible:outline-none",
        dragging ? "cursor-grabbing" : "cursor-pointer",
      )}
      onPointerEnter={(event) => {
        setHovered(true);
        const ratio = ratioForClientY(event.clientY);
        setHoverRatio(ratio);
        setPreviewChapter(chapterAtRatio(ratio));
      }}
      onPointerLeave={() => {
        setHovered(false);
        if (!dragging) {
          setHoverRatio(undefined);
          setPreviewChapter(undefined);
        }
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const ratio = ratioForClientY(event.clientY);
        setDragging(true);
        setHoverRatio(ratio);
        scrollToRatio(ratio);
      }}
      onPointerMove={(event) => {
        const ratio = ratioForClientY(event.clientY);
        setHoverRatio(ratio);
        if (dragging) {
          scrollToRatio(ratio);
        } else if (hovered) {
          setPreviewChapter(chapterAtRatio(ratio));
        }
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        setDragging(false);
      }}
      onPointerCancel={() => {
        setDragging(false);
      }}
      onLostPointerCapture={() => {
        setDragging(false);
      }}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
      }}
      onKeyDown={(event) => {
        const step =
          event.key === "ArrowDown"
            ? 0.05
            : event.key === "ArrowUp"
              ? -0.05
              : event.key === "PageDown"
                ? 0.15
                : event.key === "PageUp"
                  ? -0.15
                  : null;
        if (step !== null) {
          event.preventDefault();
          scrollToRatio(progress + step);
        } else if (event.key === "Home") {
          event.preventDefault();
          scrollToRatio(0);
        } else if (event.key === "End") {
          event.preventDefault();
          scrollToRatio(1);
        }
      }}
    >
      <div
        className={cn(
          "relative h-full rounded-full transition-[width,background-color] duration-150",
          active ? "w-[7px] bg-ink/16" : "w-[3px] bg-ink/10",
          focused && "ring-2 ring-accent ring-offset-2 ring-offset-paper",
        )}
      >
        <div
          className={cn(
            "absolute inset-x-0 top-0 rounded-full transition-colors duration-150",
            active ? "bg-accent" : "bg-ink3/55",
          )}
          style={{ height: `${String(progress * 100)}%` }}
        />

        {hovered && !dragging && hoverRatio !== undefined && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-[-1px] h-[2px] -translate-y-1/2 rounded-full bg-ink/45"
            style={{ top: `${String(hoverRatio * 100)}%` }}
          />
        )}

        {markers.map((marker) => (
          <span
            key={marker.id}
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform duration-150",
              active ? "size-[6px]" : "size-[5px]",
            )}
            style={{
              top: `${String(marker.ratio * 100)}%`,
              backgroundColor:
                marker.author === "reader" ? "var(--reader-line)" : "var(--agent-line)",
            }}
          />
        ))}

        <span
          aria-hidden="true"
          data-scrubber-thumb=""
          className={cn(
            "pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-paper bg-accent shadow-[0_1px_4px_rgb(0_0_0/28%)] transition-[transform,opacity] duration-150",
            active
              ? dragging
                ? "size-[14px] scale-105 opacity-100"
                : "size-[12px] opacity-100"
              : "size-[10px] scale-75 opacity-0",
          )}
          style={{ top: `${String(progress * 100)}%` }}
        />
      </div>

      {showTooltip && (
        <div
          aria-hidden="true"
          data-scrubber-tooltip=""
          className="pointer-events-none absolute right-full mr-2 flex -translate-y-1/2 items-center gap-1.5 rounded-full border border-line bg-surface/95 px-2.5 py-1 text-[11.5px] leading-none font-medium whitespace-nowrap text-ink shadow-[var(--card-shadow)] backdrop-blur-md tabular-nums"
          style={{ top: `${String(Math.min(97, Math.max(3, indicatorRatio * 100)))}%` }}
        >
          <span>{percent}%</span>
          {previewChapter !== undefined && previewChapter !== "" && (
            <span className="max-w-44 truncate text-ink2">{previewChapter}</span>
          )}
        </div>
      )}
    </div>
  );
}
