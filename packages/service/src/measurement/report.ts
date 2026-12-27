// The measurement report: the four quantities of docs/directions.md, "Assumptions to validate",
// computed from the records of every writer's measurement log, and the usage summary computed
// from the usage logs. Both are pure functions of the records, so the same records give the same
// report on every computer.

import {
  THRESHOLDS,
  LONG_SESSION_MS,
  type ListingState,
  type MeasurementExport,
  type MeasurementReport,
  type Period,
  type Share,
  type UsageSummary,
} from "@margent/protocol";
import type { MeasurementRecord, UsageRecord } from "../library/storage.js";

/**
 * How long a window can be away from a source before its next session of the source counts as
 * another reading: a reload of the web core after a restart of the service, or reopening a
 * document right after leaving it, continue the reading.
 */
export const SESSION_GAP_MS = 2 * 60 * 1000;

/** The operations of patches that the reader opens: margin notes, glosses, popovers, conversations. */
const OPENABLE = new Set(["marginNote", "gloss", "popover", "conversation"]);

/** A reading: the windows' sessions of one source that follow each other within the gap. */
interface Reading {
  readonly sourceId: string;
  start: number;
  end: number;
  operations: number;
  conversations: number;
  rules: number;
}

/** The computed report, with one row per reading of the period for the export. */
export interface ComputedReport {
  readonly report: MeasurementReport;
  readonly sessions: MeasurementExport["sessions"];
}

/** A window's event, which carries its own ID. */
type WindowRecord = Extract<MeasurementRecord, { readonly id: string }>;

/**
 * The report of a period. Every record is placed in time by `at`, the wall-clock time at which it
 * was observed. The windows' sessions of a source that overlap or follow each other within
 * `SESSION_GAP_MS` form one reading, which belongs to the period it begins in. A window's event
 * that a resent batch recorded again counts once, by its ID.
 */
export function measurementReport(
  allRecords: readonly MeasurementRecord[],
  period: Period,
): ComputedReport {
  const seen = new Set<string>();
  const records = allRecords.filter((record) => {
    if (!("id" in record)) return true;
    if (seen.has(record.id)) return false;
    seen.add(record.id);
    return true;
  });
  const inPeriod = (time: number): boolean =>
    (period.from === null || time >= period.from) && (period.to === null || time < period.to);

  // The source of each window session: the source it opened, or without its opening the source of
  // its earliest event. An event of the session about another source counts nowhere.
  const sourceOf = new Map<string, { sourceId: string; at: number; opened: boolean }>();
  for (const record of records) {
    if (!("id" in record)) continue;
    const opened = record.kind === "sessionOpened";
    const known = sourceOf.get(record.sessionId);
    if (
      known === undefined ||
      (opened && !known.opened) ||
      (opened === known.opened && record.at < known.at)
    )
      sourceOf.set(record.sessionId, { sourceId: record.sourceId, at: record.at, opened });
  }
  // The span of each window session, from the window's own events of its source; a start that the
  // service accepted after the window left does not lengthen the session.
  const spans = new Map<string, { sourceId: string; start: number; end: number }>();
  for (const record of records) {
    if (!("id" in record) || sourceOf.get(record.sessionId)?.sourceId !== record.sourceId) continue;
    const span = spans.get(record.sessionId);
    if (span === undefined)
      spans.set(record.sessionId, { sourceId: record.sourceId, start: record.at, end: record.at });
    else {
      span.start = Math.min(span.start, record.at);
      span.end = Math.max(span.end, record.at);
    }
  }
  // Readings, and the reading of each window session.
  const readingOf = new Map<string, Reading>();
  const readings: Reading[] = [];
  const bySource = new Map<string, [string, { start: number; end: number }][]>();
  for (const [id, span] of spans) {
    const list = bySource.get(span.sourceId) ?? [];
    list.push([id, span]);
    bySource.set(span.sourceId, list);
  }
  for (const [sourceId, list] of bySource) {
    list.sort(([a, x], [b, y]) => x.start - y.start || a.localeCompare(b));
    let current: Reading | undefined;
    for (const [id, span] of list) {
      if (current === undefined || span.start > current.end + SESSION_GAP_MS) {
        current = {
          sourceId,
          start: span.start,
          end: span.end,
          operations: 0,
          conversations: 0,
          rules: 0,
        };
        readings.push(current);
      } else current.end = Math.max(current.end, span.end);
      readingOf.set(id, current);
    }
  }

  const readingIndex = new Map(readings.map((reading, index) => [reading, index]));
  const started = { operations: 0, conversations: 0, rules: 0 };
  const created = new Map<string, { readonly operation: string; readonly at: number }>();
  const reverted = new Set<string>();
  let ready = 0;
  let total = 0;
  for (const record of records) {
    if (record.kind === "started") {
      const counter =
        record.what === "operation"
          ? "operations"
          : record.what === "conversation"
            ? "conversations"
            : "rules";
      if (inPeriod(record.at)) started[counter] += 1;
      // A start counts in the reading of its session only when the reading is of its source.
      const reading = record.sessionId === undefined ? undefined : readingOf.get(record.sessionId);
      if (reading?.sourceId === record.sourceId) reading[counter] += 1;
    } else if (record.kind === "patchCreated") {
      const key = patchKey(record.sourceId, record.patch);
      const earlier = created.get(key);
      if (earlier === undefined || record.at < earlier.at)
        created.set(key, { operation: record.operation, at: record.at });
    } else if (record.kind === "patchReverted") {
      reverted.add(patchKey(record.sourceId, record.patch));
    } else if (record.kind === "readiness" && inPeriod(record.at)) {
      ready += record.ready;
      total += record.total;
    }
  }

  // Displays and openings by patch, each with the start of the reading it happened in.
  const displayed = new Map<string, number[]>();
  const openedIn = new Map<string, number[]>();
  const inspected = new Set<string>();
  const rewriteDisplays = new Set<string>();
  const listings = new Map<string, { readonly at: number; readonly state: ListingState }>();
  for (const record of records) {
    if (!isPatchEvent(record)) continue;
    const reading = readingOf.get(record.sessionId);
    if (reading?.sourceId !== record.sourceId) continue;
    const key = patchKey(record.sourceId, record.patch);
    const display = `${String(readingIndex.get(reading))}/${key}`;
    if (record.kind === "patchDisplayed") {
      push(displayed, key, reading.start);
      if (inPeriod(reading.start) && record.operation === "rewrite" && record.author === "agent")
        rewriteDisplays.add(display);
      if (record.listing !== undefined && inPeriod(record.at)) {
        const latest = listings.get(key);
        if (latest === undefined || record.at >= latest.at)
          listings.set(key, { at: record.at, state: record.listing });
      }
    } else if (record.kind === "patchInspected") {
      inspected.add(display);
    } else {
      push(openedIn, key, reading.start);
    }
  }

  const periodReadings = readings
    .filter((reading) => inPeriod(reading.start))
    .sort((a, b) => a.start - b.start || a.sourceId.localeCompare(b.sourceId));
  const lengths = periodReadings.map((reading) => reading.end - reading.start);
  const long = periodReadings.filter((reading) => reading.end - reading.start >= LONG_SESSION_MS);

  let agentPatches = 0;
  let kept = 0;
  let persisted = 0;
  let again = 0;
  let openable = 0;
  let opened = 0;
  for (const [key, patch] of created) {
    if (!inPeriod(patch.at)) continue;
    if (patch.operation !== "conversation") {
      agentPatches += 1;
      if (!reverted.has(key)) kept += 1;
    }
    persisted += 1;
    const later = (starts: readonly number[] | undefined): boolean =>
      (starts ?? []).some((start) => start > patch.at);
    if (!later(displayed.get(key))) continue;
    again += 1;
    if (!OPENABLE.has(patch.operation)) continue;
    openable += 1;
    if (later(openedIn.get(key))) opened += 1;
  }

  const listingCounts = { pending: 0, verified: 0, failed: 0, unverified: 0 };
  for (const { state } of listings.values()) listingCounts[state] += 1;

  return {
    report: {
      period,
      sessions: { count: periodReadings.length, long: long.length, medianLength: median(lengths) },
      started,
      willingness: {
        sessionsWithStart: share(
          long.filter((reading) => reading.operations + reading.conversations + reading.rules > 0)
            .length,
          long.length,
          THRESHOLDS.sessionsWithStart,
        ),
        patchesKept: share(kept, agentPatches, THRESHOLDS.patchesKept),
      },
      reuse: {
        displayedAgain: share(again, persisted, THRESHOLDS.displayedAgain),
        opened: share(opened, openable, THRESHOLDS.opened),
      },
      accuracy: {
        inspected: share(
          [...rewriteDisplays].filter((display) => inspected.has(display)).length,
          rewriteDisplays.size,
          THRESHOLDS.inspected,
        ),
        listings: listingCounts,
      },
      pace: { ready: share(ready, total, THRESHOLDS.ready) },
    },
    sessions: periodReadings.map((reading) => ({
      length: reading.end - reading.start,
      operations: reading.operations,
      conversations: reading.conversations,
      rules: reading.rules,
    })),
  };
}

function isPatchEvent(
  record: MeasurementRecord,
): record is Extract<WindowRecord, { readonly patch: string }> {
  return "id" in record && "patch" in record;
}

/** Totals the usage records of a period by operation and by source, largest cost first. */
export function usageSummary(
  records: readonly UsageRecord[],
  period: Period,
  title: (sourceId: string) => string | null,
): UsageSummary {
  const zero = () => ({
    calls: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    cost: 0,
  });
  const total = zero();
  const byOperation = new Map<string, ReturnType<typeof zero>>();
  const bySource = new Map<string, ReturnType<typeof zero>>();
  let incompleteVoice = false;
  for (const record of records) {
    if (period.from !== null && record.time < period.from) continue;
    if (period.to !== null && record.time >= period.to) continue;
    if (record.voice?.incomplete) incompleteVoice = true;
    for (const totals of [
      total,
      entry(byOperation, record.operation, zero),
      entry(bySource, record.sourceId, zero),
    ]) {
      totals.calls += 1;
      totals.input += record.input;
      totals.output += record.output;
      totals.cacheRead += record.cacheRead;
      totals.cacheWrite += record.cacheWrite;
      totals.reasoning += record.reasoning ?? 0;
      totals.cost += record.cost;
    }
  }
  const formatTotals = ({ reasoning, ...rest }: ReturnType<typeof zero>) => ({
    ...rest,
    ...(reasoning > 0 ? { reasoning } : {}),
  });
  const order = (a: { cost: number; calls: number }, b: { cost: number; calls: number }) =>
    b.cost - a.cost || b.calls - a.calls;
  return {
    period,
    total: formatTotals(total),
    ...(incompleteVoice && { incompleteVoice: true }),
    byOperation: [...byOperation]
      .map(([operation, totals]) => ({ operation, ...formatTotals(totals) }))
      .sort((a, b) => order(a, b) || a.operation.localeCompare(b.operation)),
    bySource: [...bySource]
      .map(([sourceId, totals]) => ({ sourceId, title: title(sourceId), ...formatTotals(totals) }))
      .sort((a, b) => order(a, b) || a.sourceId.localeCompare(b.sourceId)),
  };
}

function patchKey(sourceId: string, patch: string): string {
  return `${sourceId}/${patch}`;
}

function push(map: Map<string, number[]>, key: string, value: number): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

function entry<Value>(map: Map<string, Value>, key: string, create: () => Value): Value {
  let value = map.get(key);
  if (value === undefined) {
    value = create();
    map.set(key, value);
  }
  return value;
}

function share(
  count: number,
  of: number,
  { threshold, bound }: Pick<Share, "threshold" | "bound">,
): Share {
  return { count, of, threshold, bound };
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}
