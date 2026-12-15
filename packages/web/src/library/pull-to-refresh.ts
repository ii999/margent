import { useEffect, useRef, type RefObject } from "react";

const threshold = 72;

/** Android's shelf scrolls inside the WebView, so only the shelf knows when it is at the top. */
export function usePullToRefresh(
  shelf: RefObject<HTMLElement | null>,
  enabled: boolean,
  refresh: () => void,
) {
  const indicator = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const main = shelf.current;
    const badge = indicator.current;
    if (!enabled || !main || !badge) return;

    let start: Touch | undefined;
    let distance = 0;
    const reset = (): void => {
      start = undefined;
      distance = 0;
      badge.removeAttribute("data-pulling");
      badge.style.removeProperty("transform");
      badge.style.removeProperty("opacity");
    };
    const down = (event: TouchEvent): void => {
      reset();
      if (
        event.touches.length !== 1 ||
        main.scrollTop > 0 ||
        window.getSelection()?.isCollapsed === false ||
        !(event.target instanceof Element) ||
        event.target.closest("input, textarea, select, button, [contenteditable], [role=menu]")
      )
        return;
      start = event.touches[0];
    };
    const move = (event: TouchEvent): void => {
      const touch = event.touches[0];
      if (!start || !touch) return;
      if (event.touches.length !== 1 || !event.cancelable || main.scrollTop > 0) {
        reset();
        return;
      }
      const dy = touch.clientY - start.clientY;
      const dx = Math.abs(touch.clientX - start.clientX);
      if (!distance && dy < 8 && dy >= 0 && dx < 8) return;
      if (dy <= 0 || (!distance && dy < dx * 1.3)) {
        reset();
        return;
      }
      event.preventDefault();
      distance = dy;
      const progress = Math.min(1, dy / threshold);
      const y = Math.min(dy, threshold) + Math.min(24, Math.max(0, dy - threshold) * 0.2);
      badge.dataset["pulling"] = "";
      badge.style.transform = `translateY(${String(y - threshold)}px) rotate(${String(progress * 270)}deg)`;
      badge.style.opacity = String(progress);
    };
    const up = (): void => {
      const ready = distance >= threshold;
      reset();
      if (ready) refresh();
    };
    const controller = new AbortController();
    const { signal } = controller;
    main.addEventListener("touchstart", down, { passive: true, signal });
    main.addEventListener("touchmove", move, { passive: false, signal });
    main.addEventListener("touchend", up, { signal });
    main.addEventListener("touchcancel", reset, { signal });
    window.addEventListener("resize", reset, { signal });
    return () => {
      controller.abort();
      reset();
    };
  }, [enabled, refresh, shelf]);
  return indicator;
}
