import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../../lib/utils.js";

const MIN_THUMB_HEIGHT = 24;
const VERTICAL_INSET = 6;
const HIDE_DELAY_MS = 750;
const INITIAL_SETTLE_MS = 180;

interface ScrollMetrics {
  readonly scrollable: boolean;
  readonly maxScroll: number;
  readonly trackHeight: number;
  readonly maxThumbTravel: number;
  readonly thumbHeight: number;
  readonly thumbTop: number;
}

const EMPTY_METRICS: ScrollMetrics = {
  scrollable: false,
  maxScroll: 0,
  trackHeight: 0,
  maxThumbTravel: 0,
  thumbHeight: 0,
  thumbTop: VERTICAL_INSET,
};

function computeMetrics(element: HTMLElement): ScrollMetrics {
  const { scrollHeight, clientHeight, scrollTop } = element;
  const maxScroll = scrollHeight - clientHeight;
  if (clientHeight <= 0 || maxScroll <= 1) return EMPTY_METRICS;
  const trackHeight = Math.max(0, clientHeight - VERTICAL_INSET * 2);
  const ratio = Math.min(1, clientHeight / Math.max(1, scrollHeight));
  const thumbHeight = Math.max(MIN_THUMB_HEIGHT, Math.min(trackHeight, trackHeight * ratio));
  const maxThumbTravel = Math.max(0, trackHeight - thumbHeight);
  const progress = Math.min(1, Math.max(0, scrollTop / maxScroll));
  const thumbTop = VERTICAL_INSET + progress * maxThumbTravel;
  return { scrollable: true, maxScroll, trackHeight, maxThumbTravel, thumbHeight, thumbTop };
}

/**
 * Scroll container that hides the native scrollbar and renders a slim interactive overlay
 * scrollbar: hidden at rest, revealed while scrolling or hovering the scrollbar rail, and
 * supporting 1:1 thumb dragging plus track click-to-jump.
 */
export function PopoverScrollArea({
  className,
  viewportClassName,
  railClassName,
  children,
}: {
  readonly className?: string;
  readonly viewportClassName?: string;
  readonly railClassName?: string;
  readonly children: ReactNode;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const hoveredRef = useRef(false);
  const dragPointer = useRef<number | undefined>(undefined);
  const grabOffsetRef = useRef(0);

  const [metrics, setMetrics] = useState<ScrollMetrics>(EMPTY_METRICS);
  const [scrollVisible, setScrollVisible] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== undefined) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = undefined;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      if (!hoveredRef.current && dragPointer.current === undefined) {
        setScrollVisible(false);
      }
      hideTimerRef.current = undefined;
    }, HIDE_DELAY_MS);
  }, [clearHideTimer]);

  const syncMetrics = useCallback((): ScrollMetrics => {
    const viewport = viewportRef.current;
    if (viewport === null) return EMPTY_METRICS;
    const next = computeMetrics(viewport);
    setMetrics((previous) =>
      previous.scrollable === next.scrollable &&
      Math.abs(previous.thumbHeight - next.thumbHeight) < 0.5 &&
      Math.abs(previous.thumbTop - next.thumbTop) < 0.5 &&
      Math.abs(previous.trackHeight - next.trackHeight) < 0.5
        ? previous
        : next,
    );
    if (!next.scrollable) {
      clearHideTimer();
      dragPointer.current = undefined;
      hoveredRef.current = false;
      setDragging(false);
      setHovered(false);
      setScrollVisible(false);
    }
    return next;
  }, [clearHideTimer]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) return;
    const mountedAt = performance.now();

    const onScroll = (): void => {
      const next = syncMetrics();
      if (!next.scrollable) return;
      if (performance.now() - mountedAt < INITIAL_SETTLE_MS && dragPointer.current === undefined)
        return;
      setScrollVisible(true);
      if (!hoveredRef.current && dragPointer.current === undefined) {
        scheduleHide();
      }
    };

    syncMetrics();
    viewport.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(() => {
      syncMetrics();
    });
    observer.observe(viewport);
    const content = viewport.firstElementChild;
    if (content instanceof Element) observer.observe(content);

    return () => {
      clearHideTimer();
      viewport.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [clearHideTimer, scheduleHide, syncMetrics]);

  const scrollToThumbTop = useCallback(
    (targetThumbTop: number) => {
      const viewport = viewportRef.current;
      if (viewport === null) return;
      const live = computeMetrics(viewport);
      if (!live.scrollable || live.maxThumbTravel <= 0) return;
      const progress = Math.min(
        1,
        Math.max(0, (targetThumbTop - VERTICAL_INSET) / live.maxThumbTravel),
      );
      viewport.scrollTop = progress * live.maxScroll;
      syncMetrics();
    },
    [syncMetrics],
  );

  const finishDrag = (pointerId: number): void => {
    if (dragPointer.current !== pointerId) return;
    dragPointer.current = undefined;
    setDragging(false);
    if (!hoveredRef.current) scheduleHide();
  };

  const shown = metrics.scrollable && (scrollVisible || hovered || dragging);
  const expanded = hovered || dragging;

  return (
    <div className={cn("relative", className)}>
      <div
        ref={viewportRef}
        className={cn("scrollbar-hidden overflow-y-auto overscroll-contain", viewportClassName)}
      >
        {children}
      </div>
      {metrics.scrollable && (
        <div
          ref={railRef}
          aria-hidden="true"
          data-popover-scrollbar-rail=""
          className={cn(
            "absolute inset-y-0 right-0 z-10 w-3 touch-none transition-opacity select-none",
            shown ? "opacity-100 duration-120" : "opacity-0 duration-250",
            railClassName,
          )}
          onPointerEnter={() => {
            hoveredRef.current = true;
            setHovered(true);
            clearHideTimer();
          }}
          onPointerLeave={() => {
            hoveredRef.current = false;
            setHovered(false);
            if (dragPointer.current === undefined) {
              scheduleHide();
            }
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || dragPointer.current !== undefined) return;
            const viewport = viewportRef.current;
            const rail = railRef.current;
            if (viewport === null || rail === null) return;
            const live = computeMetrics(viewport);
            if (!live.scrollable) return;

            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            clearHideTimer();
            dragPointer.current = event.pointerId;
            setDragging(true);
            setScrollVisible(true);

            const localY = event.clientY - rail.getBoundingClientRect().top;
            const insideThumb =
              localY >= live.thumbTop - 4 && localY <= live.thumbTop + live.thumbHeight + 4;
            if (insideThumb) {
              grabOffsetRef.current = localY - live.thumbTop;
            } else {
              grabOffsetRef.current = live.thumbHeight / 2;
              scrollToThumbTop(localY - grabOffsetRef.current);
            }
          }}
          onPointerMove={(event) => {
            if (dragPointer.current !== event.pointerId) return;
            const rail = railRef.current;
            if (rail === null) return;
            const localY = event.clientY - rail.getBoundingClientRect().top;
            scrollToThumbTop(localY - grabOffsetRef.current);
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
            finishDrag(event.pointerId);
          }}
          onPointerCancel={(event) => {
            finishDrag(event.pointerId);
          }}
          onLostPointerCapture={(event) => {
            finishDrag(event.pointerId);
          }}
        >
          {expanded && (
            <span
              className="pointer-events-none absolute top-0 right-[1px] w-[9px] rounded-full bg-ink/6"
              style={{
                height: `${String(metrics.trackHeight)}px`,
                transform: `translateY(${String(VERTICAL_INSET)}px)`,
              }}
            />
          )}
          <span
            data-popover-scrollbar-thumb=""
            className={cn(
              "pointer-events-none absolute top-0 right-[2.5px] rounded-full transition-[width,background-color] duration-120",
              dragging ? "w-[7px] bg-ink/68" : hovered ? "w-[5px] bg-ink/50" : "w-[3px] bg-ink/34",
            )}
            style={{
              height: `${String(metrics.thumbHeight)}px`,
              transform: `translateY(${String(metrics.thumbTop)}px)`,
            }}
          />
        </div>
      )}
    </div>
  );
}
