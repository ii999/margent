import { shell, type PageTurnAnimation } from "../shell.js";
import type { DocumentSurface } from "../surface/surface.js";

const interactiveSelector = [
  "a",
  "button",
  "summary",
  "details",
  "input",
  "[contenteditable]",
  "textarea",
  "select",
  "label",
  "[role='button']",
  "[role='link']",
  "[role='dialog']",
  "[role='menu']",
  "[role='listbox']",
  "[role='toolbar']",
  "[popover]",
  ".page-edge",
  ".page-foot",
  ".patch-mark",
  ".patch-margin",
  ".patch-popover",
  ".inserted-block-actions",
  ".origin-badge",
  ".gloss-short",
  ".verification-mark",
  ".blocked-chip",
  ".flagged-mark",
  ".chat-panel",
  ".answer-popover",
  ".explanation-card",
  ".location-preview",
  "[data-reader-status-stack]",
].join(", ");

const hasActiveOverlayOrPopover = (): boolean =>
  document.querySelector(
    [
      "[popover]:popover-open",
      "dialog[open]",
      "[role='dialog']:not([popover]):not(dialog)",
      ".answer-popover:not([popover])",
      ".explanation-card:not([popover])",
      ".selection-actions",
      "[role='menu']:not([popover])",
      "[role='listbox']:not([popover])",
    ].join(", "),
  ) !== null;

interface MobileGestureOptions {
  pages: boolean;
  animation: PageTurnAnimation;
  surface: () => DocumentSurface | undefined;
  turn: (direction: 1 | -1) => void;
  canSwipe: (target: Element) => boolean;
}

interface Press {
  id: number;
  x: number;
  y: number;
  time: number;
  scrollTop: number;
  swipe: boolean;
  locked: boolean;
  lastX: number;
  drag?: DocumentSurface;
}

const selected = (): boolean => window.getSelection()?.isCollapsed === false;

/** Keep a tap, Android page swipe and native long-press selection mutually exclusive. */
export function listenForMobileGestures(
  container: HTMLElement,
  { pages, animation, surface, turn, canSwipe }: MobileGestureOptions,
): () => void {
  let press: Press | undefined;
  let verifyTimer = 0;
  let scrollAnchor = container.scrollTop;
  const androidPages = pages && shell.usesAndroidChrome;
  const onScroll = (): void => {
    if (!pages && Math.abs(container.scrollTop - scrollAnchor) > 12) {
      scrollAnchor = container.scrollTop;
      shell.hideIOSReaderChrome();
    }
  };

  const cancel = (): void => {
    window.clearTimeout(verifyTimer);
    press?.drag?.cancelPageDrag();
    press = undefined;
  };

  const onDown = (event: PointerEvent): void => {
    cancel();
    const target = event.target;
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      !(target instanceof Element) ||
      !container.contains(target) ||
      selected() ||
      target.closest(interactiveSelector) ||
      hasActiveOverlayOrPopover()
    )
      return;
    const swipe = androidPages && event.pointerType === "touch" && canSwipe(target);
    press = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      time: event.timeStamp,
      scrollTop: container.scrollTop,
      swipe,
      locked: false,
      lastX: event.clientX,
    };
  };

  const onMove = (event: PointerEvent): void => {
    const start = press;
    if (start?.id !== event.pointerId) return;
    const dx = start.x - event.clientX;
    const dy = start.y - event.clientY;
    if (selected()) {
      cancel();
      return;
    }
    if (!start.locked) {
      if (Math.hypot(dx, dy) < 10) return;
      if (
        !start.swipe ||
        Math.abs(dx) <= Math.abs(dy) * 1.5 ||
        event.timeStamp - start.time > 320
      ) {
        cancel();
        return;
      }
      if (animation !== "none") {
        const doc = surface();
        if (!doc?.beginTouchPageDrag(turn, start.time)) {
          cancel();
          return;
        }
        start.drag = doc;
      }
      start.locked = true;
      shell.hideIOSReaderChrome();
    }
    start.drag?.updatePageDrag(start.lastX - event.clientX, event.timeStamp);
    start.lastX = event.clientX;
  };

  const onUp = (event: PointerEvent): void => {
    // Fast flicks sometimes arrive as a down and an up with no intermediate move.
    onMove(event);
    const start = press;
    if (start?.id !== event.pointerId) return;
    press = undefined;
    if (start.locked) {
      if (start.drag) {
        start.drag.endPageDrag(false, event.timeStamp);
      } else {
        const dx = start.x - event.clientX;
        const elapsed = event.timeStamp - start.time;
        if (Math.abs(dx) >= 50 || (Math.abs(dx) >= 28 && elapsed < 100)) {
          turn(dx > 0 ? 1 : -1);
        }
      }
      return;
    }
    if (event.timeStamp - start.time > 320 || Math.abs(container.scrollTop - start.scrollTop) >= 6)
      return;
    verifyTimer = window.setTimeout(() => {
      if (!selected() && !hasActiveOverlayOrPopover()) shell.toggleIOSReaderChrome();
    }, 0);
  };

  // Touch pointers have implicit capture. Listen on the window so a second finger anywhere
  // cancels a pending turn and never becomes a tap when the first finger lifts.
  const controller = new AbortController();
  const { signal } = controller;
  window.addEventListener("pointerdown", onDown, { signal, capture: true });
  window.addEventListener("pointermove", onMove, { signal, passive: true });
  window.addEventListener("pointerup", onUp, { signal, passive: true });
  window.addEventListener("pointercancel", cancel, { signal });
  window.addEventListener("blur", cancel, { signal });
  window.addEventListener("resize", cancel, { signal });
  if (androidPages) {
    // WebView stops checking touch-action at the nearest overflow:auto ancestor, even when
    // a table or code block fits. Keep the pointer only after locking a page turn.
    container.addEventListener(
      "touchmove",
      (event) => {
        if (press?.locked && event.cancelable && event.touches.length === 1) event.preventDefault();
      },
      { signal, passive: false },
    );
  }
  container.addEventListener("scroll", onScroll, { signal, passive: true });
  return () => {
    cancel();
    controller.abort();
  };
}
