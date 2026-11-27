/**
 * The events of reading that only a window sees, which it reports to the service's measurement
 * log: its reading sessions, and the patches it displays, that the reader peeks at or compares,
 * and that the reader opens. The events hold IDs, kinds, and times, and no text.
 */

import type { Patch } from "@interleaf/document";
import {
  MEASUREMENT_BATCH_LIMIT,
  type Action,
  type ListingState,
  type MeasurementEvent,
  type StartedKind,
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

/**
 * Sends measurement events in batches and keeps them for a retry while the service is away. One
 * drain at a time sends; the batch it sends is kept apart from the pending events until the
 * service accepts it, so no limit or later send removes it.
 */
export class MeasurementQueue {
  readonly #deliver: Deliver;
  #pending: MeasurementEvent[] = [];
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

  /**
   * Sends every pending event, joining a drain that is running; resolves when the drain ends,
   * delivered or not.
   */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#draining ??= this.#drain().finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  async #drain(): Promise<void> {
    while (this.#pending.length > 0) {
      const batch = this.#pending.splice(0, MEASUREMENT_BATCH_LIMIT);
      try {
        await this.#deliver(batch);
      } catch (error) {
        console.error("Could not record measurement events", error);
        // The batch goes back in front, to be sent again after the events that came meanwhile
        // were kept behind it.
        this.#pending.unshift(...batch);
        return;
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

  /** Counts an operation, conversation, or rule that the reader started and the service accepted. */
  started(what: StartedKind, action?: Action): void {
    this.#add({ kind: "started", what, ...(action === undefined ? {} : { action }) });
  }

  /**
   * Counts each patch the first time it is shown in the view in this session, and a rewritten
   * listing again each time it is shown with another verification state.
   */
  displayed(patches: Iterable<Patch>): void {
    for (const patch of patches) {
      const listing = listingState(patch);
      if (!this.#first(`displayed:${patch.id}:${listing ?? ""}`)) continue;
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
   * can be opened from a list without being shown in the view, so it does not count as shown.
   */
  opened(patch: Patch, how: "open" | "follow" | "inspect"): void {
    if (this.#first(`opened:${how}:${patch.id}`))
      this.#add({ kind: "patchOpened", patchId: patch.id, how });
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

  #add(event: DistributiveOmit<MeasurementEvent, "sessionId" | "sourceId" | "at">): void {
    if (this.#state !== "open") return;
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
