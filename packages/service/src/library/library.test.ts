import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyTransaction, type Patch } from "@margent/document";
import { beforeEach, describe, expect, it } from "vitest";
import { describeError } from "../diagnostics.js";
import { COUNTER_LIMIT, HybridClock, MAX_DRIFT } from "./clock.js";
import { FileStorage } from "./file-storage.js";
import { Installation } from "./installation.js";
import { Library } from "./library.js";

const NOTE = `# Notes on reading

The first paragraph explains why the reader keeps notes in plain text files.

The second paragraph explains how the notes are arranged by subject and by date.
`;

let data: string;
let documents: string;

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), "margent-data-"));
  documents = await mkdtemp(join(tmpdir(), "margent-documents-"));
  await mkdir(join(documents, "mine"));
  await writeFile(join(documents, "mine", "note.md"), NOTE);
  await writeFile(join(documents, "other.md"), NOTE);
});

async function openLibrary(
  dataFolder = data,
  clock = new HybridClock(),
): Promise<{ library: Library; root: string }> {
  const installation = await Installation.open(dataFolder);
  const root = installation.settings.library;
  const storage = new FileStorage(root, installation.writerId);
  await storage.initialize();
  return { library: new Library({ storage, installation, clock }), root };
}

async function importFile(library: Library, path: string): Promise<string> {
  const result = await library.import({ kind: "path", path });
  if (!result.ok) {
    expect.fail(JSON.stringify(result.error));
  }
  return result.source.id;
}

describe("library", () => {
  it("stores an imported source in the on-disk format and lists it", async () => {
    const { library, root } = await openLibrary();
    const id = await importFile(library, join(documents, "other.md"));
    const [source] = await library.list();
    expect(source).toMatchObject({ id, kind: "markdown", title: "Notes on reading" });

    const version = join(root, "sources", id, "versions", source?.versionId ?? "");
    expect((await readdir(version)).sort()).toEqual([
      "assets",
      "document.json",
      "original",
      "version.toml",
    ]);
    expect(await readFile(join(version, "original", "other.md"), "utf8")).toBe(NOTE);
    expect(await readFile(join(version, "version.toml"), "utf8")).toContain(
      'title = "Notes on reading"',
    );
    expect(await readFile(join(root, "library.toml"), "utf8")).toMatch(/^format = 1$/mu);
  });

  it("keeps the writer ID and the settings outside the library folder", async () => {
    const { root } = await openLibrary();
    expect(await readFile(join(data, "writer.toml"), "utf8")).toMatch(/^id = "[a-z0-9]{10}"$/mu);
    expect(root.startsWith(join(data, "Library"))).toBe(true);
    const again = await Installation.open(data);
    expect(again.writerId).toBe((await Installation.open(data)).writerId);
  });

  it("gives services that start together on a new installation the same writer ID", async () => {
    const installations = await Promise.all(
      Array.from({ length: 8 }, () => Installation.open(data)),
    );
    expect(new Set(installations.map((installation) => installation.writerId)).size).toBe(1);
  });

  it("stores the last of several own-writing changes made together", async () => {
    const installation = await Installation.open(data);
    const mine = join(documents, "mine");
    for (let round = 0; round < 20; round += 1) {
      const responses = await Promise.all([
        installation.setOwnWriting([mine]),
        installation.setOwnWriting([]),
      ]);
      expect(responses.map((settings) => settings.ownWriting)).toEqual([[mine], []]);
      expect(installation.settings.ownWriting).toEqual([]);
      expect((await Installation.open(data)).settings.ownWriting).toEqual([]);
    }
  });

  it("defaults tokenBudget to medium, persists changes, preserves omitted tier, and rejects invalid values", async () => {
    const installation = await Installation.open(data);
    expect(installation.settings.budget.tokenBudget).toBe("medium");

    await installation.setBudget({
      mode: "high",
      lowBudget: { importScan: false, rulesAhead: false },
      tokenBudget: "max",
    });
    expect(installation.settings.budget.tokenBudget).toBe("max");
    expect((await Installation.open(data)).settings.budget.tokenBudget).toBe("max");

    // Older clients omitting `tokenBudget` preserve the stored tier instead of resetting it.
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: true, rulesAhead: false },
    });
    expect(installation.settings.budget.tokenBudget).toBe("max");
    expect((await Installation.open(data)).settings.budget).toEqual({
      mode: "low",
      lowBudget: { importScan: true, rulesAhead: false },
      tokenBudget: "max",
    });

    await writeFile(join(data, "settings.toml"), 'budget = "high"\ntokenBudget = "extreme"\n');
    await expect(Installation.open(data)).rejects.toThrow("tokenBudget");
  });

  it("keeps a mark made after an interrupted append of this writer", async () => {
    const { library, root } = await openLibrary();
    const installation = await Installation.open(data);
    const id = await importFile(library, join(documents, "other.md"));
    const log = join(root, "sources", id, "records", `${installation.writerId}.jsonl`);
    await mkdir(join(root, "sources", id, "records"), { recursive: true });
    await writeFile(log, '{"time":');
    await library.setTrust(id, "ownWriting");
    expect((await library.list())[0]).toMatchObject({ trust: "ownWriting", trustBasis: "source" });
  });

  it("derives trust from marked folders, and a mark on the source overrides them", async () => {
    const { library } = await openLibrary();
    const mine = await importFile(library, join(documents, "mine", "note.md"));
    const other = await importFile(library, join(documents, "other.md"));
    const trust = async (): Promise<Record<string, string>> =>
      Object.fromEntries(
        (await library.list()).map((source) => [source.id, `${source.trust}/${source.trustBasis}`]),
      );
    expect(await trust()).toEqual({ [mine]: "untrusted/default", [other]: "untrusted/default" });

    const installation = await Installation.open(data);
    await installation.setOwnWriting([join(documents, "mine")]);
    const marked = (await openLibrary()).library;
    expect(await trustOf(marked)).toEqual({
      [mine]: "ownWriting/folder",
      [other]: "untrusted/default",
    });

    await marked.setTrust(mine, "untrusted");
    await marked.setTrust(other, "ownWriting");
    expect(await trustOf(marked)).toEqual({
      [mine]: "untrusted/source",
      [other]: "ownWriting/source",
    });
    await marked.setTrust(mine, null);
    expect((await trustOf(marked))[mine]).toBe("ownWriting/folder");

    async function trustOf(target: Library): Promise<Record<string, string>> {
      return Object.fromEntries(
        (await target.list()).map((source) => [source.id, `${source.trust}/${source.trustBasis}`]),
      );
    }
  });

  it("orders trust records of two writers by their clocks, not by the order of the logs", async () => {
    const { library, root } = await openLibrary();
    const id = await importFile(library, join(documents, "other.md"));
    const records = join(root, "sources", id, "records");
    await mkdir(records, { recursive: true });
    // Another computer's log: a mark at a later time, then an incomplete line that a sync tool
    // copied in the middle of an append.
    await writeFile(
      join(records, "zzzzzzzzzz.jsonl"),
      `${JSON.stringify({ time: Date.now() + 60_000, counter: 0, writer: "zzzzzzzzzz", kind: "trust", trust: "ownWriting" })}\n{"time":`,
    );
    await library.setTrust(id, "untrusted");
    // This writer's clock observed the later record, so its own mark comes after it.
    expect((await library.list())[0]).toMatchObject({ trust: "untrusted", trustBasis: "source" });

    await appendFile(
      join(records, "zzzzzzzzzz.jsonl"),
      `\n${JSON.stringify({ time: Date.now() + 120_000, counter: 0, writer: "zzzzzzzzzz", kind: "trust", trust: "ownWriting" })}\n`,
    );
    expect((await library.list())[0]).toMatchObject({ trust: "ownWriting", trustBasis: "source" });
  });

  it("stores the reading position as an anchor and resolves it when the document opens", async () => {
    const { library, root } = await openLibrary();
    const id = await importFile(library, join(documents, "other.md"));
    const document = await library.document(id, "desktop");
    const chapter = document?.chapters[0];
    if (document === undefined || chapter === undefined) {
      expect.fail("The document has no chapter.");
    }
    expect(document.position).toBeUndefined();
    const content = await library.chapter(id, chapter.id);
    const second = content?.chapter.blocks[2];
    expect(second?.type).toBe("paragraph");
    const offset = "The second paragraph explains ".length;

    const outcome = await library.setPosition(id, "desktop", document.source.versionId, {
      chapterId: chapter.id,
      blockId: second?.id ?? "",
      offset,
    });
    expect(outcome).toBe("stored");
    const stored = await readFile(
      join(root, "sources", id, "positions", `${(await Installation.open(data)).writerId}.toml`),
      "utf8",
    );
    expect(stored).toContain('quote = "how the notes are arranged by su"');

    const reopened = await (await openLibrary()).library.document(id, "desktop");
    expect(reopened?.position).toEqual({ chapterId: chapter.id, blockId: second?.id, offset });
    expect((await library.document(id, "phone"))?.position).toBeUndefined();

    const place = {
      chapterId: chapter.id,
      blockId: second?.id ?? "",
      offset,
      arrangement: { patchId: "guide", point: 2, offset: 19 },
    };
    await library.setPosition(id, "phone", document.versionId, place);
    const afterRestart = (await openLibrary()).library;
    expect((await afterRestart.document(id, "phone"))?.position).toEqual(place);
    expect((await afterRestart.document(id, "desktop"))?.position).toEqual(reopened?.position);
  });

  it("describes a damaged positions file for the log without quoting the file", async () => {
    const { library, root } = await openLibrary();
    const id = await importFile(library, join(documents, "other.md"));
    const writer = (await Installation.open(data)).writerId;
    await mkdir(join(root, "sources", id, "positions"), { recursive: true });
    await writeFile(
      join(root, "sources", id, "positions", `${writer}.toml`),
      '[devices.desktop]\nquote = "a passage the reader was reading\n',
    );
    const error: unknown = await library.document(id, "desktop").then(
      () => expect.fail("The damaged positions file was read."),
      (reason: unknown) => reason,
    );
    expect(describeError(error)).toMatch(/is not valid TOML \(line 2, column \d+\)\.$/u);
    expect(describeError(error)).not.toContain("passage");
  });

  it("refuses a position in a block that the chapter does not contain", async () => {
    const { library } = await openLibrary();
    const id = await importFile(library, join(documents, "other.md"));
    const document = await library.document(id, "desktop");
    const outcome = await library.setPosition(id, "desktop", document?.source.versionId ?? "", {
      chapterId: document?.chapters[0]?.id ?? "",
      blockId: "missing",
      offset: 0,
    });
    expect(outcome).toBe("unresolved");
  });

  it("lists no version that was not written completely", async () => {
    const { library, root } = await openLibrary();
    const id = await importFile(library, join(documents, "other.md"));
    const versions = join(root, "sources", id, "versions");
    await mkdir(join(versions, ".abcdefghij.zzzzzzzzzz.partial"));
    expect((await library.list()).map((source) => source.id)).toEqual([id]);
  });

  it("leaves the imported file unchanged", async () => {
    const { library } = await openLibrary();
    await importFile(library, join(documents, "other.md"));
    expect(await readFile(join(documents, "other.md"), "utf8")).toBe(NOTE);
  });

  it("extracts and serves covers for legacy e-book versions imported before version.toml recorded cover", async () => {
    const { library, root } = await openLibrary();
    const epub = join(import.meta.dirname, "../../corpus/epub/mill-on-liberty.epub");
    const imported = await library.import({ kind: "path", path: epub });
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const { id, versionId, cover } = imported.source;
    expect(cover).toMatch(/^[0-9a-f]{32}\.svg$/u);
    if (cover === undefined) return;

    // Simulate a legacy version written before `cover` existed in `version.toml` or `assets/`.
    const versionDir = join(root, "sources", id, "versions", versionId);
    const versionToml = await readFile(join(versionDir, "version.toml"), "utf8");
    const strippedToml = versionToml
      .split("\n")
      .filter((line) => !line.startsWith("cover ="))
      .join("\n");
    await writeFile(join(versionDir, "version.toml"), strippedToml);
    await rm(join(versionDir, "assets", cover), { force: true });

    const reopened = (await openLibrary()).library;
    const listed = (await reopened.list()).find((source) => source.id === id);
    expect(listed?.cover).toBe(cover);
    const served = await reopened.asset(id, versionId, cover);
    expect(served?.mediaType).toBe("image/svg+xml");
    expect(served?.bytes.byteLength).toBeGreaterThan(0);

    await reopened.removeSource(id);
    expect(await reopened.asset(id, versionId, cover)).toBeUndefined();
  });

  it("reads the originals of legacy e-books one at a time and does not retry a failed read", async () => {
    const { library, root } = await openLibrary();
    const ids: string[] = [];
    for (const name of ["mill-on-liberty", "hume-enquiry", "machiavelli-the-prince"]) {
      const imported = await library.import({
        kind: "path",
        path: join(import.meta.dirname, `../../corpus/epub/${name}.epub`),
      });
      if (!imported.ok) throw new Error(`could not import ${name}`);
      const { id, versionId } = imported.source;
      ids.push(id);
      const versionFile = join(root, "sources", id, "versions", versionId, "version.toml");
      const toml = await readFile(versionFile, "utf8");
      await writeFile(
        versionFile,
        toml
          .split("\n")
          .filter((line) => !line.startsWith("cover ="))
          .join("\n"),
      );
    }
    const unreadable = ids[1];

    let active = 0;
    let mostActive = 0;
    const reads: string[] = [];
    class CountingStorage extends FileStorage {
      override async readOriginals(sourceId: string, versionId: string) {
        reads.push(sourceId);
        active++;
        mostActive = Math.max(mostActive, active);
        try {
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (sourceId === unreadable) throw new Error("EACCES: permission denied");
          return await super.readOriginals(sourceId, versionId);
        } finally {
          active--;
        }
      }
    }
    const installation = await Installation.open(data);
    const storage = new CountingStorage(installation.settings.library, installation.writerId);
    await storage.initialize();
    const logged: string[] = [];
    const reopened = new Library({
      storage,
      installation,
      clock: new HybridClock(),
      log: (message) => logged.push(message),
    });

    await reopened.list();
    expect(mostActive).toBe(1);
    expect(reads.filter((id) => id === unreadable)).toHaveLength(1);
    expect(logged.some((message) => message.includes(`the cover of ${unreadable ?? ""}/`))).toBe(
      true,
    );

    await reopened.list();
    expect(reads.filter((id) => id === unreadable)).toHaveLength(1);
  });
});

describe("records dated beyond the clock's drift bound", () => {
  const peer = "zzzzzzzzzz";
  const now = Date.now();
  /** A stamp a year past this computer's clock, from another writer. */
  const ahead = { time: now + 365 * MAX_DRIFT, counter: 0, writer: peer };

  async function openAtNow(): Promise<{ library: Library; root: string; clock: HybridClock }> {
    const clock = new HybridClock(() => now);
    return { ...(await openLibrary(data, clock)), clock };
  }

  function expectBounded(clock: HybridClock): void {
    expect(clock.tick().time).toBeLessThanOrEqual(now + MAX_DRIFT);
  }

  async function writePeerRecord(root: string, sourceId: string, record: object): Promise<void> {
    const records = join(root, "sources", sourceId, "records");
    await mkdir(records, { recursive: true });
    await appendFile(join(records, `${peer}.jsonl`), `${JSON.stringify(record)}\n`);
  }

  it("deletes and edits a profile entry stamped far ahead", async () => {
    const { library, root, clock } = await openAtNow();
    const entry = (id: string, text: string) => ({
      id,
      category: "environment" as const,
      text,
      origin: "stated" as const,
      createdAt: ahead.time,
      updatedAt: ahead.time,
    });
    const deleted = entry(randomUUID(), "The reader works in a quiet room.");
    const edited = entry(randomUUID(), "The reader reads on a train.");
    await new FileStorage(root, peer).writeProfileRecords([
      { ...ahead, kind: "entry", entry: deleted },
      { ...ahead, kind: "entry", entry: edited },
    ]);
    expect((await library.readerMemory.profile()).map(({ text }) => text).sort()).toEqual(
      [deleted.text, edited.text].sort(),
    );

    expect(await library.readerMemory.deleteEntry(deleted.id)).toBe(true);
    await library.readerMemory.updateEntry(edited.id, {
      category: "environment",
      text: "The reader reads at home.",
    });
    await library.readerMemory.updateEntry(edited.id, {
      category: "environment",
      text: "The reader reads in a library.",
    });
    expectBounded(clock);

    const reopened = (await openAtNow()).library;
    expect((await reopened.readerMemory.profile()).map(({ text }) => text)).toEqual([
      "The reader reads in a library.",
    ]);
  });

  it("removes a patch stamped far ahead", async () => {
    const { library, root, clock } = await openAtNow();
    const id = await importFile(library, join(documents, "other.md"));
    const document = await library.document(id, "desktop");
    const chapter = document?.chapters[0];
    if (document === undefined || chapter === undefined)
      expect.fail("The document has no chapter.");
    const block = (await library.chapter(id, chapter.id))?.chapter.blocks.find(
      (candidate) => candidate.type === "paragraph",
    );
    if (block === undefined) expect.fail("The chapter has no paragraph.");
    const { versionId } = document.source;
    const patch: Patch = {
      id: "peer-highlight",
      kind: "annotation",
      operation: "highlight",
      anchor: { blockId: block.id, quote: "The first paragraph" },
      author: "reader",
      trigger: { kind: "readerAction" },
      enabled: true,
      pinned: true,
      createdAt: ahead.time,
    };
    await writePeerRecord(root, id, {
      ...ahead,
      kind: "patches",
      versionId,
      states: [{ patchId: patch.id, patch, erase: false }],
    });
    const layer = await library.loadLayer(id, versionId);
    expect(layer.patches.map(({ id }) => id)).toEqual([patch.id]);

    const transaction = { operations: [{ type: "remove" as const, patchId: patch.id }] };
    const applied = applyTransaction(layer, transaction);
    if (!applied.ok) expect.fail("The removal was rejected.");
    await library.persistTransaction(id, versionId, transaction, layer, applied.value.layer);
    expectBounded(clock);

    const reopened = (await openAtNow()).library;
    expect((await reopened.loadLayer(id, versionId)).patches).toEqual([]);
    expect(await reopened.readerPatches(id)).toEqual([]);
  });

  it("changes a trust mark stamped far ahead", async () => {
    const { library, root, clock } = await openAtNow();
    const id = await importFile(library, join(documents, "other.md"));
    await writePeerRecord(root, id, { ...ahead, kind: "trust", trust: "ownWriting" });
    expect((await library.list())[0]).toMatchObject({ trust: "ownWriting" });

    await library.setTrust(id, "untrusted");
    expect((await library.list())[0]).toMatchObject({ trust: "untrusted", trustBasis: "source" });
    await library.setTrust(id, null);
    expect((await library.list())[0]).toMatchObject({ trust: "untrusted", trustBasis: "default" });
    expectBounded(clock);
  });

  it("does not read a record whose counter reaches the counter bound", async () => {
    const { library, root } = await openAtNow();
    const id = await importFile(library, join(documents, "other.md"));
    await writePeerRecord(root, id, {
      time: now,
      counter: COUNTER_LIMIT,
      writer: peer,
      kind: "trust",
      trust: "ownWriting",
    });
    expect((await library.list())[0]).toMatchObject({ trust: "untrusted", trustBasis: "default" });
  });
});

describe("a source with damaged files", () => {
  async function damage(root: string, id: string, versionId: string): Promise<void> {
    await writeFile(join(root, "sources", id, "versions", versionId, "version.toml"), "");
  }

  it("is reported apart from the others, which stay readable", async () => {
    const lines: string[] = [];
    const installation = await Installation.open(data);
    const root = installation.settings.library;
    const storage = new FileStorage(root, installation.writerId);
    await storage.initialize();
    const library = new Library({
      storage,
      installation,
      clock: new HybridClock(),
      log: (line) => lines.push(line),
    });
    const intact = await importFile(library, join(documents, "other.md"));
    const damaged = await importFile(library, join(documents, "mine", "note.md"));
    const versionId = (await library.summary(damaged))?.versionId ?? "";
    await damage(root, damaged, versionId);

    const listing = await library.listing();
    expect(listing.sources.map(({ id }) => id)).toEqual([intact]);
    expect(listing.unreadable).toEqual([{ id: damaged, title: "note.md" }]);
    expect((await library.versions()).map(({ sourceId }) => sourceId)).toEqual([intact]);
    await library.listing();
    expect(lines.filter((line) => line.includes(damaged))).toHaveLength(1);
  });

  it("is not shown in an earlier version when its latest version is damaged", async () => {
    const { library, root } = await openLibrary();
    const id = await importFile(library, join(documents, "other.md"));
    const versions = join(root, "sources", id, "versions");
    await mkdir(join(versions, "aaaaaaaaaa"));
    await writeFile(join(versions, "aaaaaaaaaa", "version.toml"), "title = ");

    expect(await library.listing()).toEqual({
      sources: [],
      unreadable: [{ id, title: "Notes on reading" }],
    });
  });

  it("can be removed", async () => {
    const { library, root } = await openLibrary();
    const id = await importFile(library, join(documents, "other.md"));
    await damage(root, id, (await library.summary(id))?.versionId ?? "");

    expect(await library.removeSource(id)).toBe(true);
    expect(await library.listing()).toEqual({ sources: [], unreadable: [] });
    expect(await readdir(join(root, "sources"))).toEqual([]);
  });
});

describe("history records at the end of the clock's range", () => {
  const peer = "zzzzzzzzzz";
  const end = { time: Number.MAX_SAFE_INTEGER, counter: COUNTER_LIMIT - 1, writer: peer };
  const passage = { sourceId: "aaaaaaaaaa", versionId: "bbbbbbbbbb", blockId: "p1" };

  async function openWithLog(): Promise<{ library: Library; root: string; lines: string[] }> {
    const lines: string[] = [];
    const installation = await Installation.open(data);
    const root = installation.settings.library;
    const storage = new FileStorage(root, installation.writerId);
    await storage.initialize();
    const library = new Library({
      storage,
      installation,
      clock: new HybridClock(),
      log: (line) => lines.push(line),
    });
    return { library, root, lines };
  }

  it("records new events after another writer's event stamped at the end of the range", async () => {
    const { library, root } = await openWithLog();
    await new FileStorage(root, peer).writeHistoryRecords([
      { ...end, kind: "asked", id: randomUUID(), ...passage, via: "meaning" },
    ]);
    await library.readerMemory.record({ kind: "paused", ...passage });
    expect((await library.readerMemory.history()).map(({ kind }) => kind).sort()).toEqual([
      "asked",
      "paused",
    ]);
  });

  it("logs and skips an event that cannot follow a clearing stamped at the end of the range", async () => {
    const { library, root, lines } = await openWithLog();
    await new FileStorage(root, peer).writeHistoryRecords([{ ...end, kind: "cleared" }]);
    await library.readerMemory.record({ kind: "paused", ...passage });
    expect(await library.readerMemory.history()).toEqual([]);
    expect(lines).toEqual([
      "a paused history record was not written: a history record of another writer is stamped at the end of the clock's range",
    ]);
  });
});
