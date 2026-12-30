import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Patch } from "@margent/document";
import { LONG_SESSION_MS, type MeasurementEvent } from "@margent/protocol";
import { Documents } from "../documents.js";
import { HybridClock } from "../library/clock.js";
import { FileStorage } from "../library/file-storage.js";
import { Installation } from "../library/installation.js";
import { Library } from "../library/library.js";
import { measurementKey } from "../library/ids.js";
import type { MeasurementRecord } from "../library/storage.js";
import { Measurement, transactionMeasurements } from "./measurement.js";
import { measurementReport, usageSummary } from "./report.js";

const MINUTE = 60 * 1000;
const SOURCE = "aaaaaaaaaa";
const WRITER = "wwwwwwwwww";
const SESSION_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_2 = "22222222-2222-4222-8222-222222222222";
const SESSION_3 = "33333333-3333-4333-8333-333333333333";

let stamp = 0;
function at(time: number, record: Record<string, unknown>): MeasurementRecord {
  stamp += 1;
  return { time, counter: stamp, writer: WRITER, at: time, ...record } as MeasurementRecord;
}
/** A window's event, with an ID of its own. */
function seen(time: number, record: Record<string, unknown>): MeasurementRecord {
  return at(time, { id: eventId(), ...record });
}
let events = 0;
function eventId(): string {
  events += 1;
  return `00000000-0000-4000-8000-${String(events).padStart(12, "0")}`;
}
function session(id: string, from: number, to: number): MeasurementRecord[] {
  const records = [seen(from, { kind: "sessionOpened", sessionId: id, sourceId: SOURCE })];
  for (let time = from + MINUTE; time < to; time += MINUTE)
    records.push(seen(time, { kind: "sessionActive", sessionId: id, sourceId: SOURCE }));
  records.push(seen(to, { kind: "sessionClosed", sessionId: id, sourceId: SOURCE }));
  return records;
}
function shown(id: string, time: number, patch: string, extra: Record<string, unknown> = {}) {
  return seen(time, {
    kind: "patchDisplayed",
    sessionId: id,
    sourceId: SOURCE,
    patch,
    operation: "rewrite",
    author: "agent",
    at: time,
    ...extra,
  });
}

describe("the measurement report", () => {
  it("computes the four quantities with their thresholds", () => {
    const day = 1_000_000_000;
    const records: MeasurementRecord[] = [
      // A long session in which the reader starts an operation, and a short one without a start.
      ...session(SESSION_1, day, day + LONG_SESSION_MS + MINUTE),
      at(day + 2 * MINUTE, {
        kind: "started",
        sessionId: SESSION_1,
        sourceId: SOURCE,
        what: "operation",
        action: "meaning",
      }),
      ...session(SESSION_2, day + 60 * MINUTE, day + 65 * MINUTE),
      // A later long session without any start.
      ...session(SESSION_3, day + 120 * MINUTE, day + 120 * MINUTE + LONG_SESSION_MS),
      // Three agent patches created in the first session; one is switched off.
      at(day + 3 * MINUTE, {
        kind: "patchCreated",
        sourceId: SOURCE,
        patch: "r1",
        operation: "rewrite",
        listing: false,
      }),
      at(day + 3 * MINUTE, {
        kind: "patchCreated",
        sourceId: SOURCE,
        patch: "n1",
        operation: "marginNote",
        listing: false,
      }),
      at(day + 3 * MINUTE, {
        kind: "patchCreated",
        sourceId: SOURCE,
        patch: "l1",
        operation: "rewrite",
        listing: true,
      }),
      at(day + 4 * MINUTE, {
        kind: "patchReverted",
        sourceId: SOURCE,
        patch: "l1",
        how: "switchedOff",
      }),
      // The rewrite and the note are displayed again in the second session, and the note is
      // opened there. The rewrite is peeked at in the first session only.
      shown(SESSION_1, day + 3 * MINUTE, "r1"),
      shown(SESSION_1, day + 3 * MINUTE, "l1", { listing: "pending" }),
      shown(SESSION_1, day + 5 * MINUTE, "l1", { listing: "verified" }),
      seen(day + 4 * MINUTE, {
        kind: "patchInspected",
        sessionId: SESSION_1,
        sourceId: SOURCE,
        patch: "r1",
        how: "peek",
        at: day + 4 * MINUTE,
      }),
      shown(SESSION_2, day + 61 * MINUTE, "r1"),
      shown(SESSION_2, day + 61 * MINUTE, "n1", { operation: "marginNote" }),
      seen(day + 62 * MINUTE, {
        kind: "patchOpened",
        sessionId: SESSION_2,
        sourceId: SOURCE,
        patch: "n1",
        how: "open",
        at: day + 62 * MINUTE,
      }),
      at(day + 9 * MINUTE, {
        kind: "readiness",
        sourceId: SOURCE,
        versionId: "vvvvvvvvvv",
        ready: 19,
        total: 20,
      }),
    ];
    const { report, sessions } = measurementReport(records, { from: null, to: null });
    expect(report.sessions).toEqual({
      count: 3,
      long: 2,
      medianLength: LONG_SESSION_MS,
    });
    expect(report.started).toEqual({ operations: 1, conversations: 0, rules: 0 });
    expect(report.willingness.sessionsWithStart).toEqual({
      count: 1,
      of: 2,
      threshold: 0.5,
      bound: "atLeast",
    });
    expect(report.willingness.patchesKept).toMatchObject({ count: 2, of: 3 });
    expect(report.reuse.displayedAgain).toMatchObject({ count: 2, of: 3, threshold: 0.3 });
    expect(report.reuse.opened).toMatchObject({ count: 1, of: 1 });
    // Three rewrite displays (r1 twice, l1 once); r1 was peeked at in one of them.
    expect(report.accuracy.inspected).toMatchObject({ count: 1, of: 3, bound: "atMost" });
    expect(report.accuracy.listings).toEqual({ pending: 0, verified: 1, failed: 0, unverified: 0 });
    expect(report.pace.ready).toMatchObject({ count: 19, of: 20, threshold: 0.95 });
    expect(sessions).toEqual([
      { length: LONG_SESSION_MS + MINUTE, operations: 1, conversations: 0, rules: 0 },
      { length: 5 * MINUTE, operations: 0, conversations: 0, rules: 0 },
      { length: LONG_SESSION_MS, operations: 0, conversations: 0, rules: 0 },
    ]);

    // A period that holds only the second session.
    const later = measurementReport(records, { from: day + 30 * MINUTE, to: day + 90 * MINUTE });
    expect(later.report.sessions.count).toBe(1);
    expect(later.report.willingness.patchesKept.of).toBe(0);
    expect(later.report.pace.ready.of).toBe(0);
  });

  it("joins a source's sessions that follow within two minutes and credits starts by session", () => {
    const day = 2_000_000_000;
    const rule = { kind: "started", sessionId: SESSION_2, sourceId: SOURCE, what: "rule" };
    const records: MeasurementRecord[] = [
      // A reload after a restart of the service: two sessions six minutes each, one minute apart.
      ...session(SESSION_1, day, day + 6 * MINUTE),
      ...session(SESSION_2, day + 7 * MINUTE, day + 13 * MINUTE),
      // Two rules of the second session, accepted in the same millisecond, both count.
      at(day + 7 * MINUTE + 1000, rule),
      at(day + 7 * MINUTE + 1000, rule),
      // A start that names no session counts in the period, in no reading, and so does one that
      // names a session of another source.
      at(day + 8 * MINUTE, { kind: "started", sourceId: SOURCE, what: "operation" }),
      at(day + 8 * MINUTE, { ...rule, sourceId: "bbbbbbbbbb" }),
      // A window event of another source under the first session's ID neither lengthens that
      // reading nor counts, whether it comes before or after the session's own events.
      shown(SESSION_1, day - 30 * MINUTE, "x1", { sourceId: "bbbbbbbbbb" }),
      shown(SESSION_1, day + 20 * MINUTE, "x2", { sourceId: "bbbbbbbbbb" }),
      // A start the service accepted after the window left does not lengthen the reading.
      at(day + 20 * MINUTE, rule),
      // A later reading of the same source.
      ...session(SESSION_3, day + 30 * MINUTE, day + 31 * MINUTE),
      // A listing first shown pending and later verified, while it stayed in view.
      shown(SESSION_1, day + MINUTE, "l1", { listing: "pending" }),
      shown(SESSION_1, day + 2 * MINUTE, "l1", { listing: "verified" }),
    ];
    const { report, sessions } = measurementReport(records, { from: null, to: null });
    expect(report.sessions).toMatchObject({ count: 2, long: 1 });
    expect(report.started).toEqual({ operations: 1, conversations: 0, rules: 4 });
    expect(report.willingness.sessionsWithStart).toMatchObject({ count: 1, of: 1 });
    expect(sessions.map(({ length, rules }) => [length, rules])).toEqual([
      [13 * MINUTE, 3],
      [MINUTE, 0],
    ]);
    expect(report.accuracy.listings.verified).toBe(1);
    // A period that begins after the listing turned verified counts no listing.
    const later = measurementReport(records, { from: day + 3 * MINUTE, to: null });
    expect(later.report.accuracy.listings).toEqual({
      pending: 0,
      verified: 0,
      failed: 0,
      unverified: 0,
    });
  });

  it("totals usage by operation and by source", () => {
    const usage = (operation: string, sourceId: string, cost: number, time = 10) => ({
      time,
      counter: 0,
      writer: WRITER,
      kind: "usage" as const,
      provider: "p",
      model: "m",
      operation,
      sourceId,
      input: 100,
      output: 10,
      cacheRead: 1,
      cacheWrite: 2,
      cost,
    });
    const summary = usageSummary(
      [
        usage("meaning", SOURCE, 0.5),
        usage("rule", SOURCE, 1),
        usage("rule", "bbbbbbbbbb", 2),
        usage("rule", SOURCE, 9, 100),
      ],
      { from: null, to: 50 },
      (sourceId) => (sourceId === SOURCE ? "Kept" : null),
    );
    expect(summary.total).toMatchObject({ calls: 3, input: 300, cost: 3.5 });
    expect(summary.byOperation.map(({ operation, cost }) => [operation, cost])).toEqual([
      ["rule", 3],
      ["meaning", 0.5],
    ]);
    expect(summary.bySource.map(({ title, calls }) => [title, calls])).toEqual([
      [null, 1],
      ["Kept", 2],
    ]);
  });

  it("totals optional reasoning tokens and omits reasoning when none were reported", () => {
    const base = {
      counter: 0,
      writer: WRITER,
      kind: "usage" as const,
      provider: "p",
      model: "m",
      sourceId: SOURCE,
      input: 100,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0.1,
    };
    const summary = usageSummary(
      [
        { ...base, time: 10, operation: "meaning", reasoning: 150 },
        { ...base, time: 20, operation: "meaning" },
        { ...base, time: 30, operation: "paraphrase" },
      ],
      { from: null, to: null },
      () => "Book",
    );
    expect(summary.total.reasoning).toBe(150);
    expect(summary.byOperation.find((row) => row.operation === "meaning")?.reasoning).toBe(150);
    expect(
      summary.byOperation.find((row) => row.operation === "paraphrase")?.reasoning,
    ).toBeUndefined();
    expect(summary.bySource[0]?.reasoning).toBe(150);
  });
});

describe("recording measurements", () => {
  let folder: string;
  let installation: Installation;
  let library: Library;
  let documents: Documents;
  let sourceId: string;
  let versionId: string;
  const agentPatch: Patch = {
    id: "agent-note",
    author: "agent",
    trigger: { kind: "readerAction" },
    anchor: { blockId: "paragraph", quote: "Source paragraph." },
    enabled: true,
    pinned: false,
    createdAt: 1,
    kind: "annotation",
    operation: "marginNote",
    note: [{ id: "body", type: "paragraph", content: [{ type: "text", text: "Secret answer" }] }],
  };

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "margent-measurement-"));
    installation = await Installation.open(folder);
    const storage = new FileStorage(installation.settings.library, installation.writerId);
    await storage.initialize();
    library = new Library({ storage, installation, clock: new HybridClock() });
    const input = join(folder, "source.txt");
    await writeFile(input, "Source paragraph.\n\nAnother paragraph.");
    const imported = await library.import({ kind: "path", path: input });
    if (!imported.ok) throw new Error("Fixture import failed.");
    sourceId = imported.source.id;
    versionId = imported.source.versionId;
    documents = new Documents(library, () => undefined);
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("records agent patches, the reader's reverts, and window events, and exports no IDs", async () => {
    await documents.commit(sourceId, {
      versionId,
      transactionId: "agent",
      transaction: { operations: [{ type: "add", patch: agentPatch }] },
    });
    // A reader's own note is neither created by the agent nor reverted.
    await documents.submit(sourceId, {
      versionId,
      transactionId: "reader",
      transaction: {
        operations: [
          { type: "add", patch: { ...agentPatch, id: "own", author: "reader" } },
          { type: "setEnabled", patchId: agentPatch.id, enabled: false },
        ],
      },
    });
    const now = Date.now();
    const sessionId = "44444444-4444-4444-8444-444444444444";
    const events: MeasurementEvent[] = [
      { kind: "sessionOpened", id: eventId(), sessionId, sourceId, at: now - 15 * MINUTE },
      {
        kind: "patchDisplayed",
        id: eventId(),
        sessionId,
        sourceId,
        patchId: agentPatch.id,
        operation: "marginNote",
        author: "agent",
        at: now - 14 * MINUTE,
      },
      { kind: "sessionClosed", id: eventId(), sessionId, sourceId, at: now },
      // Dated two days ahead, so it cannot be placed in a period.
      {
        kind: "sessionActive",
        id: eventId(),
        sessionId,
        sourceId,
        at: now + 2 * 24 * 60 * MINUTE,
      },
    ];
    const log = vi.fn();
    const measurement = new Measurement({ library, installation, log, application: "1.2.3" });
    await measurement.record(events);
    expect(log).toHaveBeenCalledOnce();

    await vi.waitFor(async () => {
      const kinds = (await library.readMeasurements()).map((record) => record.kind);
      expect(kinds.sort()).toEqual([
        "patchCreated",
        "patchDisplayed",
        "patchReverted",
        "sessionClosed",
        "sessionOpened",
      ]);
    });
    const records = await library.readMeasurements();
    expect(records.find((record) => record.kind === "patchReverted")).toMatchObject({
      sourceId,
      patch: measurementKey(sourceId, agentPatch.id),
      how: "switchedOff",
    });
    // Window events name the patch by the same key.
    expect(records.find((record) => record.kind === "patchDisplayed")).toMatchObject({
      patch: measurementKey(sourceId, agentPatch.id),
    });

    // Another writer's log is read with this writer's; a line of an unknown kind is left out.
    const other = join(installation.settings.library, "measurements", "oooooooooo.jsonl");
    await mkdir(join(installation.settings.library, "measurements"), { recursive: true });
    await appendFile(
      other,
      [
        JSON.stringify({
          time: now - MINUTE,
          counter: 0,
          writer: "oooooooooo",
          at: now - MINUTE,
          kind: "started",
          sessionId,
          sourceId,
          what: "rule",
        }),
        JSON.stringify({ time: now, counter: 1, writer: "oooooooooo", kind: "futureKind" }),
        // A known kind with a field the format does not have is not read either.
        JSON.stringify({
          time: now,
          counter: 2,
          writer: "oooooooooo",
          at: now,
          kind: "started",
          sessionId,
          sourceId,
          what: "rule",
          note: "text",
        }),
        "",
      ].join("\n"),
    );

    const report = await measurement.report({ from: null, to: null });
    expect(report.sessions).toMatchObject({ count: 1, long: 1 });
    expect(report.started.rules).toBe(1);
    expect(report.willingness.sessionsWithStart).toMatchObject({ count: 1, of: 1 });
    expect(report.willingness.patchesKept).toMatchObject({ count: 0, of: 1 });

    const exported = await measurement.export({ from: null, to: null });
    expect(exported).toMatchObject({
      format: "margent-measurements/1",
      application: "1.2.3",
      sessions: [{ operations: 0, conversations: 0, rules: 1 }],
    });
    expect(exported.installation).toBe(await installation.measurementId());
    const text = JSON.stringify(exported);
    for (const secret of [
      sourceId,
      versionId,
      agentPatch.id,
      sessionId,
      installation.writerId,
      "Secret",
    ])
      expect(text).not.toContain(secret);
  });

  it("counts an agent patch that a client's transaction saves, such as a pinned popover", () => {
    const popover = { ...agentPatch, id: "pinned" };
    const own = { ...agentPatch, id: "own", author: "reader" as const };
    const passing = { ...agentPatch, id: "passing" };
    expect(
      transactionMeasurements(
        sourceId,
        { patches: [agentPatch] },
        {
          operations: [
            { type: "add", patch: popover },
            { type: "add", patch: own },
            { type: "add", patch: passing },
            { type: "remove", patchId: passing.id },
            { type: "replace", patch: { ...agentPatch, createdAt: 2 }, expected: agentPatch },
          ],
        },
        true,
      ),
    ).toEqual([
      {
        kind: "patchCreated",
        sourceId,
        patch: measurementKey(sourceId, popover.id),
        operation: popover.operation,
        listing: false,
      },
    ]);
  });

  it("counts a patch that a client's transaction reverts once, by its state after the transaction", () => {
    const off = { ...agentPatch, id: "off", enabled: false };
    const layer = { patches: [agentPatch, off] };
    expect(
      transactionMeasurements(
        sourceId,
        layer,
        {
          operations: [
            { type: "setEnabled", patchId: agentPatch.id, enabled: false },
            { type: "remove", patchId: agentPatch.id },
            { type: "setEnabled", patchId: off.id, enabled: true },
            { type: "setEnabled", patchId: off.id, enabled: false },
          ],
        },
        true,
      ),
    ).toEqual([
      {
        kind: "patchReverted",
        sourceId,
        patch: measurementKey(sourceId, agentPatch.id),
        how: "removed",
      },
    ]);
  });

  it("names sources in the usage summary while they are in the library", async () => {
    const call = {
      provider: "p",
      model: "m",
      input: 5,
      output: 6,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0.25,
    };
    await library.recordUsage(call, "meaning", sourceId);
    await library.recordUsage(call, "scan", "zzzzzzzzzz");
    const summary = await new Measurement({ library, installation, log: () => undefined }).usage({
      from: null,
      to: null,
    });
    expect(summary.total).toMatchObject({ calls: 2, cost: 0.5 });
    expect(summary.bySource.map(({ sourceId: id, title }) => [id, title])).toEqual([
      [sourceId, "source"],
      ["zzzzzzzzzz", null],
    ]);
  });
});
