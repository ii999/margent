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
} from "@interleaf/protocol";
import type { MeasurementRecord, UsageRecord } from "../library/storage.js";

/**
 * How often a window reports that a session is still active. A start that follows the last report
 * of a session by up to this long still belongs to it.
 */
export const SESSION_ACTIVE_INTERVAL_MS = 60 * 1000;

/** The operations of patches that the reader opens: margin notes, glosses, popovers, conversations. */
const OPENABLE = new Set(["marginNote", "gloss", "popover", "conversation"]);

interface Session {
  readonly id: string;
  readonly sourceId: string;
  start: number;
  end: number;
  operations: number;
  conversations: number;
  rules: number;
}

/** The computed report, with one row per session of the period for the export. */
export interface ComputedReport {
  readonly report: MeasurementReport;
  readonly sessions: MeasurementExport["sessions"];
}

export function measurementReport(
  records: readonly MeasurementRecord[],
  period: Period,
): ComputedReport {
  const inPeriod = (time: number): boolean =>
    (period.from === null || time >= period.from) && (period.to === null || time < period.to);

  const sessions = new Map<string, Session>();
  for (const record of records) {
    if (
      record.kind !== "sessionOpened" &&
      record.kind !== "sessionActive" &&
      record.kind !== "sessionClosed" &&
      record.kind !== "patchDisplayed" &&
      record.kind !== "patchInspected" &&
      record.kind !== "patchOpened"
    )
      continue;
    const session = sessions.get(record.sessionId);
    if (session === undefined) {
      sessions.set(record.sessionId, {
        id: record.sessionId,
        sourceId: record.sourceId,
        start: record.at,
        end: record.at,
        operations: 0,
        conversations: 0,
        rules: 0,
      });
    } else {
      session.start = Math.min(session.start, record.at);
      session.end = Math.max(session.end, record.at);
    }
  }
  const sessionsBySource = new Map<string, Session[]>();
  for (const session of sessions.values()) {
    const list = sessionsBySource.get(session.sourceId) ?? [];
    list.push(session);
    sessionsBySource.set(session.sourceId, list);
  }

  const started = { operations: 0, conversations: 0, rules: 0 };
  const created = new Map<string, { readonly operation: string; readonly time: number }>();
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
      if (inPeriod(record.time)) started[counter] += 1;
      for (const session of sessionsBySource.get(record.sourceId) ?? []) {
        if (record.time >= session.start && record.time <= session.end + SESSION_ACTIVE_INTERVAL_MS)
          session[counter] += 1;
      }
    } else if (record.kind === "patchCreated") {
      const key = patchKey(record.sourceId, record.patchId);
      const earlier = created.get(key);
      if (earlier === undefined || record.time < earlier.time)
        created.set(key, { operation: record.operation, time: record.time });
    } else if (record.kind === "patchReverted") {
      reverted.add(patchKey(record.sourceId, record.patchId));
    } else if (record.kind === "readiness" && inPeriod(record.time)) {
      ready += record.ready;
      total += record.total;
    }
  }

  // Displays and openings by patch, each with the start of the session it happened in.
  const displayed = new Map<string, number[]>();
  const openedIn = new Map<string, number[]>();
  const inspected = new Set<string>();
  const rewriteDisplays = new Set<string>();
  const listings = new Map<string, { readonly at: number; readonly state: ListingState }>();
  for (const record of records) {
    if (
      record.kind !== "patchDisplayed" &&
      record.kind !== "patchInspected" &&
      record.kind !== "patchOpened"
    )
      continue;
    const session = sessions.get(record.sessionId);
    if (session === undefined) continue;
    const key = patchKey(record.sourceId, record.patchId);
    const display = `${record.sessionId}/${key}`;
    if (record.kind === "patchDisplayed") {
      push(displayed, key, session.start);
      if (!inPeriod(session.start)) continue;
      if (record.operation === "rewrite" && record.author === "agent") rewriteDisplays.add(display);
      if (record.listing !== undefined) {
        const latest = listings.get(key);
        if (latest === undefined || record.at >= latest.at)
          listings.set(key, { at: record.at, state: record.listing });
      }
    } else if (record.kind === "patchInspected") {
      inspected.add(display);
    } else {
      push(openedIn, key, session.start);
    }
  }

  const periodSessions = [...sessions.values()]
    .filter((session) => inPeriod(session.start))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const lengths = periodSessions.map((session) => session.end - session.start);
  const long = periodSessions.filter((session) => session.end - session.start >= LONG_SESSION_MS);

  let agentPatches = 0;
  let kept = 0;
  let persisted = 0;
  let again = 0;
  let openable = 0;
  let opened = 0;
  for (const [key, patch] of created) {
    if (!inPeriod(patch.time)) continue;
    if (patch.operation !== "conversation") {
      agentPatches += 1;
      if (!reverted.has(key)) kept += 1;
    }
    persisted += 1;
    const later = (starts: readonly number[] | undefined): boolean =>
      (starts ?? []).some((start) => start > patch.time);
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
      sessions: {
        count: periodSessions.length,
        long: long.length,
        medianLength: median(lengths),
      },
      started,
      willingness: {
        sessionsWithStart: share(
          long.filter((session) => session.operations + session.conversations + session.rules > 0)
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
    sessions: periodSessions.map((session) => ({
      length: session.end - session.start,
      operations: session.operations,
      conversations: session.conversations,
      rules: session.rules,
    })),
  };
}

/** Totals the usage records of a period by operation and by source, largest cost first. */
export function usageSummary(
  records: readonly UsageRecord[],
  period: Period,
  title: (sourceId: string) => string | null,
): UsageSummary {
  const zero = () => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
  const total = zero();
  const byOperation = new Map<string, ReturnType<typeof zero>>();
  const bySource = new Map<string, ReturnType<typeof zero>>();
  for (const record of records) {
    if (period.from !== null && record.time < period.from) continue;
    if (period.to !== null && record.time >= period.to) continue;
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
      totals.cost += record.cost;
    }
  }
  const order = (a: { cost: number; calls: number }, b: { cost: number; calls: number }) =>
    b.cost - a.cost || b.calls - a.calls;
  return {
    period,
    total,
    byOperation: [...byOperation]
      .map(([operation, totals]) => ({ operation, ...totals }))
      .sort((a, b) => order(a, b) || a.operation.localeCompare(b.operation)),
    bySource: [...bySource]
      .map(([sourceId, totals]) => ({ sourceId, title: title(sourceId), ...totals }))
      .sort((a, b) => order(a, b) || a.sourceId.localeCompare(b.sourceId)),
  };
}

function patchKey(sourceId: string, patchId: string): string {
  return `${sourceId}/${patchId}`;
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
