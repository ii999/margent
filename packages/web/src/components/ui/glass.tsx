/**
 * Margent Liquid Glass primitives built on `glisse`.
 *
 * Follows Apple's Liquid Glass rules:
 * - Reserve glass strictly for the floating control/navigation plane, never the paper content plane.
 * - Never stack backdrop filters: controls seated inside glass use `GlassInset` or `glisse`'s
 *   automatic `data-within` layer.
 * - Honors reduced transparency, increased contrast, reduced motion, and forced colors.
 */

import { Glass, type GlassProps } from "glisse";
import {
  useRef,
  type ComponentProps,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils.js";
import { shell } from "../../shell.js";

export type SurfaceProps = ComponentProps<"div"> &
  Pick<GlassProps, "variant" | "interactive" | "tint"> & {
    readonly radius?: number;
  };

/** A floating pill-shaped Liquid Glass capsule (toolbars, selection actions, toasts). */
export function GlassPill({
  className,
  radius = 999,
  variant = "regular",
  interactive = false,
  tint,
  style,
  ...props
}: SurfaceProps) {
  if (shell.usesWindowsChrome) {
    return (
      <div
        className={cn("fluent-flyout inline-flex items-center", className)}
        style={style}
        {...props}
      />
    );
  }
  if (shell.usesAndroidChrome) {
    const mergedStyle: CSSProperties = { borderRadius: radius, ...style };
    return (
      <div
        className={cn("margent-android-pill inline-flex items-center", className)}
        style={mergedStyle}
        {...props}
      />
    );
  }
  const mergedStyle: CSSProperties = { borderRadius: radius, ...style };
  return (
    <Glass
      variant={variant}
      interactive={interactive}
      {...(tint === undefined ? {} : { tint })}
      style={mergedStyle}
      className={cn("margent-glass-pill", className)}
      {...props}
    />
  );
}

/** A floating rounded Liquid Glass panel or popover (concentric 20px outer radius). */
export function GlassSurface({
  className,
  radius = 20,
  variant = "regular",
  interactive = false,
  tint,
  style,
  ...props
}: SurfaceProps) {
  if (shell.usesWindowsChrome) {
    return <div className={cn("fluent-flyout", className)} style={style} {...props} />;
  }
  if (shell.usesAndroidChrome) {
    const mergedStyle: CSSProperties = { borderRadius: radius, ...style };
    return (
      <div className={cn("margent-android-surface", className)} style={mergedStyle} {...props} />
    );
  }
  const mergedStyle: CSSProperties = { borderRadius: radius, ...style };
  return (
    <Glass
      variant={variant}
      interactive={interactive}
      {...(tint === undefined ? {} : { tint })}
      style={mergedStyle}
      className={cn("margent-glass-surface", className)}
      {...props}
    />
  );
}

/**
 * An inset control container seated inside an existing Liquid Glass surface.
 * Carries no backdrop-filter of its own so two translucent layers never stack.
 */
export function GlassInset({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("glass-inset", className)} {...props} />;
}

interface SheetDragState {
  pointerId: number;
  startX: number;
  startY: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  dragging: boolean;
  scrollable: HTMLElement | null;
}

const DRAG_LOCK_PX = 7;
const FLICK_VELOCITY_PX_PER_MS = 0.45;
const DISMISS_DISTANCE_RATIO = 0.3;

function rubberband(distance: number, dimension: number, constant = 0.32): number {
  if (dimension <= 0 || distance <= 0) return 0;
  return (distance * dimension * constant) / (dimension + constant * distance);
}

function findVerticalScrollable(
  target: EventTarget | null,
  boundary: HTMLElement,
): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  for (
    let node: Element | null = target;
    node !== null && node !== boundary;
    node = node.parentElement
  ) {
    if (!(node instanceof HTMLElement)) continue;
    const style = window.getComputedStyle(node);
    if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;
    if (node.scrollHeight > node.clientHeight + 1) return node;
  }
  return null;
}

function isInteractiveDragExcluded(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest(
      "input, textarea, select, [role='slider'], [role='switch'], [data-popover-scrollbar-rail]",
    ) !== null
  );
}

/**
 * Floating compact bottom sheet with a top grabber handle, 1:1 pointer drag tracking, upward
 * rubber-band resistance, scroll-top handoff, and velocity-projected flick dismissal.
 */
export function BottomSheetGlass({
  onDismiss,
  radius = 22,
  className,
  children,
  ...props
}: Omit<SurfaceProps, "children"> & {
  readonly onDismiss: () => void;
  readonly children: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<SheetDragState | undefined>(undefined);
  const dismissingRef = useRef(false);

  const resetTransform = (animate: boolean): void => {
    const element = hostRef.current;
    if (element === null) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!animate || reduced) {
      element.style.transition = "";
      element.style.transform = "";
      return;
    }
    element.style.transition = "transform 230ms cubic-bezier(0.23, 1, 0.32, 1)";
    element.style.transform = "translate3d(0, 0px, 0)";
    const cleanup = (): void => {
      if (dismissingRef.current) return;
      element.style.transition = "";
      element.style.transform = "";
    };
    element.addEventListener("transitionend", cleanup, { once: true });
    window.setTimeout(cleanup, 260);
  };

  const animateDismiss = (): void => {
    if (dismissingRef.current) return;
    dismissingRef.current = true;
    const element = hostRef.current;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (element === null || reduced) {
      onDismiss();
      return;
    }
    let finished = false;
    const done = (): void => {
      if (finished) return;
      finished = true;
      onDismiss();
    };
    element.style.transition =
      "transform 180ms cubic-bezier(0.32, 0.72, 0, 1), opacity 160ms ease-out";
    element.style.transform = "translate3d(0, calc(100% + 20px), 0)";
    element.style.opacity = "0";
    element.addEventListener("transitionend", done, { once: true });
    window.setTimeout(done, 210);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (shell.usesWindowsChrome || dismissingRef.current) return;
    if (event.button !== 0 || dragRef.current !== undefined) return;
    if (isInteractiveDragExcluded(event.target)) return;
    const host = hostRef.current;
    if (host === null) return;
    if (event.target instanceof Element && event.target.closest("[data-sheet-grabber]")) {
      // Capture before the first move so native text dragging cannot cancel a fast swipe.
      event.preventDefault();
      host.setPointerCapture(event.pointerId);
    }
    const now = performance.now();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastY: event.clientY,
      lastTime: now,
      velocityY: 0,
      dragging: false,
      scrollable: findVerticalScrollable(event.target, host),
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const state = dragRef.current;
    const host = hostRef.current;
    if (state?.pointerId !== event.pointerId || host === null) return;

    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;

    if (!state.dragging) {
      if (Math.abs(dx) > DRAG_LOCK_PX && Math.abs(dx) >= Math.abs(dy)) {
        dragRef.current = undefined;
        return;
      }
      if (Math.abs(dy) < DRAG_LOCK_PX) return;
      if (state.scrollable !== null && (state.scrollable.scrollTop > 0 || dy < 0)) {
        dragRef.current = undefined;
        return;
      }
      state.dragging = true;
      // Only discard the dead zone, even when a fast swipe delivers one large first move.
      state.startY += Math.sign(dy) * DRAG_LOCK_PX;
      state.lastY = event.clientY;
      state.lastTime = performance.now();
      host.setPointerCapture(event.pointerId);
      host.style.transition = "none";
    }

    event.preventDefault();
    const now = performance.now();
    const dt = now - state.lastTime;
    const activeDy = event.clientY - state.startY;
    if (dt > 0) {
      const instantV = (event.clientY - state.lastY) / dt;
      state.velocityY = state.velocityY * 0.35 + instantV * 0.65;
      state.lastY = event.clientY;
      state.lastTime = now;
    }

    const offset = activeDy >= 0 ? activeDy : -rubberband(-activeDy, 110);
    host.style.transform = `translate3d(0, ${offset.toFixed(2)}px, 0)`;
  };

  const finishGesture = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const state = dragRef.current;
    if (state?.pointerId !== event.pointerId) return;
    dragRef.current = undefined;
    const host = hostRef.current;
    if (host?.hasPointerCapture(event.pointerId)) {
      host.releasePointerCapture(event.pointerId);
    }
    if (!state.dragging || host === null) return;
    if (cancelled) {
      resetTransform(true);
      return;
    }
    const dy = event.clientY - state.startY;
    const sheetHeight = host.offsetHeight || 320;
    const shouldDismiss =
      dy > sheetHeight * DISMISS_DISTANCE_RATIO ||
      (dy > 36 && state.velocityY > FLICK_VELOCITY_PX_PER_MS);
    if (shouldDismiss) {
      animateDismiss();
    } else {
      resetTransform(true);
    }
  };

  return (
    <div
      ref={hostRef}
      data-bottom-sheet=""
      className="margent-bottom-sheet w-full will-change-transform"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => {
        finishGesture(event, false);
      }}
      onPointerCancel={(event) => {
        finishGesture(event, true);
      }}
    >
      <GlassSurface radius={radius} className={cn("block w-full", className)} {...props}>
        {!shell.usesWindowsChrome && (
          <div
            aria-hidden="true"
            data-sheet-grabber=""
            className="relative mx-auto mb-2 h-1 w-9 shrink-0 cursor-grab touch-none rounded-full bg-ink/20 select-none before:absolute before:-inset-x-5 before:-inset-y-2 active:cursor-grabbing"
          />
        )}
        {children}
      </GlassSurface>
    </div>
  );
}
