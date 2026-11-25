// A hybrid logical clock for the order of records.
//
// A timestamp is the wall-clock time in milliseconds and a counter. The clock never goes back: it
// takes the later of the wall clock and the latest timestamp it has issued or seen, and counts up
// within one millisecond. Records of different writers with equal timestamps are ordered by
// writer ID, so all records of a library have one total order whatever the clocks of the computers
// say and whatever order their logs arrive in.
//
// An observed timestamp advances the clock at most to `MAX_DRIFT` past the wall clock. A record
// from a computer whose clock runs far ahead, or one crafted with a far-future time, therefore
// cannot move this clock forward for good. Such a record keeps its own place in the order, and
// ordinary ticks order before it until the wall clock comes within `MAX_DRIFT` of it. A record
// that supersedes it is stamped with `tickAfter`, which orders the new record after it without
// moving the clock.

export interface Timestamp {
  readonly time: number;
  readonly counter: number;
}

export interface Stamped extends Timestamp {
  readonly writer: string;
}

/** How far past the wall clock an observed timestamp can move the clock: one day. */
export const MAX_DRIFT = 24 * 60 * 60 * 1000;

/** Counters stay below this bound, so that adding one to a counter always changes it. */
export const COUNTER_LIMIT = 2 ** 31;

/** The latest time a timestamp can hold, so that adding one to a time always changes it. */
export const TIME_LIMIT = Number.MAX_SAFE_INTEGER;

export class HybridClock {
  #last: Timestamp = { time: 0, counter: 0 };
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** A timestamp later than every timestamp this clock has issued with `tick` or observed. */
  tick(): Timestamp {
    const wall = this.#now();
    this.#last = wall > this.#last.time ? { time: wall, counter: 0 } : successor(this.#last);
    return this.#last;
  }

  /**
   * A timestamp for a record that supersedes the records stamped `superseded`: the next tick, or
   * the timestamp just after the latest of `superseded` when that is later.
   *
   * The clock moves only by the tick. A timestamp beyond the drift bound therefore orders the one
   * record after the records it supersedes without moving later ticks past the bound. A later
   * record that supersedes the same state passes this record among `superseded` and orders after
   * it in turn.
   */
  tickAfter(...superseded: readonly (Timestamp | undefined)[]): Timestamp {
    let stamp = this.tick();
    for (const timestamp of superseded) {
      if (timestamp !== undefined && compareTimestamps(timestamp, stamp) >= 0)
        stamp = successor(timestamp);
    }
    return stamp;
  }

  /**
   * Takes note of a timestamp read from a log, so that later ticks follow it. A timestamp more than
   * `MAX_DRIFT` past the wall clock moves the clock only to that bound.
   */
  observe(timestamp: Timestamp): void {
    const bound = this.#now() + MAX_DRIFT;
    const observed = timestamp.time > bound ? { time: bound, counter: 0 } : timestamp;
    if (compareTimestamps(observed, this.#last) > 0) {
      this.#last = { time: observed.time, counter: observed.counter };
    }
  }
}

/** The earliest timestamp after `timestamp` whose counter stays below `COUNTER_LIMIT`. */
function successor({ time, counter }: Timestamp): Timestamp {
  if (counter + 1 < COUNTER_LIMIT) return { time, counter: counter + 1 };
  if (time >= TIME_LIMIT)
    throw new RangeError("A record stamped at the end of the clock's range cannot be superseded.");
  return { time: time + 1, counter: 0 };
}

/** The latest of the timestamps, or undefined when there are none. */
export function latestOf<T extends Timestamp>(timestamps: Iterable<T>): T | undefined {
  let latest: T | undefined;
  for (const timestamp of timestamps) {
    if (latest === undefined || compareTimestamps(timestamp, latest) > 0) latest = timestamp;
  }
  return latest;
}

export function compareTimestamps(a: Timestamp, b: Timestamp): number {
  return a.time - b.time || a.counter - b.counter;
}

export function compareStamped(a: Stamped, b: Stamped): number {
  return compareTimestamps(a, b) || (a.writer < b.writer ? -1 : a.writer > b.writer ? 1 : 0);
}
