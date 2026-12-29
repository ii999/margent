import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Patch, type Transaction } from "@margent/document";
import { ReadingSearchRequest } from "@margent/protocol";
import { Compile } from "typebox/compile";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Documents } from "./documents.js";
import { HybridClock } from "./library/clock.js";
import { FileStorage } from "./library/file-storage.js";
import { Installation } from "./library/installation.js";
import { Library } from "./library/library.js";
import { ReadingSearch } from "./reading-search.js";

let folder: string;
let library: Library;
let search: ReadingSearch;
let documents: Documents;
let installation: Installation;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "margent-search-"));
  installation = await Installation.open(folder);
  const storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  library = new Library({ storage, installation, clock: new HybridClock() });
  search = new ReadingSearch(library, installation);
  documents = new Documents(library, () => undefined);
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function importPath(path: string) {
  const imported = await library.import({ kind: "path", path });
  if (!imported.ok) throw Error(JSON.stringify(imported.error));
  return { sourceId: imported.source.id, versionId: imported.source.versionId };
}

it("passes over a source whose files are damaged when it searches the whole library", async () => {
  const file = join(folder, "note.md");
  await writeFile(file, "# Note\n\nA rare lemming.");
  const intact = await importPath(file);
  const undescribed = await importPath(file);
  const unreadable = await importPath(file);
  const version = (scope: typeof intact) =>
    join(installation.settings.library, "sources", scope.sourceId, "versions", scope.versionId);
  await writeFile(join(version(undescribed), "version.toml"), "");
  await writeFile(join(version(unreadable), "document.json"), "");
  // A library opened afresh has not kept the block trees that the imports read.
  const storage = new FileStorage(installation.settings.library, installation.writerId);
  const reopened = new Library({ storage, installation, clock: new HybridClock() });
  const found = await new ReadingSearch(reopened, installation).find({ query: "lemming" });
  expect(found?.results.map(({ sourceId }) => sourceId)).toEqual([intact.sourceId]);
});

it("locates every literal occurrence and searchable annotation at its passage across pages", async () => {
  const files = join(folder, "book");
  await mkdir(files);
  await writeFile(join(files, "README.md"), "# First chapter\n\nLook ahead.");
  await writeFile(join(files, "02.md"), "# Second chapter\n\n📖 旧版 C++ and c++.");
  const scope = await importPath(files);
  const query = "c++";
  const original = (await search.find({ ...scope, query }))?.results;
  expect(original).toMatchObject([
    { ...scope, kind: "source", chapterTitle: "Second chapter", match: "C++", offset: 6 },
    { ...scope, kind: "source", chapterTitle: "Second chapter", match: "c++", offset: 14 },
  ]);
  const hit = original?.[0];
  if (hit === undefined) throw Error("Missing source passage");
  const header = {
    anchor: { blockId: hit.blockId, quote: "C++" },
    trigger: { kind: "readerAction" } as const,
    enabled: true,
    pinned: false,
    createdAt: 1,
  };
  const note: Patch = {
    ...header,
    id: "note",
    kind: "annotation",
    operation: "marginNote",
    author: "reader",
    note: [
      { type: "paragraph", id: "note-body", content: [{ type: "text", text: "See C++ note" }] },
    ],
  };
  const explanation: Patch = {
    ...header,
    id: "saved",
    pinned: true,
    kind: "annotation",
    operation: "popover",
    author: "agent",
    body: [
      {
        type: "paragraph",
        id: "explanation",
        content: [{ type: "text", text: "C++ explanation" }],
      },
    ],
  };
  const ephemeral: Patch = { ...explanation, id: "unpinned", pinned: false };
  async function commit(operations: Transaction["operations"]) {
    const outcome = await documents.commit(scope.sourceId, {
      versionId: scope.versionId,
      transactionId: randomUUID(),
      transaction: { operations },
    });
    expect(outcome.status).toBe(200);
  }
  await commit([note, explanation, ephemeral].map((patch) => ({ type: "add", patch })));
  const page1 = await search.find({ query, ...scope, limit: 2 });
  expect(page1?.results).toEqual(original);
  expect(page1?.nextOffset).toBe(2);
  const page2 = await search.find({ query, ...scope, limit: 2, offset: 2 });
  expect(page2?.results).toMatchObject([
    {
      kind: "note",
      blockId: hit.blockId,
      chapterId: hit.chapterId,
      patchId: "note",
      before: "See ",
      after: " note",
    },
    {
      kind: "explanation",
      blockId: hit.blockId,
      chapterId: hit.chapterId,
      patchId: "saved",
      after: " explanation",
    },
  ]);
  expect(page2?.nextOffset).toBeNull();
  await commit([
    { type: "remove", patchId: note.id },
    { type: "setPinned", patchId: explanation.id, pinned: false },
  ]);
  expect((await search.find({ query, ...scope }))?.results).toEqual(original);
});

it("uses the current version across the library and isolates earlier versions and removed sources", async () => {
  const firstFile = join(folder, "first.md");
  const secondFile = join(folder, "second.md");
  await writeFile(firstFile, "# First\n\nEarlier phrase.");
  await writeFile(secondFile, "# Second\n\nOther phrase.");
  const first = await importPath(firstFile);
  const second = await importPath(secondFile);
  expect((await search.find({ query: "phrase" }))?.results).toHaveLength(2);
  await writeFile(firstFile, "# Updated\n\nCurrent phrase.");
  const update = await library.checkOrigin(first.sourceId);
  if (update?.outcome !== "changed") throw Error("Expected a changed version");
  await library.publishVersion(first.sourceId, update.update);
  expect((await search.find({ query: "phrase", sourceId: first.sourceId }))?.results).toMatchObject(
    [{ sourceTitle: "Updated", before: "Current ", versionId: update.update.versionId }],
  );
  expect((await search.find({ query: "phrase", ...first }))?.results).toMatchObject([
    { sourceTitle: "First", before: "Earlier ", versionId: first.versionId },
  ]);
  expect(
    await search.find({ query: "phrase", sourceId: first.sourceId, versionId: second.versionId }),
  ).toBeUndefined();
  expect((await search.find({ query: "Earlier" }))?.results).toEqual([]);
  await library.removeSource(second.sourceId);
  expect(await search.find({ ...second, query: "Other" })).toBeUndefined();
  expect((await search.find({ query: "phrase" }))?.results.map((hit) => hit.sourceId)).toEqual([
    first.sourceId,
  ]);
});

it("rejects empty phrases and versions without a source at the transport boundary", () => {
  const schema = Compile(ReadingSearchRequest);
  expect(schema.Check({ query: "  \n " })).toBe(false);
  expect(schema.Check({ query: "phrase", versionId: "1234567890" })).toBe(false);
});

it("maps Unicode case expansions and repeated occurrences to their exact source offsets", async () => {
  const path = join(folder, "unicode.txt");
  const text = "İ ẞ µ Straße 中文 中文";
  await writeFile(path, text);
  const scope = await importPath(path);
  for (const [query, original] of [
    ["μ", "µ"],
    ["ß", "ẞ"],
    ["STRASSE", "Straße"],
    ["i\u0307", "İ"],
  ] as const) {
    const hits = (await search.find({ ...scope, query }))?.results ?? [];
    expect(hits[0]).toMatchObject({ match: original, offset: text.indexOf(original) });
  }
  expect(
    (await search.find({ ...scope, query: "中文" }))?.results.map((hit) => hit.offset),
  ).toEqual([text.indexOf("中文"), text.lastIndexOf("中文")]);
});

it("reuses the SQLite index after restart and clears removed sources before the next search", async () => {
  const file = join(folder, "persisted.txt");
  const marker = "A distinctive passage about peregrine falcons";
  await writeFile(file, marker);
  const scope = await importPath(file);
  expect((await search.find({ ...scope, query: "peregrine" }))?.results).toHaveLength(1);
  const dbPath = installation.readingSearchIndexPath;
  expect((await readFile(dbPath)).includes(Buffer.from(marker))).toBe(false);
  const staleCopy = join(folder, "before-removal.sqlite");
  await copyFile(dbPath, staleCopy);
  const storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  const reopened = new Library({ storage, installation, clock: new HybridClock() });
  await reopened.reconcileRemovals();
  const next = new ReadingSearch(reopened, installation);
  const readBook = vi.spyOn(storage, "readDocument");
  expect((await next.find({ query: "中文" }))?.results).toEqual([]);
  expect(readBook).not.toHaveBeenCalled();
  expect((await next.find({ query: "peregrine" }))?.results).toHaveLength(1);
  await reopened.removeSource(scope.sourceId);
  function checkErased() {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      expect(db.prepare("SELECT COUNT(*) AS count FROM versions").get()?.["count"]).toBe(0);
      expect(db.prepare("SELECT COUNT(*) AS count FROM postings").get()?.["count"]).toBe(0);
    } finally {
      db.close();
    }
  }
  checkErased();
  // A previous process could have stopped just after the library wrote its removal record.
  await copyFile(staleCopy, dbPath);
  const restarted = new Library({ storage, installation, clock: new HybridClock() });
  await restarted.reconcileRemovals();
  new ReadingSearch(restarted, installation);
  checkErased();
});

it("rebuilds a corrupt search index and keeps a foreign database intact", async () => {
  const file = join(folder, "book.md");
  await writeFile(file, "# Outline\n\nA reading passage.");
  const scope = await importPath(file);
  const index = installation.readingSearchIndexPath;
  await search.find({ query: "passage", ...scope });
  const damaged = await readFile(index);
  // An invalid b-tree page type leaves the application's ownership marker intact.
  damaged[100] = 0xff;
  await writeFile(index, damaged);
  expect((await search.find({ query: "passage", ...scope }))?.results).toHaveLength(1);
  await rm(index);
  const db = new DatabaseSync(index);
  db.exec("CREATE TABLE user_data(id INTEGER PRIMARY KEY); INSERT INTO user_data VALUES (42);");
  db.close();
  const messages: string[] = [];
  const unavailable = new ReadingSearch(library, installation, (message) => messages.push(message));
  expect(messages.join("\n")).toContain("supported Margent reading search index");
  await expect(unavailable.find({ query: "passage", ...scope })).rejects.toThrow("search index");
  expect((await library.document(scope.sourceId, "desktop"))?.versionId).toBe(scope.versionId);
  const preserved = new DatabaseSync(index, { readOnly: true });
  try {
    expect(preserved.prepare("SELECT id FROM user_data").get()?.["id"]).toBe(42);
  } finally {
    preserved.close();
  }
});
