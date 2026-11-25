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
// cannot move this clock forward for good. Such a record keeps its own place in the order: until
// the wall clock comes within `MAX_DRIFT` of it, records this clock issues order before it.

export interface Timestamp {
  readonly time: number;
  readonly counter: number;
}

export interface Stamped extends Timestamp {
  readonly writer: string;
}

/** How far past the wall clock an observed timestamp can move the clock: one day. */
export const MAX_DRIFT = 24 * 60 * 60 * 1000;

export class HybridClock {
  #last: Timestamp = { time: 0, counter: 0 };
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** A timestamp later than every timestamp this clock has issued or observed. */
  tick(): Timestamp {
    const wall = this.#now();
    this.#last =
      wall > this.#last.time
        ? { time: wall, counter: 0 }
        : { time: this.#last.time, counter: this.#last.counter + 1 };
    return this.#last;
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

export function compareTimestamps(a: Timestamp, b: Timestamp): number {
  return a.time - b.time || a.counter - b.counter;
}

export function compareStamped(a: Stamped, b: Stamped): number {
  return compareTimestamps(a, b) || (a.writer < b.writer ? -1 : a.writer > b.writer ? 1 : 0);
}
