// The storage interface of the library.
//
// The library reaches its files only through this interface, so that the storage of a library can
// be replaced without touching the rest of the service. `FileStorage` is its one adapter, which
// writes the on-disk format described in docs/architecture.md.

import type { Patch, SourceVersion } from "@interleaf/document";
import type { InputKind, SourceOrigin, TrustLevel } from "@interleaf/protocol";
import type { Stamped } from "./clock.js";

/** The description of a source version, written once with it. */
export interface VersionMetadata {
  readonly kind: InputKind;
  readonly title: string;
  readonly authors: readonly string[];
  readonly language?: string;
  readonly origin: SourceOrigin;
  /** Milliseconds since the Unix epoch. */
  readonly importedAt: number;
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
  /** Ordered by time of import, the latest last. */
  readonly versions: readonly StoredVersion[];
}

/**
 * A change to a source, stored in the log of the writer that made it. The state of a source is
 * latest trust record and the latest state of each patch in `compareStamped` order.
 */
export type SourceRecord = PatchRecord | TrustRecord;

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

/** A reading position stored as an anchor in a source version. */
export interface StoredPosition {
  readonly versionId: string;
  readonly chapterId: string;
  readonly blockId: string;
  readonly quote: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly edge: "start" | "end";
  /** Milliseconds since the Unix epoch. */
  readonly updatedAt: number;
}

export interface LibraryStorage {
  /** Creates the library's descriptive file if it is missing and checks its format otherwise. */
  initialize(): Promise<void>;
  listSources(): Promise<StoredSource[]>;
  readSource(sourceId: string): Promise<StoredSource | undefined>;
  /** Writes a complete version. A version that was not written completely is never listed. */
  writeVersion(sourceId: string, versionId: string, version: NewVersion): Promise<void>;
  readDocument(sourceId: string, versionId: string): Promise<SourceVersion>;
  /** The bytes of an asset, or undefined when the version has no asset of that name. */
  readAsset(sourceId: string, versionId: string, name: string): Promise<Uint8Array | undefined>;
  /** Appends a record to this writer's log of the source. */
  appendRecord(sourceId: string, record: SourceRecord): Promise<void>;
  /** The records of every writer's log of the source, in no particular order. */
  readRecords(sourceId: string): Promise<SourceRecord[]>;
  /** The reading positions of the devices this writer serves, by device. */
  readPositions(sourceId: string): Promise<ReadonlyMap<string, StoredPosition>>;
  writePosition(sourceId: string, device: string, position: StoredPosition): Promise<void>;
}
