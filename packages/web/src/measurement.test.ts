import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Patch } from "@interleaf/document";
import type { MeasurementEvent } from "@interleaf/protocol";
import { ServiceError } from "./api.js";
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
  // The listing is shown again once it is verified, and again when its recomputation is pending.
  session.displayed([listing("verified")]);
  session.displayed([listing("pending")]);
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
    "patchDisplayed",
    "sessionActive",
    "sessionClosed",
  ]);
  expect(events[1]).toMatchObject({ listing: "pending", sessionId: session.id });
  expect(events[3]).toMatchObject({ listing: "verified" });
  expect(events[4]).toMatchObject({ listing: "pending" });
  expect(new Set(events.map((event) => event.id)).size).toBe(events.length);
  // A closed session reports nothing more.
  session.opened("rewrite", "open");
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

it("keeps a failed batch apart from the limit and drops one the service refuses", async () => {
  const delivered: MeasurementEvent[][] = [];
  let answer: "fail" | "refuse" | "accept" = "fail";
  const queue = new MeasurementQueue((events) => {
    if (answer === "fail") return Promise.reject(new Error("offline"));
    if (answer === "refuse") return Promise.reject(new ServiceError(400, "invalidRequest"));
    delivered.push(events);
    return Promise.resolve(null);
  });
  const session = new MeasurementSession("source0001", queue, () => 1_000);
  await vi.advanceTimersByTimeAsync(0);
  await queue.flush();
  // Ten thousand events wait behind the failed batch, which holds the session's opening.
  for (let index = 0; index < 10_000; index += 1) session.opened(`patch${String(index)}`, "open");
  // The drain that the batch limit began fails; the next one sends.
  await queue.flush();
  answer = "accept";
  await queue.flush();
  const events = delivered.flat();
  expect(events.slice(0, 2).map((event) => event.kind)).toEqual(["sessionOpened", "patchOpened"]);
  expect(events).toHaveLength(10_001);

  answer = "refuse";
  session.opened("refused", "open");
  await queue.flush();
  answer = "accept";
  session.opened("later", "open");
  await queue.flush();
  expect(delivered.flat().at(-1)).toMatchObject({ patchId: "later" });
  expect(delivered.flat().some((event) => "patchId" in event && event.patchId === "refused")).toBe(
    false,
  );
});

it("keeps the unsent events across a reload of the page", async () => {
  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  } as unknown as Storage;
  const listeners: (() => void)[] = [];
  const page = {
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
  } as unknown as Pick<Window, "addEventListener">;
  const before = new MeasurementQueue(() => Promise.reject(new Error("offline")));
  before.keepAcrossReloads(() => storage, page);
  const session = new MeasurementSession("source0001", before, () => 1_000);
  await vi.advanceTimersByTimeAsync(0);
  session.opened("note", "open");
  await before.flush();
  for (const listener of listeners) listener();

  const delivered: MeasurementEvent[] = [];
  const after = new MeasurementQueue((events) => {
    delivered.push(...events);
    return Promise.resolve(null);
  });
  after.keepAcrossReloads(() => storage, page);
  await after.flush();
  expect(delivered.map((event) => event.kind)).toEqual(["sessionOpened", "patchOpened"]);
  expect(stored.size).toBe(0);

  // A page whose events the shell took records nothing more, so none stays behind.
  const leaving = new MeasurementQueue(() => Promise.reject(new Error("offline")));
  const reader = new MeasurementSession("source0001", leaving, () => 1_000);
  await vi.advanceTimersByTimeAsync(0);
  await leaving.flush();
  const handed = leaving.retire();
  reader.opened("late", "open");
  expect(JSON.parse(handed ?? "[]")).toHaveLength(1);
  expect(leaving.unsent()).toBeNull();

  // Without usable storage, measurement goes on in memory.
  const denied = (): Storage => {
    throw new DOMException("The storage is disallowed", "SecurityError");
  };
  const memory = new MeasurementQueue(() => Promise.resolve(null));
  expect(() => {
    memory.keepAcrossReloads(denied, page);
  }).not.toThrow();
  const first = delivered[0];
  if (first === undefined) throw new Error("No event was delivered");
  memory.add(first);
  expect(() => {
    for (const listener of listeners) listener();
  }).not.toThrow();
});
