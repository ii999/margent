import { createHash } from "node:crypto";
import type * as FsPromises from "node:fs/promises";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileStorage } from "./file-storage.js";
import type * as Files from "./files.js";
import { replaceFileHolding } from "./files.js";
import { DECISION_LIMIT, supersededRuleRecord, type RuleDecisionRecord } from "./rule-records.js";
import type { SourceRecord } from "./storage.js";

/** Changes of the disk that a test makes at a step of a publication. */
const interleaved = vi.hoisted(() => ({
  /** Runs before the next lookup of the path, which then reports it missing. */
  missingLookup: undefined as { path: string; change: () => Promise<void> } | undefined,
  /** Runs before the next publication of the path, in order. */
  beforePublishing: [] as { path: string; change: () => Promise<void> }[],
  /** Runs before the next read of a hold file. */
  beforeReadingHold: undefined as (() => Promise<void>) | undefined,
  /** Runs before the next read through `readTextIfExists` that follows a read of the path. */
  afterReading: undefined as
    { path: string; seen: boolean; change: () => Promise<void> } | undefined,
  /** Runs before a read of the path through `readTextIfExists`, after `skip` reads of it. */
  beforeReading: undefined as
    { path: string; skip: number; change: () => Promise<void> } | undefined,
}));

/** The syncs and renames that the storage makes, in order. */
const disk = vi.hoisted(() => ({ steps: [] as { kind: "sync" | "rename"; path: string }[] }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>();
  return {
    ...fs,
    open: (async (path: string, flags?: string) => {
      const handle = await fs.open(path, flags);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await sync();
        disk.steps.push({ kind: "sync", path });
      };
      return handle;
    }) as typeof fs.open,
    rename: (async (from: string, to: string) => {
      disk.steps.push({ kind: "rename", path: from });
      await fs.rename(from, to);
    }) as typeof fs.rename,
    lstat: (async (path: string) => {
      const pending = interleaved.missingLookup;
      if (pending?.path === path) {
        interleaved.missingLookup = undefined;
        await pending.change();
        throw Object.assign(new Error(`ENOENT: no such file, lstat '${path}'`), { code: "ENOENT" });
      }
      return fs.lstat(path);
    }) as typeof fs.lstat,
    readFile: (async (path: string, options?: unknown) => {
      const pending = interleaved.beforeReadingHold;
      if (pending !== undefined && path.endsWith(".held")) {
        interleaved.beforeReadingHold = undefined;
        await pending();
      }
      return fs.readFile(path, options as Parameters<typeof fs.readFile>[1]);
    }) as typeof fs.readFile,
  };
});

vi.mock("./files.js", async (importOriginal) => {
  const files = await importOriginal<typeof Files>();
  return {
    ...files,
    readTextIfExists: async (path: string) => {
      const following = interleaved.afterReading;
      if (following?.seen === true) {
        interleaved.afterReading = undefined;
        await following.change();
      } else if (following?.path === path) following.seen = true;
      const pending = interleaved.beforeReading;
      if (pending?.path === path) {
        if (pending.skip > 0) pending.skip -= 1;
        else {
          interleaved.beforeReading = undefined;
          await pending.change();
        }
      }
      return files.readTextIfExists(path);
    },
    replaceFileHolding: async (path: string, data: string, prefix: string, holdName: string) => {
      const index = interleaved.beforePublishing.findIndex((pending) => pending.path === path);
      const pending = index < 0 ? undefined : interleaved.beforePublishing.splice(index, 1)[0];
      if (pending !== undefined) await pending.change();
      return files.replaceFileHolding(path, data, prefix, holdName);
    },
  } satisfies typeof Files;
});

const writer = "writer0001";
const sourceId = "source0001";
const versionId = "version001";
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "margent-publication-"));
  disk.steps = [];
  interleaved.missingLookup = undefined;
  interleaved.beforePublishing = [];
  interleaved.beforeReadingHold = undefined;
  interleaved.beforeReading = undefined;
  interleaved.afterReading = undefined;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function recordsFolder(): string {
  return join(root, "sources", sourceId, "records");
}

function line(record: SourceRecord): string {
  return `${JSON.stringify(record)}\n`;
}

/** Replaces a file in one step, as a synchronization tool that restores a copy does. */
async function restore(path: string, text: string): Promise<void> {
  const copy = join(root, "restored-copy");
  await writeFile(copy, text);
  await rename(copy, path);
}

const trust: SourceRecord = { kind: "trust", trust: "ownWriting", writer, time: 10, counter: 0 };
const fiction: SourceRecord = { kind: "fiction", fiction: true, writer, time: 20, counter: 0 };

it("makes every file of a version durable before the version appears", async () => {
  const bytes = Buffer.from("content");
  await new FileStorage(root, writer).writeVersion(sourceId, versionId, {
    metadata: {
      kind: "markdown",
      title: "Note",
      authors: [],
      importedAt: 1,
      origin: { kind: "path", path: "/note.md" },
    },
    document: { id: versionId, chapters: [] },
    assets: [{ path: "image.png", bytes }],
    originals: [{ path: "part/note.md", bytes }],
  });
  const published = disk.steps.findIndex(({ kind }) => kind === "rename");
  const partial = disk.steps[published]?.path ?? "";
  const synced = disk.steps.slice(0, published).map(({ path }) => path);
  for (const path of [
    "version.toml",
    "document.json",
    "assets/image.png",
    "original/part/note.md",
    "original/part",
    "original",
    "assets",
    "",
  ])
    expect(synced).toContain(join(partial, path));
});

it("holds a file that appears at a missing path instead of replacing it", async () => {
  const path = join(root, "log.jsonl");
  interleaved.missingLookup = { path, change: () => writeFile(path, "restored\n") };
  const hold = await replaceFileHolding(path, "published\n", "w.", ".w.hold.held");
  expect(hold).toBe(join(root, ".w.hold.held"));
  expect(await readFile(join(root, ".w.hold.held"), "utf8")).toBe("restored\n");
  expect(await readFile(path, "utf8")).toBe("published\n");
});

it("publishes to a missing path without holding anything", async () => {
  const path = join(root, "log.jsonl");
  expect(await replaceFileHolding(path, "published\n", "w.", ".w.hold.held")).toBeUndefined();
  expect(await readFile(path, "utf8")).toBe("published\n");
  expect(await readdir(root)).toEqual(["log.jsonl"]);
});

it("drops only decisions older than the oldest one kept, also of records it has not seen", () => {
  const decision = (time: number): RuleDecisionRecord => ({
    kind: "ruleDecision",
    id: `decision-${String(time)}`,
    versionId,
    ruleId: "rule000001",
    text: "A decision.",
    writer,
    time,
    counter: 0,
  });
  const known = Array.from({ length: DECISION_LIMIT + 1 }, (_, index) => decision(index + 1));
  const superseded = supersededRuleRecord(known);
  expect(superseded(decision(1))).toBe(true);
  expect(superseded(decision(2))).toBe(false);
  expect(superseded(decision(DECISION_LIMIT + 2))).toBe(false);
  expect(superseded(decision(0))).toBe(true);
});

it("reads and merges the records that only a hold file of an interrupted rewrite holds", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  await writeFile(log, line(trust));
  // A copy that replaced the log during a rewrite that stopped before it merged the copy.
  const held = line(trust) + line(fiction);
  const digest = createHash("sha256").update(line(trust)).digest("hex").slice(0, 32);
  await writeFile(join(recordsFolder(), `.${writer}.${digest}.aaaaaaaaaaaa.held`), held);
  const storage = new FileStorage(root, writer);

  expect(await storage.readRecords(sourceId, { maintain: false })).toEqual(
    expect.arrayContaining([fiction]),
  );
  const observed: SourceRecord[] = [];
  const records = await storage.readRecords(sourceId, { observe: (r) => observed.push(r) });
  expect(records).toEqual(expect.arrayContaining([trust, fiction]));
  expect(observed).toEqual(records);
  expect(await readFile(log, "utf8")).toBe(held);
  expect(await readdir(recordsFolder())).toEqual([`${writer}.jsonl`]);
});

it("returns the records of a copy that replaces the log while a read maintains it", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  const patchId = "patch00001";
  const shown: SourceRecord = {
    kind: "patches",
    versionId,
    states: [{ patchId, patch: null, erase: false }],
    writer,
    time: 1,
    counter: 0,
  };
  const erased: SourceRecord = {
    kind: "patches",
    versionId,
    states: [{ patchId, patch: null, erase: true }],
    writer,
    time: 2,
    counter: 0,
  };
  await writeFile(log, line(shown) + line(erased));
  interleaved.beforePublishing.push({
    path: log,
    change: () => restore(log, line(shown) + line(erased) + line(fiction)),
  });
  const records = await new FileStorage(root, writer).readRecords(sourceId);
  expect(interleaved.beforePublishing).toEqual([]);
  expect(records).toEqual(expect.arrayContaining([erased, fiction]));
  expect(records).not.toContainEqual(shown);
  expect(await readFile(log, "utf8")).toBe(line(erased) + line(fiction));
  expect(await readdir(recordsFolder())).toEqual([`${writer}.jsonl`]);
});

it("keeps a rewrite's own records when a second copy replaces the log after its first publication", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  const patchId = "patch00001";
  const shown: SourceRecord = {
    kind: "patches",
    versionId,
    states: [{ patchId, patch: null, erase: false }],
    writer,
    time: 1,
    counter: 0,
  };
  const erased: SourceRecord = {
    kind: "patches",
    versionId,
    states: [{ patchId, patch: null, erase: true }],
    writer,
    time: 2,
    counter: 0,
  };
  const later: SourceRecord = { ...trust, time: 30 };
  await writeFile(log, line(shown));
  // A copy replaces the log before the erasure is published, and another, which holds neither the
  // erasure nor the first copy's record, right after.
  interleaved.beforePublishing.push({
    path: log,
    change: () => restore(log, line(shown) + line(fiction)),
  });
  interleaved.beforeReadingHold = () => restore(log, line(shown) + line(later));
  await new FileStorage(root, writer).appendRecords(sourceId, [erased]);
  expect(interleaved.beforeReadingHold).toBeUndefined();

  const text = await readFile(log, "utf8");
  expect(text.split("\n").filter(Boolean).sort()).toEqual(
    [line(erased), line(fiction), line(later)].map((item) => item.trimEnd()).sort(),
  );
  expect(await readdir(recordsFolder())).toEqual([`${writer}.jsonl`]);
});

/** The patch states of one patch that a later erasure supersedes, and that erasure. */
function erasedPatch() {
  const states = (erase: boolean) => [{ patchId: "patch00001", patch: null, erase }];
  const shown: SourceRecord = {
    kind: "patches",
    versionId,
    states: states(false),
    writer,
    time: 1,
    counter: 0,
  };
  const erased: SourceRecord = {
    kind: "patches",
    versionId,
    states: states(true),
    writer,
    time: 2,
    counter: 0,
  };
  return { shown, erased };
}

/** A hold file of an interrupted rewrite that a copy replacing the log left with `text`. */
async function leaveHold(text: string): Promise<string> {
  const name = `.${writer}.${"0".repeat(32)}.aaaaaaaaaaaa.held`;
  await writeFile(join(recordsFolder(), name), text);
  return name;
}

it("returns the records of a copy that replaces the log after the read parsed it and before maintenance", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  const { shown, erased } = erasedPatch();
  await writeFile(log, line(shown) + line(erased));
  // The first read of the log is the read's own parse; the copy arrives before the maintenance
  // rewrite reads the log.
  interleaved.beforeReading = {
    path: log,
    skip: 1,
    change: () => restore(log, line(shown) + line(erased) + line(fiction)),
  };
  const observed: SourceRecord[] = [];
  const records = await new FileStorage(root, writer).readRecords(sourceId, {
    observe: (record) => observed.push(record),
  });
  expect(interleaved.beforeReading).toBeUndefined();
  expect(records).toEqual(expect.arrayContaining([erased, fiction]));
  expect(observed).toEqual(records);
  expect(await readFile(log, "utf8")).toBe(line(erased) + line(fiction));
});

it("returns the records of a copy that replaces the log while a read recovers a hold file", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  const later: SourceRecord = { ...trust, time: 30 };
  await writeFile(log, line(trust));
  await leaveHold(line(trust) + line(fiction));
  interleaved.beforePublishing.push({
    path: log,
    change: () => restore(log, line(trust) + line(later)),
  });
  const records = await new FileStorage(root, writer).readRecords(sourceId);
  expect(interleaved.beforePublishing).toEqual([]);
  expect(records).toEqual(expect.arrayContaining([trust, fiction, later]));
  expect((await readFile(log, "utf8")).split("\n").filter(Boolean).sort()).toEqual(
    [line(trust), line(fiction), line(later)].map((item) => item.trimEnd()).sort(),
  );
  expect(await readdir(recordsFolder())).toEqual([`${writer}.jsonl`]);
});

it("keeps every held record when a copy replaces the log before the recovery rewrite reads it", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  const later: SourceRecord = { ...trust, time: 30 };
  const appended: SourceRecord = { ...fiction, fiction: false, time: 40 };
  await writeFile(log, line(trust));
  await leaveHold(line(trust) + line(fiction));
  interleaved.beforeReading = { path: log, skip: 0, change: () => restore(log, line(later)) };
  await new FileStorage(root, writer).appendRecords(sourceId, [appended]);
  expect(interleaved.beforeReading).toBeUndefined();
  expect((await readFile(log, "utf8")).split("\n").filter(Boolean).sort()).toEqual(
    [line(trust), line(fiction), line(later), line(appended)].map((item) => item.trimEnd()).sort(),
  );
  expect(await readdir(recordsFolder())).toEqual([`${writer}.jsonl`]);
});

it("recovers a held record once when the log ends with that record unfinished", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  const decisions = Array.from({ length: DECISION_LIMIT }, (_, index): RuleDecisionRecord => ({
    kind: "ruleDecision",
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    versionId,
    ruleId: "00000000-0000-4000-8000-000000000001",
    text: "A decision.",
    writer,
    time: index + 1,
    counter: 0,
  }));
  const text = decisions.map((decision) => line(decision)).join("");
  await writeFile(log, text.slice(0, -1));
  await leaveHold(text);
  const storage = new FileStorage(root, writer);
  await storage.readRecords(sourceId);
  await storage.readRecords(sourceId);
  expect(await readFile(log, "utf8")).toBe(text);
  const read = await storage.readRecords(sourceId);
  expect(read.filter((record) => record.kind === "ruleDecision")).toHaveLength(DECISION_LIMIT);
});

it("counts a held decision once when a rewrite publishes it while a read parses the logs", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  const decisions = Array.from({ length: DECISION_LIMIT }, (_, index): RuleDecisionRecord => ({
    kind: "ruleDecision",
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    versionId,
    ruleId: "00000000-0000-4000-8000-000000000001",
    text: "A decision.",
    writer,
    time: index + 1,
    counter: 0,
  }));
  const lines = decisions.map((decision) => line(decision));
  await writeFile(log, lines.slice(0, -1).join(""));
  // A rewrite carries the newest decision from a copy it held and publishes it right after the
  // read first reads this writer's log, before the rewrite removes its hold file.
  await leaveHold(lines.join(""));
  interleaved.afterReading = { path: log, seen: false, change: () => restore(log, lines.join("")) };
  const records = await new FileStorage(root, writer).readRecords(sourceId);
  expect(interleaved.afterReading).toBeUndefined();
  expect(records.filter((record) => record.kind === "ruleDecision")).toHaveLength(DECISION_LIMIT);
  expect(await readFile(log, "utf8")).toBe(lines.join(""));
});

it("returns the records that a concurrent rewrite carries onto disk while a read waits for it", async () => {
  await mkdir(recordsFolder(), { recursive: true });
  const log = join(recordsFolder(), `${writer}.jsonl`);
  const { shown, erased } = erasedPatch();
  await writeFile(log, line(shown));
  const storage = new FileStorage(root, writer);
  // An erasing append pauses before it publishes. A copy holding another record then replaces the
  // log, and the append carries that record onto disk.
  let entered!: () => void;
  const pausing = new Promise<void>((resolve) => (entered = resolve));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  interleaved.beforePublishing.push({
    path: log,
    change: async () => {
      entered();
      await gate;
      await restore(log, line(shown) + line(fiction));
    },
  });
  const appending = storage.appendRecords(sourceId, [erased]);
  await pausing;
  const reading = storage.readRecords(sourceId);
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  await appending;
  const records = await reading;
  expect(await readFile(log, "utf8")).toBe(line(erased) + line(fiction));
  expect(records).toEqual(expect.arrayContaining([erased, fiction]));
  expect(records).not.toContainEqual(shown);
});
