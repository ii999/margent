import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { ServerMessage } from "@interleaf/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHandlers, type Handlers, type Parts } from "../api.js";
import { createParts, createScriptedAgent, type ScriptedAgent } from "../testing/agent.js";
import { HybridClock } from "./clock.js";
import { FileStorage } from "./file-storage.js";
import { Installation } from "./installation.js";
import { Library } from "./library.js";

const NOTE = `# Notes on reading

The first paragraph explains why the reader keeps notes in plain text files.
`;

let folder: string;
let root: string;
let installation: Installation;
let library: Library;
let agent: ScriptedAgent;
let parts: Parts;
let handlers: Handlers;
let events: ServerMessage[];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "interleaf-removal-"));
  await writeFile(join(folder, "note.md"), NOTE);
  await writeFile(join(folder, "other.md"), NOTE);
  installation = await Installation.open(join(folder, "data"));
  root = installation.settings.library;
  library = await openLibrary(installation);
  agent = await createScriptedAgent({});
  events = [];
  parts = createParts(library, installation, (event) => events.push(event), agent);
  handlers = createHandlers(parts);
});

afterEach(async () => {
  parts.conversations.cancelAll();
  await parts.conversations.settled();
  await parts.operations.settled();
  await rm(folder, { recursive: true, force: true });
});

async function openLibrary(owner: Installation): Promise<Library> {
  const storage = new FileStorage(root, owner.writerId);
  await storage.initialize();
  return new Library({ storage, installation: owner, clock: new HybridClock() });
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

function historyLog(writer: string): Promise<string> {
  return readFile(join(root, "reader", "history", `${writer}.jsonl`), "utf8");
}

it("erases the source's folder, its history records, and its listing, and then answers 404", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const other = await importNote("other.md");
  await library.setTrust(sourceId, "ownWriting");
  await ask(library, sourceId, versionId);
  await ask(library, other.sourceId, other.versionId);
  const outside = join(folder, "outside.txt");
  await writeFile(outside, "A file that a link inside the source points to.");
  await symlink(outside, join(root, "sources", sourceId, "link"));

  expect(await handlers.removeSource({ sourceId }, null)).toEqual({ status: 200, body: null });

  expect(await readdir(join(root, "sources"))).toEqual([other.sourceId]);
  expect(existsSync(outside)).toBe(true);
  const history = await historyLog(installation.writerId);
  expect(history).not.toContain(sourceId);
  expect(history).toContain(other.sourceId);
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

  expect(await handlers.removeSource({ sourceId }, null)).toEqual({
    status: 404,
    body: { error: "notFound" },
  });
  expect(await handlers.document({ sourceId }, null)).toEqual({
    status: 404,
    body: { error: "notFound" },
  });
});

it("lets another writer remove a folder that reappears and its own history records of the source", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  const peer = await openPeer();
  expect((await peer.library.list()).map(({ id }) => id)).toEqual([sourceId]);
  await ask(peer.library, sourceId, versionId);
  const copy = join(folder, "copy");
  await cp(join(root, "sources", sourceId), copy, { recursive: true });

  expect(await library.removeSource(sourceId)).toBe(true);
  // The peer's records stay in its own log until the peer reads the removal, and every read of
  // this writer leaves them out.
  expect(await historyLog(peer.installation.writerId)).toContain(sourceId);
  expect(await library.readerMemory.history()).toEqual([]);

  // Synchronization brings back a copy of the folder that predates the removal.
  await mkdir(join(root, "sources"), { recursive: true });
  await cp(copy, join(root, "sources", sourceId), { recursive: true });

  expect(await peer.library.list()).toEqual([]);
  expect(existsSync(join(root, "sources", sourceId))).toBe(false);
  expect(await historyLog(peer.installation.writerId)).not.toContain(sourceId);
  expect(await peer.library.readerMemory.history()).toEqual([]);
  expect(await peer.library.document(sourceId, "desktop")).toBeUndefined();
  expect(await peer.library.summary(sourceId)).toBeUndefined();
  expect(peer.library.isSourceRemoved(sourceId)).toBe(true);

  // A copy that arrives again is never opened, and the next read erases it.
  await cp(copy, join(root, "sources", sourceId), { recursive: true });
  expect(await peer.library.currentVersion(sourceId)).toBeUndefined();
  expect(existsSync(join(root, "sources", sourceId))).toBe(false);
});

it("cancels a running conversation answer of the removed source", async () => {
  const { sourceId, versionId } = await importNote("note.md");
  let release: (() => void) | undefined;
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
  const { messageId } = started.body;
  await vi.waitFor(() => {
    expect(agent.calls()).toBe(1);
  });

  expect((await handlers.removeSource({ sourceId }, null)).status).toBe(200);
  expect(events).toContainEqual({
    type: "conversationEnded",
    conversationId: started.body.conversationId,
    messageId,
    outcome: { kind: "cancelled" },
  });

  release?.();
  await parts.conversations.settled();
  expect(existsSync(join(root, "sources", sourceId))).toBe(false);
  expect(await handlers.listConversations({ sourceId }, null)).toEqual({
    status: 404,
    body: { error: "notFound" },
  });
});
