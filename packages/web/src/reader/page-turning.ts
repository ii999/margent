/** Page turns from the keyboard, the wheel and the native trackpad gestures of the macOS shell. */

import { useEffect, type RefObject } from "react";
import { isEditing, shell, type ShellAction } from "../shell.js";
import type { DocumentSurface } from "../surface/surface.js";

/** Minimum movement (CSS px) before a native trackpad gesture locks its primary axis. */
const GESTURE_AXIS_LOCK_PX = 3;
/** Minimum accumulated delta (CSS px) to commit a discrete turn when animation is `"none"`. */
const NATIVE_TRACKPAD_THRESHOLD_PX = 30;

/** Elements over the page that handle their own keys and scrolling. */
const OVERLAYS =
  "[role='dialog'], [role='menu'], [role='listbox'], [popover], .chat-panel, .reading-view";

type TurnPage = (direction: 1 | -1, options?: { readonly animate?: boolean }) => void;

/** Whether `target` is on the page itself rather than outside it or in an overlay. */
function isOnPage(target: Element | null, container: HTMLElement): target is Element {
  return target !== null && container.contains(target) && target.closest(OVERLAYS) === null;
}

/**
 * Whether a wheel or trackpad gesture targeting `target` should turn the page rather than scroll
 * an overlay or an independently scrollable element inside the page (such as a wide code listing).
 */
export function canWheelTurnAt(
  target: Element | null,
  container: HTMLElement,
  horizontal: boolean,
): boolean {
  return isOnPage(target, container) && !scrollsAlongAxis(target, container, horizontal);
}

/**
 * Whether an element between `target` and `container` can scroll along the given axis: it lets
 * its content overflow in that direction, and its content is larger than it.
 */
export function scrollsAlongAxis(
  target: Element,
  container: Element,
  horizontal: boolean,
): boolean {
  for (
    let element: Element | null = target;
    element !== null && element !== container;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element);
    const overflow = horizontal ? style.overflowX : style.overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    const extent = horizontal
      ? element.scrollWidth - element.clientWidth
      : element.scrollHeight - element.clientHeight;
    if (extent > 1) return true;
  }
  return false;
}

/** While `enabled`, the arrow, page, and space keys and the wheel turn whole pages. */
export function usePageTurnInput(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  turnPage: TurnPage,
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || container === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isEditing())
        return;
      if (event.target instanceof Element && event.target.closest(OVERLAYS) !== null) return;
      let direction: 1 | -1 | 0 = 0;
      if (!event.shiftKey && (event.key === "ArrowRight" || event.key === "PageDown")) {
        direction = 1;
      } else if (!event.shiftKey && (event.key === "ArrowLeft" || event.key === "PageUp")) {
        direction = -1;
      } else if (event.key === " ") {
        const interactive =
          event.target instanceof Element &&
          event.target.closest(
            'a, button, summary, input, textarea, select, [role="button"], .patch-mark',
          ) !== null;
        if (!interactive) direction = event.shiftKey ? -1 : 1;
      }
      if (direction === 0) return;
      event.preventDefault();
      turnPage(direction);
    };
    let wheel = 0;
    let quiet = 0;
    let locked = false;
    let lastDirection: 1 | -1 = 1;
    let minAfterTurn = Infinity;
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey) return;
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const hit =
        document.elementFromPoint(event.clientX, event.clientY) ??
        (event.target instanceof Element ? event.target : null);
      if (!canWheelTurnAt(hit, container, horizontal)) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const delta = (horizontal ? event.deltaX : event.deltaY) * scale;
      const magnitude = Math.abs(delta);
      if (locked) {
        const reversed = delta !== 0 && Math.sign(delta) !== lastDirection && magnitude >= 12;
        const freshGesture = minAfterTurn <= 4 && magnitude >= 14;
        if (reversed || freshGesture) {
          wheel = 0;
          locked = false;
        } else {
          minAfterTurn = Math.min(minAfterTurn, magnitude);
        }
      }
      window.clearTimeout(quiet);
      quiet = window.setTimeout(() => {
        wheel = 0;
        locked = false;
        minAfterTurn = Infinity;
      }, 160);
      if (locked) return;
      wheel += delta;
      if (Math.abs(wheel) < 40) return;
      locked = true;
      lastDirection = wheel > 0 ? 1 : -1;
      minAfterTurn = magnitude;
      turnPage(lastDirection);
    };
    const usesNativeWheel = shell.usesNativeWheel;
    window.addEventListener("keydown", onKey);
    if (!usesNativeWheel) {
      window.addEventListener("wheel", onWheel, { passive: false });
    }
    return () => {
      window.clearTimeout(quiet);
      window.removeEventListener("keydown", onKey);
      if (!usesNativeWheel) {
        window.removeEventListener("wheel", onWheel);
      }
    };
  }, [containerRef, enabled, turnPage]);
}

type PageTurnGesture = Extract<ShellAction, { type: "pageTurnGesture" }>;

interface GestureState {
  axis: "x" | "y" | undefined;
  ignored: boolean;
  tracking: boolean;
  accumX: number;
  accumY: number;
  readonly beganTimestamp: number;
  turned: boolean;
}

interface GesturePage {
  readonly container: HTMLElement;
  readonly surface: DocumentSurface;
  /** Whether the page follows the fingers. Otherwise a long enough swipe turns it at once. */
  readonly animated: boolean;
  readonly turn: TurnPage;
}

/** Follows one native trackpad gesture at a time and turns the page with it. */
export class TrackpadPageTurn {
  #gesture: GestureState | undefined;

  /** Drops the gesture in progress. Its remaining movement counts as a new gesture. */
  reset(): void {
    this.#gesture = undefined;
  }

  handle(action: PageTurnGesture, page: GesturePage): void {
    if (action.phase === "ended" || action.phase === "cancelled") {
      this.#end(action, page);
      return;
    }
    if (action.phase === "began") {
      const gesture = this.#begin(action, page.container);
      if (gesture.ignored) return;
      // Touching down while a release spring is settling catches the moving page immediately.
      if (
        page.animated &&
        page.surface.isPageDragging &&
        canWheelTurnAt(elementAt(action), page.container, true)
      )
        gesture.tracking = beginDrag(page, action.timestamp);
      if (action.dx === 0 && action.dy === 0) return;
    }
    this.#move(action, page);
  }

  #begin(action: PageTurnGesture, container: HTMLElement): GestureState {
    this.#gesture = {
      axis: undefined,
      ignored: !isOnPage(elementAt(action), container),
      tracking: false,
      accumX: 0,
      accumY: 0,
      beganTimestamp: action.timestamp,
      turned: false,
    };
    return this.#gesture;
  }

  #move(action: PageTurnGesture, page: GesturePage): void {
    const { container, surface, animated } = page;
    const gesture = this.#gesture ?? this.#begin(action, container);
    if (gesture.ignored) return;

    gesture.accumX += action.dx;
    gesture.accumY += action.dy;

    if (gesture.axis === undefined) {
      if (Math.max(Math.abs(gesture.accumX), Math.abs(gesture.accumY)) < GESTURE_AXIS_LOCK_PX)
        return;
      const horizontal = Math.abs(gesture.accumX) >= Math.abs(gesture.accumY);
      if (!canWheelTurnAt(elementAt(action), container, horizontal)) {
        gesture.ignored = true;
        if (gesture.tracking) {
          gesture.tracking = false;
          surface.endPageDrag(true, action.timestamp);
        }
        return;
      }
      gesture.axis = horizontal ? "x" : "y";
      const initialDelta = horizontal ? gesture.accumX : gesture.accumY;
      if (!animated) {
        turnOnce(gesture, initialDelta, page);
        return;
      }
      if (!gesture.tracking) {
        gesture.tracking = beginDrag(
          page,
          action.timestamp - gesture.beganTimestamp <= 80 ? gesture.beganTimestamp : undefined,
        );
      }
      if (gesture.tracking) surface.updatePageDrag(initialDelta, action.timestamp);
      return;
    }

    if (!animated || !gesture.tracking) {
      turnOnce(gesture, gesture.axis === "x" ? gesture.accumX : gesture.accumY, page);
      return;
    }
    surface.updatePageDrag(gesture.axis === "x" ? action.dx : action.dy, action.timestamp);
  }

  #end(action: PageTurnGesture, page: GesturePage): void {
    const { container, surface, animated } = page;
    const gesture = this.#gesture;
    this.#gesture = undefined;
    if (gesture === undefined || gesture.ignored) return;
    if (action.phase === "ended" && (action.dx !== 0 || action.dy !== 0)) {
      gesture.accumX += action.dx;
      gesture.accumY += action.dy;
      if (gesture.tracking && gesture.axis !== undefined) {
        const delta = gesture.axis === "x" ? action.dx : action.dy;
        if (delta !== 0) surface.updatePageDrag(delta, action.timestamp);
      } else if (!animated) {
        const horizontal =
          gesture.axis !== undefined
            ? gesture.axis === "x"
            : Math.abs(gesture.accumX) >= Math.abs(gesture.accumY);
        if (canWheelTurnAt(elementAt(action), container, horizontal))
          turnOnce(gesture, horizontal ? gesture.accumX : gesture.accumY, page);
      }
    }
    if (gesture.tracking) surface.endPageDrag(action.phase === "cancelled", action.timestamp);
  }
}

function elementAt({ x, y }: PageTurnGesture): Element | null {
  return document.elementFromPoint(x, y);
}

function beginDrag({ surface, turn }: GesturePage, timestamp: number | undefined): boolean {
  return surface.beginPageDrag((direction) => {
    turn(direction, { animate: false });
  }, timestamp);
}

/** Turns the page if the gesture has moved far enough and has not turned it yet. */
function turnOnce(gesture: GestureState, total: number, { turn }: GesturePage): void {
  if (gesture.turned || Math.abs(total) < NATIVE_TRACKPAD_THRESHOLD_PX) return;
  gesture.turned = true;
  turn(total > 0 ? 1 : -1);
}
