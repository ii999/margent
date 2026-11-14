// A hybrid logical clock for the order of records.
//
// A timestamp is the wall-clock time in milliseconds and a counter. The clock never goes back: it
// takes the later of the wall clock and the latest timestamp it has issued or seen, and counts up
// within one millisecond. Records of different writers with equal timestamps are ordered by
// writer ID, so all records of a library have one total order whatever the clocks of the computers
// say and whatever order their logs arrive in.

export interface Timestamp {
  readonly time: number;
  readonly counter: number;
}

export interface Stamped extends Timestamp {
  readonly writer: string;
}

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

  /** Takes note of a timestamp read from a log, so that later ticks follow it. */
  observe(timestamp: Timestamp): void {
    if (compareTimestamps(timestamp, this.#last) > 0) {
      this.#last = { time: timestamp.time, counter: timestamp.counter };
    }
  }
}

export function compareTimestamps(a: Timestamp, b: Timestamp): number {
  return a.time - b.time || a.counter - b.counter;
}

export function compareStamped(a: Stamped, b: Stamped): number {
  return compareTimestamps(a, b) || (a.writer < b.writer ? -1 : a.writer > b.writer ? 1 : 0);
}
