import { describe, expect, it } from "vitest";
import { HybridClock, MAX_DRIFT } from "./clock.js";

describe("hybrid clock", () => {
  it("follows an observed timestamp within the drift bound", () => {
    const now = 1_000_000;
    const clock = new HybridClock(() => now);
    clock.observe({ time: now + 5_000, counter: 3 });
    expect(clock.tick()).toEqual({ time: now + 5_000, counter: 4 });
  });

  it("moves no further than the drift bound for a far-future timestamp, and recovers as time passes", () => {
    let now = 1_000_000;
    const clock = new HybridClock(() => now);
    clock.observe({ time: 8_000_000_000_000_000, counter: 7 });
    expect(clock.tick()).toEqual({ time: now + MAX_DRIFT, counter: 1 });
    now += MAX_DRIFT + 10;
    expect(clock.tick()).toEqual({ time: now, counter: 0 });
  });
});
