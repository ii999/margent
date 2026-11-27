import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Patch } from "@interleaf/document";
import type { MeasurementEvent } from "@interleaf/protocol";
import { MeasurementQueue, MeasurementSession, SESSION_ACTIVE_MS } from "./measurement.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const listing = (state: "pending" | "verified"): Patch => ({
  id: "rewrite",
  author: "agent",
  trigger: { kind: "readerAction" },
  anchor: { blockId: "p1", quote: "text" },
  enabled: true,
  pinned: false,
  createdAt: 1,
  kind: "transform",
  operation: "rewrite",
  replacement: [],
  verification: state === "pending" ? { state } : { state, level: "run", toolchain: "Node.js 24" },
});

it("keeps the events of a failed send for the next one and reports a session once per patch", async () => {
  const delivered: MeasurementEvent[][] = [];
  let failing = true;
  const queue = new MeasurementQueue((events) => {
    if (failing) return Promise.reject(new Error("offline"));
    delivered.push(events);
    return Promise.resolve(null);
  });
  const session = new MeasurementSession("source0001", queue, () => 1_000);
  await vi.advanceTimersByTimeAsync(0);
  session.displayed([listing("pending")]);
  session.displayed([listing("pending")]);
  session.inspected(listing("pending"), "peek");
  session.inspected(listing("pending"), "peek");
  // The listing is shown again once it is verified.
  session.displayed([listing("verified")]);
  session.started("operation", "meaning");
  await vi.advanceTimersByTimeAsync(SESSION_ACTIVE_MS);
  expect(delivered).toEqual([]);

  failing = false;
  await session.close();
  const events = delivered.flat();
  expect(events.map((event) => event.kind)).toEqual([
    "sessionOpened",
    "patchDisplayed",
    "patchInspected",
    "patchDisplayed",
    "started",
    "sessionActive",
    "sessionClosed",
  ]);
  expect(events[1]).toMatchObject({ listing: "pending", sessionId: session.id });
  expect(events[3]).toMatchObject({ listing: "verified" });
  expect(events[4]).toMatchObject({ what: "operation", action: "meaning" });
  // A closed session reports nothing more.
  session.opened(listing("verified"), "open");
  await queue.flush();
  expect(delivered.flat()).toHaveLength(7);
});

it("sends each event once when flushes overlap", async () => {
  const delivered: MeasurementEvent[][] = [];
  let release: (() => void) | undefined;
  const queue = new MeasurementQueue((events) => {
    delivered.push(events);
    return new Promise((resolve) => {
      release = () => {
        resolve(null);
      };
    });
  });
  const session = new MeasurementSession("source0001", queue, () => 1_000);
  await vi.advanceTimersByTimeAsync(0);
  const first = queue.flush();
  const second = queue.flush();
  const closed = session.close();
  release?.();
  await vi.advanceTimersByTimeAsync(0);
  release?.();
  await Promise.all([first, second, closed]);
  expect(delivered.flat().map((event) => event.kind)).toEqual(["sessionOpened", "sessionClosed"]);
});

it("opens no session for a mount that ends at once", async () => {
  const deliver = vi.fn(() => Promise.resolve(null));
  const queue = new MeasurementQueue(deliver);
  await new MeasurementSession("source0001", queue).close();
  await vi.advanceTimersByTimeAsync(SESSION_ACTIVE_MS);
  await queue.flush();
  expect(deliver).not.toHaveBeenCalled();
});
