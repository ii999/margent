/**
 * Optional compositor-only page-turn transitions for the paginated document surface, supporting
 * both discrete turns (keyboard, clicks, scroll wheel) and interactive 1:1 finger-tracked
 * gestures (macOS trackpad two-finger drag with velocity-preserving spring settle and boundary
 * rubber-banding).
 *
 * All motion drives `transform` and `opacity` directly on the live page wrapper and a lightweight
 * inert snapshot sheet cloned only from the visible page items (`pages.shown`). Under
 * `prefers-reduced-motion: reduce`, spatial animations (`slide`, `cover`) degrade to an
 * opacity-only cross-dissolve without spatial displacement or momentum flings.
 */

import type { PageTurnAnimation } from "../shell.js";

export const PAGE_TURN_ANIMATIONS: readonly PageTurnAnimation[] = [
  "none",
  "fade",
  "slide",
  "cover",
];

export const DEFAULT_PAGE_TURN_ANIMATION: PageTurnAnimation = "none";

export function isPageTurnAnimation(value: unknown): value is PageTurnAnimation {
  return typeof value === "string" && (PAGE_TURN_ANIMATIONS as readonly string[]).includes(value);
}

export function resolvePageTurnAnimation(value: unknown): PageTurnAnimation {
  return isPageTurnAnimation(value) ? value : DEFAULT_PAGE_TURN_ANIMATION;
}

export type TurnDirection = 1 | -1;

export interface PageTurnPlan {
  readonly effectiveStyle: Exclude<PageTurnAnimation, "none">;
  readonly duration: number;
  readonly easing: string;
  readonly ghostOnTop: boolean;
  readonly ghostClasses: readonly string[];
  readonly liveClasses: readonly string[];
  readonly ghostKeyframes: readonly Keyframe[];
  readonly liveKeyframes: readonly Keyframe[] | undefined;
}

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_DRAWER = "cubic-bezier(0.32, 0.72, 0, 1)";

const DURATION_FADE_MS = 180;
const DURATION_REDUCED_FADE_MS = 140;
const DURATION_SLIDE_MS = 240;
const DURATION_COVER_MS = 260;

const SPRING_COMMIT_RESPONSE_SEC = 0.3;
const SPRING_CANCEL_RESPONSE_SEC = 0.22;
const SPRING_MAX_OMEGA = 60;
const SPRING_SETTLE_POS_PX = 0.5;
const SPRING_SETTLE_VEL_PX = 8;
const SPRING_MAX_DURATION_SEC = 0.75;
const VELOCITY_WINDOW_MS = 85;
const VELOCITY_STALE_MS = 80;
const MAX_VELOCITY_PX_PER_SEC = 6000;
const COVER_UNDER_SHIFT_PX = 28;
const COVER_UNDER_MIN_OPACITY = 0.78;

/**
 * Projects an initial release velocity (px/s) to its natural resting displacement using Apple's
 * exponential-decay momentum formula.
 */
export function projectVelocity(velocityPxPerSec: number, decelerationRate = 0.996): number {
  return ((velocityPxPerSec / 1000) * decelerationRate) / (1 - decelerationRate);
}

/**
 * Applies progressive boundary resistance so dragging past the start or end of a document yields
 * gently instead of stopping dead against a hard wall.
 */
export function rubberband(overshoot: number, dimension: number, constant = 0.22): number {
  if (dimension <= 0 || overshoot === 0) return 0;
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/**
 * Decides whether a released drag should commit a page turn based on both current displacement
 * and momentum-projected endpoint.
 */
export function shouldCommitDrag(options: {
  readonly offset: number;
  readonly velocity: number;
  readonly span: number;
  readonly style: Exclude<PageTurnAnimation, "none">;
  readonly hasTarget: boolean;
  readonly reducedMotion?: boolean;
}): boolean {
  const { offset, velocity, span, style, hasTarget, reducedMotion = false } = options;
  if (!hasTarget || offset === 0 || span <= 0) return false;
  const dir = offset > 0 ? 1 : -1;
  const threshold =
    style === "fade" ? Math.max(60, span * 0.35) : Math.max(80, Math.min(span * 0.2, 150));
  const projected = reducedMotion ? offset : offset + projectVelocity(velocity);
  return dir * projected >= threshold;
}

export interface SpringParams {
  readonly from: number;
  readonly target: number;
  readonly velocity: number;
  readonly response: number;
}

export interface SpringSample {
  readonly position: number;
  readonly velocity: number;
  readonly done: boolean;
}

/**
 * Evaluates an analytical critically damped spring (`damping = 1.0`) seeded with exact release
 * velocity. When flicked rapidly toward `target`, omega scales up monotonically so the sheet
 * matches release velocity with zero seam and never overshoots past the page boundary.
 */
export function evaluateSpring(params: SpringParams, elapsedSec: number): SpringSample {
  const { from, target, velocity, response } = params;
  const x0 = from - target;
  if (Math.abs(x0) < SPRING_SETTLE_POS_PX && Math.abs(velocity) < SPRING_SETTLE_VEL_PX) {
    return { position: target, velocity: 0, done: true };
  }
  const baseOmega = (2 * Math.PI) / Math.max(0.05, response);
  const movingTowardTarget = velocity * x0 < 0;
  const omega =
    movingTowardTarget && Math.abs(x0) > 1e-3
      ? Math.min(SPRING_MAX_OMEGA, Math.max(baseOmega, Math.abs(velocity) / Math.abs(x0)))
      : baseOmega;
  const t = Math.max(0, elapsedSec);
  const decay = Math.exp(-omega * t);
  const c2 = velocity + omega * x0;
  const displacement = (x0 + c2 * t) * decay;
  if (movingTowardTarget && displacement * x0 <= 0) {
    return { position: target, velocity: 0, done: true };
  }
  const nextVelocity = (velocity - omega * c2 * t) * decay;
  const done =
    (Math.abs(displacement) < SPRING_SETTLE_POS_PX &&
      Math.abs(nextVelocity) < SPRING_SETTLE_VEL_PX) ||
    t >= SPRING_MAX_DURATION_SEC;
  if (done) {
    return { position: target, velocity: 0, done: true };
  }
  return { position: target + displacement, velocity: nextVelocity, done: false };
}

/**
 * Resolves the compositor keyframes, layer order, and timing for a single discrete page turn.
 * Returns `undefined` when animation is disabled (`"none"`).
 */
export function planPageTurn(
  style: PageTurnAnimation,
  direction: TurnDirection,
  reducedMotion: boolean,
): PageTurnPlan | undefined {
  if (style === "none") return undefined;

  const effectiveStyle = reducedMotion ? "fade" : style;
  switch (effectiveStyle) {
    case "fade":
      return {
        effectiveStyle: "fade",
        duration: reducedMotion ? DURATION_REDUCED_FADE_MS : DURATION_FADE_MS,
        easing: EASE_OUT,
        ghostOnTop: true,
        ghostClasses: [],
        liveClasses: [],
        ghostKeyframes: [{ opacity: 1 }, { opacity: 0 }],
        liveKeyframes: undefined,
      };
    case "slide":
      return {
        effectiveStyle: "slide",
        duration: DURATION_SLIDE_MS,
        easing: EASE_OUT,
        ghostOnTop: false,
        ghostClasses: [],
        liveClasses: [direction === 1 ? "page-turn-edge-left" : "page-turn-edge-right"],
        ghostKeyframes: [
          { transform: "translateX(0)" },
          { transform: direction === 1 ? "translateX(-100%)" : "translateX(100%)" },
        ],
        liveKeyframes: [
          { transform: direction === 1 ? "translateX(100%)" : "translateX(-100%)" },
          { transform: "translateX(0)" },
        ],
      };
    case "cover":
      if (direction === 1) {
        return {
          effectiveStyle: "cover",
          duration: DURATION_COVER_MS,
          easing: EASE_DRAWER,
          ghostOnTop: true,
          ghostClasses: ["page-turn-shadow-right"],
          liveClasses: [],
          ghostKeyframes: [{ transform: "translateX(0)" }, { transform: "translateX(-100%)" }],
          liveKeyframes: [
            {
              transform: `translateX(${String(COVER_UNDER_SHIFT_PX)}px)`,
              opacity: COVER_UNDER_MIN_OPACITY,
            },
            { transform: "translateX(0)", opacity: 1 },
          ],
        };
      }
      return {
        effectiveStyle: "cover",
        duration: DURATION_COVER_MS,
        easing: EASE_DRAWER,
        ghostOnTop: false,
        ghostClasses: [],
        liveClasses: ["page-turn-shadow-right"],
        ghostKeyframes: [
          { transform: "translateX(0)", opacity: 1 },
          {
            transform: `translateX(${String(COVER_UNDER_SHIFT_PX)}px)`,
            opacity: COVER_UNDER_MIN_OPACITY,
          },
        ],
        liveKeyframes: [{ transform: "translateX(-100%)" }, { transform: "translateX(0)" }],
      };
  }
}

export interface PageSnapshot {
  readonly sheet: HTMLElement;
}

export interface InteractiveDragHooks {
  /**
   * Lazily builds a detached preview sheet of the adjacent page in `direction`, or returns
   * `undefined` when already at the document boundary in that direction.
   */
  readonly capturePreview: (direction: TurnDirection) => PageSnapshot | undefined;
  /** Synchronously commits the page turn in `direction` without playing a second animation. */
  readonly commit: (direction: TurnDirection) => void;
}

interface DragSample {
  readonly offset: number;
  readonly time: number;
}

interface ActiveSpring {
  readonly params: SpringParams;
  readonly startTime: number;
  readonly commitDir: TurnDirection | undefined;
  readonly reducedMotion: boolean;
  frame: number;
}

interface InteractiveDrag {
  phase: "tracking" | "settling";
  readonly style: Exclude<PageTurnAnimation, "none">;
  readonly reducedMotion: boolean;
  readonly width: number;
  readonly span: number;
  readonly live: HTMLElement;
  offset: number;
  mountedDir: TurnDirection | undefined;
  mountedSheet: HTMLElement | undefined;
  /** Cached per-direction preview: absent = not yet captured, `null` = document boundary. */
  previews: Map<TurnDirection, PageSnapshot | null>;
  samples: DragSample[];
  hooks: InteractiveDragHooks;
  spring: ActiveSpring | undefined;
  interruptedCommit: { readonly dir: TurnDirection; readonly offset: number } | undefined;
}

const TRANSIENT_LIVE_CLASSES = [
  "page-turn-live",
  "page-turn-live-top",
  "page-turn-edge-left",
  "page-turn-edge-right",
  "page-turn-shadow-right",
] as const;

const TRANSIENT_SHEET_CLASSES = [
  "page-turn-sheet-top",
  "page-turn-sheet-bottom",
  "page-turn-edge-left",
  "page-turn-edge-right",
  "page-turn-shadow-right",
] as const;

const STRIP_ATTRS = [
  "data-block",
  "data-leaf",
  "data-patch",
  "data-shown-patch",
  "data-chapter",
] as const;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Manages discrete WAAPI page-turn animations and 1:1 interactive finger-tracked page drags
 * inside a paginated reader container.
 */
export class PageTransition {
  readonly #container: HTMLElement;
  readonly #host: HTMLElement;
  #style: PageTurnAnimation = DEFAULT_PAGE_TURN_ANIMATION;
  #activeGhost: HTMLElement | undefined;
  #activeLive: HTMLElement | undefined;
  #animations: Animation[] = [];
  #drag: InteractiveDrag | undefined;
  #generation = 0;

  constructor(container: HTMLElement, host: HTMLElement) {
    this.#container = container;
    this.#host = host;
  }

  get style(): PageTurnAnimation {
    return this.#style;
  }

  get isDragging(): boolean {
    return this.#drag !== undefined;
  }

  setStyle(style: PageTurnAnimation): void {
    this.#style = style;
    if (style === "none") this.cancel();
  }

  /**
   * If a release spring is already committed to turning a page, completes that commit immediately
   * so a subsequent discrete action (such as pressing ArrowRight) builds on the turned page rather
   * than dropping it.
   */
  flushPendingCommit(): void {
    const drag = this.#drag;
    if (drag === undefined) return;
    const commitDir = drag.spring?.commitDir ?? drag.interruptedCommit?.dir;
    if (commitDir !== undefined) {
      this.#finalizeDragCommit(commitDir, drag.hooks);
    } else {
      this.cancel();
    }
  }

  /**
   * Captures the currently displayed page items into a detached ghost sheet positioned at the
   * exact viewport offset of `article` inside the reader container. Cancels any in-flight
   * transition first so geometry is measured at rest.
   */
  capture(
    article: HTMLElement,
    shown: readonly HTMLElement[],
    cues: readonly HTMLElement[],
  ): PageSnapshot | undefined {
    this.cancel();
    if (this.#style === "none" || shown.length === 0) return undefined;
    if (typeof article.animate !== "function") return undefined;
    return this.captureDetached(article, shown, cues);
  }

  /**
   * Captures a detached page snapshot without cancelling an active interactive drag. Used to
   * build adjacent-page previews lazily on first movement in a drag direction.
   */
  captureDetached(
    article: HTMLElement,
    shown: readonly HTMLElement[],
    cues: readonly HTMLElement[],
  ): PageSnapshot | undefined {
    if (shown.length === 0) return undefined;
    const containerRect = this.#container.getBoundingClientRect();
    if (containerRect.width <= 0 || containerRect.height <= 0) return undefined;

    const articleRect = article.getBoundingClientRect();
    const top = articleRect.top - containerRect.top;
    const left = articleRect.left - containerRect.left;
    const width = articleRect.width;
    if (width <= 0) return undefined;

    const sheet = document.createElement("div");
    sheet.className = "page-turn-sheet";
    sheet.setAttribute("aria-hidden", "true");
    sheet.inert = true;
    sheet.dataset["pageGhost"] = "";

    const body = document.createElement("div");
    body.className = "page-turn-sheet-body";

    const ghostArticle = article.cloneNode(false) as HTMLElement;
    ghostArticle.removeAttribute("id");
    ghostArticle.dataset["pageGhost"] = "";
    ghostArticle.style.position = "absolute";
    ghostArticle.style.top = `${String(top)}px`;
    ghostArticle.style.left = `${String(left)}px`;
    ghostArticle.style.width = `${String(width)}px`;
    ghostArticle.style.margin = "0";

    for (const item of shown) {
      const cloned = item.cloneNode(true) as HTMLElement;
      sanitizeGhostSubtree(cloned);
      ghostArticle.append(cloned);
    }

    body.append(ghostArticle);
    for (const cue of cues) {
      const cloned = cue.cloneNode(true) as HTMLElement;
      // A cue is placed relative to the page, and the sheet covers the container.
      const parent = cue.offsetParent?.getBoundingClientRect() ?? containerRect;
      cloned.style.top = `calc(${cue.style.top} + ${String(parent.top - containerRect.top)}px)`;
      cloned.style.left = `calc(${cue.style.left} + ${String(parent.left - containerRect.left)}px)`;
      body.append(cloned);
    }
    sheet.append(body);
    return { sheet };
  }

  /** Creates an empty paper-colored sheet for an adjacent chapter that is still loading. */
  createBlankSnapshot(): PageSnapshot {
    const sheet = document.createElement("div");
    sheet.className = "page-turn-sheet";
    sheet.setAttribute("aria-hidden", "true");
    sheet.inert = true;
    sheet.dataset["pageGhost"] = "";
    const body = document.createElement("div");
    body.className = "page-turn-sheet-body";
    sheet.append(body);
    return { sheet };
  }

  /**
   * Plays a discrete transition from `snapshot` to the newly laid-out live page.
   */
  play(snapshot: PageSnapshot, direction: TurnDirection): void {
    this.cancel();
    const reducedMotion = prefersReducedMotion();
    const plan = planPageTurn(this.#style, direction, reducedMotion);
    if (plan === undefined) return;

    const live = this.#liveTarget();
    if (typeof snapshot.sheet.animate !== "function" || typeof live.animate !== "function") return;

    const generation = ++this.#generation;
    const { sheet } = snapshot;
    sheet.dataset["pageTurnStyle"] = plan.effectiveStyle;
    sheet.dataset["pageTurnDirection"] = direction === 1 ? "forward" : "backward";
    sheet.classList.add(plan.ghostOnTop ? "page-turn-sheet-top" : "page-turn-sheet-bottom");
    for (const cls of plan.ghostClasses) sheet.classList.add(cls);

    live.classList.add("page-turn-live");
    if (!plan.ghostOnTop) live.classList.add("page-turn-live-top");
    for (const cls of plan.liveClasses) live.classList.add(cls);

    // Append after the live page so `document.querySelector(".doc")` always resolves to the live
    // article first even while the ghost sheet is mounted.
    this.#container.append(sheet);
    this.#activeGhost = sheet;
    this.#activeLive = live;

    const timing: KeyframeAnimationOptions = {
      duration: plan.duration,
      easing: plan.easing,
      fill: "both",
    };

    const animations: Animation[] = [];
    animations.push(sheet.animate([...plan.ghostKeyframes], timing));
    if (plan.liveKeyframes !== undefined) {
      animations.push(live.animate([...plan.liveKeyframes], timing));
    }
    this.#animations = animations;

    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (this.#generation === generation) {
        this.#cleanup();
      }
    });
  }

  /**
   * Begins (or interrupts and catches mid-flight) a 1:1 finger-tracked page-turn gesture.
   * Returns `false` when page-turn animation is `"none"`.
   */
  beginDrag(hooks: InteractiveDragHooks, timestampMs?: number): boolean {
    if (this.#style === "none") return false;

    const existing = this.#drag;
    if (existing !== undefined) {
      // Interrupt an active release spring seamlessly from its live presentation offset.
      if (existing.spring !== undefined) {
        cancelAnimationFrame(existing.spring.frame);
        const commitDir = existing.spring.commitDir;
        existing.spring = undefined;
        existing.interruptedCommit =
          commitDir === undefined ? undefined : { dir: commitDir, offset: existing.offset };
      }
      existing.phase = "tracking";
      existing.samples =
        timestampMs === undefined ? [] : [{ offset: existing.offset, time: timestampMs }];
      existing.hooks = hooks;
      return true;
    }

    // Cancel any discrete WAAPI animation before starting direct tracking.
    this.#cleanupWaapi();

    const width = this.#container.clientWidth;
    if (width <= 0) return false;
    const reducedMotion = prefersReducedMotion();
    const effectiveStyle: Exclude<PageTurnAnimation, "none"> = reducedMotion ? "fade" : this.#style;
    const span = effectiveStyle === "fade" ? Math.max(120, Math.min(width * 0.45, 360)) : width;

    this.#drag = {
      phase: "tracking",
      style: effectiveStyle,
      reducedMotion,
      width,
      span,
      live: this.#liveTarget(),
      offset: 0,
      mountedDir: undefined,
      mountedSheet: undefined,
      previews: new Map(),
      samples: timestampMs === undefined ? [] : [{ offset: 0, time: timestampMs }],
      hooks,
      spring: undefined,
      interruptedCommit: undefined,
    };
    return true;
  }

  /**
   * Advances an active 1:1 drag by `deltaPx` (signed: positive turns forward, negative turns
   * backward) at `timestampMs`. Writes `transform`/`opacity` directly with zero React renders.
   */
  updateDrag(deltaPx: number, timestampMs: number): void {
    let drag = this.#drag;
    if (drag?.phase !== "tracking") return;
    if (deltaPx === 0) return;

    if (drag.interruptedCommit !== undefined) {
      const { dir } = drag.interruptedCommit;
      if (deltaPx * dir > 0) {
        // Consecutive swipe in the same direction: finalize the pending turn immediately and
        // begin tracking the next page from 0 so rapid multi-page swiping stays fluid.
        const hooks = drag.hooks;
        this.#finalizeDragCommit(dir, hooks);
        if (!this.beginDrag(hooks, timestampMs)) return;
        drag = this.#drag;
        if (drag === undefined) return;
      } else {
        // Reversal mid-commit: cancel the pending commit and catch the page right where it was.
        drag.interruptedCommit = undefined;
      }
    }

    const nextOffset = drag.offset + deltaPx;
    const dir: TurnDirection | undefined = nextOffset > 0 ? 1 : nextOffset < 0 ? -1 : undefined;
    if (dir !== undefined && !drag.previews.has(dir)) {
      // Measure and clone the adjacent page with `live` at its unshifted resting geometry so
      // direction reversals and mid-spring interruptions never offset the preview sheet.
      const savedTransform = drag.live.style.transform;
      if (savedTransform !== "") drag.live.style.transform = "";
      try {
        const captured = drag.hooks.capturePreview(dir);
        drag.previews.set(dir, captured ?? null);
      } finally {
        if (savedTransform !== "") drag.live.style.transform = savedTransform;
      }
    }
    const preview = dir === undefined ? null : (drag.previews.get(dir) ?? null);
    const hasTarget = preview !== null;
    drag.offset = hasTarget ? Math.max(-drag.span, Math.min(drag.span, nextOffset)) : nextOffset;

    drag.samples.push({ offset: drag.offset, time: timestampMs });
    const cutoff = timestampMs - VELOCITY_WINDOW_MS;
    while (drag.samples.length > 2 && (drag.samples[0]?.time ?? timestampMs) < cutoff) {
      drag.samples.shift();
    }

    this.#renderDragFrame(drag);
  }

  /**
   * Ends the tracking phase and hands off the current position and release velocity to a
   * critically damped spring that either completes the page turn or snaps cleanly back to rest.
   */
  endDrag(cancelled: boolean, timestampMs: number): void {
    const drag = this.#drag;
    if (drag?.phase !== "tracking") return;

    if (drag.interruptedCommit !== undefined) {
      const commitDir = drag.interruptedCommit.dir;
      drag.interruptedCommit = undefined;
      const target = commitDir * drag.span;
      if (Math.abs(drag.offset - target) < SPRING_SETTLE_POS_PX) {
        this.#finalizeDragCommit(commitDir, drag.hooks);
      } else {
        this.#startReleaseSpring(drag, target, 0, commitDir);
      }
      return;
    }

    const velocity = computeReleaseVelocity(drag.samples, timestampMs);
    const dir: TurnDirection | undefined = drag.offset > 0 ? 1 : drag.offset < 0 ? -1 : undefined;
    const hasTarget = dir !== undefined && (drag.previews.get(dir) ?? null) !== null;

    if (!hasTarget && (drag.style === "fade" || drag.reducedMotion)) {
      this.#cleanupDrag();
      return;
    }

    const commit =
      !cancelled &&
      dir !== undefined &&
      shouldCommitDrag({
        offset: drag.offset,
        velocity,
        span: drag.span,
        style: drag.style,
        hasTarget,
        reducedMotion: drag.reducedMotion,
      });

    const rawOffset = drag.offset;
    let releaseVelocity = velocity;
    if (!hasTarget && rawOffset !== 0) {
      // Seed the snap-back spring from the rendered rubber-banded position and slope for zero jump.
      drag.offset = rubberband(rawOffset, drag.width);
      const ratio = drag.width / (drag.width + 0.22 * Math.abs(rawOffset));
      releaseVelocity = velocity * 0.22 * ratio * ratio;
    }

    const commitDir = commit ? dir : undefined;
    const target = commitDir !== undefined ? commitDir * drag.span : 0;

    if (Math.abs(drag.offset - target) < SPRING_SETTLE_POS_PX) {
      if (commitDir !== undefined) {
        this.#finalizeDragCommit(commitDir, drag.hooks);
      } else {
        this.#cleanupDrag();
      }
      return;
    }

    this.#startReleaseSpring(drag, target, releaseVelocity, commitDir);
  }

  /** Cancels any active transition or interactive drag and restores the live page immediately. */
  cancel(): void {
    this.#generation += 1;
    this.#cleanup();
  }

  #startReleaseSpring(
    drag: InteractiveDrag,
    target: number,
    velocity: number,
    commitDir: TurnDirection | undefined,
  ): void {
    drag.phase = "settling";
    const startTime = performance.now();
    const from = drag.offset;
    const params: SpringParams = {
      from,
      target,
      velocity: drag.reducedMotion ? 0 : velocity,
      response: commitDir !== undefined ? SPRING_COMMIT_RESPONSE_SEC : SPRING_CANCEL_RESPONSE_SEC,
    };

    const tick = (now: number): void => {
      if (this.#drag !== drag || drag.spring === undefined) return;
      const elapsedSec = Math.max(0, (now - startTime) / 1000);
      if (drag.reducedMotion) {
        const progress = Math.min(1, (now - startTime) / DURATION_REDUCED_FADE_MS);
        const eased = 1 - Math.pow(1 - progress, 3);
        drag.offset = from + (target - from) * eased;
        this.#renderDragFrame(drag);
        if (progress >= 1) {
          if (commitDir !== undefined) {
            this.#finalizeDragCommit(commitDir, drag.hooks);
          } else {
            this.#cleanupDrag();
          }
          return;
        }
        drag.spring.frame = requestAnimationFrame(tick);
        return;
      }

      const sample = evaluateSpring(params, elapsedSec);
      drag.offset = sample.position;
      this.#renderDragFrame(drag);
      if (sample.done) {
        if (commitDir !== undefined) {
          this.#finalizeDragCommit(commitDir, drag.hooks);
        } else {
          this.#cleanupDrag();
        }
        return;
      }
      drag.spring.frame = requestAnimationFrame(tick);
    };

    drag.spring = {
      params,
      startTime,
      commitDir,
      reducedMotion: drag.reducedMotion,
      frame: requestAnimationFrame(tick),
    };
  }

  #renderDragFrame(drag: InteractiveDrag): void {
    const { live, width, span, style } = drag;
    const dir: TurnDirection | undefined = drag.offset > 0 ? 1 : drag.offset < 0 ? -1 : undefined;
    const preview = dir === undefined ? null : (drag.previews.get(dir) ?? null);
    const hasPreview = dir !== undefined && preview !== null;

    if (hasPreview) {
      if (drag.mountedDir !== dir || drag.mountedSheet !== preview.sheet) {
        drag.mountedSheet?.remove();
        this.#configureDragLayers(drag, dir, preview.sheet);
        // Append after live page so `document.querySelector(".doc")` always resolves to live first.
        this.#container.append(preview.sheet);
        drag.mountedDir = dir;
        drag.mountedSheet = preview.sheet;
      }
      const d = Math.min(Math.abs(drag.offset), span);
      const p = Math.min(1, d / span);
      switch (style) {
        case "fade":
          live.style.transform = "";
          live.style.opacity = String(1 - p);
          preview.sheet.style.transform = "";
          preview.sheet.style.opacity = "1";
          break;
        case "slide":
          if (dir === 1) {
            live.style.transform = `translateX(${String(-d)}px)`;
            preview.sheet.style.transform = `translateX(${String(width - d)}px)`;
          } else {
            live.style.transform = `translateX(${String(d)}px)`;
            preview.sheet.style.transform = `translateX(${String(d - width)}px)`;
          }
          live.style.opacity = "";
          preview.sheet.style.opacity = "";
          break;
        case "cover":
          if (dir === 1) {
            live.style.transform = `translateX(${String(-d)}px)`;
            live.style.opacity = "";
            preview.sheet.style.transform = `translateX(${String((1 - p) * COVER_UNDER_SHIFT_PX)}px)`;
            preview.sheet.style.opacity = String(
              COVER_UNDER_MIN_OPACITY + (1 - COVER_UNDER_MIN_OPACITY) * p,
            );
          } else {
            preview.sheet.style.transform = `translateX(${String(d - width)}px)`;
            preview.sheet.style.opacity = "";
            live.style.transform = `translateX(${String(p * COVER_UNDER_SHIFT_PX)}px)`;
            live.style.opacity = String(1 - (1 - COVER_UNDER_MIN_OPACITY) * p);
          }
          break;
      }
      return;
    }

    // No target page in this direction (document boundary or returned exactly to 0).
    if (drag.mountedSheet !== undefined) {
      drag.mountedSheet.remove();
      drag.mountedSheet = undefined;
      drag.mountedDir = undefined;
    }
    live.classList.remove(...TRANSIENT_LIVE_CLASSES);
    live.classList.add("page-turn-live");
    live.style.opacity = "";
    if (drag.offset === 0 || style === "fade" || drag.reducedMotion) {
      live.style.transform = "";
    } else {
      const displacement = drag.phase === "settling" ? drag.offset : rubberband(drag.offset, width);
      live.style.transform = `translateX(${String(-displacement)}px)`;
    }
  }

  #configureDragLayers(drag: InteractiveDrag, dir: TurnDirection, sheet: HTMLElement): void {
    const { live, style } = drag;
    live.classList.remove(...TRANSIENT_LIVE_CLASSES);
    sheet.classList.remove(...TRANSIENT_SHEET_CLASSES);

    sheet.dataset["pageTurnStyle"] = style;
    sheet.dataset["pageTurnDirection"] = dir === 1 ? "forward" : "backward";
    live.classList.add("page-turn-live");

    switch (style) {
      case "fade":
        live.classList.add("page-turn-live-top");
        sheet.classList.add("page-turn-sheet-bottom");
        break;
      case "slide":
        sheet.classList.add("page-turn-sheet-top");
        sheet.classList.add(dir === 1 ? "page-turn-edge-left" : "page-turn-edge-right");
        break;
      case "cover":
        if (dir === 1) {
          live.classList.add("page-turn-live-top", "page-turn-shadow-right");
          sheet.classList.add("page-turn-sheet-bottom");
        } else {
          sheet.classList.add("page-turn-sheet-top", "page-turn-shadow-right");
        }
        break;
    }
  }

  #finalizeDragCommit(direction: TurnDirection, hooks: InteractiveDragHooks): void {
    // Clear drag state before committing so re-entrant `cancel()` calls inside `commit()` are
    // clean no-ops, while keeping the preview sheet mounted until live DOM replacement finishes
    // in the same synchronous turn to avoid any frame flash.
    const drag = this.#drag;
    this.#drag = undefined;
    if (drag?.spring !== undefined) {
      cancelAnimationFrame(drag.spring.frame);
    }
    try {
      hooks.commit(direction);
    } finally {
      drag?.mountedSheet?.remove();
      if (drag !== undefined) {
        drag.live.classList.remove(...TRANSIENT_LIVE_CLASSES);
        drag.live.style.transform = "";
        drag.live.style.opacity = "";
      }
    }
  }

  #liveTarget(): HTMLElement {
    const parent = this.#host.parentElement;
    return parent !== null && parent !== this.#container ? parent : this.#host;
  }

  #cleanupWaapi(): void {
    if (this.#animations.length > 0) {
      this.#generation += 1;
    }
    for (const animation of this.#animations) {
      animation.cancel();
    }
    this.#animations = [];
    this.#activeGhost?.remove();
    this.#activeGhost = undefined;
    if (this.#activeLive !== undefined) {
      this.#activeLive.classList.remove(...TRANSIENT_LIVE_CLASSES);
      this.#activeLive = undefined;
    }
  }

  #cleanupDrag(): void {
    const drag = this.#drag;
    if (drag === undefined) return;
    this.#drag = undefined;
    if (drag.spring !== undefined) {
      cancelAnimationFrame(drag.spring.frame);
    }
    drag.mountedSheet?.remove();
    drag.live.classList.remove(...TRANSIENT_LIVE_CLASSES);
    drag.live.style.transform = "";
    drag.live.style.opacity = "";
  }

  #cleanup(): void {
    this.#cleanupWaapi();
    this.#cleanupDrag();
  }
}

function computeReleaseVelocity(samples: readonly DragSample[], releaseTimeMs: number): number {
  const latest = samples.at(-1);
  if (latest === undefined || releaseTimeMs - latest.time > VELOCITY_STALE_MS) {
    return 0;
  }
  const oldest = samples[0];
  if (oldest === undefined || latest === oldest) return 0;
  const endTime = Math.max(latest.time, releaseTimeMs);
  const dtSec = (endTime - oldest.time) / 1000;
  if (dtSec < 0.004) return 0;
  const raw = (latest.offset - oldest.offset) / dtSec;
  return Math.max(-MAX_VELOCITY_PX_PER_SEC, Math.min(MAX_VELOCITY_PX_PER_SEC, raw));
}

/**
 * Strips identity, patch, popover, and temporary-ghost markers from cloned outgoing content so
 * queries, accessibility landmarks, and top-layer popovers never match the transient snapshot.
 */
function sanitizeGhostSubtree(root: HTMLElement): void {
  for (const removable of root.querySelectorAll("[popover], .patch-ghost")) {
    removable.remove();
  }
  const elements: Element[] = [root, ...root.querySelectorAll("*")];
  for (const element of elements) {
    if (element instanceof HTMLElement) {
      element.removeAttribute("id");
    }
    for (const attr of STRIP_ATTRS) {
      element.removeAttribute(attr);
    }
  }
}
