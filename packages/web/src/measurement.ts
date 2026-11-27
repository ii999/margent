/**
 * The events of reading that only a window sees, which it reports to the service's measurement
 * log: its reading sessions, and the patches it displays, that the reader peeks at or compares,
 * and that the reader opens. The events hold IDs, kinds, and times, and no text.
 */

import type { Patch } from "@interleaf/document";
import {
  MEASUREMENT_BATCH_LIMIT,
  type ListingState,
  type MeasurementEvent,
} from "@interleaf/protocol";
import { call } from "./api.js";
import type { Connection } from "./connection.js";

/** How often an open session reports that it is still open. */
export const SESSION_ACTIVE_MS = 60_000;
/** How long events wait before they are sent, so that a batch carries several. */
const SEND_DELAY_MS = 2_000;
/** The most events kept while the service cannot be reached; older ones are dropped. */
const KEPT_LIMIT = 10_000;

type Deliver = (events: MeasurementEvent[]) => Promise<unknown>;

/** Sends measurement events in batches and keeps them for a retry while the service is away. */
export class MeasurementQueue {
  readonly #deliver: Deliver;
  #pending: MeasurementEvent[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #sending: Promise<void> | undefined;

  constructor(deliver: Deliver = (events) => call("reportMeasurements", {}, { events })) {
    this.#deliver = deliver;
  }

  /** Sends the kept events again whenever the connection to the service is restored. */
  follow(connection: Connection): () => void {
    return connection.onState((state) => {
      if (state === "connected") void this.flush();
    });
  }

  add(event: MeasurementEvent): void {
    this.#pending.push(event);
    if (this.#pending.length > KEPT_LIMIT) {
      this.#pending.splice(0, this.#pending.length - KEPT_LIMIT);
      console.error("Measurement events were dropped because the service could not be reached");
    }
    if (this.#pending.length >= MEASUREMENT_BATCH_LIMIT) {
      void this.flush();
    } else if (this.#timer === undefined) {
      this.#timer = setTimeout(() => {
        void this.flush();
      }, SEND_DELAY_MS);
    }
  }

  /** Sends every pending event now; resolves when the sends end, delivered or not. */
  async flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    await this.#sending;
    this.#sending = this.#send();
    await this.#sending;
  }

  async #send(): Promise<void> {
    while (this.#pending.length > 0) {
      const batch = this.#pending.slice(0, MEASUREMENT_BATCH_LIMIT);
      try {
        await this.#deliver(batch);
      } catch (error) {
        console.error("Could not record measurement events", error);
        return;
      }
      this.#pending.splice(0, batch.length);
    }
  }
}

/**
 * One reading session: from the window's opening of a source to its leaving it. The session lasts
 * across the versions of the source, reconnections, and restarts of the service.
 */
export class MeasurementSession {
  readonly id = crypto.randomUUID();
  readonly #sourceId: string;
  readonly #queue: MeasurementQueue;
  readonly #now: () => number;
  readonly #counted = new Set<string>();
  readonly #timer: ReturnType<typeof setInterval>;
  #closed = false;

  constructor(sourceId: string, queue: MeasurementQueue, now: () => number = Date.now) {
    this.#sourceId = sourceId;
    this.#queue = queue;
    this.#now = now;
    this.#add({ kind: "sessionOpened" });
    this.#timer = setInterval(() => {
      this.#add({ kind: "sessionActive" });
    }, SESSION_ACTIVE_MS);
  }

  /** Counts each patch the first time it is shown in the view in this session. */
  displayed(patches: Iterable<Patch>): void {
    for (const patch of patches) {
      if (!this.#first(`displayed:${patch.id}`)) continue;
      const listing = listingState(patch);
      this.#add({
        kind: "patchDisplayed",
        patchId: patch.id,
        operation: patch.operation,
        author: patch.author,
        ...(listing === undefined ? {} : { listing }),
      });
    }
  }

  /** Counts a peek at or a comparison of a rewritten block, once per patch in this session. */
  inspected(patch: Patch, how: "peek" | "compare"): void {
    // An inspected block was in view, also when the view had not been reported since it appeared.
    this.displayed([patch]);
    if (this.#first(`inspected:${how}:${patch.id}`))
      this.#add({ kind: "patchInspected", patchId: patch.id, how });
  }

  /** Counts the opening, following, or inspection of a patch, once per patch in this session. */
  opened(patch: Patch, how: "open" | "follow" | "inspect"): void {
    this.displayed([patch]);
    if (this.#first(`opened:${how}:${patch.id}`))
      this.#add({ kind: "patchOpened", patchId: patch.id, how });
  }

  /** Ends the session and sends what is pending; resolves when the send ends. */
  close(): Promise<void> {
    if (!this.#closed) {
      this.#add({ kind: "sessionClosed" });
      this.#closed = true;
      clearInterval(this.#timer);
    }
    return this.#queue.flush();
  }

  #first(key: string): boolean {
    if (this.#closed || this.#counted.has(key)) return false;
    this.#counted.add(key);
    return true;
  }

  #add(
    event:
      | { readonly kind: "sessionOpened" | "sessionActive" | "sessionClosed" }
      | DistributiveOmit<
          Extract<MeasurementEvent, { kind: `patch${string}` }>,
          "sessionId" | "sourceId" | "at"
        >,
  ): void {
    if (this.#closed) return;
    this.#queue.add({
      ...event,
      sessionId: this.id,
      sourceId: this.#sourceId,
      at: this.#now(),
    });
  }
}

type DistributiveOmit<Type, Key extends PropertyKey> = Type extends unknown
  ? Omit<Type, Key>
  : never;

function listingState(patch: Patch): ListingState | undefined {
  return patch.operation === "rewrite" ? patch.verification?.state : undefined;
}

/** The queue of this page, shared by its windows' sessions. */
export const measurements = new MeasurementQueue();
