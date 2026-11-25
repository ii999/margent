import { termKey } from "@interleaf/protocol";
import { compareStamped } from "./clock.js";
import type { StampedHistoryRecord, StampedProfileRecord } from "./storage.js";

export type HistoryEvent = Extract<StampedHistoryRecord, { sourceId: string }>;
export type Explanation = Extract<HistoryEvent, { kind: "explained" }>;

const HISTORY_LIMIT = 2_000;

function profileId(record: StampedProfileRecord): string {
  return record.kind === "entry" ? record.entry.id : record.id;
}

export function latestProfileRecords(
  records: readonly StampedProfileRecord[],
): ReadonlyMap<string, StampedProfileRecord> {
  const latest = new Map<string, StampedProfileRecord>();
  for (const record of records) {
    const id = profileId(record);
    const previous = latest.get(id);
    if (previous === undefined || compareStamped(record, previous) > 0) latest.set(id, record);
  }
  return latest;
}

export function supersededProfileRecord(
  records: readonly StampedProfileRecord[],
): (record: StampedProfileRecord) => boolean {
  const latest = latestProfileRecords(records);
  return (record) => {
    if (record.kind !== "entry") return false;
    const newest = latest.get(record.entry.id);
    return newest !== undefined && compareStamped(newest, record) > 0;
  };
}

/** Names the records of a history that no read returns. */
export type HistoryErasure = (record: StampedHistoryRecord) => boolean;

/** Names no record. */
export const NOTHING_STALE: HistoryErasure = () => false;

/**
 * The explanations that the profile records make stale. An explanation restates the profile its
 * call received, so it leaves the history when one of those entries is edited or removed:
 *
 * - An explanation that names the entries of its prompt is stale when one of them has since been
 *   removed or holds a later `updatedAt`. An entry that no read record names yet is one whose
 *   records have not arrived from the writer that added it, which leaves the explanation live.
 * - An explanation without them is stale when an edit or a removal of any entry is stamped after
 *   it.
 *
 * Adding an entry leaves every explanation live.
 */
export function staleExplanations(records: readonly StampedProfileRecord[]): HistoryErasure {
  const latest = latestProfileRecords(records);
  let change: StampedProfileRecord | undefined;
  for (const record of latest.values()) {
    const changes =
      record.kind === "entryRemoved" || record.entry.updatedAt > record.entry.createdAt;
    if (changes && (change === undefined || compareStamped(record, change) > 0)) change = record;
  }
  if (change === undefined) return NOTHING_STALE;
  const latestChange = change;
  return (record) => {
    if (record.kind !== "explained") return false;
    if (record.profile === undefined) return compareStamped(latestChange, record) > 0;
    return record.profile.some(({ id, updatedAt }) => {
      const state = latest.get(id);
      return (
        state !== undefined && (state.kind === "entryRemoved" || state.entry.updatedAt > updatedAt)
      );
    });
  };
}

function historyIsErased(
  records: readonly StampedHistoryRecord[],
  stale: HistoryErasure,
): (event: HistoryEvent) => boolean {
  const removed = new Set<string>();
  let cleared: StampedHistoryRecord | undefined;
  for (const record of records) {
    if (record.kind === "removed") removed.add(record.id);
    if (record.kind === "cleared" && (cleared === undefined || compareStamped(record, cleared) > 0))
      cleared = record;
  }
  return (event) =>
    removed.has(event.id) ||
    (cleared !== undefined && compareStamped(event, cleared) < 0) ||
    stale(event);
}

export function liveHistoryRecords(
  records: readonly StampedHistoryRecord[],
  stale: HistoryErasure = NOTHING_STALE,
): HistoryEvent[] {
  const erased = historyIsErased(records, stale);
  return records
    .filter((record): record is HistoryEvent => "sourceId" in record && !erased(record))
    .sort((a, b) => compareStamped(b, a));
}

/**
 * The records that leave a writer's history log: erased ones, stale explanations, and the writer's
 * events beyond the newest `HISTORY_LIMIT`.
 */
export function supersededHistoryRecord(
  records: readonly StampedHistoryRecord[],
  writer: string,
  stale: HistoryErasure = NOTHING_STALE,
): HistoryErasure {
  const erased = historyIsErased(records, stale);
  const own = records.filter(
    (record): record is HistoryEvent =>
      "sourceId" in record && record.writer === writer && !erased(record),
  );
  const cutoff =
    own.length > HISTORY_LIMIT
      ? own.sort((a, b) => compareStamped(b, a))[HISTORY_LIMIT - 1]
      : undefined;
  return (record) =>
    "sourceId" in record &&
    (erased(record) || (cutoff !== undefined && compareStamped(record, cutoff) < 0));
}

/** How the reader met a term's glosses: passes since the last opening, and whether ever opened. */
export interface GlossMeeting {
  readonly passed: number;
  readonly opened: boolean;
}

/** The reader's gloss history by term key, from the history's events in any order. */
export function glossMeetings(history: readonly HistoryEvent[]): Map<string, GlossMeeting> {
  const meetings = new Map<string, GlossMeeting>();
  const glosses = history
    .filter((event): event is Extract<HistoryEvent, { kind: "gloss" }> => event.kind === "gloss")
    .sort(compareStamped);
  for (const event of glosses) {
    const key = termKey(event.term);
    const known = meetings.get(key) ?? { passed: 0, opened: false };
    meetings.set(
      key,
      event.outcome === "opened"
        ? { passed: 0, opened: true }
        : { passed: known.passed + 1, opened: known.opened },
    );
  }
  return meetings;
}
