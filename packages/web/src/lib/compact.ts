import { useSyncExternalStore } from "react";

const COMPACT_QUERY = "(max-width: 560px)";

function subscribeCompact(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => undefined;
  }
  const media = window.matchMedia(COMPACT_QUERY);
  media.addEventListener("change", onStoreChange);
  return () => {
    media.removeEventListener("change", onStoreChange);
  };
}

function getCompactSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(COMPACT_QUERY).matches;
}

/**
 * Whether the viewport is narrow enough (`<= 560px`) that horizontal multi-option strips, wide
 * toolbars, and corner-anchored desktop popovers should collapse into dropdowns and bottom sheets.
 */
export function useCompactLayout(): boolean {
  return useSyncExternalStore(subscribeCompact, getCompactSnapshot, () => false);
}

export interface ViewportRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface FixedBounds {
  /** Offset of the element's `position: fixed` containing block in viewport coordinates. */
  readonly originLeft: number;
  readonly originTop: number;
  /** Usable width and height inside that containing block (respecting mobile safe-area `#root`). */
  readonly width: number;
  readonly height: number;
}

/**
 * Measures the coordinate system and safe usable bounds for a `position: fixed` overlay.
 *
 * On mobile shells (`:root[data-mobile-client]`), `#root` is inset by `env(safe-area-inset-*)` and
 * carries `transform: translateZ(0)`. Fixed descendants inside `#root` therefore measure `left` and
 * `top` from `#root`'s safe-area box rather than viewport `(0, 0)`, whereas top-layer `[popover]`
 * elements stay in viewport coordinates and must stay inside `#root`'s safe-area box manually.
 */
export function fixedContainingBounds(element: HTMLElement): FixedBounds {
  const root = document.getElementById("root");
  const isTopLayerPopover = element.hasAttribute("popover");
  if (root !== null && document.documentElement.hasAttribute("data-mobile-client")) {
    const rect = root.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      if (!isTopLayerPopover && root.contains(element)) {
        return {
          originLeft: rect.left,
          originTop: rect.top,
          width: rect.width,
          height: rect.height,
        };
      }
      // Top-layer popovers use viewport coordinates, so we expose the safe box directly via
      // `safeViewportBounds()` below.
    }
  }
  return {
    originLeft: 0,
    originTop: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

/**
 * Safe usable viewport rectangle in viewport coordinates (bounded by `#root` on mobile shells so
 * top-layer `[popover]` elements stay clear of the status bar, Dynamic Island, and home indicator).
 */
export function safeViewportBounds(): ViewportRect {
  const root = document.getElementById("root");
  if (root !== null && document.documentElement.hasAttribute("data-mobile-client")) {
    const rect = root.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    }
  }
  return {
    left: 0,
    right: window.innerWidth,
    top: 0,
    bottom: window.innerHeight,
  };
}

/**
 * Places a top-layer `[popover]` card below (or above) `anchor` in viewport coordinates while
 * clamping to safe-area edges.
 */
export function placeTopLayerPopover(
  popover: HTMLElement,
  anchor: Pick<ViewportRect, "left" | "top" | "bottom">,
  margin = 12,
  gap = 8,
): { readonly left: number; readonly top: number } {
  const safe = safeViewportBounds();
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const minLeft = safe.left + margin;
  const maxLeft = Math.max(minLeft, safe.right - width - margin);
  const left = Math.round(Math.max(minLeft, Math.min(anchor.left, maxLeft)));

  const minTop = safe.top + margin;
  const maxTop = Math.max(minTop, safe.bottom - height - margin);
  const below = anchor.bottom + gap;
  const above = anchor.top - height - gap;
  const preferred = below + height + margin <= safe.bottom ? below : above;
  const top = Math.round(Math.max(minTop, Math.min(preferred, maxTop)));
  return { left, top };
}
