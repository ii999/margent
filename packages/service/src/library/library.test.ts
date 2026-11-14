import { appendFile, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { describeError } from "../diagnostics.js";
import { HybridClock } from "./clock.js";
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
  data = await mkdtemp(join(tmpdir(), "interleaf-data-"));
  documents = await mkdtemp(join(tmpdir(), "interleaf-documents-"));
  await mkdir(join(documents, "mine"));
  await writeFile(join(documents, "mine", "note.md"), NOTE);
  await writeFile(join(documents, "other.md"), NOTE);
});

async function openLibrary(dataFolder = data): Promise<{ library: Library; root: string }> {
  const installation = await Installation.open(dataFolder);
  const root = installation.settings.library;
  const storage = new FileStorage(root, installation.writerId);
  await storage.initialize();
  return { library: new Library({ storage, installation, clock: new HybridClock() }), root };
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
});
