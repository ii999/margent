/**
 * The events of reading that only a window sees, which it reports to the service's measurement
 * log: its reading sessions, and the patches it displays, that the reader peeks at or compares,
 * and that the reader opens. The events hold IDs, kinds, and times, and no text. The starts the
 * reader makes are counted by the service when it accepts a request that names the session.
 */

import type { Patch } from "@margent/document";
import {
  MEASUREMENT_BATCH_LIMIT,
  type ListingState,
  type MeasurementEvent,
} from "@margent/protocol";
import { isOffline } from "./mobile-cache.js";
import { call, ServiceError } from "./api.js";
import { margent, shell } from "./shell.js";
import type { Connection } from "./connection.js";

/** How often an open session reports that it is still open. */
export const SESSION_ACTIVE_MS = 60_000;
/** How long events wait before they are sent, so that a batch carries several. */
const SEND_DELAY_MS = 2_000;
/** The most events kept while the service cannot be reached; older ones are dropped. */
const KEPT_LIMIT = 10_000;
/** Where a page keeps its unsent events while the shell reloads it. */
const RELOAD_KEY = "margent.measurements";

type Deliver = (events: MeasurementEvent[]) => Promise<unknown>;

/**
 * Sends measurement events in batches and keeps them for a retry while the service is away. One
 * drain at a time sends; the batch it sends, and a batch that failed, are kept apart from the
 * pending events until the service accepts them, so no limit or later send removes them. Each
 * event has its own ID, so an event sent twice, such as after a lost answer, counts once.
 */
export class MeasurementQueue {
  readonly #deliver: Deliver;
  #pending: MeasurementEvent[] = [];
  /** The batch being sent. */
  #sending: MeasurementEvent[] | undefined;
  /** The batch whose send failed, which goes first in the next drain. */
  #retry: MeasurementEvent[] | undefined;
  /** Whether another page took over the events, after which this queue keeps and sends none. */
  #retired = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #draining: Promise<void> | undefined;

  constructor(deliver: Deliver = (events) => call("reportMeasurements", {}, { events })) {
    this.#deliver = deliver;
  }

  /** Sends the kept events again whenever the connection to the service is restored. */
  follow(connection: Connection): () => void {
    return connection.onState((state) => {
      if (state === "connected") void this.flush();
    });
  }

  /** The events not yet accepted by the service, as JSON, for the page that follows this one. */
  unsent(): string | null {
    const unsent = [...(this.#sending ?? []), ...(this.#retry ?? []), ...this.#pending];
    return unsent.length === 0 ? null : JSON.stringify(unsent);
  }

  /**
   * Hands the unsent events to the page that replaces this one (`unsent`), and records and sends
   * nothing after, so no event stays behind in a page that is leaving.
   */
  retire(): string | null {
    const unsent = this.unsent();
    this.#retired = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = [];
    this.#retry = undefined;
    return unsent;
  }

  /** Takes up the events that an earlier page left unsent (`unsent`). */
  restore(kept: string): void {
    try {
      const events: unknown = JSON.parse(kept);
      if (!Array.isArray(events)) throw new Error("The kept events are not a list");
      for (const event of events as MeasurementEvent[]) this.add(event);
    } catch (error) {
      console.error("Could not take up the measurement events of the previous page", error);
    }
  }

  /**
   * Keeps the unsent events in the page's session storage when the page is hidden, and takes up
   * those an earlier page of the same address kept. Measurement goes on in memory when the
   * storage cannot be used.
   */
  keepAcrossReloads(storage: () => Storage, target: Pick<Window, "addEventListener">): void {
    try {
      const kept = storage().getItem(RELOAD_KEY);
      storage().removeItem(RELOAD_KEY);
      if (kept !== null) this.restore(kept);
    } catch (error) {
      console.error("Could not read the measurement events of the previous page", error);
    }
    target.addEventListener("pagehide", () => {
      const unsent = this.unsent();
      if (unsent === null) return;
      try {
        storage().setItem(RELOAD_KEY, unsent);
      } catch (error) {
        console.error("Could not keep the unsent measurement events", error);
      }
    });
  }

  add(event: MeasurementEvent): void {
    if (this.#retired) return;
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

  /**
   * Sends every pending event, joining a drain that is running; resolves when the drain ends,
   * delivered or not.
   */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (isOffline()) return Promise.resolve();
    this.#draining ??= this.#drain().finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  async #drain(): Promise<void> {
    for (;;) {
      const batch = this.#retry ?? this.#pending.splice(0, MEASUREMENT_BATCH_LIMIT);
      this.#retry = undefined;
      if (batch.length === 0) return;
      this.#sending = batch;
      try {
        await this.#deliver(batch);
      } catch (error) {
        if (error instanceof ServiceError && (error.status === 400 || error.status === 422)) {
          // The service refused what the batch holds, which a resend cannot change.
          console.error("The service refused measurement events; they were dropped", error);
          continue;
        }
        console.error("Could not record measurement events", error);
        // A retired queue handed the batch to the next page already.
        if (!this.#retired) this.#retry = batch;
        return;
      } finally {
        this.#sending = undefined;
      }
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
  /** The verification state last reported for each rewritten listing. */
  readonly #listings = new Map<string, ListingState>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #state: "starting" | "open" | "closed" = "starting";

  /**
   * The session opens in a later task, so that a component that mounts and at once unmounts, as
   * React's development mode does once, opens none.
   */
  constructor(sourceId: string, queue: MeasurementQueue, now: () => number = Date.now) {
    this.#sourceId = sourceId;
    this.#queue = queue;
    this.#now = now;
    setTimeout(() => {
      if (this.#state !== "starting") return;
      this.#state = "open";
      this.#add({ kind: "sessionOpened" });
      this.#timer = setInterval(() => {
        this.#add({ kind: "sessionActive" });
      }, SESSION_ACTIVE_MS);
    }, 0);
  }

  /**
   * Counts each patch the first time it is shown in the view in this session, and a rewritten
   * listing again each time it is shown in another verification state than the one reported last,
   * also a state it had before, as when a recomputed listing is pending again.
   */
  displayed(patches: Iterable<Patch>): void {
    for (const patch of patches) {
      if (this.#state !== "open") return;
      const listing = listingState(patch);
      const first = this.#first(`displayed:${patch.id}`);
      if (listing !== undefined) {
        if (this.#listings.get(patch.id) === listing) continue;
        this.#listings.set(patch.id, listing);
      } else if (!first) continue;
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

  /**
   * Counts the opening, following, or inspection of a patch, once per patch in this session. It
   * can be opened from a list without being shown in the view, so it does not count as shown, and
   * by the ID of a patch that is no longer in the layer, such as an unavailable passage's.
   */
  opened(patchId: string, how: "open" | "follow" | "inspect"): void {
    if (this.#first(`opened:${how}:${patchId}`)) this.#add({ kind: "patchOpened", patchId, how });
  }

  /** Ends the session and sends what is pending; resolves when the send ends. */
  close(): Promise<void> {
    if (this.#state === "open") this.#add({ kind: "sessionClosed" });
    this.#state = "closed";
    clearInterval(this.#timer);
    return this.#queue.flush();
  }

  #first(key: string): boolean {
    if (this.#state !== "open" || this.#counted.has(key)) return false;
    this.#counted.add(key);
    return true;
  }

  #add(event: DistributiveOmit<MeasurementEvent, "id" | "sessionId" | "sourceId" | "at">): void {
    if (this.#state !== "open") return;
    this.#queue.add({
      ...event,
      id: crypto.randomUUID(),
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
if (typeof window !== "undefined") {
  if (shell.carriesMeasurements) {
    // A restarted service serves the web core at another address, whose storage this page cannot
    // reach, so the shell carries the unsent events to the next page.
    margent.unsentMeasurements = () => measurements.retire();
    shell.takeMeasurements().then(
      (kept) => {
        if (kept !== null) measurements.restore(kept);
      },
      (error: unknown) => {
        console.error("Could not take the unsent measurement events from the shell", error);
      },
    );
  } else {
    measurements.keepAcrossReloads(() => window.sessionStorage, window);
  }
}
