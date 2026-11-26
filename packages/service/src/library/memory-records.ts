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

function historyIsErased(
  records: readonly StampedHistoryRecord[],
): (event: HistoryEvent) => boolean {
  const removed = new Set<string>();
  let cleared: StampedHistoryRecord | undefined;
  for (const record of records) {
    if (record.kind === "removed") removed.add(record.id);
    if (record.kind === "cleared" && (cleared === undefined || compareStamped(record, cleared) > 0))
      cleared = record;
  }
  return (event) =>
    removed.has(event.id) || (cleared !== undefined && compareStamped(event, cleared) < 0);
}

export function liveHistoryRecords(records: readonly StampedHistoryRecord[]): HistoryEvent[] {
  const erased = historyIsErased(records);
  return records
    .filter((record): record is HistoryEvent => "sourceId" in record && !erased(record))
    .sort((a, b) => compareStamped(b, a));
}

export function supersededHistoryRecord(
  records: readonly StampedHistoryRecord[],
  writer: string,
): (record: StampedHistoryRecord) => boolean {
  const erased = historyIsErased(records);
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
