import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MeasurementEvent } from "@interleaf/protocol";
import { MeasurementQueue, MeasurementSession, SESSION_ACTIVE_MS } from "./measurement.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("keeps the events of a failed send for the next one and reports a session once per patch", async () => {
  const delivered: MeasurementEvent[][] = [];
  let failing = true;
  const queue = new MeasurementQueue((events) => {
    if (failing) return Promise.reject(new Error("offline"));
    delivered.push(events);
    return Promise.resolve(null);
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const session = new MeasurementSession("source0001", queue, () => 1_000);
  const patch = {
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
    verification: { state: "pending" },
  } as const;
  session.displayed([patch]);
  session.displayed([patch]);
  session.inspected(patch, "peek");
  session.inspected(patch, "peek");
  await vi.advanceTimersByTimeAsync(SESSION_ACTIVE_MS);
  expect(delivered).toEqual([]);

  failing = false;
  await session.close();
  const kinds = delivered.flat().map((event) => event.kind);
  expect(kinds).toEqual([
    "sessionOpened",
    "patchDisplayed",
    "patchInspected",
    "sessionActive",
    "sessionClosed",
  ]);
  expect(delivered.flat()[1]).toMatchObject({ listing: "pending", sessionId: session.id });
  // A closed session reports nothing more.
  session.opened(patch, "open");
  await queue.flush();
  expect(delivered.flat()).toHaveLength(5);
});
