import {
  blockText,
  childBlocks,
  inlineText,
  isLeafBlock,
  type Block,
  type Patch,
} from "@margent/document";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { GlassPill, GlassSurface } from "../components/ui/glass.js";
import { useT, type Translator } from "../i18n/i18n.js";
import { cn } from "../lib/utils.js";

const BUCKET_STEPS = 40;
const MARKER_HIT_PX = 10;
const DRAG_THRESHOLD_PX = 4;
const MAX_PREVIEW_MARKERS = 2;

export interface ScrubberMarker {
  readonly id: string;
  readonly ratio: number;
  readonly author: "reader" | "agent";
  readonly blockId: string;
  readonly primaryPatch: Patch;
  readonly patches: readonly Patch[];
}

export interface ScrubberChapter {
  readonly id: string;
  readonly title: string;
}

function blocksPlainText(blocks: readonly Block[]): string {
  return blocks
    .map((block) => (isLeafBlock(block) ? blockText(block) : blocksPlainText(childBlocks(block))))
    .join(" ");
}

function normalizeExcerpt(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function patchExcerpt(patch: Patch): string {
  switch (patch.operation) {
    case "exercise":
      return patch.question;
    case "overview":
    case "argument":
    case "trace":
    case "detail":
      return normalizeExcerpt(patch.points.map((point) => point.text).join(" "));
    case "guide":
      return patch.goal;
    case "layout":
    case "reorder":
    case "highlight":
    case "conversation":
      return normalizeExcerpt(patch.anchor.quote);
    case "marginNote":
      return normalizeExcerpt(blocksPlainText(patch.note)) || normalizeExcerpt(patch.anchor.quote);
    case "gloss": {
      const term = normalizeExcerpt(patch.term);
      const short = normalizeExcerpt(patch.short);
      if (term !== "" && short !== "") return `${term} — ${short}`;
      return term || short || normalizeExcerpt(patch.anchor.quote);
    }
    case "rewrite":
      return (
        normalizeExcerpt(patch.anchor.quote) || normalizeExcerpt(inlineText(patch.replacement))
      );
    case "insertBlocks":
      return (
        normalizeExcerpt(patch.anchor.quote) || normalizeExcerpt(blocksPlainText(patch.blocks))
      );
    case "popover":
      return normalizeExcerpt(patch.anchor.quote) || normalizeExcerpt(blocksPlainText(patch.body));
    default: {
      const exhaustive: never = patch;
      return exhaustive;
    }
  }
}

export function buildScrubberMarkers(
  blockIds: readonly string[],
  patches: readonly Patch[],
): readonly ScrubberMarker[] {
  if (blockIds.length === 0) return [];
  const indexById = new Map(blockIds.map((id, index) => [id, index]));
  const denom = Math.max(1, blockIds.length - 1);

  const positioned: { readonly patch: Patch; readonly index: number; readonly ratio: number }[] =
    [];
  for (const patch of patches) {
    if (!patch.enabled) continue;
    const index = indexById.get(patch.anchor.blockId);
    if (index === undefined) continue;
    positioned.push({ patch, index, ratio: index / denom });
  }
  positioned.sort((a, b) => a.index - b.index);

  const buckets = new Map<string, { readonly patch: Patch; readonly ratio: number }[]>();
  for (const entry of positioned) {
    const key = `${entry.patch.author}:${String(Math.round(entry.ratio * BUCKET_STEPS))}`;
    const existing = buckets.get(key);
    if (existing !== undefined) {
      existing.push(entry);
    } else {
      buckets.set(key, [entry]);
    }
  }

  const list: ScrubberMarker[] = [];
  for (const group of buckets.values()) {
    const first = group[0];
    if (first === undefined) continue;
    const preferred = group.find((entry) => entry.patch.operation !== "highlight") ?? first;
    list.push({
      id: preferred.patch.id,
      ratio: preferred.ratio,
      author: preferred.patch.author,
      blockId: preferred.patch.anchor.blockId,
      primaryPatch: preferred.patch,
      patches: group.map((entry) => entry.patch),
    });
  }
  return list;
}

export function findNearbyMarkers(
  markers: readonly ScrubberMarker[],
  ratio: number,
  trackHeight: number,
): readonly ScrubberMarker[] {
  if (trackHeight <= 0 || markers.length === 0) return [];
  const hits: { readonly marker: ScrubberMarker; readonly distance: number }[] = [];
  for (const marker of markers) {
    const distance = Math.abs(marker.ratio - ratio) * trackHeight;
    if (distance <= MARKER_HIT_PX) {
      hits.push({ marker, distance });
    }
  }
  hits.sort((a, b) => a.distance - b.distance);
  return hits.map((entry) => entry.marker);
}

export function formatMarkerTitle(marker: ScrubberMarker, t: Translator): string {
  const operations: Patch["operation"][] = [marker.primaryPatch.operation];
  for (const patch of marker.patches) {
    if (!operations.includes(patch.operation)) {
      operations.push(patch.operation);
    }
  }
  const kind = operations
    .map((operation) => t(`patch.${operation}`))
    .join(t("reader.scrubberListSeparator"));
  const author = t(`patch.author.${marker.author}`);
  return marker.patches.length === 1
    ? t("reader.scrubberMarkerLabel", { author, kind })
    : t("reader.scrubberMarkerLabelCount", { author, kind, count: marker.patches.length });
}

interface PendingJump {
  readonly blockId: string;
  readonly startY: number;
}

/**
 * Interactive right-edge reading progress scrubber replacing the native scrollbar in scrolling
 * mode. Rests as a quiet 3px bar with reader/agent patch markers; widens on hover, focus, or drag
 * with a draggable thumb handle, live position and marker previews, click-to-jump on markers,
 * 1:1 pointer dragging, and keyboard scrubbing.
 */
export function ReadingScrubber({
  containerRef,
  blockIds,
  chapters = [],
  patches,
  visible,
  onJumpToBlock,
}: {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly blockIds: readonly string[];
  readonly chapters?: readonly ScrubberChapter[];
  readonly patches: readonly Patch[];
  readonly visible: boolean;
  readonly onJumpToBlock?: (blockId: string) => void;
}) {
  const t = useT();
  const trackRef = useRef<HTMLDivElement>(null);
  const dragPointer = useRef<number | undefined>(undefined);
  const pendingJumpRef = useRef<PendingJump | undefined>(undefined);
  const [progress, setProgress] = useState(0);
  const [overflows, setOverflows] = useState(false);
  const [trackHeight, setTrackHeight] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [hoverRatio, setHoverRatio] = useState<number | undefined>();
  const [dragging, setDragging] = useState(false);
  const [focused, setFocused] = useState(false);
  const [previewChapter, setPreviewChapter] = useState<string | undefined>();

  const chapterTitles = useMemo(
    () => new Map(chapters.map((chapter) => [chapter.id, chapter.title])),
    [chapters],
  );

  const markers = useMemo(() => buildScrubberMarkers(blockIds, patches), [blockIds, patches]);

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

  const shown = visible && overflows;

  useEffect(() => {
    if (!shown) {
      dragPointer.current = undefined;
      pendingJumpRef.current = undefined;
      setDragging(false);
      setHovered(false);
      setFocused(false);
      setHoverRatio(undefined);
      setPreviewChapter(undefined);
      return;
    }
    const track = trackRef.current;
    if (track === null) return;
    const syncHeight = (): void => {
      setTrackHeight(track.getBoundingClientRect().height);
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(track);
    return () => {
      observer.disconnect();
    };
  }, [shown]);

  const ratioForClientY = (
    clientY: number,
  ): { readonly ratio: number; readonly height: number } => {
    const track = trackRef.current;
    if (track === null) return { ratio: 0, height: 0 };
    const rect = track.getBoundingClientRect();
    return {
      ratio: Math.min(1, Math.max(0, (clientY - rect.top) / Math.max(1, rect.height))),
      height: rect.height,
    };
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

  const indicatorRatio = dragging ? progress : (hoverRatio ?? progress);
  const activeMarkers = useMemo(() => {
    if (dragging) return [];
    if (!hovered && !focused) return [];
    return findNearbyMarkers(markers, indicatorRatio, trackHeight);
  }, [dragging, focused, hovered, indicatorRatio, markers, trackHeight]);

  const activeMarkerIds = useMemo(
    () => new Set(activeMarkers.map((marker) => marker.id)),
    [activeMarkers],
  );

  const finishDrag = (pointerId: number): void => {
    if (dragPointer.current !== pointerId) return;
    dragPointer.current = undefined;
    pendingJumpRef.current = undefined;
    setDragging(false);
    setHovered(false);
    setHoverRatio(undefined);
    setPreviewChapter(undefined);
  };

  if (!shown) return null;

  const active = hovered || dragging || focused;
  const showTooltip = (hovered && hoverRatio !== undefined) || dragging || focused;
  const percent = Math.round(indicatorRatio * 100);
  const hasMarkerPreview = activeMarkers.length > 0;
  const visibleMarkers = activeMarkers.slice(0, MAX_PREVIEW_MARKERS);
  const hiddenMarkerCount = activeMarkers.length - visibleMarkers.length;
  const tooltipInset = hasMarkerPreview ? "68px" : "14px";
  const valueText = hasMarkerPreview
    ? `${String(Math.round(progress * 100))}% — ${visibleMarkers
        .map((marker) => formatMarkerTitle(marker, t))
        .join(t("reader.scrubberListSeparator"))}`
    : `${String(Math.round(progress * 100))}%`;

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label={t("reader.scrubber")}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
      aria-valuetext={valueText}
      tabIndex={0}
      className={cn(
        "fixed top-[74px] right-1.5 bottom-7 z-20 flex w-5 touch-none justify-end pr-1 select-none focus-visible:outline-none",
        dragging ? "cursor-grabbing" : "cursor-pointer",
      )}
      onPointerEnter={(event) => {
        if (
          event.pointerType === "touch" ||
          (dragPointer.current !== undefined && dragPointer.current !== event.pointerId)
        )
          return;
        setHovered(true);
        const { ratio, height } = ratioForClientY(event.clientY);
        if (height > 0 && height !== trackHeight) setTrackHeight(height);
        setHoverRatio(ratio);
        setPreviewChapter(chapterAtRatio(ratio));
      }}
      onPointerLeave={(event) => {
        if (dragPointer.current !== undefined && dragPointer.current !== event.pointerId) return;
        setHovered(false);
        if (!dragging && pendingJumpRef.current === undefined) {
          setHoverRatio(undefined);
          setPreviewChapter(undefined);
        }
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || dragPointer.current !== undefined) return;
        dragPointer.current = event.pointerId;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const { ratio, height } = ratioForClientY(event.clientY);
        if (height > 0 && height !== trackHeight) setTrackHeight(height);
        setHoverRatio(ratio);
        const hitMarker = findNearbyMarkers(markers, ratio, height)[0];
        if (hitMarker !== undefined && onJumpToBlock !== undefined) {
          pendingJumpRef.current = { blockId: hitMarker.blockId, startY: event.clientY };
          return;
        }
        pendingJumpRef.current = undefined;
        setDragging(true);
        scrollToRatio(ratio);
      }}
      onPointerMove={(event) => {
        if (dragPointer.current !== undefined && dragPointer.current !== event.pointerId) return;
        const { ratio, height } = ratioForClientY(event.clientY);
        if (height > 0 && height !== trackHeight) setTrackHeight(height);
        setHoverRatio(ratio);
        const pending = pendingJumpRef.current;
        if (pending !== undefined) {
          if (Math.abs(event.clientY - pending.startY) > DRAG_THRESHOLD_PX) {
            pendingJumpRef.current = undefined;
            setDragging(true);
            scrollToRatio(ratio);
          }
          return;
        }
        if (dragging) {
          scrollToRatio(ratio);
        } else if (hovered) {
          setPreviewChapter(chapterAtRatio(ratio));
        }
      }}
      onPointerUp={(event) => {
        if (dragPointer.current !== event.pointerId) return;
        const pending = pendingJumpRef.current;
        const rect = event.currentTarget.getBoundingClientRect();
        const inside =
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom;
        finishDrag(event.pointerId);
        if (inside && event.pointerType !== "touch") {
          const { ratio } = ratioForClientY(event.clientY);
          setHovered(true);
          setHoverRatio(ratio);
          setPreviewChapter(chapterAtRatio(ratio));
        }
        if (inside && pending !== undefined) onJumpToBlock?.(pending.blockId);
      }}
      onPointerCancel={(event) => {
        finishDrag(event.pointerId);
      }}
      onLostPointerCapture={(event) => {
        finishDrag(event.pointerId);
      }}
      onFocus={(event) => {
        if (!event.currentTarget.matches(":focus-visible")) return;
        const height = event.currentTarget.getBoundingClientRect().height;
        if (height > 0 && height !== trackHeight) setTrackHeight(height);
        setFocused(true);
        setPreviewChapter(chapterAtRatio(progress));
      }}
      onBlur={() => {
        setFocused(false);
        if (!hovered && !dragging) {
          setPreviewChapter(undefined);
        }
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          activeMarkers[0] !== undefined &&
          onJumpToBlock !== undefined
        ) {
          event.preventDefault();
          onJumpToBlock(activeMarkers[0].blockId);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.currentTarget.blur();
          return;
        }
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

        {hovered && !dragging && !hasMarkerPreview && hoverRatio !== undefined && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-[-1px] h-[2px] -translate-y-1/2 rounded-full bg-ink/45"
            style={{ top: `${String(hoverRatio * 100)}%` }}
          />
        )}

        {markers.map((marker) => {
          const highlighted = activeMarkerIds.has(marker.id);
          return (
            <span
              key={marker.id}
              aria-hidden="true"
              data-scrubber-marker={marker.author}
              data-active={highlighted ? "true" : undefined}
              className={cn(
                "pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform duration-150",
                highlighted
                  ? "z-10 size-[8px] scale-110 ring-2 ring-paper shadow-[0_1px_3px_rgb(0_0_0/24%)]"
                  : active
                    ? "size-[6px]"
                    : "size-[5px]",
              )}
              style={{
                top: `${String(marker.ratio * 100)}%`,
                backgroundColor:
                  marker.author === "reader" ? "var(--reader-line)" : "var(--agent-line)",
              }}
            />
          );
        })}

        <span
          aria-hidden="true"
          data-scrubber-thumb=""
          className={cn(
            "scrubber-glass-thumb pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-[transform,opacity] duration-150",
            active
              ? dragging
                ? "size-[15px] scale-110 opacity-100"
                : "size-[12.5px] opacity-100"
              : "size-[10px] scale-75 opacity-0",
          )}
          style={{ top: `${String(progress * 100)}%` }}
        />
      </div>

      {showTooltip && (
        <div
          aria-hidden="true"
          data-scrubber-tooltip=""
          className="pointer-events-none absolute right-full mr-2 -translate-y-1/2 text-[11.5px] text-ink"
          style={{
            top: `clamp(${tooltipInset}, ${String(indicatorRatio * 100)}%, calc(100% - ${tooltipInset}))`,
          }}
        >
          {hasMarkerPreview ? (
            <GlassSurface radius={14} className="block w-56 px-3 py-2 leading-snug">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium tabular-nums">
                <span>{percent}%</span>
                {previewChapter !== undefined && previewChapter !== "" && (
                  <span className="truncate text-ink2">{previewChapter}</span>
                )}
              </div>
              <div
                data-scrubber-marker-preview=""
                className="mt-1.5 grid gap-1.5 border-t border-line/70 pt-1.5"
              >
                {visibleMarkers.map((marker) => {
                  const excerpt = patchExcerpt(marker.primaryPatch);
                  return (
                    <div key={marker.id} className="grid gap-0.5">
                      <div className="flex items-center gap-1.5 font-medium text-ink">
                        <span
                          aria-hidden="true"
                          className="size-[7px] shrink-0 rounded-full"
                          style={{
                            backgroundColor:
                              marker.author === "reader"
                                ? "var(--reader-line)"
                                : "var(--agent-line)",
                          }}
                        />
                        <span className="truncate">{formatMarkerTitle(marker, t)}</span>
                      </div>
                      {excerpt !== "" && (
                        <p className="m-0 line-clamp-2 pl-[13px] text-[11px] leading-[1.35] font-normal text-ink2">
                          {excerpt}
                        </p>
                      )}
                    </div>
                  );
                })}
                {hiddenMarkerCount > 0 && (
                  <div className="pl-[13px] text-[10.5px] text-ink3">
                    {t.plural("reader.scrubberMoreMarkers", hiddenMarkerCount)}
                  </div>
                )}
                {onJumpToBlock !== undefined && (
                  <div className="text-[10.5px] text-ink3">{t("reader.scrubberJumpHint")}</div>
                )}
              </div>
            </GlassSurface>
          ) : (
            <GlassPill className="gap-1.5 px-2.5 py-1 leading-none font-medium whitespace-nowrap tabular-nums">
              <span>{percent}%</span>
              {previewChapter !== undefined && previewChapter !== "" && (
                <span className="max-w-44 truncate text-ink2">{previewChapter}</span>
              )}
            </GlassPill>
          )}
        </div>
      )}
    </div>
  );
}
