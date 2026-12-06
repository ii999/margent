import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAGE_TURN_ANIMATION,
  PAGE_TURN_ANIMATIONS,
  evaluateSpring,
  isPageTurnAnimation,
  planPageTurn,
  projectVelocity,
  resolvePageTurnAnimation,
  rubberband,
  shouldCommitDrag,
} from "./page-transition.js";

describe("page-turn animation planning", () => {
  it("validates and falls back to the static default for unknown values", () => {
    expect(DEFAULT_PAGE_TURN_ANIMATION).toBe("none");
    for (const style of PAGE_TURN_ANIMATIONS) {
      expect(isPageTurnAnimation(style)).toBe(true);
      expect(resolvePageTurnAnimation(style)).toBe(style);
    }
    expect(isPageTurnAnimation("curl")).toBe(false);
    expect(isPageTurnAnimation(undefined)).toBe(false);
    expect(resolvePageTurnAnimation("unknown")).toBe("none");
    expect(resolvePageTurnAnimation(42)).toBe("none");
  });

  it("produces no transition plan when disabled", () => {
    expect(planPageTurn("none", 1, false)).toBeUndefined();
    expect(planPageTurn("none", -1, true)).toBeUndefined();
  });

  it("plans directional slide and symmetric cover turns using compositor properties only", () => {
    const slideForward = planPageTurn("slide", 1, false);
    const slideBackward = planPageTurn("slide", -1, false);
    expect(slideForward?.effectiveStyle).toBe("slide");
    expect(slideForward?.ghostKeyframes).toEqual([
      { transform: "translateX(0)" },
      { transform: "translateX(-100%)" },
    ]);
    expect(slideForward?.liveKeyframes).toEqual([
      { transform: "translateX(100%)" },
      { transform: "translateX(0)" },
    ]);
    expect(slideForward?.liveClasses).toEqual(["page-turn-edge-left"]);

    expect(slideBackward?.ghostKeyframes).toEqual([
      { transform: "translateX(0)" },
      { transform: "translateX(100%)" },
    ]);
    expect(slideBackward?.liveKeyframes).toEqual([
      { transform: "translateX(-100%)" },
      { transform: "translateX(0)" },
    ]);
    expect(slideBackward?.liveClasses).toEqual(["page-turn-edge-right"]);

    const coverForward = planPageTurn("cover", 1, false);
    const coverBackward = planPageTurn("cover", -1, false);
    expect(coverForward?.ghostOnTop).toBe(true);
    expect(coverForward?.ghostClasses).toEqual(["page-turn-shadow-right"]);
    expect(coverForward?.ghostKeyframes).toEqual([
      { transform: "translateX(0)" },
      { transform: "translateX(-100%)" },
    ]);
    expect(coverBackward?.ghostOnTop).toBe(false);
    expect(coverBackward?.liveClasses).toEqual(["page-turn-shadow-right"]);
    expect(coverBackward?.liveKeyframes).toEqual([
      { transform: "translateX(-100%)" },
      { transform: "translateX(0)" },
    ]);
  });

  it("downgrades spatial transitions to a gentle opacity-only fade under reduced motion", () => {
    for (const style of ["fade", "slide", "cover"] as const) {
      const plan = planPageTurn(style, 1, true);
      expect(plan?.effectiveStyle).toBe("fade");
      expect(plan?.duration).toBe(140);
      expect(plan?.ghostOnTop).toBe(true);
      expect(plan?.ghostKeyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
      expect(plan?.liveKeyframes).toBeUndefined();
      expect(plan?.ghostClasses).toEqual([]);
      expect(plan?.liveClasses).toEqual([]);
    }
  });
});

describe("interactive drag physics and release decisions", () => {
  it("projects velocity linearly and preserves sign", () => {
    expect(projectVelocity(0)).toBe(0);
    expect(projectVelocity(1000)).toBeCloseTo(249, 1);
    expect(projectVelocity(-1000)).toBeCloseTo(-249, 1);
  });

  it("applies progressive sublinear rubber-band resistance at document boundaries", () => {
    expect(rubberband(0, 900)).toBe(0);
    const small = rubberband(50, 900);
    const medium = rubberband(200, 900);
    const huge = rubberband(5000, 900);
    expect(small).toBeGreaterThan(0);
    expect(small).toBeLessThan(50);
    expect(medium).toBeGreaterThan(small);
    expect(medium).toBeLessThan(200);
    expect(huge).toBeGreaterThan(medium);
    expect(huge).toBeLessThan(900);
    expect(rubberband(-200, 900)).toBeCloseTo(-medium, 6);
  });

  it("commits on distance or momentum projection and cancels at boundaries or reversals", () => {
    // Document boundary never commits regardless of offset or flick speed.
    expect(
      shouldCommitDrag({
        offset: 500,
        velocity: 3000,
        span: 900,
        style: "cover",
        hasTarget: false,
      }),
    ).toBe(false);

    // Slow drag past threshold commits; slow peek under threshold snaps back.
    expect(
      shouldCommitDrag({
        offset: 180,
        velocity: 0,
        span: 900,
        style: "cover",
        hasTarget: true,
      }),
    ).toBe(true);
    expect(
      shouldCommitDrag({
        offset: 100,
        velocity: 0,
        span: 900,
        style: "cover",
        hasTarget: true,
      }),
    ).toBe(false);

    // Brisk short flick commits via momentum projection, symmetrically in both directions.
    expect(
      shouldCommitDrag({
        offset: 45,
        velocity: 600,
        span: 900,
        style: "slide",
        hasTarget: true,
      }),
    ).toBe(true);
    expect(
      shouldCommitDrag({
        offset: -45,
        velocity: -600,
        span: 900,
        style: "slide",
        hasTarget: true,
      }),
    ).toBe(true);

    // Pulling forward then flicking back cancels the turn.
    expect(
      shouldCommitDrag({
        offset: 170,
        velocity: -500,
        span: 900,
        style: "cover",
        hasTarget: true,
      }),
    ).toBe(false);

    // Reduced motion ignores flick momentum and relies on explicit drag distance.
    expect(
      shouldCommitDrag({
        offset: 45,
        velocity: 1200,
        span: 360,
        style: "fade",
        hasTarget: true,
        reducedMotion: true,
      }),
    ).toBe(false);
    expect(
      shouldCommitDrag({
        offset: 140,
        velocity: 0,
        span: 360,
        style: "fade",
        hasTarget: true,
        reducedMotion: true,
      }),
    ).toBe(true);
  });

  it("evaluates a monotonic critically damped spring with zero overshoot on fast flicks", () => {
    const flick = { from: 120, target: 900, velocity: 4500, response: 0.3 };
    const start = evaluateSpring(flick, 0);
    expect(start.position).toBeCloseTo(120, 4);
    expect(start.velocity).toBeCloseTo(4500, 4);

    let previous = start.position;
    let settled = false;
    for (let ms = 4; ms <= 800; ms += 4) {
      const sample = evaluateSpring(flick, ms / 1000);
      expect(sample.position).toBeGreaterThanOrEqual(previous - 1e-6);
      expect(sample.position).toBeLessThanOrEqual(900);
      previous = sample.position;
      if (sample.done) {
        expect(sample.position).toBe(900);
        settled = true;
        break;
      }
    }
    expect(settled).toBe(true);

    // Releasing past a boundary with outward velocity recoils cleanly back to 0 without overshooting.
    const recoil = { from: -30, target: 0, velocity: -400, response: 0.22 };
    let recoilDone = false;
    for (let ms = 4; ms <= 800; ms += 4) {
      const sample = evaluateSpring(recoil, ms / 1000);
      expect(sample.position).toBeLessThanOrEqual(0);
      if (sample.done) {
        expect(sample.position).toBe(0);
        recoilDone = true;
        break;
      }
    }
    expect(recoilDone).toBe(true);

    // Snapping back with backward velocity clamps cleanly at 0 without crossing negative.
    const snapBack = { from: 120, target: 0, velocity: -1800, response: 0.22 };
    let snapDone = false;
    for (let ms = 4; ms <= 800; ms += 4) {
      const sample = evaluateSpring(snapBack, ms / 1000);
      expect(sample.position).toBeGreaterThanOrEqual(0);
      if (sample.done) {
        expect(sample.position).toBe(0);
        snapDone = true;
        break;
      }
    }
    expect(snapDone).toBe(true);
  });
});
