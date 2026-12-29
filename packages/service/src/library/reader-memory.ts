import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  PROFILE_LIMIT,
  termKey,
  type ExplainedSummary,
  type ExplainedTerm,
  type ExplainedTermsResponse,
  type HistoryResponse,
  type ProfileEntry,
  type ProfileEntryRequest,
  type HistoryRecord,
} from "@margent/protocol";
import { describeError } from "../diagnostics.js";
import { normalize } from "../gate/material.js";
import { latestOf, type HybridClock, type Stamped, type Timestamp } from "./clock.js";
import type { Installation } from "./installation.js";
import {
  entryRevision,
  profileEntryStates,
  liveHistoryRecords,
  staleExplanations,
  supersededHistoryRecord,
  type Explanation,
  type HistoryErasure,
  type HistoryEvent,
  type ProfileEntryState,
  type ProfileRevision,
} from "./memory-records.js";
import type { LibraryStorage, StampedHistoryRecord, StampedProfileRecord } from "./storage.js";

const CATEGORY_ORDER = ["knowledge", "style", "environment"] as const;

type NewHistoryEvent = HistoryRecord extends infer Record
  ? Record extends { sourceId: string }
    ? Omit<Record, "id">
    : never
  : never;

type AddResult =
  | { readonly kind: "profileFull" }
  | { readonly kind: "added" | "existing"; readonly entry: ProfileEntry };

export interface ReaderMemorySnapshot {
  readonly profile: readonly ProfileEntry[];
  /** The revision of each entry of `profile`. */
  readonly revisions: readonly ProfileRevision[];
  readonly history: readonly HistoryEvent[];
}

/** Reader memory shared by all sources of the library. */
export class ReaderMemory {
  onChanged: (part: "profile" | "history") => void = () => undefined;
  readonly #storage: LibraryStorage;
  readonly #clock: HybridClock;
  readonly #installation: Installation;
  readonly #writer: string;
  readonly #log: (message: string) => void;
  #pending: Promise<unknown> = Promise.resolve();
  #profile: {
    records: readonly StampedProfileRecord[];
    entries: ProfileEntry[];
    revisions: ProfileRevision[];
    stale: HistoryErasure;
  } = { records: [], entries: [], revisions: [], stale: staleExplanations([]) };
  /**
   * The history as last read, with the erasure it was read with. While that erasure is not the
   * profile's, this writer's history log may still hold stale explanations, and the next read of
   * the profile or the history maintains it.
   */
  #history: {
    records: readonly StampedHistoryRecord[];
    events: HistoryEvent[];
    stale: HistoryErasure;
  } = { records: [], events: [], stale: this.#profile.stale };
  #snapshot?: ReaderMemorySnapshot;

  constructor(
    storage: LibraryStorage,
    clock: HybridClock,
    installation: Installation,
    log: (message: string) => void = () => undefined,
  ) {
    this.#storage = storage;
    this.#clock = clock;
    this.#installation = installation;
    this.#writer = installation.writerId;
    this.#log = log;
  }

  profile(): Promise<readonly ProfileEntry[]> {
    return this.#serialized(() => this.#readProfile());
  }

  history(): Promise<readonly HistoryEvent[]> {
    return this.#serialized(() => this.#readHistory());
  }

  snapshot(): Promise<ReaderMemorySnapshot> {
    return this.#serialized(async () => {
      // One read of the profile gives the entries of the prompt, their revisions, and the stale
      // explanations that the history leaves out, so a profile log published meanwhile cannot set
      // them apart.
      await this.#loadProfile();
      await this.#loadHistory();
      const { entries: profile, revisions } = this.#profile;
      const history = this.#history.events;
      if (
        this.#snapshot?.profile === profile &&
        this.#snapshot.revisions === revisions &&
        this.#snapshot.history === history
      ) {
        return this.#snapshot;
      }
      this.#snapshot = { profile, revisions, history };
      return this.#snapshot;
    });
  }

  /**
   * The stale explanations as the profile last read names them. A history captured earlier, such
   * as an operation's snapshot, is filtered with it before use.
   */
  get erasure(): HistoryErasure {
    return this.#profile.stale;
  }

  /**
   * Maintains this writer's history log, which removes erased records and the records of removed
   * sources. When the profile cannot be read, the profile as last read decides which explanations
   * are stale, so that the records of removed sources still leave the log.
   */
  maintainHistory(): Promise<void> {
    return this.#serialized(async () => {
      try {
        await this.#loadProfile();
      } catch (error) {
        this.#log(
          `the reader profile could not be read; the reading history was maintained with the profile as last read: ${describeError(error)}`,
        );
      }
      await this.#loadHistory();
    });
  }

  async historyForContext(history: readonly HistoryEvent[]): Promise<readonly HistoryEvent[]> {
    if (history.length === 0) return history;
    const sources = new Set((await this.#storage.listSources()).sources.map(({ id }) => id));
    return history.filter(({ sourceId }) => sources.has(sourceId));
  }

  addEntry(
    request: ProfileEntryRequest,
    from?: NonNullable<ProfileEntry["from"]>,
    untrustedContext = false,
  ): Promise<AddResult> {
    return this.#serialized(async () => {
      const entries = await this.#readProfile();
      const key = normalize(request.text);
      const existing = entries.find((entry) => normalize(entry.text) === key);
      if (existing !== undefined) return { kind: "existing", entry: existing };
      if (entries.length >= PROFILE_LIMIT) return { kind: "profileFull" };
      const stamp = this.#stamp();
      const entry: ProfileEntry = {
        ...request,
        id: randomUUID(),
        ...(from === undefined
          ? { origin: "stated" }
          : { origin: "inferred", from, ...(untrustedContext ? { untrustedContext: true } : {}) }),
        createdAt: stamp.time,
        updatedAt: stamp.time,
      };
      await this.#writeProfile({ ...stamp, kind: "entry", entry });
      return { kind: "added", entry };
    });
  }

  updateEntry(id: string, request: ProfileEntryRequest): Promise<ProfileEntry | undefined> {
    return this.#serialized(async () => {
      const existing = (await this.#readProfile()).find((entry) => entry.id === id);
      const state = this.#entryState(id);
      if (existing === undefined || state?.current === undefined) return undefined;
      const unchanged = request.category === existing.category && request.text === existing.text;
      if (unchanged && existing.origin === "stated") return existing;
      const stamp = this.#stamp(state.last);
      if (unchanged) {
        // The reader confirms an inferred entry as their own. Its text stays the same, so the
        // explanations made with it stay too.
        const entry: ProfileEntry = {
          ...request,
          id,
          origin: "stated",
          createdAt: existing.createdAt,
          updatedAt: existing.updatedAt,
        };
        await this.#writeProfile({
          ...stamp,
          kind: "entry",
          entry,
          revision: entryRevision(state.current),
        });
        return entry;
      }
      const entry: ProfileEntry = {
        ...request,
        id,
        origin: "stated",
        createdAt: existing.createdAt,
        // An edit's `updatedAt` is later than its `createdAt`, by which the explanations recorded
        // without the revisions of their prompt recognize it, also within one millisecond.
        updatedAt: Math.max(stamp.time, existing.updatedAt + 1),
      };
      await this.#writeProfile({ ...stamp, kind: "entry", entry }, true);
      return entry;
    });
  }

  deleteEntry(id: string): Promise<boolean> {
    return this.#serialized(async () => {
      // A repeated deletion of a removed entry succeeds once the profile read has completed the
      // history maintenance that the first deletion may have left pending.
      if (!(await this.#readProfile()).some((entry) => entry.id === id))
        return this.#entryState(id)?.removal !== undefined;
      await this.#writeProfile(
        { ...this.#stamp(this.#entryState(id)?.last), kind: "entryRemoved", id },
        true,
      );
      return true;
    });
  }

  record(event: NewHistoryEvent, id: string = randomUUID()): Promise<void> {
    return this.#serialized(async () => {
      await this.#readHistory();
      if (event.kind === "paused" && !(await this.#installation.rememberPause(id))) return;
      if (event.kind === "gloss" && !(await this.#installation.rememberGlossReport(id))) return;
      let stamp: Stamped;
      try {
        stamp = this.#stamp(this.#latestPrecedingEvent(event));
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        this.#log(
          `a ${event.kind} history record was not written: a history record of another writer is stamped at the end of the clock's range`,
        );
        return;
      }
      const record: StampedHistoryRecord = { ...stamp, ...event, id };
      // An explanation whose call received an entry that was edited or removed meanwhile is stale.
      if (this.#profile.stale(record)) {
        this.#log(
          "an explanation was not written to the reading history: a profile entry in its prompt was edited or deleted while it was made",
        );
        return;
      }
      await this.#writeHistory(record);
    });
  }

  /**
   * The latest record that a new history event has to follow: the latest clearing, which would
   * otherwise remove it, and for a gloss the latest gloss of the same term, which the gloss
   * counting reads in order. Other records leave the event's meaning unchanged in any order.
   */
  #latestPrecedingEvent(event: NewHistoryEvent): Timestamp | undefined {
    const key = event.kind === "gloss" ? termKey(event.term) : undefined;
    return latestOf(
      this.#history.records.filter(
        (record) =>
          record.kind === "cleared" ||
          (key !== undefined && record.kind === "gloss" && termKey(record.term) === key),
      ),
    );
  }

  deleteHistoryRecord(id: string): Promise<boolean> {
    return this.#serialized(async () => {
      if (!(await this.#readHistory()).some((event) => event.id === id)) return false;
      await this.#writeHistory({ ...this.#stamp(), kind: "removed", id });
      return true;
    });
  }

  clearHistory(): Promise<void> {
    return this.#serialized(async () => {
      await this.#readHistory();
      await this.#writeHistory({
        ...this.#stamp(latestOf(this.#history.records)),
        kind: "cleared",
      });
    });
  }

  async historySummary(): Promise<HistoryResponse> {
    const explanations: Explanation[] = [];
    const passages = new Set<string>();
    for (const event of await this.history()) {
      if (event.kind === "explained") explanations.push(event);
      else if (event.kind !== "gloss")
        passages.add(`${event.sourceId}/${event.versionId}/${event.blockId}`);
    }
    return { explained: await this.explanationSummaries(explanations), passages: passages.size };
  }

  async explainedTerms(sourceId: string, versionId: string): Promise<ExplainedTermsResponse> {
    const visits = new Map<string, NonNullable<ExplainedTermsResponse["visits"]>[number]>();
    const byTerm = new Map<string, Explanation[]>();
    for (const event of await this.historyForContext(await this.history())) {
      if (event.kind !== "explained") {
        if (
          event.sourceId === sourceId &&
          event.versionId === versionId &&
          (event.kind === "asked" || event.kind === "paused")
        ) {
          const { blockId, kind, time } = event;
          const key = kind + ":" + blockId;
          if ((visits.get(key)?.time ?? Infinity) > time) visits.set(key, { blockId, kind, time });
        }
        continue;
      }
      const key = termKey(event.term);
      const matches = byTerm.get(key);
      if (matches === undefined) byTerm.set(key, [event]);
      else if (matches.length < 3 || (event.sourceId === sourceId && event.versionId === versionId))
        matches.push(event);
    }
    const summaries = await this.explanationSummaries([...byTerm.values()].flat());
    const terms = new Map<string, ExplainedTerm>();
    for (const summary of summaries) {
      const key = termKey(summary.term);
      const term = terms.get(key);
      if (term === undefined) terms.set(key, { term: summary.term, explanations: [summary] });
      else term.explanations.push(summary);
    }
    return { terms: [...terms.values()], ...(visits.size > 0 && { visits: [...visits.values()] }) };
  }

  async explanationSummaries(explanations: readonly Explanation[]): Promise<ExplainedSummary[]> {
    const sources = new Map<string, ReturnType<LibraryStorage["readSource"]>>();
    return Promise.all(
      explanations.map(async ({ id, term, sourceId, versionId, blockId, time, body }) => {
        let source = sources.get(sourceId);
        if (source === undefined) {
          source = this.#storage.readSource(sourceId);
          sources.set(sourceId, source);
        }
        const title = (await source)?.versions.find(({ id }) => id === versionId)?.metadata.title;
        return {
          id,
          term,
          sourceId,
          sourceTitle: title ?? "",
          versionId,
          blockId,
          createdAt: time,
          body,
        };
      }),
    );
  }

  /**
   * The profile. While a change of it has not yet been applied to the history, a read also reads
   * the history, which removes from this writer's history log the explanations that the change
   * makes stale.
   */
  async #readProfile(): Promise<readonly ProfileEntry[]> {
    await this.#loadProfile();
    if (this.#history.stale !== this.#profile.stale) await this.#loadHistory();
    return this.#profile.entries;
  }

  async #loadProfile(): Promise<void> {
    const records = await this.#storage.readProfileRecords();
    if (this.#profile.records === records) return;
    for (const record of records) this.#clock.observe(record);
    this.#setProfile(records);
  }

  async #writeProfile(record: StampedProfileRecord, erases = false): Promise<void> {
    await this.#storage.writeProfileRecords([record], erases);
    this.#setProfile([...this.#profile.records, record]);
    if (erases) await this.#loadHistory();
  }

  #setProfile(records: readonly StampedProfileRecord[]): void {
    const states = profileEntryStates(records);
    const entries = [...states.values()]
      .flatMap(({ current }) => (current === undefined ? [] : [current.entry]))
      .sort(
        (a, b) =>
          CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
          a.createdAt - b.createdAt ||
          a.id.localeCompare(b.id),
      );
    const revisions = entries.flatMap((entry): ProfileRevision[] => {
      const revision = states.get(entry.id)?.revision;
      return revision === undefined ? [] : [{ id: entry.id, revision }];
    });
    const changed = !isDeepStrictEqual(this.#profile.entries, entries);
    this.#profile = {
      records,
      entries: changed ? entries : this.#profile.entries,
      revisions: isDeepStrictEqual(this.#profile.revisions, revisions)
        ? this.#profile.revisions
        : revisions,
      stale: staleExplanations(records),
    };
    if (changed) this.onChanged("profile");
  }

  /** The history without the explanations that the profile as read makes stale. */
  async #readHistory(): Promise<readonly HistoryEvent[]> {
    await this.#loadProfile();
    await this.#loadHistory();
    return this.#history.events;
  }

  async #loadHistory(): Promise<void> {
    const { stale } = this.#profile;
    const records = await this.#storage.readHistoryRecords(stale);
    if (this.#history.records !== records || this.#history.stale !== stale) {
      for (const record of records) this.#clock.observe(record);
      this.#setHistory(records, stale);
    }
  }

  async #writeHistory(record: StampedHistoryRecord): Promise<void> {
    const { stale } = this.#profile;
    if (!(await this.#storage.writeHistoryRecords([record], stale))) {
      await this.#readHistory();
      return;
    }
    const records = [...this.#history.records, record];
    const superseded = supersededHistoryRecord(records, this.#writer, stale);
    this.#setHistory(
      records.filter((item) => item.writer !== this.#writer || !superseded(item)),
      stale,
    );
  }

  #setHistory(records: readonly StampedHistoryRecord[], stale: HistoryErasure): void {
    const events = liveHistoryRecords(records, stale);
    const changed = !isDeepStrictEqual(this.#history.events, events);
    this.#history = { records, events: changed ? events : this.#history.events, stale };
    if (changed) this.onChanged("history");
  }

  /** The state of a profile entry from every writer's log. */
  #entryState(id: string): ProfileEntryState | undefined {
    return profileEntryStates(this.#profile.records).get(id);
  }

  /**
   * A stamp for a new record of this writer. A record that supersedes others passes the latest of
   * them, so that it orders after them even when they are dated beyond the clock's drift bound.
   */
  #stamp(superseded?: Timestamp): Stamped {
    return { ...this.#clock.tickAfter(superseded), writer: this.#writer };
  }

  #serialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#pending.then(work);
    this.#pending = next.catch(() => undefined);
    return next;
  }
}
