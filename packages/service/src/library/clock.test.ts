import { describe, expect, it } from "vitest";
import { compareTimestamps, COUNTER_LIMIT, HybridClock, MAX_DRIFT } from "./clock.js";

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

  it("stamps a superseding record after a far-future timestamp without moving later ticks past the bound", () => {
    const now = 1_000_000;
    const clock = new HybridClock(() => now);
    const ahead = { time: 8_000_000_000_000_000, counter: 7 };
    clock.observe(ahead);
    const first = clock.tickAfter(ahead);
    expect(first).toEqual({ time: ahead.time, counter: 8 });
    expect(clock.tickAfter(first)).toEqual({ time: ahead.time, counter: 9 });
    const tick = clock.tick();
    expect(tick.time).toBeLessThanOrEqual(now + MAX_DRIFT);
    expect(compareTimestamps(tick, first)).toBeLessThan(0);
  });

  it("stamps with the next tick when it is later than every superseded timestamp", () => {
    const now = 1_000_000;
    const clock = new HybridClock(() => now);
    expect(clock.tickAfter({ time: now - 5, counter: 3 }, undefined)).toEqual({
      time: now,
      counter: 0,
    });
    expect(clock.tickAfter({ time: now, counter: 0 })).toEqual({ time: now, counter: 1 });
  });

  it("keeps counters below the counter bound", () => {
    const now = 1_000_000;
    const clock = new HybridClock(() => now);
    clock.observe({ time: now, counter: COUNTER_LIMIT - 1 });
    expect(clock.tick()).toEqual({ time: now + 1, counter: 0 });
    expect(clock.tickAfter({ time: now + 5_000, counter: COUNTER_LIMIT - 1 })).toEqual({
      time: now + 5_001,
      counter: 0,
    });
  });
});
