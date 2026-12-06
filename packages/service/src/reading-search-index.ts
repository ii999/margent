import { DatabaseSync } from "node:sqlite";
import { closeSync, lstatSync, openSync, readSync, rmSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { DiagnosticError } from "./diagnostics.js";

/** The same projection is used for both candidate selection and the final literal comparison. */
export function foldSearchText(text: string): string {
  // The round trip unifies case variants including µ/μ and ß/ẞ. Ordinary sigma also matches
  // the word-final spelling. An expanded spelling keeps its original range in the result.
  return text.toLowerCase().toUpperCase().toLowerCase().replaceAll("ς", "σ");
}

export const BLOCKS_PER_GROUP = 32;
const APPLICATION_ID = 0x4d525347;

/** The SQLite header identifies this cache even when a damaged b-tree cannot be opened. */
function ownsIndex(path: string): boolean {
  const fd = openSync(path, "r");
  try {
    const header = Buffer.alloc(72);
    return (
      readSync(fd, header, 0, header.length, 0) === header.length &&
      header.toString("ascii", 0, 16) === "SQLite format 3\0" &&
      header.readUInt32BE(68) === APPLICATION_ID
    );
  } finally {
    closeSync(fd);
  }
}

// Only hash buckets and the ordinals of groups of source blocks go on disk. A collision admits
// an extra candidate; the exact text and UTF-16 position always come from the source itself.
function gram(a: number, b?: number, c?: number): number {
  if (b === undefined) return a;
  if (c === undefined) return 0x10000 + ((a * 31 + b) & 0xffff);
  return 0x20000 + (((a * 31 + b) * 31 + c) & 0xffff);
}

function queryGrams(query: string): number[] {
  const width = Math.min(3, query.length);
  const keys = new Set<number>();
  // A representative sample caps SQL work for a pasted paragraph.
  const stride = Math.max(1, Math.ceil((query.length - width + 1) / 12));
  for (let i = 0; i <= query.length - width; i += stride) {
    keys.add(
      gram(
        query.charCodeAt(i),
        width >= 2 ? query.charCodeAt(i + 1) : undefined,
        width === 3 ? query.charCodeAt(i + 2) : undefined,
      ),
    );
  }
  return [...keys];
}

async function postings(
  passages: Iterable<string>,
  removed: () => boolean,
): Promise<Map<number, number[]> | undefined> {
  const inverted = new Map<number, number[]>();
  let ordinal = 0;
  let work = 0;
  for (const passage of passages) {
    const group = Math.floor(ordinal++ / BLOCKS_PER_GROUP);
    const add = (key: number) => {
      const groups = inverted.get(key);
      if (groups === undefined) inverted.set(key, [group]);
      else if (groups.at(-1) !== group) groups.push(group);
    };
    const text = foldSearchText(passage);
    for (let i = 0; i < text.length; i++) {
      if (++work === 65_536) {
        work = 0;
        await setImmediate();
        if (removed()) return undefined;
      }
      const a = text.charCodeAt(i);
      add(gram(a));
      if (i + 1 < text.length) {
        const b = text.charCodeAt(i + 1);
        add(gram(a, b));
        if (i + 2 < text.length) add(gram(a, b, text.charCodeAt(i + 2)));
      }
    }
  }
  return inverted;
}

/** A rebuildable local index of literal-search candidates for immutable source versions. */
export class ReadingSearchIndex {
  readonly #db: DatabaseSync;

  static open(path: string, libraryFolder: string) {
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file !== undefined && !file.isFile())
      throw new DiagnosticError("The reading search index must be a regular file.");
    try {
      return new ReadingSearchIndex(path, libraryFolder);
    } catch (error) {
      const sqliteCode =
        error instanceof Error && "errcode" in error && typeof error.errcode === "number"
          ? error.errcode & 255
          : undefined;
      // SQLITE_CORRUPT and SQLITE_NOTADB identify an unreadable derived file. Other errors
      // (permissions, disk full, locks, a foreign schema) need to reach the caller.
      if (file === undefined || (sqliteCode !== 11 && sqliteCode !== 26) || !ownsIndex(path))
        throw error;
      for (const suffix of ["-journal", "-wal", "-shm", ""]) rmSync(path + suffix, { force: true });
      return new ReadingSearchIndex(path, libraryFolder);
    }
  }

  private constructor(path: string, libraryFolder: string) {
    const db = new DatabaseSync(path);
    this.#db = db;
    try {
      db.exec("PRAGMA busy_timeout=5000");
      const format = db.prepare("PRAGMA user_version").get()?.["user_version"];
      const owner = db.prepare("PRAGMA application_id").get()?.["application_id"];
      const fresh =
        owner === 0 && format === 0 && !db.prepare("SELECT name FROM sqlite_master LIMIT 1").get();
      if (!fresh && (owner !== APPLICATION_ID || format !== 1))
        throw new DiagnosticError(
          "This file does not use a supported Margent reading search index format.",
        );
      // Transactions never span an await. DELETE journaling leaves no WAL containing erased
      // postings, and secure_delete clears freed pages including keys within a live index.
      db.exec(
        "PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;",
      );
      if (fresh) {
        this.#write(() => {
          db.exec(`
        CREATE TABLE library (id INTEGER PRIMARY KEY CHECK(id=1), folder TEXT NOT NULL) STRICT;
        CREATE TABLE versions (
          id INTEGER PRIMARY KEY, source TEXT NOT NULL, version TEXT NOT NULL, UNIQUE(source, version)
        ) STRICT;
        CREATE TABLE postings (
          version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
          gram INTEGER NOT NULL, groups_le BLOB NOT NULL, PRIMARY KEY(version_id, gram)
        ) STRICT, WITHOUT ROWID;
        PRAGMA application_id=0x4d525347;
        PRAGMA user_version=1;
      `);
        });
      }
      if (db.prepare("SELECT folder FROM library WHERE id=1").get()?.["folder"] !== libraryFolder) {
        this.#write(() => {
          db.exec("DELETE FROM versions");
          db.prepare("INSERT OR REPLACE INTO library VALUES(1, ?)").run(libraryFolder);
        });
      }
    } catch (error) {
      db.close();
      throw error;
    }
  }

  #write(action: () => void): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      action();
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.#db.close();
  }

  /** Purges known removals even when the reader never opens the search interface. */
  static purge(path: string, libraryFolder: string, isRemoved: (id: string) => boolean): void {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return;
    const index = ReadingSearchIndex.open(path, libraryFolder);
    try {
      const db = index.#db;
      const remove = db.prepare("DELETE FROM versions WHERE source=?");
      for (const row of db.prepare("SELECT DISTINCT source FROM versions").all()) {
        const id = row["source"];
        if (typeof id === "string" && isRemoved(id)) remove.run(id);
      }
    } finally {
      index.close();
    }
  }

  async index(
    sourceId: string,
    versionId: string,
    passages: Iterable<string>,
    removed: () => boolean,
  ): Promise<void> {
    const inverted = await postings(passages, removed);
    if (!inverted || removed()) return;
    this.#write(() => {
      const written = this.#db
        .prepare("INSERT OR IGNORE INTO versions(source,version) VALUES(?,?)")
        .run(sourceId, versionId);
      if (!written.changes) return;
      const insert = this.#db.prepare(
        "INSERT INTO postings(version_id,gram,groups_le) VALUES(?,?,?)",
      );
      for (const [key, groups] of inverted) {
        const packed = Buffer.allocUnsafe(groups.length * 4);
        for (const [i, group] of groups.entries()) packed.writeUInt32LE(group, i * 4);
        insert.run(written.lastInsertRowid, key, packed);
      }
    });
  }

  /** Undefined for an unindexed version; an empty set rules out every source passage. */
  candidates(sourceId: string, versionId: string, query: string): Set<number> | undefined {
    const version = this.#db
      .prepare("SELECT id FROM versions WHERE source=? AND version=?")
      .get(sourceId, versionId);
    if (version === undefined) return undefined;
    const keys = queryGrams(query);
    const row = this.#db.prepare("SELECT groups_le FROM postings WHERE version_id=? AND gram=?");
    let common: Set<number> | undefined;
    for (const key of keys) {
      const packed = row.get(version["id"] ?? null, key)?.["groups_le"];
      if (packed === undefined) return new Set();
      if (!(packed instanceof Uint8Array) || packed.byteLength % 4 !== 0)
        throw Error("Invalid search index postings");
      const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
      const keep = new Set<number>();
      for (let offset = 0; offset < view.byteLength; offset += 4) {
        const group = view.getUint32(offset, true);
        if (common === undefined || common.has(group)) keep.add(group);
      }
      if (keep.size === 0) return keep;
      common = keep;
    }
    return common;
  }
}
