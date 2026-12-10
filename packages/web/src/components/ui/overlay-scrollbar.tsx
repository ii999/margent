import { useEffect } from "react";

const RAIL_THICKNESS = 12;
const TRACK_INSET = 5;
const MIN_THUMB_LENGTH = 24;
const HIDE_DELAY_MS = 750;
const SLIM_THICKNESS = 3;
const HOVER_THICKNESS = 5;
const DRAG_THICKNESS = 7;

type Axis = "y" | "x";

interface VisibleBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface AxisMetrics {
  readonly maxScroll: number;
  readonly railLeft: number;
  readonly railTop: number;
  readonly railWidth: number;
  readonly railHeight: number;
  readonly trackLength: number;
  readonly maxTravel: number;
  readonly thumbLength: number;
  readonly thumbOffset: number;
}

interface ScrollbarInstance {
  readonly key: string;
  readonly target: HTMLElement;
  readonly axis: Axis;
  readonly rail: HTMLDivElement;
  readonly track: HTMLSpanElement;
  readonly thumb: HTMLSpanElement;
  metrics: AxisMetrics;
  scrollVisible: boolean;
  hovered: boolean;
  dragPointerId: number | undefined;
  readonly dragging: boolean;
  grabOffset: number;
  hideTimer: number | undefined;
  resizeObserver: ResizeObserver;
  cleanupListeners: () => void;
}

function isScrollableOverflow(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "overlay";
}

function isEligibleTarget(node: unknown): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false;
  if (node === document.documentElement || node === document.body) return false;
  const tag = node.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "OPTION") return false;
  if (
    node.classList.contains("reader-scroll") ||
    node.classList.contains("scrollbar-hidden") ||
    node.hasAttribute("data-no-overlay-scroll") ||
    node.hasAttribute("data-overlay-scrollbar-rail") ||
    node.hasAttribute("data-overlay-scrollbar-layer")
  ) {
    return false;
  }
  if (node.closest("dialog[popover]") !== null) {
    // Top-layer <dialog popover> manages its own internal PopoverScrollArea inside #top-layer.
    return false;
  }
  return true;
}

function computeVisibleBox(el: HTMLElement): VisibleBox {
  const rect = el.getBoundingClientRect();
  const scaleX = el.offsetWidth > 0 ? rect.width / el.offsetWidth : 1;
  const scaleY = el.offsetHeight > 0 ? rect.height / el.offsetHeight : 1;

  let left = rect.left + el.clientLeft * scaleX;
  let top = rect.top + el.clientTop * scaleY;
  let right = left + el.clientWidth * scaleX;
  let bottom = top + el.clientHeight * scaleY;

  let parent = el.parentElement;
  while (parent !== null && parent !== document.body && parent !== document.documentElement) {
    const style = getComputedStyle(parent);
    const clipsX = style.overflowX !== "visible";
    const clipsY = style.overflowY !== "visible";
    if (clipsX || clipsY) {
      const pr = parent.getBoundingClientRect();
      if (clipsX) {
        left = Math.max(left, pr.left);
        right = Math.min(right, pr.right);
      }
      if (clipsY) {
        top = Math.max(top, pr.top);
        bottom = Math.min(bottom, pr.bottom);
      }
    }
    parent = parent.parentElement;
  }

  left = Math.max(0, left);
  top = Math.max(0, top);
  right = Math.min(window.innerWidth, right);
  bottom = Math.min(window.innerHeight, bottom);

  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function computeAxisMetrics(el: HTMLElement, axis: Axis): AxisMetrics | null {
  if (!el.isConnected) return null;
  const style = getComputedStyle(el);
  if (style.visibility === "hidden" || style.display === "none") return null;

  if (axis === "y") {
    if (!isScrollableOverflow(style.overflowY)) return null;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (el.clientHeight <= 0 || maxScroll <= 1) return null;
    const box = computeVisibleBox(el);
    if (box.height < 28 || box.width < 20) return null;

    const alsoHorizontal =
      isScrollableOverflow(style.overflowX) && el.scrollWidth - el.clientWidth > 1;
    const cornerInset = alsoHorizontal ? 8 : 0;
    const railHeight = Math.max(0, box.height - cornerInset);
    const trackLength = Math.max(0, railHeight - TRACK_INSET * 2);
    if (trackLength < 12) return null;

    const ratio = Math.min(1, el.clientHeight / Math.max(1, el.scrollHeight));
    const thumbLength = Math.max(MIN_THUMB_LENGTH, Math.min(trackLength, trackLength * ratio));
    const maxTravel = Math.max(0, trackLength - thumbLength);
    const progress = Math.min(1, Math.max(0, el.scrollTop / maxScroll));
    const thumbOffset = TRACK_INSET + progress * maxTravel;

    return {
      maxScroll,
      railLeft: box.right - RAIL_THICKNESS,
      railTop: box.top,
      railWidth: RAIL_THICKNESS,
      railHeight,
      trackLength,
      maxTravel,
      thumbLength,
      thumbOffset,
    };
  }

  if (!isScrollableOverflow(style.overflowX)) return null;
  const maxScroll = el.scrollWidth - el.clientWidth;
  if (el.clientWidth <= 0 || maxScroll <= 1) return null;
  const box = computeVisibleBox(el);
  if (box.width < 28 || box.height < 20) return null;

  const alsoVertical =
    isScrollableOverflow(style.overflowY) && el.scrollHeight - el.clientHeight > 1;
  const cornerInset = alsoVertical ? 8 : 0;
  const railWidth = Math.max(0, box.width - cornerInset);
  const trackLength = Math.max(0, railWidth - TRACK_INSET * 2);
  if (trackLength < 12) return null;

  const ratio = Math.min(1, el.clientWidth / Math.max(1, el.scrollWidth));
  const thumbLength = Math.max(MIN_THUMB_LENGTH, Math.min(trackLength, trackLength * ratio));
  const maxTravel = Math.max(0, trackLength - thumbLength);
  const progress = Math.min(1, Math.max(0, el.scrollLeft / maxScroll));
  const thumbOffset = TRACK_INSET + progress * maxTravel;

  return {
    maxScroll,
    railLeft: box.left,
    railTop: box.bottom - RAIL_THICKNESS,
    railWidth,
    railHeight: RAIL_THICKNESS,
    trackLength,
    maxTravel,
    thumbLength,
    thumbOffset,
  };
}

export function isOverlayScrollbarTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    (target.closest("[data-overlay-scrollbar-rail]") !== null ||
      target.closest("[data-overlay-scrollbar-layer]") !== null)
  );
}

/**
 * Document-wide auto-hiding, draggable overlay scrollbar controller for all scrollable surfaces
 * outside the main prose reading canvas (which uses ReadingScrubber).
 *
 * - Hidden at rest (opacity: 0, pointer-events: none) so it never shifts layout or blocks clicks.
 * - While revealed only by scrolling, just the thumb accepts presses; the full rail (track
 *   click-to-jump) is armed once the pointer hovers the edge.
 * - Reveals at a slim 3px width on scroll, widens to 5px on rail hover, and widens to 7px while
 *   actively dragged with 1:1 pointer capture (plus track click-to-jump).
 */
export function OverlayScrollbars() {
  useEffect(() => {
    if (typeof ResizeObserver !== "function") {
      return;
    }
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(forced-colors: active)").matches
    ) {
      return;
    }

    const layer = document.createElement("div");
    layer.setAttribute("data-overlay-scrollbar-layer", "");
    layer.setAttribute("aria-hidden", "true");
    Object.assign(layer.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483640",
      pointerEvents: "none",
      overflow: "hidden",
    });
    document.body.appendChild(layer);

    const targetIds = new WeakMap<HTMLElement, number>();
    const lastScrollOffsets = new WeakMap<
      HTMLElement,
      { top: number; left: number; scrollHeight: number; scrollWidth: number }
    >();
    let nextId = 1;
    const instances = new Map<string, ScrollbarInstance>();
    let mutationObserver: MutationObserver | undefined;
    let pointerFrame: number | undefined;
    let lastPointer = { x: -1, y: -1 };

    const keyFor = (el: HTMLElement, axis: Axis): string => {
      let id = targetIds.get(el);
      if (id === undefined) {
        id = nextId++;
        targetIds.set(el, id);
      }
      return `${String(id)}:${axis}`;
    };

    const updateMutationWatch = (): void => {
      if (instances.size > 0 && mutationObserver === undefined) {
        mutationObserver = new MutationObserver(() => {
          for (const instance of [...instances.values()]) {
            if (!instance.target.isConnected) {
              destroyInstance(instance);
            }
          }
        });
        mutationObserver.observe(document.body, { childList: true, subtree: true });
      } else if (instances.size === 0 && mutationObserver !== undefined) {
        mutationObserver.disconnect();
        mutationObserver = undefined;
      }
    };

    const clearHideTimer = (instance: ScrollbarInstance): void => {
      if (instance.hideTimer !== undefined) {
        window.clearTimeout(instance.hideTimer);
        instance.hideTimer = undefined;
      }
    };

    const destroyInstance = (instance: ScrollbarInstance): void => {
      clearHideTimer(instance);
      instance.resizeObserver.disconnect();
      instance.cleanupListeners();
      instance.rail.remove();
      instances.delete(instance.key);
      updateMutationWatch();
    };

    const scheduleHide = (instance: ScrollbarInstance): void => {
      clearHideTimer(instance);
      instance.hideTimer = window.setTimeout(() => {
        instance.hideTimer = undefined;
        if (!instance.hovered && !instance.dragging) {
          instance.scrollVisible = false;
          renderInstance(instance);
          // Dispose DOM node once fade-out completes if still idle.
          window.setTimeout(() => {
            if (
              instances.get(instance.key) === instance &&
              !instance.scrollVisible &&
              !instance.hovered &&
              !instance.dragging
            ) {
              destroyInstance(instance);
            }
          }, 260);
        }
      }, HIDE_DELAY_MS);
    };

    const renderInstance = (instance: ScrollbarInstance): void => {
      const { axis, rail, track, thumb, metrics } = instance;
      const shown = instance.scrollVisible || instance.hovered || instance.dragging;
      const expanded = instance.hovered || instance.dragging;
      const thickness = instance.dragging
        ? DRAG_THICKNESS
        : instance.hovered
          ? HOVER_THICKNESS
          : SLIM_THICKNESS;

      rail.dataset["visible"] = shown ? "true" : "false";
      rail.dataset["hovered"] = instance.hovered ? "true" : "false";
      rail.dataset["dragging"] = instance.dragging ? "true" : "false";

      rail.style.left = `${String(metrics.railLeft)}px`;
      rail.style.top = `${String(metrics.railTop)}px`;
      rail.style.width = `${String(metrics.railWidth)}px`;
      rail.style.height = `${String(metrics.railHeight)}px`;
      rail.style.opacity = shown ? "1" : "0";
      // While only revealed by scrolling, only the thumb takes presses so controls beside the
      // slim thumb keep their clicks. Hovering the edge (see evaluateHoverEdge) arms the whole rail.
      rail.style.pointerEvents = expanded ? "auto" : "none";
      thumb.style.pointerEvents = shown ? "auto" : "none";
      rail.style.cursor = instance.dragging ? "grabbing" : expanded ? "grab" : "default";

      track.style.opacity = expanded ? "1" : "0";

      const thumbColor = instance.dragging
        ? "color-mix(in srgb, var(--ink) 68%, transparent)"
        : instance.hovered
          ? "color-mix(in srgb, var(--ink) 50%, transparent)"
          : "color-mix(in srgb, var(--ink) 34%, transparent)";
      thumb.style.backgroundColor = thumbColor;

      if (axis === "y") {
        track.style.top = `${String(TRACK_INSET)}px`;
        track.style.right = "1.5px";
        track.style.width = "9px";
        track.style.height = `${String(metrics.trackLength)}px`;

        thumb.style.right = "2.5px";
        thumb.style.top = "0px";
        thumb.style.width = `${String(thickness)}px`;
        thumb.style.height = `${String(metrics.thumbLength)}px`;
        thumb.style.transform = `translate3d(0, ${String(metrics.thumbOffset)}px, 0)`;
      } else {
        track.style.left = `${String(TRACK_INSET)}px`;
        track.style.bottom = "1.5px";
        track.style.height = "9px";
        track.style.width = `${String(metrics.trackLength)}px`;

        thumb.style.bottom = "2.5px";
        thumb.style.left = "0px";
        thumb.style.height = `${String(thickness)}px`;
        thumb.style.width = `${String(metrics.thumbLength)}px`;
        thumb.style.transform = `translate3d(${String(metrics.thumbOffset)}px, 0, 0)`;
      }
    };

    const ensureInstance = (
      target: HTMLElement,
      axis: Axis,
      initialMetrics: AxisMetrics,
    ): ScrollbarInstance => {
      const key = keyFor(target, axis);
      const existing = instances.get(key);
      if (existing !== undefined) {
        existing.metrics = initialMetrics;
        return existing;
      }

      const rail = document.createElement("div");
      rail.setAttribute("data-overlay-scrollbar-rail", axis);
      Object.assign(rail.style, {
        position: "fixed",
        touchAction: "none",
        userSelect: "none",
        opacity: "0",
        pointerEvents: "none",
        transition: "opacity 160ms ease",
      });

      const track = document.createElement("span");
      Object.assign(track.style, {
        position: "absolute",
        borderRadius: "999px",
        backgroundColor: "color-mix(in srgb, var(--ink) 7%, transparent)",
        pointerEvents: "none",
        opacity: "0",
        transition: "opacity 130ms ease",
      });

      const thumb = document.createElement("span");
      thumb.setAttribute("data-overlay-scrollbar-thumb", axis);
      Object.assign(thumb.style, {
        position: "absolute",
        borderRadius: "999px",
        pointerEvents: "none",
        willChange: "transform, width, height",
        transition:
          "width 130ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)), height 130ms var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)), background-color 120ms ease",
      });

      rail.append(track, thumb);
      layer.appendChild(rail);

      const resizeObserver = new ResizeObserver(() => {
        const inst = instances.get(key);
        if (inst === undefined) return;
        const fresh = computeAxisMetrics(inst.target, inst.axis);
        if (fresh === null) {
          destroyInstance(inst);
          return;
        }
        inst.metrics = fresh;
        renderInstance(inst);
      });
      resizeObserver.observe(target);
      if (target.firstElementChild instanceof Element) {
        resizeObserver.observe(target.firstElementChild);
      }

      const instance: ScrollbarInstance = {
        key,
        target,
        axis,
        rail,
        track,
        thumb,
        metrics: initialMetrics,
        scrollVisible: false,
        hovered: false,
        dragPointerId: undefined,
        get dragging() {
          return this.dragPointerId !== undefined;
        },
        grabOffset: 0,
        hideTimer: undefined,
        resizeObserver,
        cleanupListeners: () => undefined,
      };

      const scrollToOffset = (targetThumbOffset: number): void => {
        const live = computeAxisMetrics(instance.target, instance.axis);
        if (live === null || live.maxTravel <= 0) return;
        const progress = Math.min(
          1,
          Math.max(0, (targetThumbOffset - TRACK_INSET) / live.maxTravel),
        );
        if (instance.axis === "y") {
          instance.target.scrollTop = progress * live.maxScroll;
        } else {
          instance.target.scrollLeft = progress * live.maxScroll;
        }
        const updated = computeAxisMetrics(instance.target, instance.axis);
        if (updated !== null) {
          instance.metrics = updated;
          renderInstance(instance);
        }
      };

      const stopBubble = (event: Event): void => {
        event.stopPropagation();
      };

      const onPointerEnter = (): void => {
        instance.hovered = true;
        clearHideTimer(instance);
        renderInstance(instance);
      };

      const onPointerLeave = (): void => {
        instance.hovered = false;
        renderInstance(instance);
        if (!instance.dragging) {
          scheduleHide(instance);
        }
      };

      const onPointerDown = (event: PointerEvent): void => {
        event.stopPropagation();
        if (event.button !== 0 || instance.dragging) return;
        const live = computeAxisMetrics(instance.target, instance.axis);
        if (live === null) return;
        instance.metrics = live;

        event.preventDefault();
        rail.setPointerCapture(event.pointerId);
        clearHideTimer(instance);
        instance.dragPointerId = event.pointerId;
        instance.scrollVisible = true;

        const railRect = rail.getBoundingClientRect();
        const localCoord =
          instance.axis === "y" ? event.clientY - railRect.top : event.clientX - railRect.left;
        const insideThumb =
          localCoord >= live.thumbOffset - 4 &&
          localCoord <= live.thumbOffset + live.thumbLength + 4;

        if (insideThumb) {
          instance.grabOffset = localCoord - live.thumbOffset;
        } else {
          instance.grabOffset = live.thumbLength / 2;
          scrollToOffset(localCoord - instance.grabOffset);
        }
        renderInstance(instance);
      };

      const onPointerMove = (event: PointerEvent): void => {
        if (!instance.dragging || !rail.hasPointerCapture(event.pointerId)) return;
        event.stopPropagation();
        const railRect = rail.getBoundingClientRect();
        const localCoord =
          instance.axis === "y" ? event.clientY - railRect.top : event.clientX - railRect.left;
        scrollToOffset(localCoord - instance.grabOffset);
      };

      const finishDrag = (event: PointerEvent): void => {
        if (instance.dragPointerId !== event.pointerId) return;
        event.stopPropagation();
        instance.dragPointerId = undefined;
        if (rail.hasPointerCapture(event.pointerId)) rail.releasePointerCapture(event.pointerId);
        renderInstance(instance);
        if (!instance.hovered) {
          scheduleHide(instance);
        }
      };

      rail.addEventListener("pointerenter", onPointerEnter);
      rail.addEventListener("pointerleave", onPointerLeave);
      rail.addEventListener("pointerdown", onPointerDown);
      rail.addEventListener("pointermove", onPointerMove);
      rail.addEventListener("pointerup", finishDrag);
      rail.addEventListener("pointercancel", finishDrag);
      rail.addEventListener("lostpointercapture", finishDrag);
      rail.addEventListener("mousedown", stopBubble);
      rail.addEventListener("mouseup", stopBubble);
      rail.addEventListener("click", stopBubble);

      instance.cleanupListeners = () => {
        rail.removeEventListener("pointerenter", onPointerEnter);
        rail.removeEventListener("pointerleave", onPointerLeave);
        rail.removeEventListener("pointerdown", onPointerDown);
        rail.removeEventListener("pointermove", onPointerMove);
        rail.removeEventListener("pointerup", finishDrag);
        rail.removeEventListener("pointercancel", finishDrag);
        rail.removeEventListener("lostpointercapture", finishDrag);
        rail.removeEventListener("mousedown", stopBubble);
        rail.removeEventListener("mouseup", stopBubble);
        rail.removeEventListener("click", stopBubble);
      };

      instances.set(key, instance);
      updateMutationWatch();
      renderInstance(instance);
      return instance;
    };

    const syncAllActive = (): void => {
      for (const instance of [...instances.values()]) {
        const fresh = computeAxisMetrics(instance.target, instance.axis);
        if (fresh === null) {
          destroyInstance(instance);
        } else {
          instance.metrics = fresh;
          renderInstance(instance);
        }
      }
    };

    const onDocumentScroll = (event: Event): void => {
      const rawTarget = event.target;
      // Re-sync positions of any visible overlay scrollbars (e.g. nested containers moving).
      syncAllActive();

      if (!isEligibleTarget(rawTarget)) return;
      const prev = lastScrollOffsets.get(rawTarget) ?? {
        top: 0,
        left: 0,
        scrollHeight: rawTarget.scrollHeight,
        scrollWidth: rawTarget.scrollWidth,
      };
      const dy = Math.abs(rawTarget.scrollTop - prev.top);
      const dx = Math.abs(rawTarget.scrollLeft - prev.left);
      const clampedByShrinkY =
        rawTarget.scrollTop < prev.top && rawTarget.scrollHeight < prev.scrollHeight - 4;
      const clampedByShrinkX =
        rawTarget.scrollLeft < prev.left && rawTarget.scrollWidth < prev.scrollWidth - 4;
      lastScrollOffsets.set(rawTarget, {
        top: rawTarget.scrollTop,
        left: rawTarget.scrollLeft,
        scrollHeight: rawTarget.scrollHeight,
        scrollWidth: rawTarget.scrollWidth,
      });

      if (dy >= 0.5 && !clampedByShrinkY) {
        const metricsY = computeAxisMetrics(rawTarget, "y");
        if (metricsY !== null) {
          const inst = ensureInstance(rawTarget, "y", metricsY);
          inst.scrollVisible = true;
          renderInstance(inst);
          if (!inst.hovered && !inst.dragging) {
            scheduleHide(inst);
          }
        }
      }

      if (dx >= 0.5 && !clampedByShrinkX) {
        const metricsX = computeAxisMetrics(rawTarget, "x");
        if (metricsX !== null) {
          const inst = ensureInstance(rawTarget, "x", metricsX);
          inst.scrollVisible = true;
          renderInstance(inst);
          if (!inst.hovered && !inst.dragging) {
            scheduleHide(inst);
          }
        }
      }
    };

    const evaluateHoverEdge = (clientX: number, clientY: number): void => {
      for (const inst of instances.values()) {
        if (inst.dragging) return;
      }

      if (typeof document.elementFromPoint !== "function") return;
      const hit = document.elementFromPoint(clientX, clientY);
      if (hit === null) return;
      if (hit.closest("[data-overlay-scrollbar-rail]") !== null) {
        return;
      }

      const interactiveControl = hit.closest(
        'button, a, input, select, [role="button"], [role="tab"], [role="radio"], [role="switch"]',
      );

      let cursor: Element | null = hit;
      while (cursor !== null && cursor !== document.body && cursor !== document.documentElement) {
        if (isEligibleTarget(cursor)) {
          // Do not steal pointer events from an underlying button near the edge when hidden at rest.
          const buttonInsideTarget =
            interactiveControl !== null &&
            cursor !== interactiveControl &&
            cursor.contains(interactiveControl);

          if (!buttonInsideTarget) {
            const metricsY = computeAxisMetrics(cursor, "y");
            if (
              metricsY !== null &&
              clientX >= metricsY.railLeft &&
              clientX <= metricsY.railLeft + metricsY.railWidth &&
              clientY >= metricsY.railTop &&
              clientY <= metricsY.railTop + metricsY.railHeight
            ) {
              const inst = ensureInstance(cursor, "y", metricsY);
              inst.hovered = true;
              clearHideTimer(inst);
              renderInstance(inst);
              return;
            }

            const metricsX = computeAxisMetrics(cursor, "x");
            if (
              metricsX !== null &&
              clientX >= metricsX.railLeft &&
              clientX <= metricsX.railLeft + metricsX.railWidth &&
              clientY >= metricsX.railTop &&
              clientY <= metricsX.railTop + metricsX.railHeight
            ) {
              const inst = ensureInstance(cursor, "x", metricsX);
              inst.hovered = true;
              clearHideTimer(inst);
              renderInstance(inst);
              return;
            }
          }
        }
        cursor = cursor.parentElement;
      }

      // Pointer is outside every scrollbar rail: clear hover on any non-dragging rail whose rect doesn't contain pointer.
      for (const inst of instances.values()) {
        if (inst.hovered && !inst.dragging) {
          const r = inst.rail.getBoundingClientRect();
          const inside =
            clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
          if (!inside) {
            inst.hovered = false;
            renderInstance(inst);
            scheduleHide(inst);
          }
        }
      }
    };

    const onWindowPointerMove = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      lastPointer = { x: event.clientX, y: event.clientY };
      if (pointerFrame !== undefined) return;
      pointerFrame = window.requestAnimationFrame(() => {
        pointerFrame = undefined;
        evaluateHoverEdge(lastPointer.x, lastPointer.y);
      });
    };

    document.addEventListener("scroll", onDocumentScroll, { capture: true, passive: true });
    window.addEventListener("resize", syncAllActive, { passive: true });
    window.addEventListener("pointermove", onWindowPointerMove, { passive: true });

    return () => {
      if (pointerFrame !== undefined) {
        window.cancelAnimationFrame(pointerFrame);
      }
      document.removeEventListener("scroll", onDocumentScroll, { capture: true });
      window.removeEventListener("resize", syncAllActive);
      window.removeEventListener("pointermove", onWindowPointerMove);
      for (const instance of [...instances.values()]) {
        destroyInstance(instance);
      }
      mutationObserver?.disconnect();
      layer.remove();
    };
  }, []);

  return null;
}
