// The storage interface of the library.
//
// The library reaches its files only through this interface, so that the storage of a library can
// be replaced without touching the rest of the service. `FileStorage` is its one adapter, which
// writes the on-disk format described in docs/architecture.md.

import type { Patch, SourceVersion } from "@margent/document";
import type {
  Action,
  ArrangementPosition,
  ConversationRecord,
  HistoryRecord,
  InputKind,
  MeasurementEvent,
  PatchOperation,
  ProfileRecord,
  LensRecord,
  SourceOrigin,
  StartedKind,
  TrustLevel,
} from "@margent/protocol";
import { DiagnosticError } from "../diagnostics.js";
import type { Stamped } from "./clock.js";
import type { HistoryErasure } from "./memory-records.js";
import type { AnyRuleRecord } from "./rule-records.js";

/** The description of a source version, written once with it. */
export interface VersionMetadata {
  readonly kind: InputKind;
  readonly title: string;
  readonly authors: readonly string[];
  readonly language?: string;
  /** The importer's suggestion whether the source is fiction. Absent in versions imported before. */
  readonly fiction?: boolean;
  /** Asset name of the cover image stored with this version. Absent when none or imported before. */
  readonly cover?: string;
  readonly origin: SourceOrigin;
  /** Milliseconds since the Unix epoch. */
  readonly importedAt: number;
  /** The version this one was made from when its origin changed. Absent in a first version. */
  readonly previous?: string;
  /**
   * For a Markdown file set, its folder with symbolic links resolved, from which every later
   * version's text has to come. Absent for other kinds and in versions written before.
   */
  readonly folder?: string;
}

export interface StoredFile {
  /** Path relative to its folder, with `/` as separator. */
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** A complete source version, as the importer produces it. */
export interface NewVersion {
  readonly metadata: VersionMetadata;
  readonly document: SourceVersion;
  readonly assets: readonly StoredFile[];
  readonly originals: readonly StoredFile[];
}

export interface StoredVersion {
  readonly id: string;
  readonly metadata: VersionMetadata;
}

export interface StoredSource {
  readonly id: string;
  /** Ordered by time of import and then by ID, the latest last. */
  readonly versions: readonly StoredVersion[];
}

/** A source on disk that cannot be read, such as one whose files are damaged or still arriving. */
export interface UnreadableSource {
  readonly id: string;
  /** The title of its latest readable version, or the name of the file it was imported from. */
  readonly title?: string;
  readonly error: unknown;
}

export interface SourceListing {
  readonly sources: readonly StoredSource[];
  readonly unreadable: readonly UnreadableSource[];
}

/**
 * A change to a source, stored in the log of the writer that made it. The state of a source is
 * latest trust record and the latest state of each patch in `compareStamped` order. The records of
 * standing rewrite rules are described in rule-records.ts.
 */
export type SourceRecord =
  | PatchRecord
  | TrustRecord
  | FictionRecord
  | ScanRecord
  | ConversationDeletion
  | VersionMoveRecord
  | FolderBinding
  | AnyRuleRecord;

/**
 * Marks that the layer and rules of version `versionId` were moved to it from version `from`,
 * which the records before it in the same log hold. A version made from another that no writer's
 * marker names has yet to be moved.
 */
export type VersionMoveRecord = Stamped & {
  readonly kind: "versionMoved";
  readonly versionId: string;
  readonly from: string;
};

/**
 * The folder, with symbolic links resolved, that a Markdown file set's text has to come from, for
 * a set whose versions were written before `version.toml` kept it. The first check of such a set
 * records it, and later checks keep to the earliest record.
 */
export type FolderBinding = Stamped & {
  readonly kind: "folderBound";
  readonly folder: string;
};

/**
 * Permanently removes a source from the library, whichever writer's log holds the record. It holds
 * IDs only, and it is never pruned, so that a copy of the source's folder that synchronization
 * brings back later is removed again.
 */
export type SourceRemoval = Stamped & {
  readonly kind: "sourceRemoved";
  readonly sourceId: string;
};

/** One read of the removal logs, which `LibraryStorage.setRemovalObserver` receives. */
export interface RemovalsRead {
  readonly records: readonly SourceRemoval[];
  /** The removed sources of which a folder is on disk, wholly or in part. */
  readonly lingering: readonly string[];
  /**
   * The removed sources whose folder could not be looked up, with the error. Each counts as
   * lingering as well, so that its erasure is tried.
   */
  readonly unprobed: readonly { readonly sourceId: string; readonly error: unknown }[];
  /**
   * The error of reading this writer's own removal log, of making its records durable, or of
   * removing its leftover temporary copies, or undefined. The records read stay in `records`, and
   * the next read tries again.
   */
  readonly ownLogFailure: unknown;
}

/** Permanently removes a conversation and its patch, even if either log arrives later. */
export type ConversationDeletion = Stamped & {
  readonly kind: "conversationDeleted";
  readonly conversationId: string;
};

export interface PatchRecord extends Stamped {
  readonly kind: "patches";
  readonly versionId: string;
  readonly states: readonly {
    readonly patchId: string;
    readonly patch: Patch | null;
    readonly erase: boolean;
  }[];
}

export type TrustRecord = Stamped & {
  readonly kind: "trust";
  /** The trust level the reader set for the source, or null when the reader removed the mark. */
  readonly trust: TrustLevel | null;
};

export type FictionRecord = Stamped & {
  readonly kind: "fiction";
  /** Whether the reader marked the source as fiction, or null to return to the importer's suggestion. */
  readonly fiction: boolean | null;
};

/** A passage that the import scan flagged: a quotation in a leaf block, or the whole block. */
export interface FlaggedRecord {
  readonly blockId: string;
  readonly quote?: string;
}

/**
 * The outcome of the import scan of a source version: the passages it flagged, a scan that failed,
 * or a scan that did not run because the budget mode switched it off or no model had a credential.
 */
export type ScanRecord = Stamped & {
  readonly kind: "scan";
  readonly versionId: string;
  readonly outcome: "complete" | "failed" | "skipped";
  readonly reason?: "budget" | "noCredential";
  readonly flagged: readonly FlaggedRecord[];
};

/**
 * The tokens and cost of one model call. The record names the operation and the source the call
 * served and holds none of the text that was sent or received.
 */
export type UsageRecord = Stamped & {
  readonly kind: "usage";
  readonly provider: string;
  readonly model: string;
  /** The action of an operation on a selection, or `session` for an agent session. */
  readonly operation: string;
  readonly sourceId: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Reasoning tokens included in `output`, when the provider reported a non-zero count. */
  readonly reasoning?: number;
  /** The cost in US dollars, from the model catalog's prices. */
  readonly cost: number;
  /** Each snapshot replaces the previous total for this voice call. */
  readonly voice?: { readonly id: string; readonly incomplete: boolean };
};

/**
 * A measurement that the service makes: a start the reader made, which it accepted; a patch that
 * the agent wrote or a passage conversation, a reader's revert of an agent patch, or the readiness
 * counts of a reading session of the rule scheduler. It holds IDs and counts, and no text. `patch`
 * is the opaque key of a patch (`measurementKey`), never its ID.
 */
export type ServiceMeasurement =
  | {
      readonly kind: "started";
      readonly sourceId: string;
      /** The window's reading session that made the request, absent when it named none. */
      readonly sessionId?: string;
      readonly what: StartedKind;
      readonly action?: Action;
    }
  | {
      readonly kind: "patchCreated";
      readonly sourceId: string;
      readonly patch: string;
      readonly operation: PatchOperation;
      /** Whether the patch is a rewrite of a whole code listing. */
      readonly listing: boolean;
    }
  | {
      readonly kind: "patchReverted";
      readonly sourceId: string;
      readonly patch: string;
      readonly how: "removed" | "switchedOff";
    }
  | {
      readonly kind: "readiness";
      readonly sourceId: string;
      readonly versionId: string;
      readonly ready: number;
      readonly total: number;
    };

/** A window's event as the log keeps it: its patch named by its opaque key. */
export type StoredMeasurementEvent = MeasurementEvent extends infer Event
  ? Event extends { readonly patchId: string }
    ? Omit<Event, "patchId"> & { readonly patch: string }
    : Event
  : never;

/**
 * A line of a writer's measurement log: a measurement of the service or an event of a window, with
 * `at`, the wall-clock time at which it was observed. The stamp orders the records; `at` places
 * them in time, since a stamp can run ahead of the clock after a record from another writer.
 */
export type MeasurementRecord = Stamped &
  ((ServiceMeasurement & { readonly at: number }) | StoredMeasurementEvent);

/** A reading position stored as an anchor in a source version. */
export interface StoredPosition {
  readonly versionId: string;
  readonly chapterId: string;
  readonly blockId: string;
  readonly quote: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly edge: "start" | "end";
  readonly arrangement?: ArrangementPosition;
  /** Milliseconds since the Unix epoch. */
  readonly updatedAt: number;
}

export interface FetchedFiles {
  readonly published: readonly string[];
  /** Staging entries without the private filename prefix. */
  readonly staged: readonly string[];
}

interface ReadLogOptions<Record> {
  readonly maintain?: boolean;
  /** Receives records as they are read, before later reads or maintenance can fail. */
  readonly observe?: (record: Record) => void;
}

export interface LibraryStorage {
  readLensRecords(): Promise<readonly StampedLensRecord[]>;
  writeLensRecord(record: StampedLensRecord): Promise<void>;
  readProfileRecords(): Promise<readonly StampedProfileRecord[]>;
  writeProfileRecords(records: readonly StampedProfileRecord[], erases?: boolean): Promise<void>;
  /**
   * The history records of every writer without the records of removed sources. A read also
   * removes this writer's records that are superseded, that `stale` names, or that belong to a
   * removed source.
   */
  readHistoryRecords(stale?: HistoryErasure): Promise<readonly StampedHistoryRecord[]>;
  /**
   * Skips pauses and gloss reports whose ID is already in any writer's log, records that `stale`
   * names, and records of removed sources. Returns whether it wrote a record.
   */
  writeHistoryRecords(
    records: readonly StampedHistoryRecord[],
    stale?: HistoryErasure,
  ): Promise<boolean>;
  conversationIds(sourceId: string): Promise<string[]>;
  readConversation(
    sourceId: string,
    id: string,
    options?: ReadLogOptions<StampedConversationRecord>,
  ): Promise<StampedConversationRecord[]>;
  appendConversation(
    sourceId: string,
    id: string,
    records: readonly StampedConversationRecord[],
    options?: {
      readonly observe: (record: StampedConversationRecord) => void;
      readonly canAppend: () => boolean;
    },
  ): Promise<boolean>;
  eraseConversation(
    sourceId: string,
    id: string,
    deletion: Extract<StampedConversationRecord, { kind: "deleted" }>,
    observe?: (record: StampedConversationRecord) => void,
  ): Promise<void>;
  /** Creates the library's descriptive file if it is missing and checks its format otherwise. */
  initialize(): Promise<void>;
  /**
   * The sources of the library, without the removed ones. A source that cannot be read is listed
   * as unreadable and does not keep the others from being read.
   */
  listSources(): Promise<SourceListing>;
  /**
   * A source, or undefined when it is missing or a removal record read so far names it.
   *
   * @throws when the description of any of its versions cannot be read, so that an earlier
   *   version never stands in for a damaged later one
   */
  readSource(sourceId: string): Promise<StoredSource | undefined>;
  /**
   * Sets the one receiver of every read of the removal logs, including the reads that listing
   * sources and reading or writing the history make. A read waits for the observer before it
   * continues.
   */
  setRemovalObserver(observer: (read: RemovalsRead) => Promise<void>): void;
  /** The removal records of every writer's removal log. */
  readRemovals(): Promise<readonly SourceRemoval[]>;
  /**
   * Adds a removal record to this writer's removal log and makes it durable on disk. No read of
   * the removal logs in this process sees the record while the addition is in progress. When the
   * addition fails, nothing acts on the record as part of it, and the previous log is put back
   * where the disk allows; when that is not possible, the log on disk still holds the record and
   * a later read observes it. It fails without writing when this writer's existing removal log
   * cannot be read, so that no record of it is lost.
   */
  appendRemoval(record: SourceRemoval): Promise<void>;
  /**
   * Whether a removal record that storage has written or read names the source, which it knows
   * before it hands the read to the removal observer.
   */
  isSourceRemoved(sourceId: string): boolean;
  /** How many sources storage knows as removed, which grows with every removal it marks. */
  removedSourceCount(): number;
  /**
   * Removes a source's whole folder, every writer's files in it, without following links. Every
   * write under the folder refuses a removed source with `SourceRemovedError`, and the erasure
   * waits for those that are running.
   */
  eraseSource(sourceId: string): Promise<void>;
  /** Writes a complete version. A version that was not written completely is never listed. */
  writeVersion(sourceId: string, versionId: string, version: NewVersion): Promise<void>;
  readDocument(sourceId: string, versionId: string): Promise<SourceVersion>;
  /** The names of a version's assets. */
  listAssets(sourceId: string, versionId: string): Promise<string[]>;
  /** The original files of a version, as the import read them. */
  readOriginals(sourceId: string, versionId: string): Promise<StoredFile[]>;
  /** The bytes of an asset, or undefined when the version has no asset of that name. */
  readAsset(sourceId: string, versionId: string, name: string): Promise<Uint8Array | undefined>;
  /**
   * Appends records to this writer's log of the source. A record that erases content, such as a
   * rule's new wording or its deletion, rewrites the log without the records it supersedes and
   * appends in the same replacement of the file.
   */
  appendRecord(sourceId: string, record: SourceRecord): Promise<void>;
  appendRecords(sourceId: string, records: readonly SourceRecord[]): Promise<void>;
  /**
   * The records of every writer's log of the source, in no particular order. A read also removes
   * this writer's records that another writer's erasure superseded, and superseded rule records,
   * unless `maintain` is false.
   */
  readRecords(sourceId: string, options?: ReadLogOptions<SourceRecord>): Promise<SourceRecord[]>;
  /** The reading positions of the devices this writer serves, by device. */
  readPositions(sourceId: string): Promise<ReadonlyMap<string, StoredPosition>>;
  writePosition(sourceId: string, device: string, position: StoredPosition): Promise<void>;
  /** Appends a record to this writer's usage log. */
  appendUsage(record: UsageRecord): Promise<void>;
  /** The records of every writer's usage log, in no particular order. */
  readUsage(): Promise<readonly UsageRecord[]>;
  /** Appends records to this writer's measurement log. */
  appendMeasurements(records: readonly MeasurementRecord[]): Promise<void>;
  /** The records of every writer's measurement log, in no particular order. */
  readMeasurements(): Promise<readonly MeasurementRecord[]>;
  /**
   * Stores an image that this writer fetched for agent output in a source, named by its content.
   * Returns whether it created the file. Writing a name that exists leaves the file as it is.
   */
  writeFetched(sourceId: string, name: string, bytes: Uint8Array): Promise<boolean>;
  /** Writes a retained image under a private staging name in this writer's fetched folder. */
  stageFetched(sourceId: string, name: string, bytes: Uint8Array): Promise<void>;
  /** Renames a staged image into place after its patch record is stored. */
  publishFetched(sourceId: string, name: string): Promise<void>;
  /** Deletes a staging entry when no restore of the source is in progress. */
  deleteStagedFetched(sourceId: string, name: string): Promise<void>;
  /** The bytes of a fetched image of any writer, or undefined when there is none. */
  readFetched(sourceId: string, writer: string, name: string): Promise<Uint8Array | undefined>;
  /** The bytes of a staged restore of any writer, or undefined when there is none. */
  readStagedFetched(
    sourceId: string,
    writer: string,
    name: string,
  ): Promise<Uint8Array | undefined>;
  /** The published names and private staging entries of this writer's fetched files. */
  listFetched(sourceId: string): Promise<FetchedFiles>;
  /** Deletes an image this writer fetched for a source. */
  deleteFetched(sourceId: string, name: string): Promise<void>;
}
export type StampedConversationRecord = ConversationRecord & Stamped;
export type StampedLensRecord = LensRecord & Stamped;
export type StampedProfileRecord = ProfileRecord & Stamped;
export type StampedHistoryRecord = HistoryRecord & Stamped;

/** A write that storage refused because the source was removed from the library. */
export class SourceRemovedError extends DiagnosticError {
  constructor(readonly sourceId: string) {
    super(`Source ${sourceId} was removed from the library.`);
  }
}
