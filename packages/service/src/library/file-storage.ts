// The storage adapter that writes the library as a folder of files.
//
//   library.toml                                  Format version and library ID
//   sources/<source>/versions/<version>/
//     version.toml                                Title, authors, origin, kind of input, time of import
//     document.json                               The block tree
//     assets/<name>                               Local copies of images
//     original/<path>                             The files the content was read from
//   sources/<source>/records/<writer>.jsonl       Records of changes, one JSON object per line
//   sources/<source>/conversations/<id>/<writer>.jsonl
//   sources/<source>/positions/<writer>.toml      Reading positions of the devices of a writer
//   sources/<source>/fetched/<writer>/<name>      Images a writer fetched for agent output
//   reader/{profile,history,lenses}/<writer>.jsonl       Reader memory
//   removals/<writer>.jsonl                       Sources removed from the library
//   usage/<writer>.jsonl                          Tokens and cost of each model call
//   measurements/<writer>.jsonl                   Counts and IDs that measure reading with the product
//
// A version is written into a hidden folder and renamed into place when it is complete. Every file
// that changes belongs to one writer, so no two writers ever change the same file. The one
// exception is the folder of a removed source, which every writer removes whole.

import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { SourceVersion } from "@margent/document";
import {
  BLOCK_MODEL,
  Action,
  ArrangementPosition,
  AssetName,
  ConversationId,
  ConversationRecord,
  HistoryRecord,
  InputKind,
  ListingState,
  PatchOperation,
  SessionId,
  StartedKind,
  ProfileRecord,
  LensRecord,
  SourceOrigin,
  PatchSchema,
} from "@margent/protocol";
import { parse, stringify, TomlDate, type TomlValue } from "smol-toml";
import { Type, type TSchema } from "typebox";
import { Compile } from "typebox/compile";
import {
  isNotFound,
  parseFailure,
  readTextIfExists,
  replaceFileHolding,
  syncFolder,
  writeFileAtomic,
} from "./files.js";
import { ID_PATTERN, MEASUREMENT_KEY_PATTERN, newId } from "./ids.js";
import type {
  FetchedFiles,
  LibraryStorage,
  MeasurementRecord,
  NewVersion,
  RemovalsRead,
  SourceListing,
  SourceRecord,
  SourceRemoval,
  StampedConversationRecord,
  StampedHistoryRecord,
  StampedProfileRecord,
  StampedLensRecord,
  StoredFile,
  StoredPosition,
  StoredSource,
  UnreadableSource,
  StoredVersion,
  UsageRecord,
  VersionMetadata,
} from "./storage.js";
import { SourceRemovedError } from "./storage.js";
import { COUNTER_LIMIT, compareStamped, TIME_LIMIT, type Stamped } from "./clock.js";
import {
  NOTHING_STALE,
  supersededHistoryRecord,
  supersededProfileRecord,
  type HistoryErasure,
} from "./memory-records.js";
import { RULE_RECORD_SCHEMAS, supersededRuleRecord } from "./rule-records.js";
import { DiagnosticError } from "../diagnostics.js";

/** The version of the on-disk format that this service writes and reads. */
export const LIBRARY_FORMAT = 1;

const RESTORING_PREFIX = ".restoring-";

/** The name under which a web page's import keeps the page, which tells the reader nothing. */
const WEB_PAGE_ORIGINAL = "page.html";

/** How many files of a new version are written and synced at once. */
const DURABLE_WRITES = 64;

export class LibraryFormatError extends DiagnosticError {
  override readonly name = "LibraryFormatError";
}

const LibraryFile = Compile(
  Type.Object({ format: Type.Integer(), id: Type.String({ minLength: 1 }) }),
);

const VersionFile = Compile(
  Type.Object({
    kind: InputKind,
    title: Type.String(),
    authors: Type.Array(Type.String()),
    language: Type.Optional(Type.String()),
    fiction: Type.Optional(Type.Boolean()),
    cover: Type.Optional(AssetName),
    origin: SourceOrigin,
    importedAt: Type.Number(),
    previous: Type.Optional(Type.String({ pattern: ID_PATTERN.source })),
    folder: Type.Optional(Type.String({ minLength: 1 })),
  }),
);

/** A record's stamp. A line whose time or counter lies outside the clock's bounds is unreadable. */
const Stamp = {
  time: Type.Integer({ minimum: 0, maximum: TIME_LIMIT }),
  counter: Type.Integer({ minimum: 0, exclusiveMaximum: COUNTER_LIMIT }),
  writer: Type.String({ pattern: ID_PATTERN.source }),
};
const closed = <Properties extends Record<string, TSchema>>(properties: Properties) =>
  Type.Object(properties, { additionalProperties: false });
const UsageLine = Compile(
  closed({
    ...Stamp,
    kind: Type.Literal("usage"),
    provider: Type.String(),
    model: Type.String(),
    operation: Type.String(),
    sourceId: Type.String({ pattern: ID_PATTERN.source }),
    input: Type.Number({ minimum: 0 }),
    output: Type.Number({ minimum: 0 }),
    cacheRead: Type.Number({ minimum: 0 }),
    cacheWrite: Type.Number({ minimum: 0 }),
    reasoning: Type.Optional(Type.Number({ minimum: 0 })),
    cost: Type.Number({ minimum: 0 }),
    voice: Type.Optional(closed({ id: SessionId, incomplete: Type.Boolean() })),
  }),
);
const measured = {
  ...Stamp,
  at: Type.Integer({ minimum: 0 }),
  sourceId: Type.String({ pattern: ID_PATTERN.source }),
};
const inSession = { ...measured, id: SessionId, sessionId: SessionId };
const patchKey = Type.String({ pattern: MEASUREMENT_KEY_PATTERN.source });
/** Every line of a measurement log is closed, so that a line carrying anything more is not read. */
const MeasurementLine = Compile(
  Type.Union([
    closed({
      ...measured,
      kind: Type.Literal("started"),
      sessionId: Type.Optional(SessionId),
      what: StartedKind,
      action: Type.Optional(Action),
    }),
    closed({ ...inSession, kind: Type.Literal("sessionOpened") }),
    closed({ ...inSession, kind: Type.Literal("sessionActive") }),
    closed({ ...inSession, kind: Type.Literal("sessionClosed") }),
    closed({
      ...inSession,
      kind: Type.Literal("patchDisplayed"),
      patch: patchKey,
      operation: PatchOperation,
      author: Type.Union([Type.Literal("agent"), Type.Literal("reader")]),
      listing: Type.Optional(ListingState),
    }),
    closed({
      ...inSession,
      kind: Type.Literal("patchInspected"),
      patch: patchKey,
      how: Type.Union([Type.Literal("peek"), Type.Literal("compare")]),
    }),
    closed({
      ...inSession,
      kind: Type.Literal("patchOpened"),
      patch: patchKey,
      how: Type.Union([Type.Literal("open"), Type.Literal("follow"), Type.Literal("inspect")]),
    }),
    closed({
      ...measured,
      kind: Type.Literal("patchCreated"),
      patch: patchKey,
      operation: PatchOperation,
      listing: Type.Boolean(),
    }),
    closed({
      ...measured,
      kind: Type.Literal("patchReverted"),
      patch: patchKey,
      how: Type.Union([Type.Literal("removed"), Type.Literal("switchedOff")]),
    }),
    closed({
      ...measured,
      kind: Type.Literal("readiness"),
      versionId: Type.String({ pattern: ID_PATTERN.source }),
      ready: Type.Integer({ minimum: 0 }),
      total: Type.Integer({ minimum: 0 }),
    }),
  ]),
);
const conversationId = Compile(ConversationId);
const conversationLine = Compile(
  BLOCK_MODEL,
  Type.Union(
    ConversationRecord.anyOf.map((record) =>
      Type.Object({ ...record.properties, ...Stamp }, { additionalProperties: false }),
    ),
  ),
);
const lensLine = Compile(closed({ ...LensRecord.properties, ...Stamp }));
const profileLine = Compile(
  Type.Union(
    ProfileRecord.anyOf.map((record) =>
      Type.Object({ ...record.properties, ...Stamp }, { additionalProperties: false }),
    ),
  ),
);
const historyLine = Compile(
  Type.Union(
    HistoryRecord.anyOf.map((record) =>
      Type.Object({ ...record.properties, ...Stamp }, { additionalProperties: false }),
    ),
  ),
);

const RemovalLine = Compile(
  Type.Object({
    ...Stamp,
    kind: Type.Literal("sourceRemoved"),
    sourceId: Type.String({ pattern: ID_PATTERN.source }),
  }),
);

interface RemovalFile {
  readonly signature: string;
  readonly records: readonly SourceRemoval[];
}

interface MemoryLogFile<Record> {
  readonly signature: string;
  readonly records: readonly Record[];
  readonly unfinished: boolean;
}

interface MemoryLog<Record> {
  readonly check: (value: unknown) => value is Record;
  readonly superseded: (records: readonly Record[], writer: string) => (record: Record) => boolean;
  files: Map<string, MemoryLogFile<Record>>;
  records: readonly Record[];
  maintained?: readonly Record[];
}

function memoryLog<Record>(
  check: (value: unknown) => value is Record,
  superseded: MemoryLog<Record>["superseded"],
): MemoryLog<Record> {
  return { check, superseded, files: new Map(), records: [] };
}

function readConversationLine(line: string): StampedConversationRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  return conversationLine.Check(value) ? value : undefined;
}

interface ConversationLog {
  readonly records: readonly StampedConversationRecord[];
  readonly erased: boolean;
  readonly tail: string;
}

const RecordLine = Compile(
  BLOCK_MODEL,
  Type.Union([
    Type.Object({
      ...Stamp,
      kind: Type.Literal("trust"),
      trust: Type.Union([Type.Literal("ownWriting"), Type.Literal("untrusted"), Type.Null()]),
    }),
    Type.Object({
      ...Stamp,
      kind: Type.Literal("fiction"),
      fiction: Type.Union([Type.Boolean(), Type.Null()]),
    }),
    Type.Object({
      ...Stamp,
      kind: Type.Literal("scan"),
      versionId: Type.String({ pattern: ID_PATTERN.source }),
      outcome: Type.Union([
        Type.Literal("complete"),
        Type.Literal("failed"),
        Type.Literal("skipped"),
      ]),
      reason: Type.Optional(Type.Union([Type.Literal("budget"), Type.Literal("noCredential")])),
      flagged: Type.Array(
        Type.Object({
          blockId: Type.String({ minLength: 1 }),
          quote: Type.Optional(Type.String({ minLength: 1 })),
        }),
      ),
    }),
    Type.Object({
      ...Stamp,
      kind: Type.Literal("conversationDeleted"),
      conversationId: ConversationId,
    }),
    Type.Object({
      ...Stamp,
      kind: Type.Literal("folderBound"),
      folder: Type.String({ minLength: 1 }),
    }),
    Type.Object({
      ...Stamp,
      kind: Type.Literal("versionMoved"),
      versionId: Type.String({ pattern: ID_PATTERN.source }),
      from: Type.String({ pattern: ID_PATTERN.source }),
    }),
    Type.Object({
      ...Stamp,
      kind: Type.Literal("patches"),
      versionId: Type.String({ pattern: ID_PATTERN.source }),
      states: Type.Array(
        Type.Object({
          patchId: Type.String(),
          patch: Type.Union([PatchSchema, Type.Null()]),
          erase: Type.Boolean(),
        }),
      ),
    }),
    ...RULE_RECORD_SCHEMAS.map((schema) => Type.Object({ ...Stamp, ...schema.properties })),
  ]),
);

const PositionEntry = Compile(
  Type.Object({
    versionId: Type.String({ pattern: ID_PATTERN.source }),
    chapterId: Type.String({ minLength: 1 }),
    blockId: Type.String({ minLength: 1 }),
    quote: Type.String({ minLength: 1 }),
    prefix: Type.Optional(Type.String()),
    suffix: Type.Optional(Type.String()),
    edge: Type.Union([Type.Literal("start"), Type.Literal("end")]),
    arrangement: Type.Optional(ArrangementPosition),
    updatedAt: Type.Number(),
  }),
);

export class FileStorage implements LibraryStorage {
  readonly #root: string;
  readonly #writer: string;
  /** The latest change to each file of this writer, which the next change waits for. */
  readonly #writes = new Map<string, Promise<unknown>>();
  /** Folders whose logs this writer erased but whose removal may need to be retried. */
  readonly #pendingConversationFolderRemovals = new Set<string>();
  readonly #lenses = memoryLog<StampedLensRecord>(
    (value): value is StampedLensRecord => lensLine.Check(value),
    (records) => {
      const removed = new Set(records.filter(({ lens }) => lens === null).map(({ id }) => id));
      return ({ id, lens }) => lens !== null && removed.has(id);
    },
  );
  readonly #profile = memoryLog<StampedProfileRecord>(
    (value): value is StampedProfileRecord => profileLine.Check(value),
    supersededProfileRecord,
  );
  // A stale explanation and a history record of a removed source leave this writer's log as a
  // superseded record does.
  readonly #history = memoryLog<StampedHistoryRecord>(
    (value): value is StampedHistoryRecord => historyLine.Check(value),
    (records, writer) => {
      const superseded = supersededHistoryRecord(records, writer, this.#staleHistory);
      return (record) =>
        superseded(record) || ("sourceId" in record && this.#removed.has(record.sourceId));
    },
  );
  /** The stale explanations as the latest read or write of the history named them. */
  #staleHistory: HistoryErasure = NOTHING_STALE;
  /** The history records of the last read without those of removed sources. */
  #liveHistory?: {
    readonly records: readonly StampedHistoryRecord[];
    readonly removed: number;
    readonly live: readonly StampedHistoryRecord[];
  };
  /** Every writer's removal log, cached by each file's identity, size, and times. */
  /** The removal logs of the other writers, by file, as last read. */
  #removalFiles = new Map<string, RemovalFile>();
  /**
   * This writer's removal records: those it published and those read from its log on disk, such
   * as a log that synchronization brought. A record of this process joins only after its
   * publication succeeded.
   */
  #ownRemovals: readonly SourceRemoval[] = [];
  /** This writer's removal log as last read from disk. */
  #ownFile: RemovalFile | undefined;
  /** Whether records read from this writer's log on disk wait for the sync that makes them durable. */
  #ownUnsynced = false;
  /** Whether the temporary copies of this writer's removal log that a run left were removed. */
  #ownCopiesRemoved = false;
  /** The sources that a removal record read or written so far names. It never shrinks. */
  readonly #removed = new Set<string>();
  /** The writes under each source's folder that are running, which its erasure waits for. */
  readonly #sourceWrites = new Map<string, Set<Promise<unknown>>>();
  #removalObserver: ((read: RemovalsRead) => Promise<void>) | undefined;

  constructor(root: string, writerId: string) {
    this.#root = root;
    this.#writer = writerId;
  }

  async initialize(): Promise<void> {
    await mkdir(join(this.#root, "sources"), { recursive: true });
    const file = join(this.#root, "library.toml");
    const text = await readTextIfExists(file);
    if (text === undefined) {
      await writeFileAtomic(file, stringify({ format: LIBRARY_FORMAT, id: newId() }));
    } else {
      const value = parseToml(text, file);
      if (!LibraryFile.Check(value)) {
        throw new LibraryFormatError(`${file} does not name a format version and a library ID.`);
      }
      if (value.format > LIBRARY_FORMAT) {
        throw new LibraryFormatError(
          `The library at ${this.#root} has format ${String(value.format)}, which needs a newer version of Margent.`,
        );
      }
    }
    await this.#removeOwnPartialVersions();
  }

  async listSources(): Promise<SourceListing> {
    await this.#loadRemovals();
    const sources: StoredSource[] = [];
    const unreadable: UnreadableSource[] = [];
    for (const id of await listFolder(join(this.#root, "sources"))) {
      if (!ID_PATTERN.test(id) || this.#removed.has(id)) {
        continue;
      }
      try {
        const source = await this.readSource(id);
        if (source !== undefined) {
          sources.push(source);
        }
      } catch (error) {
        const title = await this.#titleOfUnreadable(id);
        unreadable.push({ id, ...(title === undefined ? {} : { title }), error });
      }
    }
    return { sources, unreadable };
  }

  /** What the reader may recognize an unreadable source by, from the files that can be read. */
  async #titleOfUnreadable(sourceId: string): Promise<string | undefined> {
    const folder = join(this.#sourceFolder(sourceId), "versions");
    // The source is reported as unreadable with the error of its own read, so an error of this
    // second look at its files only leaves out the title.
    const versions = await listFolder(folder).catch(() => []);
    let latest: VersionMetadata | undefined;
    let original: string | undefined;
    for (const id of versions) {
      if (!ID_PATTERN.test(id)) continue;
      const metadata = await readVersionMetadata(join(folder, id, "version.toml")).catch(
        () => undefined,
      );
      if (metadata !== undefined && metadata.importedAt >= (latest?.importedAt ?? 0))
        latest = metadata;
      const [name, ...others] = await listFolder(join(folder, id, "original")).catch(() => []);
      if (name !== undefined && name !== WEB_PAGE_ORIGINAL && others.length === 0) original = name;
    }
    return latest?.title ?? original;
  }

  async readSource(sourceId: string): Promise<StoredSource | undefined> {
    if (this.#removed.has(sourceId)) return undefined;
    const folder = join(this.#sourceFolder(sourceId), "versions");
    const versions: StoredVersion[] = [];
    for (const id of await listFolder(folder)) {
      if (!ID_PATTERN.test(id)) {
        continue;
      }
      const metadata = await readVersionMetadata(join(folder, id, "version.toml"));
      if (metadata !== undefined) {
        versions.push({ id, metadata });
      }
    }
    if (versions.length === 0) {
      return undefined;
    }
    versions.sort(
      (a, b) =>
        a.metadata.importedAt - b.metadata.importedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    return { id: sourceId, versions };
  }

  setRemovalObserver(observer: (read: RemovalsRead) => Promise<void>): void {
    this.#removalObserver = observer;
  }

  readRemovals(): Promise<readonly SourceRemoval[]> {
    return this.#loadRemovals();
  }

  async appendRemoval(record: SourceRemoval): Promise<void> {
    const folder = join(this.#root, "removals");
    const file = this.#ownRemovalLog;
    // Reads of the removal logs take the same turn, so none sees this record while its
    // publication is in progress.
    await this.#serialized(folder, async () => {
      // The log on disk is read again first, so that the replacement keeps the records of a log
      // that synchronization brought.
      const { records: previous, readFailure } = await this.#loadOwnRemovals();
      // A replacement written without the records of a log that could not be read would lose
      // them, so the removal fails instead.
      if (readFailure !== undefined) throw readFailure;
      const next = [...previous, record];
      await mkdir(folder, { recursive: true });
      // The file and its content are synced before the rename, so a failure up to here leaves
      // the previous log in place.
      await writeFileAtomic(file, removalLines(next), this.#logCopyPrefix);
      try {
        await syncFolder(folder);
        await syncFolder(this.#root);
      } catch (error) {
        // The new log is visible but not known to be durable, and this publication acts on
        // nothing. The previous content goes back where the disk allows it; where it does not, a
        // later read finds the record in the log and acts on it then.
        await writeFileAtomic(file, removalLines(previous), this.#logCopyPrefix)
          .then(() => syncFolder(folder))
          .catch(() => undefined);
        throw error;
      }
      this.#ownRemovals = next;
      this.#ownUnsynced = false;
      this.#markRemoved(record.sourceId);
    });
  }

  isSourceRemoved(sourceId: string): boolean {
    return this.#removed.has(sourceId);
  }

  removedSourceCount(): number {
    return this.#removed.size;
  }

  async eraseSource(sourceId: string): Promise<void> {
    const folder = this.#sourceFolder(sourceId);
    // A write under the source's folder that is running ends first; one that starts later finds
    // the source removed and writes nothing.
    const running = this.#sourceWrites.get(sourceId);
    if (running !== undefined) await Promise.all(running);
    // A recursive `rm` removes a symbolic link itself and never what the link points to.
    await rm(folder, { recursive: true, force: true });
    for (const pending of this.#pendingConversationFolderRemovals) {
      if (pending.startsWith(`${folder}${sep}`))
        this.#pendingConversationFolderRemovals.delete(pending);
    }
  }

  /**
   * Reads every writer's removal log again where it changed, notes the removed sources, finds the
   * removed sources whose folder is on disk, and passes the read to the observer. When the folders
   * cannot be listed, every removed source counts as on disk, so that the observer's erasure tries
   * it, and so does one with a write running under its folder, which may create the folder again
   * before the erasure that waits for it.
   *
   * Nearly every read of the library runs this and removal records are never pruned, so one
   * listing of the folders answers for all removed sources.
   */
  async #loadRemovals(): Promise<readonly SourceRemoval[]> {
    const { records, ownLogFailure } = await this.#readRemovalLogs();
    const lingering: string[] = [];
    const unprobed: { sourceId: string; error: unknown }[] = [];
    if (this.#removed.size > 0) {
      let present: ReadonlySet<string> | undefined;
      let failure: unknown;
      try {
        present = new Set(await listFolder(join(this.#root, "sources")));
      } catch (error) {
        failure = error;
      }
      for (const sourceId of this.#removed) {
        if (this.#sourceWrites.has(sourceId) || present?.has(sourceId) === true) {
          lingering.push(sourceId);
        } else if (present === undefined) {
          lingering.push(sourceId);
          unprobed.push({ sourceId, error: failure });
        }
      }
    }
    await this.#removalObserver?.({ records, lingering, unprobed, ownLogFailure });
    return records;
  }

  #readRemovalLogs(): Promise<{
    readonly records: readonly SourceRemoval[];
    readonly ownLogFailure: unknown;
  }> {
    const folder = join(this.#root, "removals");
    return this.#serialized(folder, async () => {
      const files = new Map<string, RemovalFile>();
      for (const name of await listFolder(folder)) {
        if (!name.endsWith(".jsonl")) continue;
        const writer = name.slice(0, -6);
        if (!ID_PATTERN.test(writer) || writer === this.#writer) continue;
        const file = join(folder, name);
        try {
          const { size, mtimeMs, ctimeMs, ino } = await stat(file);
          const signature = [size, mtimeMs, ctimeMs, ino].join(":");
          const cached = this.#removalFiles.get(file);
          if (cached?.signature === signature) {
            files.set(file, cached);
            continue;
          }
          files.set(file, {
            signature,
            records: parseRemovals(await readFile(file, "utf8"), writer),
          });
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
      }
      this.#removalFiles = files;
      const own = await this.#loadOwnRemovals();
      const records = [...own.records, ...[...files.values()].flatMap((entry) => entry.records)];
      for (const { sourceId } of records) this.#markRemoved(sourceId);
      return { records, ownLogFailure: own.failure };
    });
  }

  get #ownRemovalLog(): string {
    return join(this.#root, "removals", `${this.#writer}.jsonl`);
  }

  /**
   * This writer's removal records, with those of its log on disk merged in. The log on disk may
   * be one that an earlier run published without making it durable, or one that synchronization
   * brought, so its new records are synced with their folders. A failure to sync them or to
   * remove leftover temporary copies keeps every record and is answered as `failure`; the next
   * read tries again. The caller holds the removal logs' turn.
   */
  async #loadOwnRemovals(): Promise<{
    readonly records: readonly SourceRemoval[];
    readonly failure: unknown;
    /** The error of reading the log on disk, whose records may then be missing from `records`. */
    readonly readFailure: Error | undefined;
  }> {
    const folder = join(this.#root, "removals");
    let failure: unknown;
    let readFailure: Error | undefined;
    if (!this.#ownCopiesRemoved) {
      try {
        await this.#removeAbandonedLogCopies(folder);
        this.#ownCopiesRemoved = true;
      } catch (error) {
        failure = error;
      }
    }
    const file = this.#ownRemovalLog;
    try {
      const { size, mtimeMs, ctimeMs, ino } = await stat(file);
      const signature = [size, mtimeMs, ctimeMs, ino].join(":");
      if (this.#ownFile?.signature !== signature) {
        this.#ownFile = {
          signature,
          records: parseRemovals(await readFile(file, "utf8"), this.#writer),
        };
      }
      const known = new Set(this.#ownRemovals.map(({ sourceId }) => sourceId));
      const arrived = this.#ownFile.records.filter(({ sourceId }) => !known.has(sourceId));
      if (arrived.length > 0) {
        this.#ownRemovals = [...this.#ownRemovals, ...arrived];
        this.#ownUnsynced = true;
      }
    } catch (error) {
      if (!isNotFound(error)) {
        readFailure = error instanceof Error ? error : new Error(String(error));
        failure ??= error;
      }
    }
    if (this.#ownUnsynced) {
      try {
        await syncFolder(folder);
        await syncFolder(this.#root);
        this.#ownUnsynced = false;
      } catch (error) {
        failure ??= error;
      }
    }
    return { records: this.#ownRemovals, failure, readFailure };
  }

  #markRemoved(sourceId: string): void {
    if (this.#removed.has(sourceId)) return;
    this.#removed.add(sourceId);
    // The next read of the history maintains this writer's log again, which drops the source's
    // records from it.
    delete this.#history.maintained;
  }

  writeVersion(sourceId: string, versionId: string, version: NewVersion): Promise<void> {
    return this.#sourceWrite(sourceId, async () => {
      const versions = join(this.#sourceFolder(sourceId), "versions");
      const partial = join(versions, `.${versionId}.${this.#writer}.partial`);
      await rm(partial, { recursive: true, force: true });
      try {
        await mkdir(partial, { recursive: true });
        // Everything reaches the disk before the rename. Without that, a power failure soon after
        // an import could leave a version in place whose files are empty.
        await writeFilesDurably(partial, [
          { path: "version.toml", bytes: Buffer.from(versionToml(version.metadata)) },
          { path: "document.json", bytes: Buffer.from(JSON.stringify(version.document)) },
          ...version.assets.map(({ path, bytes }) => ({ path: `assets/${path}`, bytes })),
          ...version.originals.map(({ path, bytes }) => ({ path: `original/${path}`, bytes })),
        ]);
        await rename(partial, join(versions, versionId));
      } catch (error) {
        await rm(partial, { recursive: true, force: true });
        throw error;
      }
    });
  }

  async readDocument(sourceId: string, versionId: string): Promise<SourceVersion> {
    const file = join(this.#versionFolder(sourceId, versionId), "document.json");
    let value: unknown;
    try {
      value = JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new LibraryFormatError(`${file} is not valid JSON.`);
      }
      throw error;
    }
    if (
      typeof value !== "object" ||
      value === null ||
      !("chapters" in value) ||
      !Array.isArray(value.chapters)
    ) {
      throw new LibraryFormatError(`${file} does not hold a block tree.`);
    }
    return value as SourceVersion;
  }

  async readOriginals(sourceId: string, versionId: string): Promise<StoredFile[]> {
    const folder = join(this.#versionFolder(sourceId, versionId), "original");
    const files: StoredFile[] = [];
    const visit = async (relative: string): Promise<void> => {
      for (const entry of await readdir(join(folder, relative), { withFileTypes: true }).catch(
        (error: unknown) => {
          if (isNotFound(error)) return [];
          throw error;
        },
      )) {
        const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
        if (entry.isDirectory()) await visit(path);
        else if (entry.isFile())
          files.push({ path, bytes: new Uint8Array(await readFile(join(folder, path))) });
      }
    };
    await visit("");
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async listAssets(sourceId: string, versionId: string): Promise<string[]> {
    return listFolder(join(this.#versionFolder(sourceId, versionId), "assets"));
  }

  async readAsset(
    sourceId: string,
    versionId: string,
    name: string,
  ): Promise<Uint8Array | undefined> {
    try {
      return await readFile(join(this.#versionFolder(sourceId, versionId), "assets", name));
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  writeFetched(sourceId: string, name: string, bytes: Uint8Array): Promise<boolean> {
    const file = join(this.#fetchedFolder(sourceId, this.#writer), name);
    return this.#serialized(file, () =>
      this.#sourceWrite(sourceId, async () => {
        if (await exists(file)) return false;
        await mkdir(dirname(file), { recursive: true });
        await writeFileAtomic(file, bytes);
        return true;
      }),
    );
  }

  stageFetched(sourceId: string, name: string, bytes: Uint8Array): Promise<void> {
    const file = join(this.#fetchedFolder(sourceId, this.#writer), `${RESTORING_PREFIX}${name}`);
    return this.#sourceWrite(sourceId, () =>
      writeFileAtomic(file, bytes, RESTORING_PREFIX.slice(1)),
    );
  }

  async publishFetched(sourceId: string, name: string): Promise<void> {
    const folder = this.#fetchedFolder(sourceId, this.#writer);
    await this.#sourceWrite(sourceId, () =>
      rename(join(folder, `${RESTORING_PREFIX}${name}`), join(folder, name)),
    );
  }

  deleteStagedFetched(sourceId: string, name: string): Promise<void> {
    return this.deleteFetched(sourceId, `${RESTORING_PREFIX}${name}`);
  }

  readStagedFetched(
    sourceId: string,
    writer: string,
    name: string,
  ): Promise<Uint8Array | undefined> {
    return this.readFetched(sourceId, writer, `${RESTORING_PREFIX}${name}`);
  }

  async readFetched(
    sourceId: string,
    writer: string,
    name: string,
  ): Promise<Uint8Array | undefined> {
    try {
      return await readFile(join(this.#fetchedFolder(sourceId, writer), name));
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  async listFetched(sourceId: string): Promise<FetchedFiles> {
    const names = await listFolder(this.#fetchedFolder(sourceId, this.#writer));
    return {
      published: names.filter((name) => !name.startsWith(".")),
      staged: names
        .filter((name) => name.startsWith(RESTORING_PREFIX))
        .map((name) => name.slice(RESTORING_PREFIX.length)),
    };
  }

  async deleteFetched(sourceId: string, name: string): Promise<void> {
    const file = join(this.#fetchedFolder(sourceId, this.#writer), name);
    await this.#serialized(file, async () => {
      await rm(file, { force: true });
    });
  }

  #fetchedFolder(sourceId: string, writer: string): string {
    return join(this.#sourceFolder(sourceId), "fetched", writer);
  }

  appendRecord(sourceId: string, record: SourceRecord): Promise<void> {
    return this.appendRecords(sourceId, [record]);
  }

  async appendRecords(sourceId: string, records: readonly SourceRecord[]): Promise<void> {
    if (records.length === 0) return;
    const file = this.#recordsFile(sourceId);
    await this.#serialized(file, () =>
      this.#sourceWrite(sourceId, async () => {
        await mkdir(dirname(file), { recursive: true });
        await this.#removeAbandonedLogCopies(dirname(file), (value) => RecordLine.Check(value));
        if (records.some(erasesContent)) {
          // The new records are this writer's newest, so the records they supersede are found among
          // this writer's own records and the new ones.
          const own = parseLog((await readTextIfExists(file)) ?? "");
          await this.#rewriteLog(
            file,
            erasuresOf(records),
            deletedConversations(records),
            supersededRuleRecord([...own, ...records]),
            records,
          );
          return;
        }
        await appendLog(file, records);
      }),
    );
  }

  async appendUsage(record: UsageRecord): Promise<void> {
    await this.#appendWriterLog("usage", [record]);
  }

  readUsage(): Promise<readonly UsageRecord[]> {
    return this.#readWriterLogs("usage", (value) => UsageLine.Check(value));
  }

  async appendMeasurements(records: readonly MeasurementRecord[]): Promise<void> {
    if (records.length > 0) await this.#appendWriterLog("measurements", records);
  }

  readMeasurements(): Promise<readonly MeasurementRecord[]> {
    return this.#readWriterLogs("measurements", (value) => MeasurementLine.Check(value));
  }

  async #appendWriterLog(folder: string, records: readonly Stamped[]): Promise<void> {
    const file = join(this.#root, folder, `${this.#writer}.jsonl`);
    await this.#serialized(file, async () => {
      await mkdir(dirname(file), { recursive: true });
      await appendLog(file, records);
    });
  }

  /**
   * The complete records of every writer's log in a folder of the library. A line that is not a
   * record of the kind, such as one a newer version wrote, or a record that names another writer
   * is left out.
   */
  async #readWriterLogs<Record extends Stamped>(
    folder: string,
    check: (value: unknown) => value is Record,
  ): Promise<readonly Record[]> {
    const records: Record[] = [];
    const path = join(this.#root, folder);
    for (const name of await listFolder(path)) {
      if (!name.endsWith(".jsonl")) continue;
      const writer = name.slice(0, -6);
      if (!ID_PATTERN.test(writer)) continue;
      const text = await readTextIfExists(join(path, name));
      if (text === undefined) continue;
      for (const line of text.split("\n").slice(0, -1)) {
        const value = parseJsonLine(line);
        if (check(value) && value.writer === writer) records.push(value);
      }
    }
    return records;
  }

  readLensRecords(): Promise<readonly StampedLensRecord[]> {
    return this.#readMemoryRecords("lenses", this.#lenses);
  }

  async writeLensRecord(record: StampedLensRecord): Promise<void> {
    await this.#writeMemoryRecords("lenses", this.#lenses, [record], record.lens === null);
  }

  readProfileRecords(): Promise<readonly StampedProfileRecord[]> {
    return this.#readMemoryRecords("profile", this.#profile);
  }

  async writeProfileRecords(
    records: readonly StampedProfileRecord[],
    erases = false,
  ): Promise<void> {
    await this.#writeMemoryRecords("profile", this.#profile, records, erases);
  }

  async readHistoryRecords(stale?: HistoryErasure): Promise<readonly StampedHistoryRecord[]> {
    await this.#loadRemovals();
    this.#useStaleHistory(stale);
    return this.#withoutRemovedSources(await this.#readMemoryRecords("history", this.#history));
  }

  /**
   * The history records without those of removed sources, which other writers' logs may still
   * hold. The same records give the same array while no further source is removed.
   */
  #withoutRemovedSources(
    records: readonly StampedHistoryRecord[],
  ): readonly StampedHistoryRecord[] {
    const cached = this.#liveHistory;
    if (cached?.records === records && cached.removed === this.#removed.size) return cached.live;
    const live = records.filter(
      (record) => !("sourceId" in record) || !this.#removed.has(record.sourceId),
    );
    this.#liveHistory = {
      records,
      removed: this.#removed.size,
      live: live.length === records.length ? records : live,
    };
    return this.#liveHistory.live;
  }

  async writeHistoryRecords(
    records: readonly StampedHistoryRecord[],
    stale?: HistoryErasure,
  ): Promise<boolean> {
    await this.#loadRemovals();
    this.#useStaleHistory(stale);
    return this.#writeMemoryRecords(
      "history",
      this.#history,
      records,
      records.some((record) => record.kind === "removed" || record.kind === "cleared"),
      (stored) => {
        const reported = (record: StampedHistoryRecord) =>
          record.kind === "paused" || record.kind === "gloss";
        if (!records.some(reported)) return records;
        const ids = new Set(stored.flatMap((record) => ("id" in record ? [record.id] : [])));
        return records.filter((record) => {
          if (reported(record) && ids.has(record.id)) return false;
          if ("id" in record) ids.add(record.id);
          return true;
        });
      },
    );
  }

  #useStaleHistory(stale: HistoryErasure = NOTHING_STALE): void {
    if (stale === this.#staleHistory) return;
    this.#staleHistory = stale;
    // The next read of the history maintains this writer's log again, which drops the
    // explanations that became stale from it.
    delete this.#history.maintained;
  }

  async #readMemoryRecords<Record extends Stamped>(
    part: "profile" | "history" | "lenses",
    log: MemoryLog<Record>,
  ): Promise<readonly Record[]> {
    const folder = join(this.#root, "reader", part);
    const file = join(folder, `${this.#writer}.jsonl`);
    return this.#serialized(file, async () => {
      await this.#removeAbandonedLogCopies(folder, log.check);
      const records = await this.#loadMemoryRecords(folder, log);
      if (records === log.maintained) return records;
      const superseded = log.superseded(records, this.#writer);
      const own = log.files.get(file)?.records;
      const rewrite =
        own !== undefined &&
        (own.some(superseded) || records.some((record) => record.writer !== this.#writer));
      if (rewrite) await this.#rewriteMemoryLog(file, log, superseded, []);
      log.maintained = records;
      return rewrite ? this.#loadMemoryRecords(folder, log) : records;
    });
  }

  async #writeMemoryRecords<Record extends Stamped>(
    part: "profile" | "history" | "lenses",
    log: MemoryLog<Record>,
    requested: readonly Record[],
    erases: boolean,
    selectAdded?: (stored: readonly Record[]) => readonly Record[],
  ): Promise<boolean> {
    const folder = join(this.#root, "reader", part);
    const file = join(folder, `${this.#writer}.jsonl`);
    return this.#serialized(file, async () => {
      await this.#removeAbandonedLogCopies(folder, log.check);
      const records = await this.#loadMemoryRecords(folder, log);
      const added = selectAdded?.(records) ?? requested;
      if (added.length === 0) return false;
      const superseded = log.superseded([...records, ...added], this.#writer);
      const own = log.files.get(file);
      const kept = added.filter((record) => !superseded(record));
      if (erases || own?.unfinished || own?.records.some(superseded)) {
        await this.#rewriteMemoryLog(file, log, superseded, kept);
      } else if (kept.length > 0) {
        await mkdir(folder, { recursive: true });
        await appendLog(file, kept);
      }
      return kept.length > 0;
    });
  }

  async #loadMemoryRecords<Record extends Stamped>(
    folder: string,
    log: MemoryLog<Record>,
  ): Promise<readonly Record[]> {
    const files = new Map<string, MemoryLogFile<Record>>();
    let changed = false;
    for (const name of await listFolder(folder)) {
      if (!name.endsWith(".jsonl")) continue;
      const writer = name.slice(0, -6);
      if (!ID_PATTERN.test(writer)) continue;
      const file = join(folder, name);
      try {
        const { size, mtimeMs, ctimeMs, ino } = await stat(file);
        const signature = [size, mtimeMs, ctimeMs, ino].join(":");
        const cached = log.files.get(file);
        if (cached?.signature === signature) {
          files.set(file, cached);
          continue;
        }
        const text = await readFile(file, "utf8");
        const records: Record[] = [];
        for (const line of text.split("\n")) {
          const value = parseJsonLine(line);
          if (log.check(value) && value.writer === writer) records.push(value);
        }
        files.set(file, { signature, records, unfinished: text !== "" && !text.endsWith("\n") });
        changed = true;
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
    if (changed || files.size !== log.files.size) {
      log.files = files;
      log.records = [...files.values()].flatMap(({ records }) => records);
    }
    return log.records;
  }

  #rewriteMemoryLog<Record extends Stamped>(
    file: string,
    log: MemoryLog<Record>,
    superseded: (record: Record) => boolean,
    added: readonly Record[],
  ): Promise<boolean> {
    return this.#rewriteWriterLog(file, added, (line, value, tail) => {
      if (!log.check(value)) return tail ? undefined : line;
      return superseded(value) ? undefined : line;
    });
  }

  async conversationIds(sourceId: string): Promise<string[]> {
    return (await listFolder(this.#conversationFolder(sourceId))).filter((id) =>
      conversationId.Check(id),
    );
  }

  async #conversationLogs(
    sourceId: string,
    id: string,
    observe?: (record: StampedConversationRecord) => void,
  ): Promise<Map<string, ConversationLog>> {
    const folder = this.#conversationFolder(sourceId, id);
    const logs = new Map<string, ConversationLog>();
    for (const name of await listFolder(folder)) {
      const writer = name.slice(0, -6);
      if (!name.endsWith(".jsonl") || !ID_PATTERN.test(writer)) continue;
      const text = await readTextIfExists(join(folder, name));
      if (text === undefined) continue;
      const lines = text.split("\n");
      const tail = lines.pop() ?? "";
      const records = lines.flatMap((line) => {
        const record = readConversationLine(line);
        if (record?.writer !== writer) return [];
        observe?.(record);
        return [record];
      });
      const erased = tail === "" && lines.length === 1 && records[0]?.kind === "deleted";
      logs.set(writer, { records, erased, tail });
    }
    return logs;
  }

  async readConversation(
    sourceId: string,
    id: string,
    options?: Parameters<LibraryStorage["readConversation"]>[2],
  ): Promise<StampedConversationRecord[]> {
    const folder = this.#conversationFolder(sourceId, id);
    return this.#serialized(folder, async () => {
      const logs = await this.#conversationLogs(sourceId, id, options?.observe);
      const records = [...logs.values()].flatMap(({ records }) => records).sort(compareStamped);
      const deletion = records.find((record) => record.kind === "deleted");
      // A removed source's conversations are left to the erasure of its folder.
      if (deletion !== undefined && options?.maintain !== false)
        await this.#sourceWrite(
          sourceId,
          () => this.#eraseConversation(folder, logs, deletion),
          () => undefined,
        );
      return records;
    });
  }

  async appendConversation(
    sourceId: string,
    id: string,
    records: readonly StampedConversationRecord[],
    options?: Parameters<LibraryStorage["appendConversation"]>[3],
  ): Promise<boolean> {
    const folder = this.#conversationFolder(sourceId, id);
    return this.#serialized(folder, () =>
      this.#sourceWrite(sourceId, async () => {
        if (options?.canAppend() === false) return false;
        const logs = await this.#conversationLogs(sourceId, id, options?.observe);
        const stored = [...logs.values()].flatMap(({ records }) => records);
        if (stored.some((record) => record.kind === "deleted")) return false;
        const starting = records[0]?.kind === "started";
        if (starting === stored.some((record) => record.kind === "started")) return false;
        if (options?.canAppend() === false) return false;
        await mkdir(folder, { recursive: true });
        const file = join(folder, `${this.#writer}.jsonl`);
        const lines = records.map((record) => `${JSON.stringify(record)}\n`).join("");
        if (starting) {
          if (options?.canAppend() === false) return false;
          await writeFileAtomic(file, lines);
        } else {
          const prefix = (await endsWithoutNewline(file)) ? "\n" : "";
          if (options?.canAppend() === false) return false;
          const handle = await open(file, "a");
          try {
            if (options?.canAppend() === false) return false;
            await handle.appendFile(prefix + lines);
            if (records.some((record) => record.kind === "anchored")) await handle.sync();
          } finally {
            await handle.close();
          }
        }
        return true;
      }),
    );
  }

  async eraseConversation(
    sourceId: string,
    id: string,
    deletion: Extract<StampedConversationRecord, { kind: "deleted" }>,
    observe?: (record: StampedConversationRecord) => void,
  ): Promise<void> {
    const folder = this.#conversationFolder(sourceId, id);
    // A removed source's conversations are left to the erasure of its folder.
    await this.#serialized(folder, () =>
      this.#sourceWrite(
        sourceId,
        async () => {
          const logs = await this.#conversationLogs(sourceId, id, observe);
          if (logs.size > 0 || this.#pendingConversationFolderRemovals.has(folder))
            await this.#eraseConversation(folder, logs, deletion);
        },
        () => undefined,
      ),
    );
  }

  async #eraseConversation(
    folder: string,
    logs: Map<string, ConversationLog>,
    deletion: Extract<StampedConversationRecord, { kind: "deleted" }>,
  ): Promise<void> {
    const own = logs.get(this.#writer);
    const replacesLiveLog = own?.records.some((record) => record.kind !== "deleted") === true;
    if (
      (own !== undefined && !own.erased) ||
      (deletion.writer === this.#writer && own === undefined && logs.size > 0)
    ) {
      const tombstone = { ...deletion, writer: this.#writer };
      await writeFileAtomic(
        join(folder, `${this.#writer}.jsonl`),
        `${JSON.stringify(tombstone)}\n`,
      );
      logs.set(this.#writer, { records: [tombstone], erased: true, tail: "" });
    }
    const allErased = [...logs.values()].every(({ erased }) => erased);
    if (replacesLiveLog && allErased) this.#pendingConversationFolderRemovals.add(folder);
    if (this.#pendingConversationFolderRemovals.has(folder)) {
      if (allErased) await rm(folder, { recursive: true, force: true });
      this.#pendingConversationFolderRemovals.delete(folder);
    }
  }

  #conversationFolder(sourceId: string, id?: string): string {
    const folder = join(this.#sourceFolder(sourceId), "conversations");
    return id === undefined ? folder : join(folder, id);
  }

  async readRecords(
    sourceId: string,
    options?: Parameters<LibraryStorage["readRecords"]>[1],
  ): Promise<SourceRecord[]> {
    const folder = join(this.#sourceFolder(sourceId), "records");
    const file = this.#recordsFile(sourceId);
    for (;;) {
      // The parse runs in the same serialization as this writer's rewrites of the log, so that no
      // rewrite or recovery of it publishes or removes a hold file between its reads.
      const records = await this.#serialized(file, () => this.#parseRecordLogs(folder));
      if (options?.maintain === false) return observed(records, options.observe);
      // Records of this writer that a later erasure in any writer's log superseded hold content
      // the reader deleted, and leave this writer's log now. Superseded rule records leave it as
      // well, because they may hold a rule's earlier wording.
      const erasures = erasuresOf(records);
      const conversations = deletedConversations(records);
      const superseded = supersededRuleRecord(records);
      const compacts = records.some(
        (record) => record.writer === this.#writer && superseded(record),
      );
      // A removed source's log is left to the erasure.
      const published = await this.#serialized(file, () =>
        this.#sourceWrite(
          sourceId,
          async () => {
            const recovered = await this.#removeAbandonedLogCopies(folder, (value) =>
              RecordLine.Check(value),
            );
            const rewritten =
              (erasures.size > 0 || conversations.size > 0 || compacts) &&
              (await this.#rewriteLog(file, erasures, conversations, superseded));
            return recovered || rewritten;
          },
          () => false,
        ),
      );
      // A publication can add records of a copy that arrived after this read parsed the logs, so
      // the logs are read again until maintenance publishes nothing.
      if (!published) return observed(records, options?.observe);
    }
  }

  /**
   * The records of every writer's log in a source's records folder, and those of this writer that
   * only a hold file left by an interrupted rewrite holds, which the next maintenance adds to the
   * log. A file synchronization tool may copy a log in the middle of an append, so the last line
   * is read only when a newline follows it.
   */
  async #parseRecordLogs(folder: string): Promise<SourceRecord[]> {
    const records: SourceRecord[] = [];
    const add = (lines: readonly string[]) => {
      for (const line of lines) {
        const record = parseRecord(line);
        if (record !== undefined) records.push(record);
      }
    };
    const completeLines = (text: string) => text.split("\n").slice(0, -1);
    const names = await listFolder(folder);
    const ownName = `${this.#writer}.jsonl`;
    // This writer's log is read once, and the hold files are compared with that same text, so that
    // no record counts twice.
    const own = new Set(completeLines((await readTextIfExists(join(folder, ownName))) ?? ""));
    add([...own]);
    const prefix = `.${this.#logCopyPrefix}`;
    for (const name of names) {
      if (name.endsWith(".jsonl") && name !== ownName) {
        add(completeLines((await readTextIfExists(join(folder, name))) ?? ""));
      } else if (name.startsWith(prefix) && name.endsWith(HELD_SUFFIX)) {
        const held = completeLines(await this.#unappliedHold(folder, name));
        const unmerged = held.filter((line) => !own.has(line));
        for (const line of unmerged) own.add(line);
        add(unmerged);
      }
    }
    return records;
  }

  #recordsFile(sourceId: string): string {
    return join(this.#sourceFolder(sourceId), "records", `${this.#writer}.jsonl`);
  }

  /**
   * Rewrites this writer's log without the patch states that `erasures` supersede and without the
   * rule records that `superseded` names, appending `append`, and replaces the file in one step. A
   * line that also holds other states keeps them, and every other record is kept as it is.
   *
   * An incomplete last line, left by an interrupted append, is kept and ended when it is a
   * readable record, as an append would keep it. A line that is not JSON is dropped wherever it
   * stands: this writer writes only JSON lines, so such a line is the fragment of an interrupted
   * append that a later append ended with a newline. It was never part of the log, and it may hold
   * content being deleted. A JSON line of a kind this version does not know is kept.
   */
  async #rewriteLog(
    file: string,
    erasures: ReadonlyMap<string, Stamped>,
    conversations: ReadonlySet<string>,
    superseded: (record: SourceRecord) => boolean,
    append: readonly SourceRecord[] = [],
  ): Promise<boolean> {
    return this.#rewriteWriterLog(
      file,
      append.filter((record) => !superseded(record)),
      (line, value, tail) => {
        if (!RecordLine.Check(value)) return tail ? undefined : line;
        const record = value;
        if (superseded(record)) return undefined;
        if (record.kind !== "patches") return line;
        const states = record.states.filter((state) => {
          if (
            state.patch?.operation === "conversation" &&
            conversations.has(state.patch.conversationId)
          )
            return false;
          const erasure = erasures.get(erasureKey(record.versionId, state.patchId));
          return erasure === undefined || compareStamped(erasure, record) <= 0;
        });
        if (states.length === record.states.length) return line;
        return states.length === 0 ? undefined : JSON.stringify({ ...record, states });
      },
    );
  }

  async #rewriteWriterLog(
    file: string,
    added: readonly Stamped[],
    keep: (line: string, value: unknown, tail: boolean) => string | undefined,
  ): Promise<boolean> {
    return this.#rewriteLines(
      file,
      added.map((record) => JSON.stringify(record)),
      keep,
    );
  }

  /**
   * Rewrites this writer's log with the lines that `keep` keeps and those of `added` that it does
   * not keep already, and returns whether it published a new log. Each publication
   * keeps the file it displaces. When that file is not the one this rewrite expected there, the
   * text it read or else the text it last published, such as a copy that synchronization or a
   * restore put in place, its lines pass `keep` and those not yet published are added in a further
   * publication, so that no record that only that copy holds is lost and none of this rewrite's own
   * lines either.
   */
  async #rewriteLines(
    file: string,
    added: readonly string[],
    keep: (line: string, value: unknown, tail: boolean) => string | undefined,
  ): Promise<boolean> {
    let expected = (await readTextIfExists(file)) ?? "";
    const initial = keptLines(expected, keep);
    const present = new Set(initial.kept);
    const lines = [...initial.kept];
    for (const line of added) {
      if (present.has(line)) continue;
      present.add(line);
      lines.push(line);
    }
    if (!initial.changed && lines.length === initial.kept.length) return false;
    // The hold file whose lines the next publication carries, removed once it is published.
    let carried: string | undefined;
    for (;;) {
      const text = lines.length > 0 ? `${lines.join("\n")}\n` : "";
      const hold = await replaceFileHolding(
        file,
        text,
        this.#logCopyPrefix,
        this.#holdName(expected),
      );
      if (carried !== undefined) await rm(carried, { force: true });
      if (hold === undefined) return true;
      const held = await readFile(hold, "utf8");
      const arrived: string[] = [];
      if (held !== expected) {
        for (const line of keptLines(held, keep).kept) {
          if (present.has(line)) continue;
          present.add(line);
          arrived.push(line);
        }
      }
      if (arrived.length === 0) {
        await rm(hold, { force: true });
        return true;
      }
      lines.push(...arrived);
      carried = hold;
      expected = text;
    }
  }

  /**
   * The name of a hold file of this writer's log: it names the digest of the text that the rewrite
   * read, which tells a hold file of the read log from a copy that replaced it.
   */
  #holdName(text: string): string {
    const digest = createHash("sha256").update(text).digest("hex").slice(0, 32);
    return `.${this.#logCopyPrefix}${digest}.${randomBytes(6).toString("hex")}${HELD_SUFFIX}`;
  }

  /** The start of the names of the temporary copies of this writer's logs. */
  get #logCopyPrefix(): string {
    return `${this.#writer}.`;
  }

  /**
   * Removes temporary copies of this writer's log that a rewrite left behind when the service
   * ended before renaming them into place. Such a copy can hold content that a later deletion
   * removed from the log. Only one service runs for a writer, and rewrites of one log are
   * serialized, so no copy of this writer exists while this runs inside `#serialized`.
   *
   * A hold file left behind is removed when it holds the text its rewrite expected, which that
   * rewrite already applied to the log or left in place. Any other hold file is a copy that
   * replaced the log during the rewrite: its lines are added to the log in a rewrite that drops
   * only lines that are not JSON and an unfinished last line that `check` does not accept, from
   * the log and the hold file alike, and adds the lines of the hold file that the log does not
   * hold. The hold file is removed once that rewrite is published. The next
   * maintenance of the log treats the added lines as it treats records of any copy that arrives.
   * Returns whether a log was published.
   */
  async #removeAbandonedLogCopies(
    folder: string,
    check: (value: unknown) => boolean = () => true,
  ): Promise<boolean> {
    const prefix = `.${this.#logCopyPrefix}`;
    const keep = (line: string, value: unknown, tail: boolean) =>
      tail && !check(value) ? undefined : line;
    let published = false;
    for (const name of await listFolder(folder)) {
      if (!name.startsWith(prefix)) continue;
      if (name.endsWith(".tmp")) {
        await rm(join(folder, name), { force: true });
      } else if (name.endsWith(HELD_SUFFIX)) {
        const lines = keptLines(await this.#unappliedHold(folder, name), keep).kept;
        if (lines.length > 0) {
          const file = join(folder, `${this.#writer}.jsonl`);
          if (await this.#rewriteLines(file, lines, keep)) published = true;
        }
        await rm(join(folder, name), { force: true });
      }
    }
    return published;
  }

  /**
   * The text of a hold file of this writer's log in `folder`, or nothing when the hold file holds
   * the text its rewrite expected, which the log already reflects.
   */
  async #unappliedHold(folder: string, name: string): Promise<string> {
    const held = (await readTextIfExists(join(folder, name))) ?? "";
    const digest = name.slice(`.${this.#logCopyPrefix}`.length).split(".")[0];
    return createHash("sha256").update(held).digest("hex").slice(0, 32) === digest ? "" : held;
  }

  async readPositions(sourceId: string): Promise<ReadonlyMap<string, StoredPosition>> {
    const file = this.#positionsFile(sourceId);
    const text = await readTextIfExists(file);
    const positions = new Map<string, StoredPosition>();
    if (text === undefined) {
      return positions;
    }
    const value = parseToml(text, file);
    const devices = value["devices"];
    if (typeof devices !== "object" || devices === null || Array.isArray(devices)) {
      return positions;
    }
    for (const [device, entry] of Object.entries(devices)) {
      const position = toPosition(entry);
      if (position !== undefined) {
        positions.set(device, position);
      }
    }
    return positions;
  }

  async writePosition(sourceId: string, device: string, position: StoredPosition): Promise<void> {
    const file = this.#positionsFile(sourceId);
    await this.#serialized(file, () =>
      this.#sourceWrite(sourceId, async () => {
        const positions = new Map(await this.readPositions(sourceId));
        positions.set(device, position);
        const devices: Record<string, Record<string, TomlValue>> = {};
        for (const [name, entry] of [...positions].sort(([a], [b]) => (a < b ? -1 : 1))) {
          devices[name] = positionToml(entry);
        }
        await writeFileAtomic(file, stringify({ devices }));
      }),
    );
  }

  /**
   * Runs a write under a source's folder, unless the source is removed: then it answers
   * `ifRemoved`, such as for maintenance that has nothing left to do, or throws
   * `SourceRemovedError`. The source's erasure waits for the writes that are running, so none of
   * them recreates the folder after it.
   */
  async #sourceWrite<T>(
    sourceId: string,
    write: () => Promise<T>,
    ifRemoved?: () => T,
  ): Promise<T> {
    if (this.#removed.has(sourceId)) {
      if (ifRemoved !== undefined) return ifRemoved();
      throw new SourceRemovedError(sourceId);
    }
    const running = write();
    const settled = running.catch(() => undefined);
    const writes = this.#sourceWrites.get(sourceId) ?? new Set<Promise<unknown>>();
    writes.add(settled);
    this.#sourceWrites.set(sourceId, writes);
    try {
      return await running;
    } finally {
      writes.delete(settled);
      if (writes.size === 0 && this.#sourceWrites.get(sourceId) === writes)
        this.#sourceWrites.delete(sourceId);
    }
  }

  /** Runs the changes to one file of this writer one after another. */
  async #serialized<T>(file: string, change: () => Promise<T>): Promise<T> {
    const next = (this.#writes.get(file) ?? Promise.resolve()).then(change);
    const settled = next.catch(() => undefined);
    this.#writes.set(file, settled);
    void settled.then(() => {
      if (this.#writes.get(file) === settled) this.#writes.delete(file);
    });
    return next;
  }

  #sourceFolder(sourceId: string): string {
    return join(this.#root, "sources", sourceId);
  }

  #versionFolder(sourceId: string, versionId: string): string {
    return join(this.#sourceFolder(sourceId), "versions", versionId);
  }

  #positionsFile(sourceId: string): string {
    return join(this.#sourceFolder(sourceId), "positions", `${this.#writer}.toml`);
  }

  /** Removes versions that this writer began and did not finish, such as before a crash. */
  async #removeOwnPartialVersions(): Promise<void> {
    const suffix = `.${this.#writer}.partial`;
    for (const source of await listFolder(join(this.#root, "sources"))) {
      const versions = join(this.#sourceFolder(source), "versions");
      for (const name of await listFolder(versions)) {
        if (name.startsWith(".") && name.endsWith(suffix)) {
          await rm(join(versions, name), { recursive: true, force: true });
        }
      }
    }
  }
}

/** Whether the file exists, is not empty, and does not end with a newline. */
/** The lines of a removal log of `writer` that parse as its removal records. */
function parseRemovals(text: string, writer: string): SourceRemoval[] {
  return text.split("\n").flatMap((line) => {
    const value = parseJsonLine(line);
    return RemovalLine.Check(value) && value.writer === writer ? [value] : [];
  });
}

function removalLines(records: readonly SourceRemoval[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join("");
}

async function endsWithoutNewline(file: string): Promise<boolean> {
  let handle;
  try {
    handle = await open(file, "r");
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
  try {
    const { size } = await handle.stat();
    if (size === 0) {
      return false;
    }
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    await handle.close();
  }
}

async function appendLog(file: string, records: readonly Stamped[]): Promise<void> {
  // End a line left by an interrupted append so the new record starts on a line of its own.
  const prefix = (await endsWithoutNewline(file)) ? "\n" : "";
  await appendFile(
    file,
    `${prefix}${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
  );
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

async function listFolder(folder: string): Promise<string[]> {
  try {
    return (await readdir(folder)).sort();
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }
}

/**
 * Writes the files of a new version under `root` and waits until they and the folders that name
 * them are durable on disk. The `assets` and `original` folders exist even when they are empty.
 */
async function writeFilesDurably(root: string, files: readonly StoredFile[]): Promise<void> {
  const folders = new Set([root, join(root, "assets"), join(root, "original")]);
  const targets = files.map((file) => {
    const segments = file.path.split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      throw new LibraryFormatError(`A stored file has an invalid relative path: ${file.path}`);
    }
    for (let depth = 1; depth < segments.length; depth += 1)
      folders.add(join(root, ...segments.slice(0, depth)));
    return { path: join(root, ...segments), bytes: file.bytes };
  });
  for (const folder of folders) await mkdir(folder, { recursive: true });
  // An illustrated book has hundreds of images. Writing them side by side takes less than half the
  // time of syncing one after another.
  const waiting = targets.values();
  const outcomes = await Promise.allSettled(
    Array.from({ length: DURABLE_WRITES }, async () => {
      for (const { path, bytes } of waiting) {
        const handle = await open(path, "w");
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
      }
    }),
  );
  // Every write has ended here, so none puts a file into a folder that the caller clears away.
  for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  for (const folder of folders) await syncFolder(folder);
}

function versionToml(metadata: VersionMetadata): string {
  return stringify({
    kind: metadata.kind,
    title: metadata.title,
    authors: [...metadata.authors],
    ...(metadata.language === undefined ? {} : { language: metadata.language }),
    ...(metadata.fiction === undefined ? {} : { fiction: metadata.fiction }),
    ...(metadata.cover === undefined ? {} : { cover: metadata.cover }),
    importedAt: new TomlDate(new Date(metadata.importedAt)),
    origin: { ...metadata.origin },
    ...(metadata.previous === undefined ? {} : { previous: metadata.previous }),
    ...(metadata.folder === undefined ? {} : { folder: metadata.folder }),
  });
}

async function readVersionMetadata(file: string): Promise<VersionMetadata | undefined> {
  const text = await readTextIfExists(file);
  if (text === undefined) {
    return undefined;
  }
  const value = parseToml(text, file);
  const importedAt = value["importedAt"];
  const normalized = {
    ...value,
    importedAt: importedAt instanceof Date ? importedAt.getTime() : importedAt,
  };
  if (!VersionFile.Check(normalized)) {
    throw new LibraryFormatError(`${file} does not describe a source version.`);
  }
  return normalized;
}

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}

/** The complete records of a log's text, without its incomplete last line. */
function parseLog(text: string): SourceRecord[] {
  return text
    .split("\n")
    .slice(0, -1)
    .flatMap((line) => {
      const record = parseRecord(line);
      return record === undefined ? [] : [record];
    });
}

/** Whether appending the record removes earlier content from this writer's log at once. */
function erasesContent(record: SourceRecord): boolean {
  return (
    record.kind === "conversationDeleted" ||
    record.kind === "rule" ||
    record.kind === "ruleDeleted" ||
    (record.kind === "patches" && record.states.some((state) => state.erase))
  );
}

function parseRecord(line: string): SourceRecord | undefined {
  const value = parseJsonLine(line);
  // Records of a kind that this version does not know, written by a newer version on another
  // computer, are left in place and do not take effect here.
  return RecordLine.Check(value) ? value : undefined;
}

function positionToml(position: StoredPosition): Record<string, TomlValue> {
  return {
    versionId: position.versionId,
    chapterId: position.chapterId,
    blockId: position.blockId,
    quote: position.quote,
    ...(position.prefix === undefined ? {} : { prefix: position.prefix }),
    ...(position.suffix === undefined ? {} : { suffix: position.suffix }),
    edge: position.edge,
    ...(position.arrangement && { arrangement: { ...position.arrangement } }),
    updatedAt: new TomlDate(new Date(position.updatedAt)),
  };
}

function toPosition(entry: unknown): StoredPosition | undefined {
  if (typeof entry !== "object" || entry === null) {
    return undefined;
  }
  const updatedAt = (entry as Record<string, unknown>)["updatedAt"];
  const normalized = {
    ...entry,
    updatedAt: updatedAt instanceof Date ? updatedAt.getTime() : updatedAt,
  };
  return PositionEntry.Check(normalized) ? normalized : undefined;
}

function parseToml(text: string, file: string): Record<string, unknown> {
  try {
    return parse(text);
  } catch (error) {
    throw new LibraryFormatError(`${file} is not valid TOML (${parseFailure(error)}).`);
  }
}

function erasureKey(versionId: string, patchId: string): string {
  return `${versionId}\u0000${patchId}`;
}

function deletedConversations(records: readonly SourceRecord[]): Set<string> {
  return new Set(
    records.flatMap((record) =>
      record.kind === "conversationDeleted" ? [record.conversationId] : [],
    ),
  );
}

/** The latest erasure of each patch of each version among `records`. */
function erasuresOf(records: readonly SourceRecord[]): Map<string, Stamped> {
  const erasures = new Map<string, Stamped>();
  for (const record of records) {
    if (record.kind !== "patches") continue;
    for (const state of record.states) {
      if (!state.erase) continue;
      const key = erasureKey(record.versionId, state.patchId);
      const known = erasures.get(key);
      if (known === undefined || compareStamped(record, known) > 0) {
        erasures.set(key, record);
      }
    }
  }
  return erasures;
}

/** The suffix of the hold files of this writer's logs. */
const HELD_SUFFIX = ".held";

/**
 * The lines of a log that `keep` keeps, for the lines that `select` selects, and whether any line
 * was dropped or changed, or the log ends without a newline.
 */
function keptLines(
  text: string,
  keep: (line: string, value: unknown, tail: boolean) => string | undefined,
  select: (line: string) => boolean = () => true,
): { kept: string[]; changed: boolean } {
  const lines = text.split("\n");
  const tail = lines.pop() ?? "";
  if (tail !== "") lines.push(tail);
  let changed = tail !== "";
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (!select(line)) continue;
    const value = parseJsonLine(line);
    const incomplete = tail !== "" && index === lines.length - 1;
    const next = value === undefined ? undefined : keep(line, value, incomplete);
    if (next !== line) changed = true;
    if (next !== undefined) kept.push(next);
  }
  return { kept, changed };
}

/** The records, after passing each to `observe`. */
function observed<Record>(records: Record[], observe?: (record: Record) => void): Record[] {
  if (observe !== undefined) for (const record of records) observe(record);
  return records;
}
