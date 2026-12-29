import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import type * as FileSystem from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { SourceVersion } from "@margent/document";
import type { ServerMessage } from "@margent/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHandlers, type Handlers, type Parts } from "../api.js";
import { SourceRemovedError } from "./storage.js";
import { Listings } from "../agent/listings.js";
import { createParts, createScriptedAgent, type ScriptedAgent } from "../testing/agent.js";
import { tryFileSymlink } from "../testing/symlink.js";
import { Verifier, WORKSPACE_FOLDER } from "../verify/index.js";
import { HybridClock } from "./clock.js";
import { FileStorage } from "./file-storage.js";
import type * as Files from "./files.js";
import { Installation } from "./installation.js";
import { Library } from "./library.js";
import type { SourceRecord } from "./storage.js";

const NOTE = `# Notes on reading

The first paragraph explains why the reader keeps notes in plain text files.
`;
const REMOVED = { status: 410, body: { error: "sourceRemoved" } };

/** Failures of the disk that a test injects into the library's file operations. */
const faults = vi.hoisted(() => ({
  /** Fails the next publication of a removal log before its new content is renamed into place. */
  removalLogSync: false,
  /** Fails the next sync of the removals folder, after a removal log was renamed into place. */
  removalsFolderSync: false,
  /** A folder whose listing fails with an I/O error. */
  unreadable: undefined as string | undefined,
  /** A file whose contents cannot be read but whose metadata remains accessible. */
  readDenied: undefined as string | undefined,
}));

/** Counts the lookups in the file system that the library's reads make. */
const lookups = vi.hoisted(() => ({ count: 0 }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof FileSystem>();
  return {
    ...fs,
    readFile: (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === faults.readDenied) {
        return Promise.reject(
          Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }),
        );
      }
      return fs.readFile(...args);
    },
    lstat: (...args: Parameters<typeof fs.lstat>) => {
      lookups.count += 1;
      return fs.lstat(...args);
    },
    stat: (...args: Parameters<typeof fs.stat>) => {
      lookups.count += 1;
      return fs.stat(...args);
    },
    readdir: (...args: Parameters<typeof fs.readdir>) => {
      lookups.count += 1;
      if (args[0] === faults.unreadable) {
        return Promise.reject(Object.assign(new Error("EIO: i/o error"), { code: "EIO" }));
      }
      return fs.readdir(...args);
    },
  };
});

vi.mock("./files.js", async (importOriginal) => {
  const files = await importOriginal<typeof Files>();
  const ioError = (): Error => Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
  return {
    ...files,
    writeFileAtomic: async (path: string, data: string | Uint8Array, prefix?: string) => {
      if (faults.removalLogSync && path.includes(`${sep}removals${sep}`)) {
        faults.removalLogSync = false;
        throw ioError();
      }
      await files.writeFileAtomic(path, data, prefix);
    },
    syncFolder: async (path: string) => {
      if (faults.removalsFolderSync && path.endsWith(`${sep}removals`)) {
        faults.removalsFolderSync = false;
        throw ioError();
      }
      await files.syncFolder(path);
    },
  } satisfies typeof Files;
});

/** A storage whose reads of a source's document or records can be held, to interleave a removal. */
class HoldingStorage extends FileStorage {
  readonly holds = new Map<
    "readDocument" | "readRecords" | "readPositions",
    { entered: () => void; until: Promise<void> }
  >();

  override async readDocument(sourceId: string, versionId: string): Promise<SourceVersion> {
    await this.#held("readDocument");
    return super.readDocument(sourceId, versionId);
  }

  override async readRecords(
    sourceId: string,
    options?: Parameters<FileStorage["readRecords"]>[1],
  ): Promise<SourceRecord[]> {
    await this.#held("readRecords");
    return super.readRecords(sourceId, options);
  }

  override async readPositions(sourceId: string): ReturnType<FileStorage["readPositions"]> {
    await this.#held("readPositions");
    return super.readPositions(sourceId);
  }

  async #held(kind: "readDocument" | "readRecords" | "readPositions"): Promise<void> {
    const hold = this.holds.get(kind);
    if (hold === undefined) return;
    this.holds.delete(kind);
    hold.entered();
    await hold.until;
  }

  /** Holds the next read of the kind; answers when it is held, and a release. */
  hold(kind: "readDocument" | "readRecords" | "readPositions"): {
    entered: Promise<void>;
    release: () => void;
  } {
    let entered: () => void = () => undefined;
    let release: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    this.holds.set(kind, {
      entered,
      until: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    return { entered: reached, release };
  }
}

let folder: string;
let root: string;
let installation: Installation;
let storage: HoldingStorage;
let library: Library;
let agent: ScriptedAgent;
let parts: Parts;
let handlers: Handlers;
let events: ServerMessage[];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "margent-removal-"));
  await writeFile(join(folder, "note.md"), NOTE);
  await writeFile(join(folder, "other.md"), NOTE);
  installation = await Installation.open(join(folder, "data"));
  root = installation.settings.library;
  storage = new HoldingStorage(root, installation.writerId);
  await storage.initialize();
  library = new Library({ storage, installation, clock: new HybridClock() });
  agent = await createScriptedAgent({});
  events = [];
  parts = createParts(library, installation, (event) => events.push(event), agent);
  handlers = createHandlers(parts);
});

afterEach(async () => {
  faults.removalLogSync = false;
  faults.removalsFolderSync = false;
  faults.unreadable = undefined;
  parts.conversations.cancelAll();
  await parts.conversations.settled();
  await parts.operations.settled();
  await rm(folder, { recursive: true, force: true });
});

async function openLibrary(owner: Installation): Promise<Library> {
  const own = new FileStorage(root, owner.writerId);
  await own.initialize();
  return new Library({ storage: own, installation: owner, clock: new HybridClock() });
}

/** A second writer that shares the library folder, as another computer does through a sync tool. */
async function openPeer(): Promise<{ installation: Installation; library: Library }> {
  const peer = await Installation.open(join(folder, "peer"));
  return { installation: peer, library: await openLibrary(peer) };
}

async function importNote(name: string): Promise<{ sourceId: string; versionId: string }> {
  const result = await library.import({ kind: "path", path: join(folder, name) });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return { sourceId: result.source.id, versionId: result.source.versionId };
}

async function ask(target: Library, sourceId: string, versionId: string): Promise<void> {
  await target.readerMemory.record({
    kind: "asked",
    sourceId,
    versionId,
    blockId: `${versionId}-1`,
    via: "conversation",
  });
}

function historyLog(writer: string): string {
  return join(root, "reader", "history", `${writer}.jsonl`);
}

/** The document of a source as stored, read past the library. */
function storedDocument(sourceId: string, versionId: string): Promise<SourceVersion> {
  return new FileStorage(root, installation.writerId).readDocument(sourceId, versionId);
}

/** Starts a global conversation on the source whose answer waits until it is released. */
async function heldConversation(sourceId: string, versionId: string) {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  agent.script([
    async () => {
      await held;
      return fauxAssistantMessage("An answer that arrives after the removal.");
    },
  ]);
  const started = await handlers.startConversation(
    { sourceId },
    { versionId, scope: { kind: "global" }, message: "What are these notes about?" },
  );
  if (started.status !== 200 || started.body === null) throw new Error("Expected a conversation.");
  await vi.waitFor(() => {
    expect(agent.calls()).toBe(1);
  });
  return { ...started.body, release };
}

it("erases the source's folder and history records without following links, and then answers 410", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const other = await importNote("other.md");
  await library.setTrust(sourceId, "ownWriting");
  await ask(library, sourceId, versionId);
  await ask(library, other.sourceId, other.versionId);
  // Links inside the source folder, to a file and to a folder outside the library.
  const outside = join(folder, "outside");
  await mkdir(join(outside, "folder"), { recursive: true });
  await writeFile(join(outside, "file.txt"), "A file outside the library.");
  await writeFile(join(outside, "folder", "kept.txt"), "A file in a folder outside the library.");
  await tryFileSymlink(join(outside, "file.txt"), join(root, "sources", sourceId, "link"));
  await symlink(
    join(outside, "folder"),
    join(root, "sources", sourceId, "folder-link"),
    "junction",
  );
  // The history file itself is a link to a file outside the library.
  const history = historyLog(installation.writerId);
  const linkedHistory = join(outside, "history.jsonl");
  await rename(history, linkedHistory);
  if (!(await tryFileSymlink(linkedHistory, history))) await copyFile(linkedHistory, history);
  const linkedBefore = await readFile(linkedHistory, "utf8");

  expect(await handlers.removeSource({ sourceId }, null)).toEqual({ status: 200, body: null });

  expect(await readdir(join(root, "sources"))).toEqual([other.sourceId]);
  expect(await readFile(join(outside, "file.txt"), "utf8")).toBe("A file outside the library.");
  expect(await readdir(join(outside, "folder"))).toEqual(["kept.txt"]);
  // The rewrite replaced the link with this writer's own file and left its target as it was.
  expect(await readFile(linkedHistory, "utf8")).toBe(linkedBefore);
  expect((await lstat(history)).isSymbolicLink()).toBe(false);
  const rewritten = await readFile(history, "utf8");
  expect(rewritten).not.toContain(sourceId);
  expect(rewritten).toContain(other.sourceId);
  expect((await library.list()).map(({ id }) => id)).toEqual([other.sourceId]);
  expect((await library.readerMemory.history()).map((event) => event.sourceId)).toEqual([
    other.sourceId,
  ]);
  const removals = await readFile(join(root, "removals", `${installation.writerId}.jsonl`), "utf8");
  expect(JSON.parse(removals)).toMatchObject({
    kind: "sourceRemoved",
    sourceId,
    writer: installation.writerId,
  });
  expect(events).toContainEqual({ type: "sourceRemoved", sourceId });
  expect(events).toContainEqual({ type: "libraryChanged" });

  expect(await handlers.removeSource({ sourceId }, null)).toEqual(REMOVED);
  expect(await handlers.document({ sourceId }, null)).toEqual(REMOVED);
  expect(await handlers.document({ sourceId: "missing001" }, null)).toEqual({
    status: 404,
    body: { error: "notFound" },
  });
});

it("lets no write recreate the folder of a source removed while it ran or after", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const stored = await storage.readSource(sourceId);
  const metadata = stored?.versions[0]?.metadata;
  if (metadata === undefined) throw new Error("The note has no version.");
  const version = {
    metadata,
    document: await storedDocument(sourceId, versionId),
    assets: [],
    originals: [],
  };
  // A version publication that is running when the source is removed.
  const writing = storage.writeVersion(sourceId, "abcdefghij", version);
  expect(await handlers.removeSource({ sourceId }, null)).toEqual({ status: 200, body: null });
  await writing;
  const sourceFolder = join(root, "sources", sourceId);
  expect(existsSync(sourceFolder)).toBe(false);
  // Writes that start after the removal write nothing.
  await expect(storage.writeVersion(sourceId, "abcdefghik", version)).rejects.toThrow(/removed/u);
  await expect(storage.stageFetched(sourceId, "image.png", new Uint8Array([1]))).rejects.toThrow(
    /removed/u,
  );
  expect(existsSync(sourceFolder)).toBe(false);
});

it("erases a folder that a running write recreates after another writer removed it", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const document = await storedDocument(sourceId, versionId);
  const chapter = document.chapters[0];
  const peer = await openPeer();
  // A position write that is running, held after it entered storage's write boundary.
  const held = storage.hold("readPositions");
  const writing = storage.writePosition(sourceId, "desktop", {
    versionId,
    chapterId: chapter?.id ?? "",
    blockId: chapter?.blocks[0]?.id ?? "",
    quote: "A note",
    edge: "start",
    updatedAt: 1,
  });
  await held.entered;
  // The other writer removes the source and its folder, and this writer reads the removal.
  expect(await peer.library.removeSource(sourceId)).toBe(true);
  const sourceFolder = join(root, "sources", sourceId);
  expect(existsSync(sourceFolder)).toBe(false);
  const listing = library.list();
  // The read decides which removed folders to erase while the write is still held.
  while (!storage.isSourceRemoved(sourceId)) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 100));
  held.release();
  expect((await listing).map(({ id }) => id)).not.toContain(sourceId);
  await writing.catch(() => undefined);
  expect(existsSync(sourceFolder)).toBe(false);
});

it("answers 410 to an operation's route whose write storage refused for its removal, and to no other source's removal", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  vi.spyOn(parts.operations, "pin").mockRejectedValueOnce(new SourceRemovedError(sourceId));
  expect(await handlers.pinPopover({ operationId: "popover" }, { transactionId: "pin" })).toEqual({
    status: 410,
    body: { error: "sourceRemoved" },
  });
  const document = await storedDocument(sourceId, versionId);
  const chapter = document.chapters[0];
  vi.spyOn(library, "setPosition").mockRejectedValueOnce(new SourceRemovedError("othersourc"));
  await expect(
    handlers.setPosition(
      { sourceId },
      {
        versionId,
        position: {
          chapterId: chapter?.id ?? "",
          blockId: chapter?.blocks[0]?.id ?? "",
          offset: 0,
        },
      },
    ),
  ).rejects.toThrow(SourceRemovedError);
});

it("answers 410 to a request whose write storage refused for a removal the library has not seen", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const document = await storedDocument(sourceId, versionId);
  const blockId = document.chapters[0]?.blocks[0]?.id ?? "";
  vi.spyOn(library, "setPosition").mockRejectedValueOnce(new SourceRemovedError(sourceId));
  expect(
    await handlers.setPosition(
      { sourceId },
      { versionId, position: { chapterId: document.chapters[0]?.id ?? "", blockId, offset: 0 } },
    ),
  ).toEqual({ status: 410, body: { error: "sourceRemoved" } });
});

it("counts a source as removed once storage holds its removal record, before the library observed it", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const document = await storedDocument(sourceId, versionId);
  await ask(library, sourceId, versionId);
  // A memory snapshot captured before the removal, whose filtered form is cached.
  const captured = await library.readerMemory.snapshot();
  const explained = (snapshot: typeof captured) =>
    snapshot.history.filter((event) => event.sourceId === sourceId).length;
  expect(explained(library.liveMemory(captured))).toBeGreaterThan(0);
  await storage.appendRemoval({
    kind: "sourceRemoved",
    sourceId,
    time: Date.now(),
    counter: 0,
    writer: installation.writerId,
  });
  expect(library.isSourceRemoved(sourceId)).toBe(true);
  expect(explained(library.liveMemory(captured))).toBe(0);
  // The library's own write guard refuses with the same typed error as storage.
  await expect(library.storeFetched(sourceId, "image.png", new Uint8Array([1]))).rejects.toThrow(
    SourceRemovedError,
  );
  const chapter = document.chapters[0];
  expect(
    await handlers.setPosition(
      { sourceId },
      {
        versionId,
        position: {
          chapterId: chapter?.id ?? "",
          blockId: chapter?.blocks[0]?.id ?? "",
          offset: 0,
        },
      },
    ),
  ).toEqual({ status: 410, body: { error: "sourceRemoved" } });
});

it("erases nothing when the removal record cannot be made durable, and succeeds when tried again", async () => {
  const { sourceId } = await importNote("note.md");
  const sourceFolder = join(root, "sources", sourceId);
  const removalLog = join(root, "removals", `${installation.writerId}.jsonl`);

  // The new log fails to sync before it replaces the previous one.
  faults.removalLogSync = true;
  const removal = handlers.removeSource({ sourceId }, null);
  const concurrent = library.list();
  await expect(removal).rejects.toThrow("EIO");
  expect((await concurrent).map(({ id }) => id)).toEqual([sourceId]);
  expect(existsSync(sourceFolder)).toBe(true);
  expect(await library.summary(sourceId)).toMatchObject({ id: sourceId });
  expect(library.isSourceRemoved(sourceId)).toBe(false);
  const reopened = await openLibrary(installation);
  await reopened.reconcileRemovals();
  expect(existsSync(sourceFolder)).toBe(true);

  // The log replaced the previous one, and its folder fails to sync.
  faults.removalsFolderSync = true;
  await expect(handlers.removeSource({ sourceId }, null)).rejects.toThrow("EIO");
  expect((await library.list()).map(({ id }) => id)).toEqual([sourceId]);
  expect(existsSync(sourceFolder)).toBe(true);
  expect(await readFile(removalLog, "utf8").catch(() => "")).not.toContain(sourceId);
  expect(events).not.toContainEqual({ type: "sourceRemoved", sourceId });

  expect(await handlers.removeSource({ sourceId }, null)).toEqual({ status: 200, body: null });
  expect(existsSync(sourceFolder)).toBe(false);
  const records = (await readFile(removalLog, "utf8")).trim().split("\n");
  expect(records).toHaveLength(1);
  expect(JSON.parse(records[0] ?? "")).toMatchObject({ sourceId });
});

it("applies this writer's removal log when its folder cannot be synced at startup", async () => {
  const { sourceId } = await importNote("note.md");
  const other = await importNote("other.md");
  // The previous run published its record and ended before it erased anything.
  await new FileStorage(root, installation.writerId).appendRemoval({
    kind: "sourceRemoved",
    sourceId,
    time: Date.now(),
    counter: 0,
    writer: installation.writerId,
  });
  faults.removalsFolderSync = true;
  const logged: string[] = [];
  const reopened = new FileStorage(root, installation.writerId);
  await reopened.initialize();
  const restarted = new Library({
    storage: reopened,
    installation,
    clock: new HybridClock(),
    log: (message) => logged.push(message),
  });

  await restarted.reconcileRemovals();

  expect(faults.removalsFolderSync).toBe(false);
  expect(logged.some((message) => message.includes("EIO"))).toBe(true);
  expect(restarted.isSourceRemoved(sourceId)).toBe(true);
  expect(existsSync(join(root, "sources", sourceId))).toBe(false);
  expect((await restarted.list()).map(({ id }) => id)).toEqual([other.sourceId]);
});

it("keeps this writer's removal log that cannot be read, and fails a removal meanwhile", async () => {
  const { sourceId } = await importNote("note.md");
  const other = await importNote("other.md");
  await new FileStorage(root, installation.writerId).appendRemoval({
    kind: "sourceRemoved",
    sourceId,
    time: Date.now(),
    counter: 0,
    writer: installation.writerId,
  });
  const removalLog = join(root, "removals", `${installation.writerId}.jsonl`);
  const committed = await readFile(removalLog, "utf8");
  // The log can be written but not read.
  faults.readDenied = removalLog;
  try {
    const reopened = new FileStorage(root, installation.writerId);
    await reopened.initialize();
    const restarted = new Library({ storage: reopened, installation, clock: new HybridClock() });
    await restarted.reconcileRemovals();

    await expect(restarted.removeSource(other.sourceId)).rejects.toThrow("EACCES");
    expect(existsSync(join(root, "sources", other.sourceId))).toBe(true);
  } finally {
    faults.readDenied = undefined;
  }
  expect(await readFile(removalLog, "utf8")).toBe(committed);
});

it("honours this writer's removal log that arrives after the first read, and keeps it", async () => {
  const { sourceId } = await importNote("note.md");
  const other = await importNote("other.md");
  expect((await library.list()).map(({ id }) => id).sort()).toEqual(
    [sourceId, other.sourceId].sort(),
  );
  // Synchronization brings this installation's removal log, written on an earlier setup.
  const removalLog = join(root, "removals", `${installation.writerId}.jsonl`);
  const arrived = {
    kind: "sourceRemoved",
    sourceId,
    time: Date.now(),
    counter: 0,
    writer: installation.writerId,
  };
  await mkdir(join(root, "removals"), { recursive: true });
  await writeFile(removalLog, `${JSON.stringify(arrived)}\n`);

  expect((await library.list()).map(({ id }) => id)).toEqual([other.sourceId]);
  expect(existsSync(join(root, "sources", sourceId))).toBe(false);

  expect(await handlers.removeSource({ sourceId: other.sourceId }, null)).toEqual({
    status: 200,
    body: null,
  });
  const records = (await readFile(removalLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { sourceId: string }).sourceId);
  expect(records).toEqual([sourceId, other.sourceId]);
});

it("answers 410 to a removal that finds another writer's removal record first", async () => {
  const { sourceId } = await importNote("note.md");
  const peer = await openPeer();
  expect(await peer.library.removeSource(sourceId)).toBe(true);
  expect(library.isSourceRemoved(sourceId)).toBe(false);

  expect(await handlers.removeSource({ sourceId }, null)).toEqual(REMOVED);
});

it("reads the library with as many lookups after many removals as after one", async () => {
  const { sourceId } = await importNote("note.md");
  const removals = new FileStorage(root, installation.writerId);
  const lookupsOfOneRead = async (): Promise<number> => {
    await library.summary(sourceId);
    lookups.count = 0;
    await library.summary(sourceId);
    return lookups.count;
  };
  const remove = (index: number) =>
    removals.appendRemoval({
      kind: "sourceRemoved",
      sourceId: `removed${String(index).padStart(3, "0")}`,
      time: Date.now(),
      counter: 0,
      writer: installation.writerId,
    });
  await remove(0);
  const afterOne = await lookupsOfOneRead();
  for (let index = 1; index < 20; index += 1) await remove(index);
  expect(await lookupsOfOneRead()).toBe(afterOne);
});

it("observes a removal while the sources cannot be listed, and opens the library", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const { conversationId, messageId, release } = await heldConversation(sourceId, versionId);
  const peer = await openPeer();
  expect(await peer.library.removeSource(sourceId)).toBe(true);
  const logged: string[] = [];
  const reopened = new FileStorage(root, installation.writerId);
  await reopened.initialize();
  faults.unreadable = join(root, "sources");
  const observing = new Library({
    storage: reopened,
    installation,
    clock: new HybridClock(),
    log: (message) => logged.push(message),
  });

  await expect(observing.reconcileRemovals()).resolves.toBeUndefined();
  expect(observing.isSourceRemoved(sourceId)).toBe(true);
  expect(logged.some((message) => message.includes(sourceId))).toBe(true);

  await library.readerMemory.history();
  expect(events).toContainEqual({
    type: "conversationEnded",
    conversationId,
    messageId,
    outcome: { kind: "cancelled" },
  });
  release();
  await parts.conversations.settled();
});

it("lets another writer remove a folder that reappears and its own history records of the source", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const other = await importNote("other.md");
  const peer = await openPeer();
  expect((await peer.library.list()).map(({ id }) => id).sort()).toEqual(
    [sourceId, other.sourceId].sort(),
  );
  await ask(peer.library, sourceId, versionId);
  const copy = join(folder, "copy");
  await cp(join(root, "sources", sourceId), copy, { recursive: true });

  expect(await library.removeSource(sourceId)).toBe(true);
  // The peer's records stay in its own log until the peer reads the removal, and every read of
  // this writer leaves them out.
  expect(await readFile(historyLog(peer.installation.writerId), "utf8")).toContain(sourceId);
  expect(await library.readerMemory.history()).toEqual([]);

  // Synchronization brings back a copy of the folder that predates the removal.
  await cp(copy, join(root, "sources", sourceId), { recursive: true });

  expect((await peer.library.list()).map(({ id }) => id)).toEqual([other.sourceId]);
  expect(existsSync(join(root, "sources", sourceId))).toBe(false);
  expect(await peer.library.readerMemory.history()).toEqual([]);
  expect(await readFile(historyLog(peer.installation.writerId), "utf8")).not.toContain(sourceId);
  expect(await peer.library.document(sourceId, "desktop")).toBeUndefined();
  expect(peer.library.isSourceRemoved(sourceId)).toBe(true);

  // A copy that arrives again is erased by a read that concerns another source.
  await cp(copy, join(root, "sources", sourceId), { recursive: true });
  expect(await peer.library.summary(other.sourceId)).toMatchObject({ id: other.sourceId });
  expect(existsSync(join(root, "sources", sourceId))).toBe(false);
});

it("completes an interrupted removal when the library opens", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const other = await importNote("other.md");
  await ask(library, sourceId, versionId);
  await ask(library, other.sourceId, other.versionId);
  // The previous run made its record durable and ended before it erased anything.
  await new FileStorage(root, installation.writerId).appendRemoval({
    kind: "sourceRemoved",
    sourceId,
    time: Date.now(),
    counter: 0,
    writer: installation.writerId,
  });
  expect(existsSync(join(root, "sources", sourceId))).toBe(true);
  expect(await readFile(historyLog(installation.writerId), "utf8")).toContain(sourceId);

  const reopened = await openLibrary(installation);
  await reopened.reconcileRemovals();

  expect(existsSync(join(root, "sources", sourceId))).toBe(false);
  const history = await readFile(historyLog(installation.writerId), "utf8");
  expect(history).not.toContain(sourceId);
  expect(history).toContain(other.sourceId);
});

it("cancels a running conversation answer of the removed source", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const { conversationId, messageId, release } = await heldConversation(sourceId, versionId);

  expect((await handlers.removeSource({ sourceId }, null)).status).toBe(200);
  expect(events).toContainEqual({
    type: "conversationEnded",
    conversationId,
    messageId,
    outcome: { kind: "cancelled" },
  });

  release();
  await parts.conversations.settled();
  expect(existsSync(join(root, "sources", sourceId))).toBe(false);
  expect(await handlers.listConversations({ sourceId }, null)).toEqual(REMOVED);
});

it("stops a running answer when a history read first observes another writer's removal", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const { conversationId, messageId, release } = await heldConversation(sourceId, versionId);
  const peer = await openPeer();
  expect(await peer.library.removeSource(sourceId)).toBe(true);
  expect(events.some((event) => event.type === "conversationEnded")).toBe(false);

  await library.readerMemory.history();

  expect(events).toContainEqual({
    type: "conversationEnded",
    conversationId,
    messageId,
    outcome: { kind: "cancelled" },
  });
  expect(events).toContainEqual({ type: "sourceRemoved", sourceId });
  release();
  await parts.conversations.settled();
});

it("returns no content of a source that is removed while a read of it is held", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const [chapter] = (await storedDocument(sourceId, versionId)).chapters;
  if (chapter === undefined) throw new Error("Expected a chapter.");

  const chapterRead = storage.hold("readDocument");
  const answer = handlers.chapter({ sourceId, chapterId: chapter.id }, null);
  await chapterRead.entered;
  const layerRead = storage.hold("readRecords");
  const delivered: ServerMessage[] = [];
  const subscription = parts.documents.subscribe({ type: "subscribeLayer", sourceId }, (message) =>
    delivered.push(message),
  );
  await layerRead.entered;

  expect((await handlers.removeSource({ sourceId }, null)).status).toBe(200);
  chapterRead.release();
  layerRead.release();

  expect(await answer).toEqual(REMOVED);
  expect(await subscription).toBe(false);
  expect(delivered).toEqual([]);
  expect(await parts.documents.current(sourceId)).toBeUndefined();
});

it("leaves the history of a removed source out of the gate of an answer that captured it", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const removed = await importNote("other.md");
  const text = "Plaintextfilesarereadablebyanyprogramforyears";
  await library.readerMemory.record({
    kind: "explained",
    sourceId: removed.sourceId,
    versionId: removed.versionId,
    blockId: `${removed.versionId}-1`,
    term: "files",
    action: "meaning",
    text,
    body: [{ id: "explanation", type: "paragraph", content: [{ type: "text", text }] }],
  });
  const block = (await storedDocument(sourceId, versionId)).chapters
    .flatMap((chapter) => chapter.blocks)
    .find((candidate) => candidate.type === "paragraph");
  if (block === undefined) throw new Error("Expected a paragraph.");

  let entered: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let proceed: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const address = `https://example.com/notes/${text}`;
  agent.script([
    async (context) => {
      // The explanation reached the model call before the removal.
      expect(JSON.stringify(context)).toContain(text);
      entered();
      await held;
      return fauxAssistantMessage(`See [the reference](${address}).`);
    },
    (context) => {
      const ids = Array.from(
        JSON.stringify(context).matchAll(/\\"id\\":\\"([0-9a-f]{8})\\"/gu),
        (match) => match[1] ?? "",
      );
      return fauxAssistantMessage(
        fauxText(
          JSON.stringify({
            decisions: ids.map((id) => ({ id, decision: "allow", reason: "A reference." })),
          }),
        ),
      );
    },
  ]);
  const started = await handlers.startOperation(
    { sourceId },
    {
      versionId,
      transactionId: crypto.randomUUID(),
      action: "meaning",
      selection: { kind: "word", anchor: { blockId: block.id, quote: "files" }, text: "files" },
      readerLanguage: "en",
    },
  );
  expect(started.status).toBe(200);
  await reached;
  expect(await library.removeSource(removed.sourceId)).toBe(true);
  proceed();
  await parts.operations.settled();

  const ended = events.findLast((event) => event.type === "operationEnded");
  expect(ended).toMatchObject({ outcome: { kind: "popover" } });
  expect(JSON.stringify(ended)).toContain(address);
  expect(JSON.stringify(ended)).not.toContain("blocked");
  // The address went to the reviewer: the policy module found no material of the removed source.
  expect(agent.calls()).toBe(2);
});

it("waits for a verification of the source to end before the removal completes", async () => {
  const { sourceId } = await importNote("note.md");
  let cleaned = false;
  const listings = new Listings({
    documents: parts.documents,
    log: () => undefined,
    verifier: {
      verify: async (request) => {
        await new Promise<void>((resolve) => {
          request.signal?.addEventListener("abort", () => {
            resolve();
          });
        });
        // The verifier removes its workspace before it answers.
        await new Promise((resolve) => setTimeout(resolve, 20));
        cleaned = true;
        request.signal?.throwIfAborted();
        throw new Error("unreachable");
      },
    },
  });
  const check = listings
    .check(
      { language: "python", runnable: false, code: "print(1)", signal: listings.signal(sourceId) },
      sourceId,
    )
    .then(
      () => "verified",
      () => "stopped",
    );

  expect(await library.removeSource(sourceId)).toBe(true);
  expect(cleaned).toBe(true);
  expect(await check).toBe("stopped");
  expect(listings.signal(sourceId).aborted).toBe(true);
});

it.runIf(process.platform === "darwin")(
  "removes abandoned verification workspaces at startup and keeps everything else",
  async () => {
    const parent = await realpath(tmpdir());
    const workspaces = join(parent, WORKSPACE_FOLDER);
    await mkdir(workspaces, { recursive: true, mode: 0o700 });
    const ended = String(spawnSync(process.execPath, ["-e", ""]).pid);
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 6);
    const abandoned = join(workspaces, `${ended}-${suffix}`);
    // A name that a workspace never has, a live service's workspace, and a folder outside the
    // workspace folder named as workspaces were named earlier.
    const lookalike = join(workspaces, `${ended}-${suffix}-backup`);
    const running = join(workspaces, `${String(process.pid)}-${suffix}`);
    const outside = join(parent, `margent-verify-${ended}-${suffix}`);
    const target = join(folder, "target");
    const link = join(workspaces, `${ended}-${suffix.split("").reverse().join("")}`);
    const created = [abandoned, lookalike, running, outside];
    try {
      for (const directory of [...created, target]) {
        await mkdir(join(directory, "work"), { recursive: true });
        await writeFile(join(directory, "work", "listing.py"), "print(1)");
      }
      await symlink(target, link, "junction");
      await new Verifier({
        log: () => undefined,
        sandboxSweep: undefined,
      }).removeAbandonedWorkspaces();
      expect(existsSync(abandoned)).toBe(false);
      expect(existsSync(lookalike)).toBe(true);
      expect(existsSync(running)).toBe(true);
      expect(existsSync(outside)).toBe(true);
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
      expect(await readFile(join(target, "work", "listing.py"), "utf8")).toBe("print(1)");
    } finally {
      for (const directory of created) await rm(directory, { recursive: true, force: true });
      await rm(link, { force: true });
    }
  },
);
