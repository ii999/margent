// The library: its sources, their import, their trust, the scan of untrusted sources, the images
// fetched for agent output, the reading positions of each device, and the removal of sources.

import { realpath, stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
  createLayer,
  indexLeafBlocks,
  relocateAnchor,
  type Anchor,
  type PatchLayer,
  type Transaction,
  type Patch,
  anchorPosition,
  childBlocks,
  isLeafBlock,
  resolvePosition,
  type Block,
  type SourceVersion,
} from "@margent/document";
import {
  FetchedName,
  type ChapterResponse,
  type LensInput,
  type ReadingLens,
  type Rule,
  type ConversationRecord,
  type DocumentResponse,
  type FlaggedPassage,
  type ImportInput,
  type ImportResponse,
  type InputKind,
  outlineOf,
  type ScanStatus,
  type SourcePosition,
  type SourceSummary,
  type TrustBasis,
  type TrustLevel,
  type ImportError,
  type MeasurementEvent,
  type VersionSummary,
} from "@margent/protocol";
import { Compile } from "typebox/compile";
import { describeError, DiagnosticError } from "../diagnostics.js";
import { assetDigest } from "../import/assets.js";
import {
  extractCoverFromOriginal,
  importSource,
  trustOfPath,
  type Asset,
} from "../import/index.js";
import {
  compareTimestamps,
  compareStamped,
  latestOf,
  type HybridClock,
  type Stamped,
  type Timestamp,
} from "./clock.js";
import { conversationOf, type StoredConversation } from "./conversation-records.js";
import { measurementKey, newId } from "./ids.js";
import type { Installation } from "./installation.js";
import { ReaderMemory, type ReaderMemorySnapshot } from "./reader-memory.js";
import type { HistoryErasure } from "./memory-records.js";
import {
  isRuleRecord,
  ruleSetOf,
  ruleStateOf,
  type RuleSet,
  type UnstampedRuleRecord,
} from "./rule-records.js";
import type {
  ConversationDeletion,
  LibraryStorage,
  MeasurementRecord,
  PatchRecord,
  RemovalsRead,
  ScanRecord,
  SourceListing,
  SourceRecord,
  StampedConversationRecord,
  StoredFile,
  StoredSource,
  StoredVersion,
  UnreadableSource,
  NewVersion,
  ServiceMeasurement,
  UsageRecord,
  VersionMetadata,
} from "./storage.js";
import { SourceRemovedError } from "./storage.js";
import { planMove, type PlannedMove } from "./version-move.js";

/** A new version of a source whose origin changed, before it is written. */
export interface OriginUpdate {
  readonly versionId: string;
  /** The block tree of the latest version, which the new one follows. */
  readonly previous: SourceVersion;
  readonly next: SourceVersion;
  readonly version: NewVersion & { readonly metadata: { readonly previous: string } };
}

/** The outcome of reading a source's origin again. */
export type OriginCheck =
  | { readonly outcome: "changed"; readonly update: OriginUpdate }
  | { readonly outcome: "unchanged" }
  | { readonly outcome: "failed"; readonly error: ImportError };
import type { CallUsage } from "../agent/runtime.js";

/** The number of block trees kept in memory for the documents that are being read. */
const OPEN_VERSIONS = 4;
const DELETED_FETCHED_BYTES = 256 * 1024 * 1024;
const LEGACY_COVER_CACHE_BYTES = 32 * 1024 * 1024;

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
};
const fetchedName = Compile(FetchedName);

export interface LibraryOptions {
  readonly storage: LibraryStorage;
  readonly installation: Installation;
  readonly clock: HybridClock;
  /** Replaces the network client for web pages and remote images that an import chooses. */
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  /** Receives diagnostic lines, such as a history record that could not be written. */
  readonly log?: (message: string) => void;
}

export type PositionOutcome = "stored" | "notFound" | "unresolved";

type DeletionMarker = Extract<StampedConversationRecord, { kind: "deleted" }>;
interface ObservedDeletion {
  record?: ConversationDeletion;
  marker?: DeletionMarker;
  erasing?: Promise<void>;
}

interface ConversationRead {
  readonly id: string;
  readonly records: readonly StampedConversationRecord[];
  readonly starting: boolean;
}

export class Library {
  readonly readerMemory: ReaderMemory;
  readonly #storage: LibraryStorage;
  readonly #installation: Installation;
  readonly #clock: HybridClock;
  readonly #fetch: typeof globalThis.fetch | undefined;
  readonly #now: () => number;
  readonly #log: (message: string) => void;
  /** Why each source that the last listing could not read is unreadable, as it was logged. */
  #unreadableReasons: ReadonlyMap<string, string> = new Map();
  /** The writes of measurements in progress. */
  readonly #measuring = new Set<Promise<void>>();
  /**
   * The sources that a removal record of any writer names, as this writer has read them, each with
   * the stopping of its work, which completes when every part of the service has stopped it.
   */
  readonly #removedSources = new Map<string, Promise<void>>();
  readonly #removalListeners: ((sourceId: string) => unknown)[] = [];
  /** Memory snapshots without the history of removed sources, by the snapshot they filter. */
  readonly #liveMemory = new WeakMap<
    ReaderMemorySnapshot,
    {
      readonly removed: number;
      readonly erasure: HistoryErasure;
      readonly live: ReaderMemorySnapshot;
    }
  >();
  /** The running erasure of each removed source's folder. */
  readonly #erasing = new Map<string, Promise<void>>();
  /** Recently opened block trees by `source/version`, the most recent last. */
  readonly #versions = new Map<string, Promise<SourceVersion>>();
  /** The source versions whose scan is running, by `source/version`. */
  readonly #scanning = new Set<string>();
  /** Images deleted from disk whose bytes may still be needed by undo or redo, most recent last. */
  readonly #deletedFetched = new Map<string, Uint8Array>();
  #deletedFetchedBytes = 0;
  /** Cover asset names extracted from originals of legacy e-book versions, by `source/version`. */
  readonly #legacyCoverNames = new Map<string, string | null>();
  /** Extracted cover assets of legacy e-book versions, most recent last, capped in memory. */
  readonly #legacyCoverBytes = new Map<string, Asset>();
  #legacyCoverCacheBytes = 0;
  /** In-flight legacy cover extractions, by `source/version`. */
  readonly #legacyCoverLoads = new Map<string, Promise<Asset | undefined>>();
  /** The end of the queue that runs legacy cover extractions one at a time. */
  #legacyCoverQueue: Promise<void> = Promise.resolve();
  /** Newly fetched files that have yet to appear in a committed patch. */
  readonly #provisionalFetched = new Set<string>();
  /** Committed stages and removed references whose files may still be staged, by source. */
  readonly #committedStaged = new Map<string, Set<string>>();
  readonly #startingPassages = new Set<string>();
  readonly #deletedConversations = new Map<string, Map<string, ObservedDeletion>>();
  /** The latest record read or written of each patch, by source and `version\0patch`. */
  readonly #patchStamps = new Map<string, Map<string, Timestamp>>();
  /** The latest record read or written of each conversation, by `source/conversation`. */
  readonly #conversationStamps = new Map<string, Timestamp>();
  /** The running moves of layers to new versions, by `source/version`. */
  readonly #settling = new Map<string, Promise<PlannedMove | undefined>>();
  readonly #moveListeners: ((
    sourceId: string,
    move: { readonly versionId: string; readonly from: string; readonly plan: PlannedMove },
  ) => void)[] = [];

  constructor(options: LibraryOptions) {
    this.#storage = options.storage;
    this.#installation = options.installation;
    this.#clock = options.clock;
    this.#fetch = options.fetch;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? (() => undefined);
    this.readerMemory = new ReaderMemory(
      options.storage,
      options.clock,
      options.installation,
      options.log,
    );
    options.storage.setRemovalObserver((read) => this.#removalsRead(read));
  }

  /**
   * Registers a listener that is called once when this writer removes a source or first reads
   * another writer's removal of it. It stops the source's work at once; a promise it returns is
   * waited for before the source's files are erased, for work that has to clean up after itself.
   */
  onSourceRemoved(listener: (sourceId: string) => unknown): void {
    this.#removalListeners.push(listener);
  }

  /**
   * Completes the removals that a previous run of the service, or another writer, left with
   * files on disk: erases the folders of removed sources and this writer's history records of
   * them. The service runs it before it serves requests.
   */
  async reconcileRemovals(): Promise<void> {
    await this.#observeRemovals();
    await this.#eraseRemovedHistory();
  }

  /**
   * A memory snapshot without the history of removed sources and without explanations that a
   * later profile change made stale. A snapshot taken before a removal or such a change may still
   * hold that history, so every use of a snapshot filters it first.
   */
  liveMemory(snapshot: ReaderMemorySnapshot): ReaderMemorySnapshot {
    // Storage marks every removal this library knows, and one read from another writer's log
    // before the library observes it, so its count tells when the filter must run again.
    const removed = this.#storage.removedSourceCount();
    const erasure = this.readerMemory.erasure;
    const cached = this.#liveMemory.get(snapshot);
    if (cached?.removed === removed && cached.erasure === erasure) return cached.live;
    const history = snapshot.history.filter(
      (event) => !this.#gone(event.sourceId) && !erasure(event),
    );
    const live = history.length === snapshot.history.length ? snapshot : { ...snapshot, history };
    this.#liveMemory.set(snapshot, { removed, erasure, live });
    return live;
  }

  /** Whether a removal record that this writer has written or read names the source. */
  isSourceRemoved(sourceId: string): boolean {
    return this.#gone(sourceId);
  }

  /**
   * Whether the source is removed, here or in storage, which marks a removal it reads from
   * another writer's log before this library has observed it and stopped the source's work.
   */
  #gone(sourceId: string): boolean {
    return this.#removedSources.has(sourceId) || this.#storage.isSourceRemoved(sourceId);
  }

  /**
   * Removes a source from the library. The removal record is durable before anything is erased;
   * then the work for the source stops, its folder leaves the disk, and this writer's history log
   * loses the source's records. Returns false when the library has no such source.
   */
  async removeSource(sourceId: string): Promise<boolean> {
    if (await this.#isRemoved(sourceId)) return false;
    try {
      if ((await this.#storage.readSource(sourceId)) === undefined) return false;
    } catch (error) {
      // A source whose files are damaged can still be removed.
      this.#log(`source ${sourceId} cannot be read and is being removed: ${describeError(error)}`);
    }
    await this.#storage.appendRemoval({ kind: "sourceRemoved", sourceId, ...this.#stamp() });
    await this.#sourceRemoved(sourceId);
    await this.#eraseRemoved(sourceId);
    await this.#eraseRemovedHistory();
    return true;
  }

  /** Reads every writer's removal records, which the storage passes to `#removalsRead`. */
  async #observeRemovals(): Promise<void> {
    await this.#storage.readRemovals();
  }

  /**
   * Receives every read of the removal logs. A source removed for the first time stops its work,
   * and this writer's history log loses its records. The folder of every removed source that is
   * on disk, wholly or in part, is erased again.
   */
  async #removalsRead({
    records,
    lingering,
    unprobed,
    ownLogFailure,
  }: RemovalsRead): Promise<void> {
    if (ownLogFailure !== undefined)
      this.#log(
        `this installation's removal log could not be read or made durable; its removals still apply and the next read tries again: ${describeError(ownLogFailure)}`,
      );
    for (const { sourceId, error } of unprobed)
      this.#log(
        `the folder of removed source ${sourceId} could not be looked up; the next read of the library tries again: ${describeError(error)}`,
      );
    const stopping: Promise<void>[] = [];
    for (const record of records) {
      this.#clock.observe(record);
      if (!this.#removedSources.has(record.sourceId))
        stopping.push(this.#sourceRemoved(record.sourceId));
    }
    await Promise.all(stopping);
    await Promise.all(lingering.map((sourceId) => this.#eraseRemoved(sourceId)));
    // The read may be one of the history's own, which waits for this observer, so the history
    // read that rewrites the log runs after it.
    if (stopping.length > 0) void this.#eraseRemovedHistory();
  }

  /** Stops the work for a removed source once, and answers when every part has stopped it. */
  #sourceRemoved(sourceId: string): Promise<void> {
    const known = this.#removedSources.get(sourceId);
    if (known !== undefined) return known;
    const stopped: unknown[] = [];
    let done: () => void = () => undefined;
    const stopping = new Promise<void>((resolve) => {
      done = resolve;
    });
    // The source counts as removed before the listeners run, so that none of them starts work.
    this.#removedSources.set(sourceId, stopping);
    this.#forgetSource(sourceId);
    for (const listener of this.#removalListeners) {
      try {
        stopped.push(listener(sourceId));
      } catch (error) {
        this.#log(
          `a part of the service did not stop the work for removed source ${sourceId}: ${describeError(error)}`,
        );
      }
    }
    void Promise.allSettled(stopped).then((outcomes) => {
      for (const outcome of outcomes) {
        if (outcome.status === "rejected")
          this.#log(
            `a part of the service did not stop the work for removed source ${sourceId}: ${describeError(outcome.reason)}`,
          );
      }
      done();
    });
    return stopping;
  }

  /** Drops what this writer keeps in memory about a removed source. */
  #forgetSource(sourceId: string): void {
    const prefix = `${sourceId}/`;
    for (const key of this.#versions.keys()) if (key.startsWith(prefix)) this.#versions.delete(key);
    for (const key of this.#scanning) if (key.startsWith(prefix)) this.#scanning.delete(key);
    for (const [key, bytes] of this.#deletedFetched) {
      if (!key.startsWith(prefix)) continue;
      this.#deletedFetched.delete(key);
      this.#deletedFetchedBytes -= bytes.byteLength;
    }
    for (const key of this.#legacyCoverNames.keys()) {
      if (key.startsWith(prefix)) this.#legacyCoverNames.delete(key);
    }
    for (const [key, asset] of this.#legacyCoverBytes) {
      if (!key.startsWith(prefix)) continue;
      this.#legacyCoverBytes.delete(key);
      this.#legacyCoverCacheBytes -= asset.bytes.byteLength;
    }
    for (const key of this.#legacyCoverLoads.keys()) {
      if (key.startsWith(prefix)) this.#legacyCoverLoads.delete(key);
    }
    for (const key of this.#provisionalFetched)
      if (key.startsWith(prefix)) this.#provisionalFetched.delete(key);
    for (const key of this.#conversationStamps.keys())
      if (key.startsWith(prefix)) this.#conversationStamps.delete(key);
    this.#committedStaged.delete(sourceId);
    this.#deletedConversations.delete(sourceId);
    this.#patchStamps.delete(sourceId);
  }

  /** Erases a removed source's folder. A failure keeps the source hidden and is retried later. */
  #eraseRemoved(sourceId: string): Promise<void> {
    let erasing = this.#erasing.get(sourceId);
    if (erasing === undefined) {
      erasing = this.#storage
        .eraseSource(sourceId)
        .catch((error: unknown) => {
          this.#log(
            `the files of removed source ${sourceId} could not be erased; the next read of the library tries again: ${describeError(error)}`,
          );
        })
        .finally(() => {
          this.#erasing.delete(sourceId);
        });
      this.#erasing.set(sourceId, erasing);
    }
    return erasing;
  }

  /** Rewrites this writer's history log without the removed sources' records. */
  async #eraseRemovedHistory(): Promise<void> {
    try {
      await this.readerMemory.maintainHistory();
    } catch (error) {
      this.#log(
        `the reading history of a removed source could not be erased; the next read of the history tries again: ${describeError(error)}`,
      );
    }
  }

  async #readSource(sourceId: string): Promise<StoredSource | undefined> {
    if (await this.#isRemoved(sourceId)) return undefined;
    return this.#live(sourceId, await this.#storage.readSource(sourceId), undefined);
  }

  async #isRemoved(sourceId: string): Promise<boolean> {
    await this.#observeRemovals();
    return this.#gone(sourceId);
  }

  /**
   * `value`, read from the source, unless the source was removed while it was read: then
   * `removed`. Every read that returns content of a source passes its result through here.
   */
  #live<T, R>(sourceId: string, value: T, removed: R): T | R {
    return this.#gone(sourceId) ? removed : value;
  }

  /**
   * Runs a read of a source's files and passes its result through `#live`. A read that fails
   * because the source was removed and its files erased while it ran also answers `removed`.
   */
  async #liveRead<T, R>(sourceId: string, read: () => Promise<T>, removed: R): Promise<T | R> {
    try {
      return this.#live(sourceId, await read(), removed);
    } catch (error) {
      if (this.#gone(sourceId)) return removed;
      throw error;
    }
  }

  /** Refuses a write into a removed source, which would create its folder again. */
  #assertPresent(sourceId: string): void {
    if (this.#gone(sourceId)) throw new SourceRemovedError(sourceId);
  }

  async currentVersion(sourceId: string): Promise<string | undefined> {
    const source = await this.#readSource(sourceId);
    return source === undefined ? undefined : latestVersion(source).id;
  }

  async loadLayer(sourceId: string, versionId: string): Promise<PatchLayer> {
    return layerOf(
      await this.#observeRecords(sourceId),
      versionId,
      this.#deletedConversations.get(sourceId),
    );
  }

  onConversationDeleted: (sourceId: string, id: string) => void = () => undefined;

  isConversationDeleted(sourceId: string, id: string): boolean {
    return this.#deletedConversations.get(sourceId)?.has(id) ?? false;
  }

  async conversation(
    sourceId: string,
    id: string,
    options?: { readonly maintain?: boolean },
  ): Promise<StoredConversation | undefined> {
    if (await this.#isRemoved(sourceId)) return undefined;
    return this.#liveRead(
      sourceId,
      async () => {
        const log = await this.#conversationLog(sourceId, id);
        const layer = conversationLayer(await this.#observeRecords(sourceId, { maintain: false }));
        const maintain = options?.maintain !== false;
        const conversation = await this.#readConversation(sourceId, log, layer, maintain);
        if (maintain) await this.#maintainConversationDeletions(sourceId);
        return this.isConversationDeleted(sourceId, id) ? undefined : conversation;
      },
      undefined,
    );
  }

  async conversations(
    sourceId: string,
    options?: { readonly maintain?: boolean },
  ): Promise<StoredConversation[]> {
    if (await this.#isRemoved(sourceId)) return [];
    return this.#liveRead(sourceId, () => this.#readConversations(sourceId, options), []);
  }

  async #readConversations(
    sourceId: string,
    options?: { readonly maintain?: boolean },
  ): Promise<StoredConversation[]> {
    const ids = await this.#storage.conversationIds(sourceId);
    const logs = await Promise.all(ids.map((id) => this.#conversationLog(sourceId, id)));
    const layer = conversationLayer(await this.#observeRecords(sourceId, { maintain: false }));
    const maintain = options?.maintain !== false;
    const conversations = await Promise.all(
      logs.map((log) => this.#readConversation(sourceId, log, layer, maintain)),
    );
    if (maintain) await this.#maintainConversationDeletions(sourceId);
    return conversations
      .filter(
        (conversation): conversation is StoredConversation =>
          conversation !== undefined &&
          !this.isConversationDeleted(sourceId, conversation.summary.id),
      )
      .sort((a, b) => compareStamped(b.created, a.created));
  }

  async #conversationLog(sourceId: string, id: string): Promise<ConversationRead> {
    let starting = this.#startingPassages.has(id);
    const records = await this.#storage.readConversation(sourceId, id, {
      maintain: false,
      observe: (record) => {
        starting ||= this.#startingPassages.has(id);
        this.#observeConversationRecord(sourceId, id, record);
      },
    });
    return { id, records, starting };
  }

  async #readConversation(
    sourceId: string,
    { id, records, starting }: ConversationRead,
    layer: ReturnType<typeof conversationLayer>,
    maintain: boolean,
  ): Promise<StoredConversation | undefined> {
    if (this.isConversationDeleted(sourceId, id)) return;
    const conversation = conversationOf(id, records);
    if (conversation === undefined) return;
    const { patchId, passagePending, scope } = conversation.summary;
    const removed = patchId !== undefined && layer.removed.has(patchId);
    if (removed && !passagePending) {
      this.#observeDeletion(sourceId, id);
      return;
    }
    if (passagePending && starting) return;
    if (scope === "passage" && (removed || patchId === undefined || !layer.present.has(patchId)))
      return { ...conversation, summary: { ...conversation.summary, passageUnavailable: true } };
    if (passagePending && maintain && conversation.created.writer === this.#installation.writerId) {
      if (!(await this.#confirmPassage(sourceId, id))) return;
      const summary = { ...conversation.summary };
      delete summary.passagePending;
      return { ...conversation, summary };
    }
    return conversation;
  }

  #confirmPassage(sourceId: string, id: string): Promise<boolean> {
    return this.recordConversation(sourceId, id, [{ kind: "anchored" }]);
  }

  /** Keeps a pending passage hidden locally until its start commits or fails. */
  async startPassage<T>(
    sourceId: string,
    id: string,
    write: (confirm: () => Promise<boolean>) => Promise<T>,
  ): Promise<T> {
    this.#startingPassages.add(id);
    try {
      return await write(() => this.#confirmPassage(sourceId, id));
    } catch (error) {
      this.#startingPassages.delete(id);
      try {
        await this.conversation(sourceId, id);
      } catch (cleanupError) {
        throw new DiagnosticError(
          `The passage conversation could not be started (${describeError(error)}) or reconciled (${describeError(cleanupError)}).`,
          { cause: new AggregateError([error, cleanupError]) },
        );
      }
      throw error;
    } finally {
      this.#startingPassages.delete(id);
    }
  }

  async recordConversation(
    sourceId: string,
    id: string,
    records: readonly ConversationRecord[],
  ): Promise<boolean> {
    if (this.#gone(sourceId) || this.isConversationDeleted(sourceId, id)) return false;
    // A conversation folds its records in order, so each new record follows every record of the
    // conversation this writer has read.
    let previous = this.#conversationStamps.get(`${sourceId}/${id}`);
    const stamped = records.map((record) => {
      const stamp = this.#stamp(previous);
      previous = stamp;
      return { ...record, ...stamp };
    });
    const saved = await this.#storage.appendConversation(sourceId, id, stamped, {
      canAppend: () => !this.#gone(sourceId) && !this.isConversationDeleted(sourceId, id),
      observe: (record) => {
        this.#observeConversationRecord(sourceId, id, record);
      },
    });
    if (saved) for (const record of stamped) this.#noteConversationStamp(sourceId, id, record);
    return saved && !this.isConversationDeleted(sourceId, id);
  }

  async eraseConversation(sourceId: string, id: string): Promise<void> {
    if (this.#gone(sourceId)) return;
    const record = await this.#persistConversationDeletion(sourceId, id);
    const deletion = this.#observeDeletion(sourceId, id, { record });
    await this.#eraseObservedConversation(sourceId, id, deletion);
  }

  #observeConversationRecord(
    sourceId: string,
    id: string,
    record: StampedConversationRecord,
  ): void {
    this.#clock.observe(record);
    this.#noteConversationStamp(sourceId, id, record);
    if (record.kind === "deleted") this.#observeDeletion(sourceId, id, { marker: record });
  }

  #noteConversationStamp(sourceId: string, id: string, record: Timestamp): void {
    const key = `${sourceId}/${id}`;
    const known = this.#conversationStamps.get(key);
    if (known === undefined || compareTimestamps(record, known) > 0)
      this.#conversationStamps.set(key, { time: record.time, counter: record.counter });
  }

  #observeDeletion(
    sourceId: string,
    id: string,
    evidence: { record?: ConversationDeletion; marker?: DeletionMarker } = {},
  ): ObservedDeletion {
    const deleted = this.#deletedConversations.get(sourceId) ?? new Map<string, ObservedDeletion>();
    const existing = deleted.get(id);
    if (existing !== undefined) {
      Object.assign(existing, evidence);
      return existing;
    }
    const deletion = { ...evidence };
    deleted.set(id, deletion);
    this.#deletedConversations.set(sourceId, deleted);
    this.onConversationDeleted(sourceId, id);
    return deletion;
  }

  async #maintainConversationDeletions(sourceId: string): Promise<void> {
    const deleted = this.#deletedConversations.get(sourceId);
    if (deleted === undefined || this.#gone(sourceId)) return;
    const present = new Set(await this.#storage.conversationIds(sourceId));
    await Promise.all(
      [...deleted]
        .filter(([id, deletion]) => deletion.record === undefined || present.has(id))
        .map(([id, deletion]) => this.#eraseObservedConversation(sourceId, id, deletion)),
    );
  }

  #eraseObservedConversation(
    sourceId: string,
    id: string,
    deletion: ObservedDeletion,
  ): Promise<void> {
    return (deletion.erasing ??= (async () => {
      const record = (deletion.record ??= await this.#persistConversationDeletion(sourceId, id));
      await this.#storage.eraseConversation(
        sourceId,
        id,
        deletion.marker ?? deletionMarker(record),
        (record) => {
          this.#observeConversationRecord(sourceId, id, record);
        },
      );
    })().finally(() => {
      delete deletion.erasing;
    }));
  }

  async #persistConversationDeletion(
    sourceId: string,
    conversationId: string,
  ): Promise<ConversationDeletion> {
    this.#assertPresent(sourceId);
    const deletion: ConversationDeletion = {
      kind: "conversationDeleted",
      conversationId,
      ...this.#stamp(),
    };
    await this.#storage.appendRecord(sourceId, deletion);
    return deletion;
  }

  async lenses(): Promise<ReadingLens[]> {
    const records = [...(await this.#storage.readLensRecords())].sort(compareStamped);
    const removed = new Set(records.filter(({ lens }) => !lens).map(({ id }) => id));
    const current = new Map<string, ReadingLens>();
    for (const { lens, id } of records)
      if (lens && !removed.has(id)) current.set(id, { id, ...lens });
    return [...current.values()].reverse();
  }

  async saveLens(input: LensInput): Promise<ReadingLens> {
    const id = newId();
    const lens = { ...input, name: input.name.trim(), goal: input.goal.trim() };
    await this.#storage.writeLensRecord({ ...this.#stamp(), id, lens });
    return { id, ...lens };
  }

  async deleteLens(id: string): Promise<boolean> {
    if (!(await this.lenses()).some((lens) => lens.id === id)) return false;
    await this.#storage.writeLensRecord({ ...this.#stamp(), id, lens: null });
    return true;
  }

  async persistTransaction(
    sourceId: string,
    versionId: string,
    transaction: Transaction,
    previous: PatchLayer,
    layer: PatchLayer,
    newRules: readonly Rule[] = [],
  ): Promise<void> {
    this.#assertPresent(sourceId);
    const touched = new Map<string, boolean>();
    for (const operation of transaction.operations) {
      const id =
        operation.type === "add" || operation.type === "replace"
          ? operation.patch.id
          : operation.patchId;
      touched.set(
        id,
        touched.get(id) === true || operation.type === "remove" || operation.type === "replace",
      );
    }
    // A transaction can remove a restored image left staged by a previous run of the service.
    const ownPrefix = `${this.#installation.writerId}/`;
    const removedReferences = previous.patches
      .filter((patch) => touched.get(patch.id) === true)
      .flatMap(fetchedAssets)
      .filter((asset) => asset.startsWith(ownPrefix))
      .map((asset) => asset.slice(ownPrefix.length));
    // Each patch's new state or removal follows the patch's latest record that this writer read.
    const known = this.#patchStamps.get(sourceId);
    const superseded = [...touched.keys()].flatMap((id) => {
      const stamp = known?.get(patchKey(versionId, id));
      return stamp === undefined ? [] : [stamp];
    });
    const record: PatchRecord = {
      kind: "patches",
      versionId,
      ...this.#stamp(latestOf(superseded)),
      states: [...touched].map(([patchId, erase]) => ({
        patchId,
        erase,
        patch: layer.patches.find((patch) => patch.id === patchId) ?? null,
      })),
    };
    // New lens rules and the corresponding guide share one atomic log publication.
    if (newRules.length) {
      await this.#storage.appendRecords(sourceId, [
        record,
        ...newRules.map((rule) => ({
          kind: "rule" as const,
          rule,
          ...this.#stamp(),
        })),
      ]);
    } else await this.#storage.appendRecord(sourceId, record);
    this.#notePatchStamps(sourceId, record);
    if (removedReferences.length > 0) this.#rememberCommittedStages(sourceId, removedReferences);
  }

  /** The latest state of every patch the reader authored in any version of a source. */
  async readerPatches(sourceId: string): Promise<Patch[]> {
    const records = (await this.#observeRecords(sourceId)).sort(compareStamped);
    const deleted = this.#deletedConversations.get(sourceId);
    const patches = new Map<string, Patch>();
    for (const record of records) {
      if (record.kind !== "patches") continue;
      for (const state of record.states) {
        const key = `${record.versionId}/${state.patchId}`;
        if (state.patch?.author !== "reader") patches.delete(key);
        else patches.set(key, state.patch);
      }
    }
    return [...patches.values()].filter(
      (patch) => patch.operation !== "conversation" || !deleted?.has(patch.conversationId),
    );
  }

  /** The block tree of a source version. */
  async source(sourceId: string, versionId: string): Promise<SourceVersion> {
    this.#assertPresent(sourceId);
    const version = await this.#liveRead(
      sourceId,
      () => this.#version(sourceId, versionId),
      undefined,
    );
    if (version === undefined)
      throw new DiagnosticError(`Source ${sourceId} was removed from the library.`);
    return version;
  }

  /** The title of an exact version, or undefined when it is missing. */
  async versionTitle(sourceId: string, versionId: string): Promise<string | undefined> {
    const source = await this.#readSource(sourceId);
    return source?.versions.find(({ id }) => id === versionId)?.metadata.title;
  }

  /** Whether an exact version contains the block, or undefined when the version is missing. */
  async hasVersionBlock(
    sourceId: string,
    versionId: string,
    blockId: string,
  ): Promise<boolean | undefined> {
    if ((await this.versionTitle(sourceId, versionId)) === undefined) return undefined;
    const source = await this.source(sourceId, versionId);
    return source.chapters.some((chapter) => containsBlock(chapter.blocks, blockId));
  }

  /**
   * The summary of a source, or undefined for an unknown source. With `versionId`, the title,
   * fiction default, trust, and scan describe that version, so that a prompt built from one
   * version's layer takes its metadata from the same version; undefined when it is missing.
   */
  async summary(sourceId: string, versionId?: string): Promise<SourceSummary | undefined> {
    const source = await this.#readSource(sourceId);
    if (source === undefined) return undefined;
    const version =
      versionId === undefined
        ? latestVersion(source)
        : source.versions.find(({ id }) => id === versionId);
    if (version === undefined) return undefined;
    return this.#live(sourceId, await this.#summarize(source, version), undefined);
  }

  /** The state of a source's standing rewrite rules, read from every writer's log. */
  async ruleSet(sourceId: string): Promise<RuleSet> {
    return ruleSetOf(await this.#observeRecords(sourceId));
  }

  /**
   * Appends rule records to this writer's log of a source, stamped in order. The records are
   * stamped after every writer's records of the states they supersede, which `ruleStateOf` names.
   * A rule's new state or its deletion also rewrites this writer's log without the records it
   * supersedes in the same step.
   */
  async recordRules(sourceId: string, records: readonly UnstampedRuleRecord[]): Promise<void> {
    // A rule call that lands after its source was removed leaves no record.
    if (this.#gone(sourceId)) return;
    const erasing = records.some(
      (record) => record.kind === "rule" || record.kind === "ruleDeleted",
    );
    const latest = new Map<string, Timestamp>();
    for (const record of await this.#observeRecords(
      sourceId,
      erasing ? undefined : { maintain: false },
    )) {
      if (!isRuleRecord(record)) continue;
      const state = ruleStateOf(record);
      const known = state === undefined ? undefined : latest.get(state);
      if (state !== undefined && (known === undefined || compareTimestamps(record, known) > 0))
        latest.set(state, record);
    }
    if (this.#gone(sourceId)) return;
    // A record follows the latest earlier record of its own state, including one of this batch,
    // so that a state dated far ahead does not carry its time to the records of other states.
    await this.#storage.appendRecords(
      sourceId,
      records.map((record) => {
        const state = ruleStateOf(record);
        const stamp = this.#stamp(state === undefined ? undefined : latest.get(state));
        if (state !== undefined) latest.set(state, stamp);
        return { ...record, ...stamp };
      }),
    );
  }

  /** Appends the usage of one model call to this writer's usage log. */
  async recordUsage(
    usage: CallUsage & Pick<UsageRecord, "voice">,
    operation: string,
    sourceId: string,
  ): Promise<void> {
    await this.#storage.appendUsage({
      ...this.#stamp(),
      kind: "usage",
      ...usage,
      operation,
      sourceId,
    });
  }

  /**
   * Appends a measurement of the service to this writer's measurement log, observed now.
   * Measurement never fails the work it observes: a failed write is logged.
   */
  measure(...measurements: readonly ServiceMeasurement[]): void {
    if (measurements.length === 0) return;
    const at = Date.now();
    const write = this.#storage
      .appendMeasurements(
        measurements.map((measurement) => ({ ...this.#stamp(), ...measurement, at })),
      )
      .catch((error: unknown) => {
        this.#log(`measurements were not recorded: ${describeError(error)}`);
      })
      .finally(() => {
        this.#measuring.delete(write);
      });
    this.#measuring.add(write);
  }

  /** Waits for the measurements being written, such as before the service stops. */
  async measurementsWritten(): Promise<void> {
    await Promise.all(this.#measuring);
  }

  /**
   * Appends the events a window observed to this writer's measurement log, each patch named by
   * its opaque key.
   */
  async recordMeasurementEvents(events: readonly MeasurementEvent[]): Promise<void> {
    await this.#storage.appendMeasurements(
      events.map((event) => {
        const stamp = this.#stamp();
        if (!("patchId" in event)) return { ...stamp, ...event };
        const { patchId, ...rest } = event;
        return { ...stamp, ...rest, patch: measurementKey(event.sourceId, patchId) };
      }),
    );
  }

  /** The records of every writer's measurement log. */
  readMeasurements(): Promise<readonly MeasurementRecord[]> {
    return this.#storage.readMeasurements();
  }

  /** The records of every writer's usage log. */
  async readUsage(): Promise<readonly UsageRecord[]> {
    // Writer logs are append-only. Resolve snapshots before filtering by reporting period.
    const records = await this.#storage.readUsage();
    const latest = new Map<string, UsageRecord>();
    for (const record of records) {
      if (record.voice) latest.set(record.voice.id, record);
    }
    return records.filter((record) => !record.voice || latest.get(record.voice.id) === record);
  }

  /** The sources that can be read, the latest import first. */
  async list(): Promise<SourceSummary[]> {
    return (await this.listing()).sources;
  }

  /**
   * The sources of the library, the latest import first, and the sources on disk that cannot be
   * read, which are left out of `sources`.
   */
  async listing(): Promise<{
    readonly sources: SourceSummary[];
    readonly unreadable: { readonly id: string; readonly title?: string }[];
  }> {
    const listed = await this.#listSources();
    const unreadable = [...listed.unreadable];
    const summaries = await Promise.all(
      listed.sources.map(async (source) => {
        try {
          return await this.#summarize(source);
        } catch (error) {
          unreadable.push({ id: source.id, title: latestVersion(source).metadata.title, error });
          return undefined;
        }
      }),
    );
    this.#reportUnreadable(unreadable);
    return {
      sources: summaries
        .filter((summary) => summary !== undefined)
        .filter(({ id }) => !this.#gone(id))
        .sort((a, b) => b.importedAt - a.importedAt),
      unreadable: unreadable
        .filter(({ id }) => !this.#gone(id))
        .map(({ id, title }) => ({ id, ...(title === undefined ? {} : { title }) })),
    };
  }

  /** The stored sources without the removed ones. */
  async #listSources(): Promise<SourceListing> {
    await this.#observeRemovals();
    const listing = await this.#storage.listSources();
    return {
      sources: listing.sources.filter(({ id }) => !this.#gone(id)),
      unreadable: listing.unreadable.filter(({ id }) => !this.#gone(id)),
    };
  }

  /** Logs why sources cannot be read, once until the reason changes or the source can be read. */
  #reportUnreadable(unreadable: readonly UnreadableSource[]): void {
    const reasons = new Map<string, string>();
    for (const { id, error } of unreadable) {
      // A source removed during the read has lost its files on purpose.
      if (this.#gone(id)) continue;
      const reason = describeError(error);
      reasons.set(id, reason);
      if (this.#unreadableReasons.get(id) !== reason)
        this.#log(`source ${id} cannot be read and is left out of the library: ${reason}`);
    }
    this.#unreadableReasons = reasons;
  }

  async import(input: ImportInput): Promise<ImportResponse> {
    const sourceId = newId();
    const versionId = newId();
    const imported = await importSource(input, {
      versionId,
      importedAt: this.#now(),
      ownWriting: this.#installation.settings.ownWriting,
      ...(this.#fetch === undefined ? {} : { fetch: this.#fetch }),
    });
    if (!imported.ok) {
      return { ok: false, error: imported.error };
    }
    const { metadata, version, assets, originals, warnings } = imported.value;
    await this.#storage.writeVersion(sourceId, versionId, {
      metadata: {
        kind: metadata.kind,
        title: metadata.title,
        authors: metadata.authors,
        ...(metadata.language === undefined ? {} : { language: metadata.language }),
        fiction: metadata.fiction,
        ...(metadata.cover === undefined ? {} : { cover: metadata.cover }),
        origin: metadata.origin,
        importedAt: metadata.importedAt,
        ...(metadata.folder === undefined ? {} : { folder: metadata.folder }),
      },
      document: version,
      assets: assets.map((asset) => ({ path: asset.name, bytes: asset.bytes })),
      originals,
    });
    const source = await this.#storage.readSource(sourceId);
    if (source === undefined) {
      throw new Error(`The version just written for source ${sourceId} cannot be read.`);
    }
    return { ok: true, source: await this.#summarize(source), warnings: [...warnings] };
  }

  /**
   * Records the reader's mark on a source: `ownWriting` or `untrusted` overrides the folders
   * marked in the settings, and null removes the mark. Returns undefined for an unknown source.
   */
  async setTrust(sourceId: string, trust: TrustLevel | null): Promise<SourceSummary | undefined> {
    const source = await this.#readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    const records = await this.#observeRecords(sourceId);
    if (this.#gone(sourceId)) return undefined;
    const record: SourceRecord = {
      ...this.#stamp(latestOf(records.filter((record) => record.kind === "trust"))),
      kind: "trust",
      trust,
    };
    await this.#storage.appendRecord(sourceId, record);
    return this.#summarize(source);
  }

  /**
   * Records whether the reader considers a source fiction, or with null returns it to the
   * importer's suggestion. Returns undefined for an unknown source.
   */
  async setFiction(sourceId: string, fiction: boolean | null): Promise<SourceSummary | undefined> {
    const source = await this.#readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    const records = await this.#observeRecords(sourceId);
    if (this.#gone(sourceId)) return undefined;
    await this.#storage.appendRecord(sourceId, {
      ...this.#stamp(latestOf(records.filter((record) => record.kind === "fiction"))),
      kind: "fiction",
      fiction,
    });
    return this.#summarize(source);
  }

  async document(sourceId: string, device: string): Promise<DocumentResponse | undefined> {
    const source = await this.#readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    return this.#liveRead(sourceId, () => this.#readDocument(source, device), undefined);
  }

  async #readDocument(source: StoredSource, device: string): Promise<DocumentResponse> {
    const sourceId = source.id;
    const latest = latestVersion(source);
    const document = await this.#version(sourceId, latest.id);
    const stored = (await this.#storage.readPositions(sourceId)).get(device);
    let position: SourcePosition | undefined;
    if (stored !== undefined) {
      const anchor: Anchor = {
        blockId: stored.blockId,
        quote: stored.quote,
        ...(stored.prefix === undefined ? {} : { prefix: stored.prefix }),
        ...(stored.suffix === undefined ? {} : { suffix: stored.suffix }),
      };
      // A position stored in an earlier version is found in the latest one by its quotation.
      const relocated =
        stored.versionId === latest.id
          ? ({ ok: true, value: anchor } as const)
          : relocateAnchor(document, anchor);
      const resolved = relocated.ok
        ? resolvePosition(document, { anchor: relocated.value, edge: stored.edge })
        : undefined;
      const chapterId =
        stored.versionId === latest.id
          ? stored.chapterId
          : relocated.ok
            ? indexLeafBlocks(document).get(relocated.value.blockId)?.chapterId
            : undefined;
      if (resolved?.ok === true && chapterId !== undefined) {
        position = {
          chapterId,
          ...resolved.value,
          ...(stored.versionId === latest.id &&
            stored.arrangement && { arrangement: stored.arrangement }),
        };
      }
    }
    return {
      source: await this.#summarize(source),
      versionId: latest.id,
      chapters: document.chapters.map(outlineOf),
      ...(position === undefined ? {} : { position }),
      flagged: await this.flagged(sourceId, latest.id),
    };
  }

  /** The versions of a source, the latest last, or undefined for an unknown source. */
  async versionList(sourceId: string): Promise<VersionSummary[] | undefined> {
    const source = await this.#readSource(sourceId);
    if (source === undefined) return undefined;
    const latest = latestVersion(source);
    return source.versions.map((version) => ({
      id: version.id,
      title: version.metadata.title,
      importedAt: version.metadata.importedAt,
      current: version.id === latest.id,
    }));
  }

  /** The outline of one version of a source, without a reading position. */
  async versionDocument(
    sourceId: string,
    versionId: string,
  ): Promise<DocumentResponse | undefined> {
    const source = await this.#readSource(sourceId);
    if (source?.versions.some((version) => version.id === versionId) !== true) return undefined;
    return this.#liveRead(
      sourceId,
      async () => {
        const document = await this.#version(sourceId, versionId);
        return {
          source: await this.#summarize(source),
          versionId,
          chapters: document.chapters.map(outlineOf),
          flagged: await this.flagged(sourceId, versionId),
        };
      },
      undefined,
    );
  }

  /** The stored patch layer of one version of a source, or undefined for an unknown version. */
  async versionLayer(sourceId: string, versionId: string): Promise<PatchLayer | undefined> {
    const source = await this.#readSource(sourceId);
    if (source?.versions.some((version) => version.id === versionId) !== true) return undefined;
    await this.settleVersion(sourceId, versionId);
    return this.#liveRead(sourceId, () => this.loadLayer(sourceId, versionId), undefined);
  }

  /**
   * Imports the origin of a source again and compares it with the latest version. The origin has
   * changed when its original files differ from the latest version's and the imported document
   * or its metadata differ as well, so an unchanged file makes no version, also after the importer
   * changed, and a web page whose markup changed around the same content makes none either.
   */
  async checkOrigin(sourceId: string): Promise<OriginCheck | undefined> {
    const source = await this.#readSource(sourceId);
    if (source === undefined) return undefined;
    const latest = latestVersion(source);
    const origin = latest.metadata.origin;
    const versionId = newId();
    const binding = await this.#setFolder(sourceId, latest.metadata);
    if (binding !== undefined && "error" in binding)
      return { outcome: "failed", error: binding.error };
    const folder = binding?.folder;
    const { trust } = await this.#trustOf(await this.#observeRecords(sourceId), latest);
    const load = (fetch: typeof globalThis.fetch | undefined) =>
      importSource(
        origin.kind === "path"
          ? { kind: "path", path: origin.path }
          : { kind: "address", url: origin.url },
        {
          versionId,
          importedAt: Math.max(this.#now(), latest.metadata.importedAt + 1),
          ownWriting: this.#installation.settings.ownWriting,
          trusted: trust === "ownWriting",
          ...(fetch === undefined ? {} : { fetch }),
          // A Markdown set's text keeps coming from the folder it was bound to.
          ...(folder === undefined ? {} : { folder }),
        },
      );
    // A file or folder is first read without fetching its remote images, so that a check of an
    // unchanged origin sends no request; the images are fetched when its files changed.
    if (origin.kind === "path") {
      const offline = await load(refuseFetch);
      if (!offline.ok) return { outcome: "failed", error: offline.error };
      const unchanged = await this.#liveRead(
        sourceId,
        async () =>
          sameFiles(
            await this.#storage.readOriginals(sourceId, latest.id),
            offline.value.originals,
          ),
        undefined,
      );
      if (unchanged === undefined) return undefined;
      if (unchanged) return { outcome: "unchanged" };
    }
    const imported = await load(this.#fetch);
    if (!imported.ok) return { outcome: "failed", error: imported.error };
    return this.#liveRead(
      sourceId,
      async (): Promise<OriginCheck> => {
        const { metadata, version, assets, originals } = imported.value;
        const stored = await this.#storage.readOriginals(sourceId, latest.id);
        if (sameFiles(stored, originals)) return { outcome: "unchanged" };
        const storedAssets = await this.#storage.listAssets(sourceId, latest.id);
        const previous = await this.#version(sourceId, latest.id);
        if (
          isDeepStrictEqual(renameVersion(previous, latest.id, versionId), version) &&
          metadata.title === latest.metadata.title &&
          isDeepStrictEqual(metadata.authors, latest.metadata.authors) &&
          metadata.language === latest.metadata.language &&
          metadata.kind === latest.metadata.kind &&
          metadata.cover === latest.metadata.cover &&
          isDeepStrictEqual([...storedAssets].sort(), assets.map((asset) => asset.name).sort())
        )
          return { outcome: "unchanged" };
        return {
          outcome: "changed",
          update: {
            versionId,
            previous,
            next: version,
            version: {
              metadata: {
                kind: metadata.kind,
                title: metadata.title,
                authors: metadata.authors,
                ...(metadata.language === undefined ? {} : { language: metadata.language }),
                fiction: metadata.fiction,
                ...(metadata.cover === undefined ? {} : { cover: metadata.cover }),
                origin: metadata.origin,
                importedAt: metadata.importedAt,
                previous: latest.id,
                ...(metadata.folder === undefined ? {} : { folder: metadata.folder }),
              },
              document: version,
              assets: assets.map((asset) => ({ path: asset.name, bytes: asset.bytes })),
              originals,
            },
          },
        };
      },
      undefined,
    );
  }

  /**
   * Makes a new version of a source from a changed origin and moves the layer and rules of the
   * version it was made from to it. Answers the move, or undefined when another writer's move
   * of the version was already read.
   */
  async publishVersion(sourceId: string, update: OriginUpdate): Promise<PlannedMove | undefined> {
    this.#assertPresent(sourceId);
    const source = await this.#readSource(sourceId);
    if (source === undefined)
      throw new DiagnosticError(`Source ${sourceId} was removed from the library.`);
    if (latestVersion(source).id !== update.version.metadata.previous)
      throw new DiagnosticError(`Source ${sourceId} gained another version during the update.`);
    await this.settleVersion(sourceId, update.version.metadata.previous);
    // A removal during the settlement leaves no new version.
    this.#assertPresent(sourceId);
    await this.#storage.writeVersion(sourceId, update.versionId, update.version);
    return this.settleVersion(sourceId, update.versionId);
  }

  /**
   * The folder that a Markdown file set's text has to come from: the one its latest version
   * keeps, or the earliest binding in the logs. A set written before either existed is bound
   * now to the folder its origin resolves to, also when its check finds no change; an origin that
   * cannot be resolved or that resolves to something other than a folder fails the check and
   * binds nothing, so that the next check tries again. Undefined for other sources.
   */
  async #setFolder(
    sourceId: string,
    metadata: VersionMetadata,
  ): Promise<{ readonly folder: string } | { readonly error: ImportError } | undefined> {
    if (metadata.kind !== "markdownSet" || metadata.origin.kind !== "path") return undefined;
    if (metadata.folder !== undefined) return { folder: metadata.folder };
    const bound = (await this.#observeRecords(sourceId))
      .filter((record) => record.kind === "folderBound")
      .sort(compareStamped)
      .at(0)?.folder;
    if (bound !== undefined) return { folder: bound };
    const origin = metadata.origin.path;
    let folder: string;
    try {
      folder = await realpath(origin);
      if (!(await stat(folder)).isDirectory())
        return { error: { kind: "outsideFolder", path: folder, folder: origin } };
    } catch (error) {
      const code = (error as { code?: string }).code;
      return {
        error:
          code === "ENOENT"
            ? { kind: "notFound", path: origin }
            : { kind: "unreadable", path: origin, reason: code ?? describeError(error) },
      };
    }
    this.#assertPresent(sourceId);
    await this.#storage.appendRecords(sourceId, [
      { kind: "folderBound", folder, ...this.#stamp() },
    ]);
    return { folder };
  }

  /**
   * Moves the layer and rules of the version that `versionId` was made from to it, unless a
   * writer's `versionMoved` record says that this happened. The version is on disk before its
   * records are written, so records never name a version that is not there, and the move is
   * derived from the records of the earlier version alone: a writer that finds the version before
   * the records of the writer that made it, through synchronization or after an interruption,
   * writes the same records. Answers the move it wrote, or undefined.
   */
  settleVersion(sourceId: string, versionId: string): Promise<PlannedMove | undefined> {
    const key = `${sourceId}/${versionId}`;
    let settling = this.#settling.get(key);
    if (settling === undefined) {
      settling = this.#settleVersion(sourceId, versionId).finally(() => {
        this.#settling.delete(key);
      });
      this.#settling.set(key, settling);
    }
    return settling;
  }

  async #settleVersion(sourceId: string, versionId: string): Promise<PlannedMove | undefined> {
    const source = await this.#readSource(sourceId);
    const from = source?.versions.find((version) => version.id === versionId)?.metadata.previous;
    if (source === undefined || from === undefined) return undefined;
    if (!source.versions.some((version) => version.id === from)) return undefined;
    const moved = (records: readonly SourceRecord[]) =>
      records.some((record) => record.kind === "versionMoved" && record.versionId === versionId);
    // A settled version needs no walk through the versions before it.
    if (moved(await this.#observeRecords(sourceId))) return undefined;
    // The earlier version is complete before its layer moves on.
    await this.settleVersion(sourceId, from);
    const records = await this.#observeRecords(sourceId);
    if (moved(records)) return undefined;
    const [previous, next] = await Promise.all([
      this.#version(sourceId, from),
      this.#version(sourceId, versionId),
    ]);
    const plan = planMove({
      previous,
      next,
      layer: layerOf(records, from, this.#deletedConversations.get(sourceId)),
      ruleSet: ruleSetOf(records),
    });
    // A move that was interrupted after part of its records were written fills in only what is
    // missing, so it never supersedes a state that those records already give.
    const present = presentState(records, versionId);
    const ruleRecords = plan.records.filter((record) => !present.has(record));
    const patches = plan.layer.patches.filter(
      (patch) =>
        !present.patches.has(patch.id) &&
        !(patch.trigger.kind === "rule" && present.deletedRules.has(patch.trigger.ruleId)),
    );
    this.#assertPresent(sourceId);
    if (ruleRecords.length > 0) await this.recordRules(sourceId, ruleRecords);
    // A removal while the rules were recorded leaves the rest unwritten and unremembered; a write
    // that a removal overtakes leaves at the next read of the removal logs.
    this.#assertPresent(sourceId);
    const appended: SourceRecord[] = [];
    if (patches.length > 0) {
      const record: PatchRecord = {
        kind: "patches",
        versionId,
        ...this.#stamp(),
        states: patches.map((patch) => ({ patchId: patch.id, erase: false, patch })),
      };
      this.#notePatchStamps(sourceId, record);
      appended.push(record);
    }
    // The marker follows the records it vouches for in the same log.
    appended.push({ kind: "versionMoved", versionId, from, ...this.#stamp() });
    await this.#storage.appendRecords(sourceId, appended);
    // Nothing is announced of a source removed meanwhile.
    if (this.#gone(sourceId)) return plan;
    for (const listener of this.#moveListeners) {
      try {
        listener(sourceId, { versionId, from, plan });
      } catch (error) {
        this.#log(`a part of the service did not follow a new version: ${describeError(error)}`);
      }
    }
    return plan;
  }

  /**
   * Registers a listener that is called after this writer moved the layer and rules of a source
   * to a new version, whether it made the version or found it without its move.
   */
  onVersionMoved(
    listener: (
      sourceId: string,
      move: { readonly versionId: string; readonly from: string; readonly plan: PlannedMove },
    ) => void,
  ): void {
    this.#moveListeners.push(listener);
  }

  /** Whether a source version has a scan outcome or a running scan. */
  async scanRecorded(sourceId: string, versionId: string): Promise<boolean> {
    if (this.#scanning.has(`${sourceId}/${versionId}`)) return true;
    return latestScan(await this.#observeRecords(sourceId), versionId) !== undefined;
  }

  /**
   * The latest version of a source when it still awaits its import scan: the source is untrusted,
   * the version was made from another one, a writer recorded its move, and it has no scan outcome
   * and no running scan. The work after its move then failed or did not run.
   */
  async awaitingScan(sourceId: string): Promise<string | undefined> {
    const summary = await this.summary(sourceId);
    if (
      summary?.trust !== "untrusted" ||
      summary.versionCount < 2 ||
      summary.scan.state !== "notScanned" ||
      summary.scan.reason !== "notRun"
    )
      return undefined;
    const records = await this.#observeRecords(sourceId);
    const moved = records.some(
      (record) => record.kind === "versionMoved" && record.versionId === summary.versionId,
    );
    return moved && latestScan(records, summary.versionId) === undefined
      ? summary.versionId
      : undefined;
  }

  /**
   * The passages of a source version that its latest scan flagged, also when that scan failed
   * before the end of the document.
   */
  async flagged(sourceId: string, versionId: string): Promise<FlaggedPassage[]> {
    const scan = latestScan(await this.#observeRecords(sourceId), versionId);
    return scan?.flagged.map((passage) => ({ ...passage })) ?? [];
  }

  /** Marks the scan of a source version as running or ended, for the scan status. */
  setScanning(sourceId: string, versionId: string, running: boolean): void {
    const key = `${sourceId}/${versionId}`;
    if (running) this.#scanning.add(key);
    else this.#scanning.delete(key);
  }

  /** Records the outcome of the scan of a source version in this writer's log. */
  async recordScan(
    sourceId: string,
    versionId: string,
    scan: Pick<ScanRecord, "outcome" | "reason" | "flagged">,
  ): Promise<void> {
    // A scan that ends after its source was removed leaves no record.
    if (await this.#isRemoved(sourceId)) return;
    const records = await this.#observeRecords(sourceId);
    const scans = records.filter(
      (record) => record.kind === "scan" && record.versionId === versionId,
    );
    if (this.#gone(sourceId)) return;
    await this.#storage.appendRecord(sourceId, {
      ...this.#stamp(latestOf(scans)),
      kind: "scan",
      versionId,
      outcome: scan.outcome,
      ...(scan.reason === undefined ? {} : { reason: scan.reason }),
      flagged: scan.flagged,
    });
  }

  /** The IDs of the sources that can be read, with the ID of each one's latest version. */
  async versions(): Promise<{ sourceId: string; versionId: string }[]> {
    return (await this.#listSources()).sources.map((source) => ({
      sourceId: source.id,
      versionId: latestVersion(source).id,
    }));
  }

  /**
   * Visits each version in the search scope in stable source order. Annotation records are read
   * afresh, so editing or removing a note takes effect on the next search. The document body is
   * loaded only when the searcher needs to index this immutable version.
   */
  async *searchableVersions(sourceId?: string, versionId?: string) {
    // A search of the whole library passes over a source that cannot be read; a search of that
    // source alone fails.
    const passOver = <T>(id: string, read: () => Promise<T>): Promise<T | undefined> =>
      sourceId !== undefined
        ? read()
        : read().catch((error: unknown) => {
            this.#log(
              `source ${id} cannot be read and is left out of a search: ${describeError(error)}`,
            );
            return undefined;
          });
    if (sourceId !== undefined) await this.#observeRemovals();
    const sources =
      sourceId === undefined
        ? (await this.#listSources()).sources
        : [await this.#storage.readSource(sourceId)];
    for (const source of sources
      .filter((value) => value !== undefined)
      .sort((a, b) => a.id.localeCompare(b.id))) {
      if (this.#gone(source.id)) continue;
      const version =
        versionId === undefined
          ? latestVersion(source)
          : source.versions.find((entry) => entry.id === versionId);
      if (version === undefined) continue;
      const readRecords = () => this.#observeRecords(source.id, { maintain: false });
      const records = await passOver(source.id, async () => {
        const read = await readRecords();
        if (
          version.metadata.previous === undefined ||
          read.some((record) => record.kind === "versionMoved" && record.versionId === version.id)
        )
          return read;
        // A source version can arrive before its patch records after an interrupted update.
        await this.settleVersion(source.id, version.id);
        return readRecords();
      });
      if (records === undefined || this.#gone(source.id)) continue;
      yield {
        sourceId: source.id,
        versionId: version.id,
        title: version.metadata.title,
        layer: layerOf(records, version.id, this.#deletedConversations.get(source.id)),
        document: () =>
          passOver(source.id, () =>
            this.#liveRead(source.id, () => this.#version(source.id, version.id), undefined),
          ),
      };
    }
  }

  /** Stores an image fetched for agent output in a source; `name` is derived from its content. */
  async storeFetched(sourceId: string, name: string, bytes: Uint8Array): Promise<string> {
    this.#assertPresent(sourceId);
    const asset = `${this.#installation.writerId}/${name}`;
    if (await this.#storage.writeFetched(sourceId, name, bytes)) {
      this.#provisionalFetched.add(`${sourceId}/${asset}`);
    }
    return asset;
  }

  /** Records that these patches committed their fetched images. */
  trackCommittedFetched(sourceId: string, patches: Iterable<Patch>): void {
    for (const patch of patches) {
      for (const asset of fetchedAssets(patch))
        this.#provisionalFetched.delete(`${sourceId}/${asset}`);
    }
  }

  async fetched(
    sourceId: string,
    writer: string,
    name: string,
  ): Promise<{ bytes: Uint8Array; mediaType: string } | undefined> {
    const mediaType = MEDIA_TYPES[name.slice(name.lastIndexOf(".") + 1)];
    if (mediaType === undefined || (await this.#isRemoved(sourceId))) {
      return undefined;
    }
    const bytes = await this.#liveRead(
      sourceId,
      () => this.#readFetched(sourceId, writer, name),
      undefined,
    );
    return bytes === undefined ? undefined : { bytes, mediaType };
  }

  async #readFetched(
    sourceId: string,
    writer: string,
    name: string,
  ): Promise<Uint8Array | undefined> {
    const bytes = await this.#storage.readFetched(sourceId, writer, name);
    if (bytes !== undefined) return bytes;
    const staged = await this.#storage.readStagedFetched(sourceId, writer, name);
    if (staged !== undefined) {
      // Serving reads the records without the log maintenance that writes, so that a failing
      // write elsewhere in the source cannot hide a committed image.
      const committed = await this.#committedFetched(sourceId, { maintain: false });
      return committed.has(`${writer}/${name}`) ? staged : undefined;
    }
    // The atomic rename may have moved the file between the two reads.
    return this.#storage.readFetched(sourceId, writer, name);
  }

  /** Stages missing files of this writer from memory for patches being added or replaced. */
  async stageRestoredFetched(
    sourceId: string,
    changes: Iterable<{ readonly patch: Patch; readonly operationIndex: number }>,
    staged: Set<string>,
  ): Promise<{ operationIndex: number; asset: string } | undefined> {
    this.#assertPresent(sourceId);
    const prefix = `${this.#installation.writerId}/`;
    const assets = new Map<string, number>();
    for (const { patch, operationIndex } of changes) {
      for (const asset of fetchedAssets(patch)) {
        if (asset.startsWith(prefix) && !assets.has(asset)) assets.set(asset, operationIndex);
      }
    }
    if (assets.size === 0) return undefined;
    const { published, staged: staging } = await this.#storage.listFetched(sourceId);
    const present = new Set(published);
    const pending = new Set(staging);
    let committed: ReadonlySet<string> | undefined;
    const restore = new Map<string, Uint8Array>();
    for (const [asset, operationIndex] of assets) {
      const name = asset.slice(prefix.length);
      if (!fetchedName.Check(name)) return { operationIndex, asset };
      if (present.has(name)) continue;
      if (pending.has(name)) {
        committed ??= await this.#committedFetched(sourceId);
        if (committed.has(asset)) continue;
        // A stage that a stored patch referred to keeps its bytes until cleanup moves them to
        // memory, so a restore before that cleanup takes them from the stage.
        if (this.#committedStaged.get(sourceId)?.has(name) === true) {
          const bytes = await this.#storage.readStagedFetched(
            sourceId,
            this.#installation.writerId,
            name,
          );
          if (bytes !== undefined && name.startsWith(`${assetDigest(bytes)}.`)) {
            staged.add(name);
            continue;
          }
        }
      }
      const bytes = this.#deletedFetched.get(`${sourceId}/${asset}`);
      if (bytes === undefined || !name.startsWith(`${assetDigest(bytes)}.`)) {
        return { operationIndex, asset };
      }
      restore.set(name, bytes);
    }
    for (const [name, bytes] of restore) {
      staged.add(name);
      await this.#storage.stageFetched(sourceId, name, bytes);
    }
    return undefined;
  }

  /** Publishes stages created by a transaction whose patch record has been stored. */
  async publishRestoredFetched(sourceId: string, staged: ReadonlySet<string>): Promise<void> {
    if (staged.size === 0) return;
    const remembered = this.#rememberCommittedStages(sourceId, staged);
    for (const name of staged) {
      await this.#storage.publishFetched(sourceId, name);
      remembered.delete(name);
    }
    if (remembered.size === 0) this.#committedStaged.delete(sourceId);
  }

  #rememberCommittedStages(sourceId: string, names: Iterable<string>): Set<string> {
    const remembered = this.#committedStaged.get(sourceId) ?? new Set<string>();
    for (const name of names) remembered.add(name);
    this.#committedStaged.set(sourceId, remembered);
    return remembered;
  }

  /** Discards stages left by failed submissions while preserving earlier committed restores. */
  async discardUncommittedStagedFetched(sourceId: string): Promise<void> {
    if (this.#gone(sourceId)) return;
    const { staged } = await this.#storage.listFetched(sourceId);
    if (staged.length === 0) {
      this.#committedStaged.delete(sourceId);
      return;
    }
    await this.#reconcileStagedFetched(sourceId, staged, await this.#committedFetched(sourceId));
  }

  /**
   * Finishes committed restores and removes fetched images that no stored patch or kept popover
   * refers to. A staged image needs a stored patch reference to reach its final path.
   */
  async removeUnusedFetched(sourceId: string, kept: ReadonlySet<string>): Promise<void> {
    if (await this.#isRemoved(sourceId)) return;
    const { published, staged } = await this.#storage.listFetched(sourceId);
    if (staged.length === 0) this.#committedStaged.delete(sourceId);
    if (published.length === 0 && staged.length === 0) return;
    const committed = await this.#committedFetched(sourceId);
    // A stage that cannot be finished or removed does not keep unrelated images on disk.
    const failures: unknown[] = [];
    if (staged.length > 0) {
      try {
        await this.#reconcileStagedFetched(sourceId, staged, committed, new Set(published));
      } catch (error) {
        failures.push(error);
      }
    }
    const writer = this.#installation.writerId;
    for (const name of published) {
      const asset = `${writer}/${name}`;
      if (committed.has(asset) || kept.has(asset)) continue;
      const key = `${sourceId}/${asset}`;
      try {
        const bytes = this.#provisionalFetched.has(key)
          ? undefined
          : await this.#storage.readFetched(sourceId, writer, name);
        await this.#storage.deleteFetched(sourceId, name);
        if (bytes !== undefined) this.#keepDeletedFetched(key, bytes);
        this.#provisionalFetched.delete(key);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new DiagnosticError(
        `Image cleanup failed for source ${sourceId}: ${failures.map(describeError).join("; ")}`,
        { cause: new AggregateError(failures) },
      );
    }
  }

  /** With a published inventory, also finishes restores whose final file is missing. */
  async #reconcileStagedFetched(
    sourceId: string,
    staged: readonly string[],
    committed: ReadonlySet<string>,
    published?: ReadonlySet<string>,
  ): Promise<void> {
    const writer = this.#installation.writerId;
    const remembered = this.#committedStaged.get(sourceId);
    const pending = new Set<string>();
    const failures: unknown[] = [];
    for (const name of staged) {
      const asset = `${writer}/${name}`;
      const key = `${sourceId}/${asset}`;
      const referenced = fetchedName.Check(name) && committed.has(asset);
      const wasCommitted = referenced || remembered?.has(name) === true;
      try {
        if (referenced) {
          if (published === undefined || published.has(name)) pending.add(name);
          else await this.#storage.publishFetched(sourceId, name);
        } else {
          const bytes = wasCommitted
            ? await this.#storage.readStagedFetched(sourceId, writer, name)
            : undefined;
          await this.#storage.deleteStagedFetched(sourceId, name);
          if (bytes !== undefined) this.#keepDeletedFetched(key, bytes);
        }
      } catch (error) {
        if (wasCommitted) pending.add(name);
        failures.push(error);
      }
    }
    if (pending.size === 0) this.#committedStaged.delete(sourceId);
    else this.#committedStaged.set(sourceId, pending);
    if (failures.length > 0) {
      throw new DiagnosticError(
        `Image staging cleanup failed for source ${sourceId}: ${failures.map(describeError).join("; ")}`,
        { cause: new AggregateError(failures) },
      );
    }
  }

  #keepDeletedFetched(key: string, bytes: Uint8Array): void {
    const previous = this.#deletedFetched.get(key);
    if (previous !== undefined) {
      this.#deletedFetched.delete(key);
      this.#deletedFetchedBytes -= previous.byteLength;
    }
    this.#deletedFetched.set(key, bytes);
    this.#deletedFetchedBytes += bytes.byteLength;
    for (const [oldest, value] of this.#deletedFetched) {
      if (this.#deletedFetchedBytes <= DELETED_FETCHED_BYTES) break;
      this.#deletedFetched.delete(oldest);
      this.#deletedFetchedBytes -= value.byteLength;
    }
  }

  async #committedFetched(
    sourceId: string,
    options?: { readonly maintain?: boolean },
  ): Promise<ReadonlySet<string>> {
    const source = await this.#readSource(sourceId);
    const used = new Set<string>();
    if (source === undefined) return used;
    const records = await this.#observeRecords(sourceId, options);
    for (const version of source.versions) {
      for (const patch of layerOf(records, version.id, this.#deletedConversations.get(sourceId))
        .patches) {
        for (const asset of fetchedAssets(patch)) used.add(asset);
      }
    }
    for (const { messages } of await this.conversations(sourceId, options)) {
      for (const message of messages) {
        if (message.role === "agent") {
          for (const asset of fetchedAssets(message.body)) used.add(asset);
        }
      }
    }
    return used;
  }

  /** A chapter of the latest version, or of the version `versionId`. */
  async chapter(
    sourceId: string,
    chapterId: string,
    versionId?: string,
  ): Promise<ChapterResponse | undefined> {
    const source = await this.#readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    if (versionId !== undefined && !source.versions.some((version) => version.id === versionId))
      return undefined;
    versionId ??= latestVersion(source).id;
    const document = await this.#liveRead(
      sourceId,
      () => this.#version(sourceId, versionId),
      undefined,
    );
    const chapter = document?.chapters.find((candidate) => candidate.id === chapterId);
    return chapter === undefined ? undefined : { versionId, chapter };
  }

  /**
   * The chapter that holds a block, and its version: the latest version, or the earlier version
   * whose ID begins the block's ID, since block IDs are derived from their version's ID.
   */
  async locate(
    sourceId: string,
    blockId: string,
  ): Promise<{ chapterId: string; versionId: string } | undefined> {
    const source = await this.#readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    const latest = latestVersion(source).id;
    const named = source.versions.find((version) => blockId.startsWith(`${version.id}.`))?.id;
    for (const versionId of named === undefined || named === latest ? [latest] : [latest, named]) {
      const document = await this.#liveRead(
        sourceId,
        () => this.#version(sourceId, versionId),
        undefined,
      );
      const chapterId = document?.chapters.find((chapter) =>
        containsBlock(chapter.blocks, blockId),
      )?.id;
      if (chapterId !== undefined) return { chapterId, versionId };
    }
    return undefined;
  }

  /** Stores the position at the top of a device's view as an anchor in the source version. */
  async setPosition(
    sourceId: string,
    device: string,
    versionId: string,
    position: SourcePosition,
  ): Promise<PositionOutcome> {
    const source = await this.#readSource(sourceId);
    if (source?.versions.some((version) => version.id === versionId) !== true) {
      return "notFound";
    }
    const document = await this.#liveRead(
      sourceId,
      () => this.#version(sourceId, versionId),
      undefined,
    );
    if (document === undefined) return "notFound";
    const chapter = document.chapters.find((candidate) => candidate.id === position.chapterId);
    if (chapter === undefined || !containsBlock(chapter.blocks, position.blockId)) {
      return "unresolved";
    }
    const anchored = anchorPosition(document, {
      blockId: position.blockId,
      offset: position.offset,
    });
    if (!anchored.ok) {
      return "unresolved";
    }
    const { anchor, edge } = anchored.value;
    if (this.#gone(sourceId)) return "notFound";
    await this.#storage.writePosition(sourceId, device, {
      versionId,
      chapterId: position.chapterId,
      blockId: anchor.blockId,
      quote: anchor.quote,
      ...(anchor.prefix === undefined ? {} : { prefix: anchor.prefix }),
      ...(anchor.suffix === undefined ? {} : { suffix: anchor.suffix }),
      edge,
      ...(position.arrangement && { arrangement: position.arrangement }),
      updatedAt: this.#now(),
    });
    return "stored";
  }

  async asset(
    sourceId: string,
    versionId: string,
    name: string,
  ): Promise<{ bytes: Uint8Array; mediaType: string } | undefined> {
    const mediaType = MEDIA_TYPES[name.slice(name.lastIndexOf(".") + 1)];
    if (mediaType === undefined || (await this.#isRemoved(sourceId))) {
      return undefined;
    }
    const bytes = await this.#liveRead(
      sourceId,
      () => this.#storage.readAsset(sourceId, versionId, name),
      undefined,
    );
    if (bytes !== undefined) {
      return { bytes, mediaType };
    }
    return this.#legacyCoverAsset(sourceId, versionId, name);
  }

  async #summarize(
    source: StoredSource,
    version: StoredVersion = latestVersion(source),
  ): Promise<SourceSummary> {
    const { metadata } = version;
    const first = source.versions[0] ?? version;
    const records = await this.#observeRecords(source.id);
    const { trust, basis } = await this.#trustOf(records, version);
    const fictionMark = records
      .filter((record) => record.kind === "fiction")
      .sort(compareStamped)
      .at(-1)?.fiction;
    const cover = metadata.cover ?? (await this.#legacyCoverName(source.id, version));
    return {
      id: source.id,
      versionId: version.id,
      kind: metadata.kind,
      title: metadata.title,
      authors: [...metadata.authors],
      ...(metadata.language === undefined ? {} : { language: metadata.language }),
      origin: metadata.origin,
      importedAt: first.metadata.importedAt,
      ...(source.versions.length > 1 ? { updatedAt: metadata.importedAt } : {}),
      versionCount: source.versions.length,
      observed: isObserved(metadata),
      trust,
      trustBasis: basis,
      fiction: fictionMark ?? metadata.fiction ?? false,
      fictionBasis: fictionMark == null ? "importer" : "source",
      scan: this.#scanStatus(source.id, version.id, trust, records),
      ...(cover === undefined ? {} : { cover }),
    };
  }

  async #legacyCoverName(sourceId: string, version: StoredVersion): Promise<string | undefined> {
    if (!hasBookCoverFormat(version.metadata.kind)) {
      return undefined;
    }
    const key = `${sourceId}/${version.id}`;
    const known = this.#legacyCoverNames.get(key);
    if (known !== undefined) {
      return known ?? undefined;
    }
    const loaded = await this.#loadLegacyCover(sourceId, version);
    return loaded?.name;
  }

  async #legacyCoverAsset(
    sourceId: string,
    versionId: string,
    name: string,
  ): Promise<{ bytes: Uint8Array; mediaType: string } | undefined> {
    const key = `${sourceId}/${versionId}`;
    const cached = this.#legacyCoverBytes.get(key);
    if (cached !== undefined) {
      if (cached.name !== name) return undefined;
      this.#legacyCoverBytes.delete(key);
      this.#legacyCoverBytes.set(key, cached);
      return this.#live(sourceId, { bytes: cached.bytes, mediaType: cached.mediaType }, undefined);
    }
    const knownName = this.#legacyCoverNames.get(key);
    if (knownName !== undefined && knownName !== name) {
      return undefined;
    }
    const source = await this.#readSource(sourceId);
    const version = source?.versions.find((candidate) => candidate.id === versionId);
    if (
      version === undefined ||
      version.metadata.cover !== undefined ||
      !hasBookCoverFormat(version.metadata.kind)
    ) {
      return undefined;
    }
    const loaded = await this.#loadLegacyCover(sourceId, version);
    if (loaded?.name !== name) {
      return undefined;
    }
    return this.#live(sourceId, { bytes: loaded.bytes, mediaType: loaded.mediaType }, undefined);
  }

  #loadLegacyCover(sourceId: string, version: StoredVersion): Promise<Asset | undefined> {
    const key = `${sourceId}/${version.id}`;
    const running = this.#legacyCoverLoads.get(key);
    if (running !== undefined) {
      return running;
    }
    // Extractions run one at a time: a library listing summarizes every source at once, and each
    // extraction holds a whole original e-book in memory while it parses it synchronously.
    const task = this.#legacyCoverQueue
      .then(async (): Promise<Asset | undefined> => {
        if (this.#gone(sourceId)) {
          return undefined;
        }
        let originals: StoredFile[] | undefined;
        try {
          originals = await this.#liveRead(
            sourceId,
            () => this.#storage.readOriginals(sourceId, version.id),
            undefined,
          );
        } catch (error) {
          if (this.#gone(sourceId)) {
            return undefined;
          }
          // The miss is remembered so that later listings do not read the file again.
          this.#log(
            `the cover of ${sourceId}/${version.id} could not be read from its original file: ${describeError(error)}`,
          );
          this.#legacyCoverNames.set(key, null);
          return undefined;
        }
        if (originals === undefined || this.#gone(sourceId)) {
          return undefined;
        }
        const primary = originals[0];
        const extracted =
          primary === undefined
            ? undefined
            : extractCoverFromOriginal(version.metadata.kind, primary.bytes);
        if (this.#gone(sourceId)) {
          return undefined;
        }
        this.#legacyCoverNames.set(key, extracted?.name ?? null);
        if (extracted !== undefined) {
          this.#keepLegacyCover(key, extracted);
        }
        return extracted;
      })
      .finally(() => {
        if (this.#legacyCoverLoads.get(key) === task) {
          this.#legacyCoverLoads.delete(key);
        }
      });
    this.#legacyCoverQueue = task.then(
      () => undefined,
      () => undefined,
    );
    this.#legacyCoverLoads.set(key, task);
    return task;
  }

  #keepLegacyCover(key: string, asset: Asset): void {
    const previous = this.#legacyCoverBytes.get(key);
    if (previous !== undefined) {
      this.#legacyCoverBytes.delete(key);
      this.#legacyCoverCacheBytes -= previous.bytes.byteLength;
    }
    if (asset.bytes.byteLength > LEGACY_COVER_CACHE_BYTES) {
      return;
    }
    this.#legacyCoverBytes.set(key, asset);
    this.#legacyCoverCacheBytes += asset.bytes.byteLength;
    for (const [oldest, entry] of this.#legacyCoverBytes) {
      if (this.#legacyCoverCacheBytes <= LEGACY_COVER_CACHE_BYTES) break;
      this.#legacyCoverBytes.delete(oldest);
      this.#legacyCoverCacheBytes -= entry.bytes.byteLength;
    }
  }

  #scanStatus(
    sourceId: string,
    versionId: string,
    trust: TrustLevel,
    records: readonly SourceRecord[],
  ): ScanStatus {
    if (trust === "ownWriting") return { state: "notNeeded" };
    if (this.#scanning.has(`${sourceId}/${versionId}`)) return { state: "running" };
    const scan = latestScan(records, versionId);
    switch (scan?.outcome) {
      case undefined:
        return { state: "notScanned", reason: "notRun" };
      case "complete":
        return { state: "complete", flagged: scan.flagged.length };
      case "failed":
        return { state: "failed", flagged: scan.flagged.length };
      case "skipped":
        return { state: "notScanned", reason: scan.reason ?? "notRun" };
    }
  }

  async #trustOf(
    records: readonly SourceRecord[],
    version: StoredVersion,
  ): Promise<{ trust: TrustLevel; basis: TrustBasis }> {
    const latest = records
      .filter((record) => record.kind === "trust")
      .sort(compareStamped)
      .at(-1);
    if (latest?.trust != null) {
      return { trust: latest.trust, basis: "source" };
    }
    const { origin } = version.metadata;
    if (
      origin.kind === "path" &&
      (await trustOfPath(origin.path, this.#installation.settings.ownWriting)) === "ownWriting"
    ) {
      return { trust: "ownWriting", basis: "folder" };
    }
    return { trust: "untrusted", basis: "default" };
  }

  /**
   * Reads every writer's records of a source and advances the clock past them. A removed source
   * has no records.
   */
  async #observeRecords(
    sourceId: string,
    options?: { readonly maintain?: boolean },
  ): Promise<SourceRecord[]> {
    if (await this.#isRemoved(sourceId)) return [];
    const records = await this.#liveRead(
      sourceId,
      () =>
        this.#storage.readRecords(sourceId, {
          ...options,
          observe: (record) => {
            this.#clock.observe(record);
            if (this.#gone(sourceId)) return;
            if (record.kind === "patches") this.#notePatchStamps(sourceId, record);
            if (record.kind === "conversationDeleted")
              this.#observeDeletion(sourceId, record.conversationId, { record });
          },
        }),
      [],
    );
    // The maintenance writes into the source's log, which a concurrent removal refuses; the read
    // then answers as for a removed source.
    if (options?.maintain !== false)
      try {
        await this.#maintainConversationDeletions(sourceId);
      } catch (error) {
        // Only the refusal of this source's own removal; any other failure stays a failure.
        if (!(error instanceof SourceRemovedError && error.sourceId === sourceId)) throw error;
      }
    return this.#live(sourceId, records, []);
  }

  #notePatchStamps(sourceId: string, record: PatchRecord): void {
    let known = this.#patchStamps.get(sourceId);
    if (known === undefined) {
      known = new Map();
      this.#patchStamps.set(sourceId, known);
    }
    for (const { patchId } of record.states) {
      const key = patchKey(record.versionId, patchId);
      const latest = known.get(key);
      if (latest === undefined || compareTimestamps(record, latest) > 0)
        known.set(key, { time: record.time, counter: record.counter });
    }
  }

  /**
   * A stamp for a new record of this writer. A record that supersedes others passes the latest of
   * them, so that it orders after them even when they are dated beyond the clock's drift bound.
   */
  #stamp(...superseded: readonly (Timestamp | undefined)[]): Stamped {
    return { ...this.#clock.tickAfter(...superseded), writer: this.#installation.writerId };
  }

  #version(sourceId: string, versionId: string): Promise<SourceVersion> {
    const key = `${sourceId}/${versionId}`;
    const cached = this.#versions.get(key);
    if (cached !== undefined) {
      this.#versions.delete(key);
      this.#versions.set(key, cached);
      return cached;
    }
    const loading = this.#storage.readDocument(sourceId, versionId);
    this.#versions.set(key, loading);
    loading.catch(() => this.#versions.delete(key));
    while (this.#versions.size > OPEN_VERSIONS) {
      const oldest = this.#versions.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#versions.delete(oldest);
    }
    return loading;
  }
}

/** A fetch that sends nothing, for reading a local origin without its remote images. */
const refuseFetch: typeof globalThis.fetch = () =>
  Promise.reject(new Error("Remote images are not fetched while an origin is compared."));

function latestScan(records: readonly SourceRecord[], versionId: string): ScanRecord | undefined {
  return records
    .filter(
      (record): record is ScanRecord => record.kind === "scan" && record.versionId === versionId,
    )
    .sort(compareStamped)
    .at(-1);
}

/** The fetched images a patch refers to, as `<writer>/<name>`. */
export function fetchedAssets(value: unknown): string[] {
  const assets: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    if (
      record["type"] === "figure" &&
      record["blocked"] === undefined &&
      typeof record["fetchedFrom"] === "string" &&
      typeof record["asset"] === "string" &&
      record["asset"] !== ""
    ) {
      assets.push(record["asset"]);
    }
    for (const child of Object.values(record)) visit(child);
  };
  visit(value);
  return assets;
}

/** Whether a source kind can carry an embedded book cover in its original file. */
function hasBookCoverFormat(kind: InputKind): boolean {
  return kind === "epub" || kind === "azw3" || kind === "mobi";
}

/** Whether the service follows a version's origin for changes. */
export function isObserved(metadata: VersionMetadata): boolean {
  return (
    metadata.origin.kind === "path" &&
    (metadata.kind === "markdown" ||
      metadata.kind === "markdownSet" ||
      metadata.kind === "plainText")
  );
}

function sameFiles(a: readonly StoredFile[], b: readonly StoredFile[]): boolean {
  if (a.length !== b.length) return false;
  const byPath = new Map(a.map((file) => [file.path, file.bytes]));
  return b.every((file) => {
    const bytes = byPath.get(file.path);
    return bytes !== undefined && Buffer.from(bytes).equals(Buffer.from(file.bytes));
  });
}

/**
 * A version's block tree with the IDs of version `from` renamed to those of version `to`. Chapter
 * and block IDs are the version's ID followed by a counter, so an unchanged document imported as
 * `to` equals the renamed tree.
 */
function renameVersion(document: SourceVersion, from: string, to: string): SourceVersion {
  const prefix = `${from}.`;
  const renameId = (value: string): string =>
    value === from ? to : value.startsWith(prefix) ? `${to}.${value.slice(prefix.length)}` : value;
  const rename = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rename);
    if (typeof value === "object" && value !== null)
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
          key,
          typeof child === "string" && ID_FIELDS.has(key) ? renameId(child) : rename(child),
        ]),
      );
    return value;
  };
  return rename(document) as SourceVersion;
}

/** The state of a version that records already give: its rules, results, entries, and patches. */
function presentState(records: readonly SourceRecord[], versionId: string) {
  const rules = new Set<string>();
  const deletedRules = new Set<string>();
  const results = new Set<string>();
  const entries = new Set<string>();
  const patches = new Set<string>();
  for (const record of records) {
    switch (record.kind) {
      case "rule":
        if (record.rule.versionId === versionId) rules.add(record.rule.id);
        break;
      case "ruleDeleted":
        deletedRules.add(record.ruleId);
        rules.add(record.ruleId);
        break;
      case "ruleResult":
        if (record.versionId === versionId) results.add(`${record.ruleId}\u0000${record.blockId}`);
        break;
      case "ruleExcluded":
        if (record.versionId === versionId)
          results.add(`excluded\u0000${record.ruleId}\u0000${record.blockId}`);
        break;
      case "glossaryEntry":
      case "ruleDecision":
        if (record.versionId === versionId) entries.add(record.id);
        break;
      case "patches":
        if (record.versionId === versionId)
          for (const state of record.states) patches.add(state.patchId);
        break;
      default:
        break;
    }
  }
  return {
    patches,
    deletedRules,
    has(record: UnstampedRuleRecord): boolean {
      switch (record.kind) {
        case "rule":
          return rules.has(record.rule.id);
        case "ruleResult":
          return (
            deletedRules.has(record.ruleId) ||
            results.has(`${record.ruleId}\u0000${record.blockId}`)
          );
        case "ruleExcluded":
          return (
            deletedRules.has(record.ruleId) ||
            results.has(`excluded\u0000${record.ruleId}\u0000${record.blockId}`)
          );
        case "glossaryEntry":
        case "ruleDecision":
          return deletedRules.has(record.ruleId) || entries.has(record.id);
        default:
          return false;
      }
    },
  };
}

/** The fields of a block tree that hold a chapter, block, or footnote ID, or the version's ID. */
const ID_FIELDS: ReadonlySet<string> = new Set(["id", "blockId", "chapterId", "footnoteId"]);

function latestVersion(source: StoredSource): StoredVersion {
  const latest = source.versions.at(-1);
  if (latest === undefined) {
    throw new Error(`Source ${source.id} has no version.`);
  }
  return latest;
}

function containsBlock(blocks: readonly Block[], blockId: string): boolean {
  return blocks.some(
    (block) =>
      block.id === blockId || (!isLeafBlock(block) && containsBlock(childBlocks(block), blockId)),
  );
}

function patchKey(versionId: string, patchId: string): string {
  return `${versionId}\u0000${patchId}`;
}

function deletionMarker({ writer, time, counter }: ConversationDeletion) {
  return { kind: "deleted" as const, writer, time, counter };
}

function conversationLayer(records: readonly SourceRecord[]) {
  const present = new Set<string>();
  const removed = new Set<string>();
  for (const record of records) {
    if (record.kind !== "patches") continue;
    for (const state of record.states) {
      if (state.patch === null) removed.add(state.patchId);
      else if (state.patch.operation === "conversation") present.add(state.patchId);
    }
  }
  return { present, removed };
}

/** The patch layer of a source version that `records` store. */
function layerOf(
  records: readonly SourceRecord[],
  versionId: string,
  deleted: ReadonlyMap<string, ObservedDeletion> | undefined,
): PatchLayer {
  const patches = new Map<string, Patch>();
  for (const record of [...records].sort(compareStamped)) {
    if (record.kind !== "patches" || record.versionId !== versionId) continue;
    for (const state of record.states) {
      if (state.patch === null) patches.delete(state.patchId);
      else if (
        state.patch.operation !== "conversation" ||
        !deleted?.has(state.patch.conversationId)
      )
        patches.set(state.patchId, state.patch);
    }
  }
  const layer = createLayer([...patches.values()]);
  if (!layer.ok) throw new Error("The stored layer has duplicate patch IDs.");
  return layer.value;
}
