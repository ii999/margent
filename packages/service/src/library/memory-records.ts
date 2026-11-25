import { termKey } from "@interleaf/protocol";
import { compareStamped, type Stamped } from "./clock.js";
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

/**
 * The entry records that profile compaction drops: those a later record of the same entry
 * supersedes. Removal records stay, because `staleExplanations` reads every removal of an entry.
 */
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

/** A revision of a profile entry: its ID and the stamp of the record that gave its category and text. */
export interface ProfileRevision {
  readonly id: string;
  readonly revision: Stamped;
}

/** The revision that an entry record carries: the earlier record it names, or the record itself. */
export function entryRevision(record: Extract<StampedProfileRecord, { kind: "entry" }>): Stamped {
  return record.revision ?? { time: record.time, counter: record.counter, writer: record.writer };
}

/** What a new explanation depends on, as its history record names it. */
export interface ExplanationDependencies {
  readonly profile: ProfileRevision[];
  readonly anyChangeAfter?: Stamped;
}

/**
 * What a new explanation depends on: the revisions of the profile in its prompt, and what the
 * earlier explanations whose bodies its prompt holds depend on, because the new explanation can
 * repeat their text. An earlier explanation recorded without revisions depends on every entry
 * stamped before it, which the earliest such stamp carries forward.
 */
export function explanationDependencies(
  profile: readonly ProfileRevision[],
  earlier: readonly Explanation[],
): ExplanationDependencies {
  const revisions = new Map<string, ProfileRevision>();
  let anyChangeAfter: Stamped | undefined;
  for (const event of earlier) {
    const cutoff =
      event.profile === undefined
        ? { time: event.time, counter: event.counter, writer: event.writer }
        : event.anyChangeAfter;
    if (
      cutoff !== undefined &&
      (anyChangeAfter === undefined || compareStamped(cutoff, anyChangeAfter) < 0)
    )
      anyChangeAfter = cutoff;
  }
  for (const dependency of [...profile, ...earlier.flatMap((event) => event.profile ?? [])]) {
    const { id, revision } = dependency;
    revisions.set(
      JSON.stringify([id, revision.time, revision.counter, revision.writer]),
      dependency,
    );
  }
  return {
    profile: [...revisions.values()],
    ...(anyChangeAfter === undefined ? {} : { anyChangeAfter }),
  };
}

/**
 * The explanations that the profile records make stale. An explanation can restate the profile
 * entries it depends on, so it leaves the history when one of them is edited or removed:
 *
 * - An explanation that names the revisions it depends on is stale when a removal record of one of
 *   those entries orders after the named revision, whatever record follows the removal, or when
 *   the latest record of the entry orders after the named revision and gives it another revision.
 *   An entry whose named revision has not arrived yet, or that no read record names, leaves the
 *   explanation live. Profile compaction keeps every removal record, so the removal stays known.
 * - An explanation without them, and one that names an `anyChangeAfter` stamp, is stale when the
 *   revision of an edit, or a removal, of any entry is stamped after it or after that stamp. An
 *   entry record whose `updatedAt` is later than its `createdAt` holds an edit.
 *
 * Adding an entry, and saving an inferred entry unchanged, leave every explanation live.
 */
export function staleExplanations(records: readonly StampedProfileRecord[]): HistoryErasure {
  const latest = latestProfileRecords(records);
  const removals = new Map<string, Stamped>();
  let change: Stamped | undefined;
  const changedAt = (stamp: Stamped) => {
    if (change === undefined || compareStamped(stamp, change) > 0) change = stamp;
  };
  for (const record of records) {
    if (record.kind !== "entryRemoved") continue;
    const removal = removals.get(record.id);
    if (removal === undefined || compareStamped(record, removal) > 0)
      removals.set(record.id, record);
    changedAt(record);
  }
  for (const record of latest.values()) {
    if (record.kind === "entry" && record.entry.updatedAt > record.entry.createdAt)
      changedAt(entryRevision(record));
  }
  if (change === undefined) return NOTHING_STALE;
  const latestChange: Stamped = change;
  return (record) => {
    if (record.kind !== "explained") return false;
    if (record.profile === undefined) return compareStamped(latestChange, record) > 0;
    if (
      record.anyChangeAfter !== undefined &&
      compareStamped(latestChange, record.anyChangeAfter) > 0
    )
      return true;
    return record.profile.some(({ id, revision }) => {
      const removal = removals.get(id);
      if (removal !== undefined && compareStamped(removal, revision) > 0) return true;
      const state = latest.get(id);
      return (
        state?.kind === "entry" &&
        compareStamped(state, revision) > 0 &&
        compareStamped(entryRevision(state), revision) !== 0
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
