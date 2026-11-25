import { termKey } from "@interleaf/protocol";
import { compareStamped, type Stamped } from "./clock.js";
import type { StampedHistoryRecord, StampedProfileRecord } from "./storage.js";

export type HistoryEvent = Extract<StampedHistoryRecord, { sourceId: string }>;
export type Explanation = Extract<HistoryEvent, { kind: "explained" }>;

const HISTORY_LIMIT = 2_000;

type EntryRecord = Extract<StampedProfileRecord, { kind: "entry" }>;

function profileId(record: StampedProfileRecord): string {
  return record.kind === "entry" ? record.entry.id : record.id;
}

/** What the records of one profile entry establish. */
export interface ProfileEntryState {
  /**
   * The record that gives the entry's current state: of the entry records with the latest
   * revision, the one stamped last, so a confirmation applies only to the revision it names.
   * Absent when the entry is removed.
   */
  readonly current?: EntryRecord;
  /** The entry record that ranks highest, which is `current` unless the entry is removed. */
  readonly latest?: EntryRecord;
  /** The latest revision that any record of the entry carries. */
  readonly revision?: Stamped;
  /** The latest removal record of the entry. */
  readonly removal?: Stamped;
  /** The latest record of the entry of any kind, which a new record of it orders after. */
  readonly last: Stamped;
}

/** Orders entry records by their revision, and records of one revision by their own stamp. */
function compareEntryRecords(a: EntryRecord, b: EntryRecord): number {
  return compareStamped(entryRevision(a), entryRevision(b)) || compareStamped(a, b);
}

/**
 * The state of every profile entry that the records name. An entry is removed when its latest
 * removal orders after its latest revision; a confirmation, which keeps an earlier revision, never
 * outranks an edit or a removal.
 */
export function profileEntryStates(
  records: readonly StampedProfileRecord[],
): ReadonlyMap<string, ProfileEntryState> {
  const top = new Map<string, { entry?: EntryRecord; removal?: Stamped; last: Stamped }>();
  for (const record of records) {
    const id = profileId(record);
    const known = top.get(id) ?? { last: record };
    if (compareStamped(record, known.last) > 0) known.last = record;
    if (record.kind === "entryRemoved") {
      if (known.removal === undefined || compareStamped(record, known.removal) > 0)
        known.removal = record;
    } else if (known.entry === undefined || compareEntryRecords(record, known.entry) > 0) {
      known.entry = record;
    }
    top.set(id, known);
  }
  const states = new Map<string, ProfileEntryState>();
  for (const [id, { entry, removal, last }] of top) {
    const revision = entry === undefined ? undefined : entryRevision(entry);
    const removed =
      revision === undefined || (removal !== undefined && compareStamped(removal, revision) > 0);
    states.set(id, {
      ...(removed ? {} : { current: entry }),
      ...(entry === undefined ? {} : { latest: entry }),
      ...(revision === undefined ? {} : { revision }),
      ...(removal === undefined ? {} : { removal }),
      last,
    });
  }
  return states;
}

/**
 * The records that profile compaction drops: an entry record that a known entry record of the same
 * entry outranks, or whose revision a known removal orders after. Removal records stay, because a
 * removal decides against every revision it orders after. The rewrite applies this to the log as
 * it reads it again, so a record that the given records do not hold, or that outranks all of them,
 * stays.
 */
export function supersededProfileRecord(
  records: readonly StampedProfileRecord[],
): (record: StampedProfileRecord) => boolean {
  const states = profileEntryStates(records);
  return (record) => {
    if (record.kind !== "entry") return false;
    const state = states.get(record.entry.id);
    if (state === undefined) return false;
    return (
      (state.removal !== undefined && compareStamped(state.removal, entryRevision(record)) > 0) ||
      (state.latest !== undefined && compareEntryRecords(state.latest, record) > 0)
    );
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
export function entryRevision(record: EntryRecord): Stamped {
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
 * - An explanation that names the revisions it depends on is stale when the latest removal, or the
 *   latest revision, of one of those entries orders after the named revision. An entry whose named
 *   revision has not arrived yet, or that no read record names, leaves the explanation live.
 *   Confirmations keep an earlier revision and so never make an explanation stale.
 * - An explanation without them, and one that names an `anyChangeAfter` stamp, is stale when the
 *   revision of an edit, or a removal, of any entry is stamped after it or after that stamp. An
 *   entry record whose `updatedAt` is later than its `createdAt` holds an edit.
 *
 * Adding an entry, and saving an inferred entry unchanged, leave every explanation live.
 */
export function staleExplanations(records: readonly StampedProfileRecord[]): HistoryErasure {
  const states = profileEntryStates(records);
  let change: Stamped | undefined;
  const changedAt = (stamp: Stamped | undefined) => {
    if (stamp !== undefined && (change === undefined || compareStamped(stamp, change) > 0))
      change = stamp;
  };
  for (const record of records) {
    if (record.kind === "entryRemoved") changedAt(record);
    else if (record.entry.updatedAt > record.entry.createdAt) changedAt(entryRevision(record));
  }
  if (change === undefined) return NOTHING_STALE;
  const latestChange: Stamped = change;
  const after = (stamp: Stamped | undefined, revision: Stamped) =>
    stamp !== undefined && compareStamped(stamp, revision) > 0;
  return (record) => {
    if (record.kind !== "explained") return false;
    if (record.profile === undefined) return compareStamped(latestChange, record) > 0;
    if (
      record.anyChangeAfter !== undefined &&
      compareStamped(latestChange, record.anyChangeAfter) > 0
    )
      return true;
    return record.profile.some(({ id, revision }) => {
      const state = states.get(id);
      return after(state?.removal, revision) || after(state?.revision, revision);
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
