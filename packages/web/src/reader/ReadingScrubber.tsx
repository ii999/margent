import type { Patch } from "@interleaf/document";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useT } from "../i18n/i18n.js";

export interface ScrubberMarker {
  readonly id: string;
  readonly ratio: number;
  readonly author: "reader" | "agent";
}

/**
 * Quiet 3px right-edge reading progress scrubber with amber (reader) and teal (agent) patch
 * markers proportional to block order in the current chapter. Widens gently on hover and supports
 * click/drag scrubbing without encroaching on the reading canvas.
 */
export function ReadingScrubber({
  containerRef,
  blockIds,
  patches,
  visible,
}: {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly blockIds: readonly string[];
  readonly patches: readonly Patch[];
  readonly visible: boolean;
}) {
  const t = useT();
  const trackRef = useRef<HTMLDivElement>(null);
  const [progress, setProgress] = useState(0);
  const [overflows, setOverflows] = useState(false);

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

  useEffect(() => {
    const container = containerRef.current;
    if (!visible || container === null) return;
    const sync = (): void => {
      const maxScroll = container.scrollHeight - container.clientHeight;
      setOverflows(maxScroll > 40);
      setProgress(maxScroll > 0 ? Math.min(1, Math.max(0, container.scrollTop / maxScroll)) : 0);
    };
    sync();
    container.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    return () => {
      container.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [containerRef, visible, blockIds]);

  if (!visible || !overflows) return null;

  const scrubTo = (clientY: number): void => {
    const container = containerRef.current;
    const track = trackRef.current;
    if (container === null || track === null) return;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / Math.max(1, rect.height)));
    const maxScroll = container.scrollHeight - container.clientHeight;
    container.scrollTop = ratio * Math.max(0, maxScroll);
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label={t("reader.scrubber")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
      tabIndex={-1}
      className="group fixed top-[74px] right-1.5 bottom-7 z-20 flex w-3 cursor-pointer justify-end select-none"
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        scrubTo(event.clientY);
      }}
      onPointerMove={(event) => {
        if (event.buttons !== 1) return;
        scrubTo(event.clientY);
      }}
    >
      <div className="relative h-full w-[3px] rounded-full bg-ink/8 group-hover:w-[5px] group-hover:bg-ink/14">
        <div
          className="absolute inset-x-0 top-0 rounded-full bg-ink3/55 group-hover:bg-ink2"
          style={{ height: `${String(Math.max(4, progress * 100))}%` }}
        />
        {markers.map((marker) => (
          <span
            key={marker.id}
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 size-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full group-hover:scale-125"
            style={{
              top: `${String(marker.ratio * 100)}%`,
              backgroundColor:
                marker.author === "reader" ? "var(--reader-line)" : "var(--agent-line)",
            }}
          />
        ))}
      </div>
    </div>
  );
}
