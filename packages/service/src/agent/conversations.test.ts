import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Block, Chapter } from "@interleaf/document";
import type { ConversationOutcome, ConversationSeed, ServerMessage } from "@interleaf/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createHandlers, type Parts } from "../api.js";
import { HybridClock } from "../library/clock.js";
import { FileStorage } from "../library/file-storage.js";
import { Installation } from "../library/installation.js";
import { Library } from "../library/library.js";
import {
  createParts,
  createScriptedAgent,
  SCRIPTED_KEY,
  type ScriptedAgent,
} from "../testing/agent.js";
import { CLIENT_ID_HEADER, CLIENT_ID_QUERY, startTransport } from "../transport.js";

const sourceId = "source0001";
const versionId = "version001";
const otherSource = "source0002";
const passage = { kind: "passage", anchor: { blockId: "present", quote: "Mercury" } } as const;
const global = { kind: "global" } as const;
let folder: string;
let installation: Installation;
let storage: FileStorage;
let library: Library;
let parts: Parts;
let agent: ScriptedAgent;
let events: ServerMessage[];
let logs: string[];

function paragraph(id: string, text: string): Block {
  return { type: "paragraph", id, content: [{ type: "text", text }] };
}

const chapters: Chapter[] = [
  {
    id: "earlier",
    title: "The introduction",
    blocks: [
      { type: "heading", id: "heading", level: 1, content: [{ type: "text", text: "Substances" }] },
      paragraph("similar", "Mercurial is a related adjective."),
      paragraph("definition", "ＭＥＲＣＵＲＹ names the metal that is liquid at room temperature."),
    ],
  },
  {
    id: "current",
    title: "Applications",
    blocks: [paragraph("present", "Mercury was once used in thermometers.")],
  },
  {
    id: "later",
    title: "Future events",
    blocks: [paragraph("spoiler", "The character Mira leaves the city.")],
  },
];

async function writeSource(id: string): Promise<void> {
  await storage.writeVersion(id, versionId, {
    metadata: {
      kind: "markdown",
      title: "The Reader",
      authors: [],
      importedAt: 1,
      origin: { kind: "path", path: join(folder, `${id}.md`) },
    },
    document: { id: versionId, chapters },
    assets: [],
    originals: [],
  });
}

async function createService(
  options: Parameters<typeof createScriptedAgent>[0] = {},
): Promise<void> {
  agent = await createScriptedAgent(options);
  library = new Library({ storage, installation, clock: new HybridClock() });
  parts = createParts(library, installation, (event) => events.push(event), agent, {
    log: (log) => logs.push(log),
  });
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "interleaf-conversation-"));
  installation = await Installation.open(folder);
  storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  await writeSource(sourceId);
  events = [];
  logs = [];
  await createService();
});

afterEach(async () => {
  parts.conversations.cancelAll();
  await parts.conversations.settled();
  await parts.operations.settled();
  await rm(folder, { recursive: true, force: true });
});

async function start(message: string, scope: typeof passage | typeof global = global) {
  const result = await createHandlers(parts).startConversation(
    { sourceId },
    { versionId, scope, message },
  );
  if (result.status !== 200 || result.body === null)
    throw new Error(`Conversation did not start: ${JSON.stringify(result)}`);
  return result.body;
}

function get(conversationId: string) {
  return createHandlers(parts).getConversation({ sourceId, conversationId }, null);
}

function send(conversationId: string, message: string) {
  return createHandlers(parts).sendConversationMessage(
    { sourceId, conversationId },
    { versionId, message },
  );
}

function ended(messageId: string): ConversationOutcome | undefined {
  const event = events.find(
    (event) => event.type === "conversationEnded" && event.messageId === messageId,
  );
  return event?.type === "conversationEnded" ? event.outcome : undefined;
}

function hold() {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    resolve: () => {
      release?.();
    },
  };
}

it("restores an anchored conversation and lets only the conversation route delete it", async () => {
  agent.script([fauxAssistantMessage("It is a metal.")]);
  const { conversationId, messageId } = await start("What is this substance?", passage);
  await parts.conversations.settled();
  const patch = (await library.loadLayer(sourceId, versionId)).patches[0];
  if (patch?.operation !== "conversation")
    throw new Error("Expected a passage conversation patch.");
  expect(patch).toMatchObject({
    conversationId,
    author: "reader",
    trigger: { kind: "conversation" },
  });
  expect(ended(messageId)).toMatchObject({
    kind: "answered",
    message: { id: messageId, text: "It is a metal." },
  });

  parts.conversations.cancelAll();
  await createService();
  const handlers = createHandlers(parts);
  expect(await handlers.listConversations({ sourceId }, null)).toMatchObject({
    body: {
      conversations: [
        {
          id: conversationId,
          scope: "passage",
          patchId: patch.id,
          title: "What is this substance?",
          messageCount: 2,
        },
      ],
    },
  });
  const prompts: string[] = [];
  agent.script([
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("The introduction explains it.");
    },
  ]);
  expect((await send(conversationId, "Where was it introduced?")).status).toBe(200);
  await parts.conversations.settled();
  expect(prompts[0]).toContain("What is this substance?");
  expect(prompts[0]).toContain("It is a metal.");
  expect(prompts[0]).toContain("Where was it introduced?");
  expect(
    await handlers.submitTransaction(
      { sourceId },
      {
        versionId,
        transactionId: "remove-from-undo",
        transaction: { operations: [{ type: "remove", patchId: patch.id }] },
      },
    ),
  ).toMatchObject({ status: 409, body: { reason: { kind: "conversationPatch" } } });
  expect(await handlers.deleteConversation({ sourceId, conversationId }, null)).toEqual({
    status: 204,
  });
  expect(await get(conversationId)).toMatchObject({ status: 404 });
  expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
  await expect(readdir(recordFolder(conversationId))).rejects.toMatchObject({ code: "ENOENT" });
});

function recordFolder(conversationId: string): string {
  return join(installation.settings.library, "sources", sourceId, "conversations", conversationId);
}

async function openPeer(existing?: Installation) {
  const peerFolder = join(folder, "peer");
  await mkdir(peerFolder, { recursive: true });
  const peer = existing ?? (await Installation.open(peerFolder));
  const storage = new FileStorage(installation.settings.library, peer.writerId);
  const library = new Library({ storage, installation: peer, clock: new HybridClock() });
  const parts = createParts(library, peer, (event) => events.push(event), agent);
  return { peer, library, parts, handlers: createHandlers(parts) };
}

it("merges writers' messages and erases each writer's log when it receives the deletion", async () => {
  agent.script([fauxAssistantMessage("An answer.")]);
  const { conversationId } = await start("First question.");
  await parts.conversations.settled();
  const writer = "writer0002";
  const other = new FileStorage(installation.settings.library, writer);
  await other.appendConversation(sourceId, conversationId, [
    {
      kind: "message",
      role: "reader",
      id: "synced",
      text: "A synced question.",
      writer,
      time: Date.now() + 100,
      counter: 0,
    },
  ]);
  expect(await get(conversationId)).toMatchObject({
    body: {
      messages: [
        { role: "reader", text: "First question." },
        { role: "agent", text: "An answer." },
        { role: "reader", text: "A synced question." },
      ],
    },
  });
  await createHandlers(parts).deleteConversation({ sourceId, conversationId }, null);
  const tombstone = await readFile(
    join(recordFolder(conversationId), `${installation.writerId}.jsonl`),
    "utf8",
  );
  expect(JSON.parse(tombstone)).toMatchObject({ kind: "deleted", writer: installation.writerId });
  await other.readConversation(sourceId, conversationId);
  await expect(readdir(recordFolder(conversationId))).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["partial line", "missing newline"] as const)(
  "confirms an interrupted passage whose anchor has a %s",
  async (tail) => {
    agent.script([fauxAssistantMessage("First answer.")]);
    const { conversationId } = await start("A passage question.", passage);
    await parts.conversations.settled();
    const creatorLog = join(recordFolder(conversationId), `${installation.writerId}.jsonl`);
    const complete = await readFile(creatorLog, "utf8");
    const anchorOffset = complete.indexOf('{"kind":"anchored"');
    expect(anchorOffset).toBeGreaterThan(0);
    const anchorEnd = complete.indexOf("\n", anchorOffset);
    await writeFile(
      creatorLog,
      complete.slice(0, tail === "partial line" ? anchorOffset + 12 : anchorEnd),
    );
    await createService();
    const recovered = await library.conversation(sourceId, conversationId);
    expect(recovered?.summary.passagePending).toBeUndefined();
    expect(recovered?.messages.map(({ text }) => text)).toEqual(["A passage question."]);
    const records = await storage.readConversation(sourceId, conversationId);
    expect(records.filter(({ kind }) => kind === "anchored")).toHaveLength(
      tail === "partial line" ? 1 : 2,
    );
    const peer = await openPeer();
    expect(await peer.library.conversation(sourceId, conversationId)).toEqual(recovered);
    expect(await storage.readRecords(sourceId)).not.toContainEqual(
      expect.objectContaining({ kind: "conversationDeleted", conversationId }),
    );
  },
);

it.each(["complete", "partial"] as const)(
  "recovers a restored pre-confirmation passage with a %s peer log",
  async (peerState) => {
    agent.script([fauxAssistantMessage("Creator answer."), fauxAssistantMessage("Peer answer.")]);
    const append = storage.appendConversation.bind(storage);
    let beforeConfirmation: string | undefined;
    const recording = vi
      .spyOn(storage, "appendConversation")
      .mockImplementation(async (...args) => {
        if (args[2].some(({ kind }) => kind === "anchored")) {
          beforeConfirmation = await readFile(
            join(recordFolder(args[1]), `${installation.writerId}.jsonl`),
            "utf8",
          );
        }
        return append(...args);
      });
    const { conversationId } = await start("A passage question.", passage);
    await parts.conversations.settled();
    recording.mockRestore();
    if (beforeConfirmation === undefined)
      throw new Error("Expected a snapshot before confirmation.");
    const peer = await openPeer();
    const params = { sourceId, conversationId };
    expect(
      await peer.handlers.sendConversationMessage(params, { versionId, message: "Peer question." }),
    ).toMatchObject({ status: 200 });
    await peer.parts.conversations.settled();

    const creatorLog = join(recordFolder(conversationId), `${installation.writerId}.jsonl`);
    const peerLog = join(recordFolder(conversationId), `${peer.peer.writerId}.jsonl`);
    const peerText = await readFile(peerLog, "utf8");
    await writeFile(creatorLog, beforeConfirmation);
    if (peerState === "partial") await writeFile(peerLog, peerText.slice(0, 12));
    const restoredJournal = join(
      folder,
      `passage-start-${installation.writerId}-${sourceId}-${conversationId}.toml`,
    );
    const otherJournal = join(
      folder,
      `passage-start-${peer.peer.writerId}-${sourceId}-${conversationId}.toml`,
    );
    await writeFile(restoredJournal, 'state = "starting"\n');
    await writeFile(otherJournal, 'state = "confirming"\n');

    installation = await Installation.open(folder);
    await createService();
    await expect(readFile(restoredJournal)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(otherJournal, "utf8")).toBe('state = "confirming"\n');
    const recovered = await library.conversation(sourceId, conversationId);
    expect(recovered?.summary.passagePending).toBeUndefined();
    expect(recovered?.messages).toHaveLength(peerState === "partial" ? 1 : 3);
    if (peerState === "partial") {
      expect(await readFile(peerLog, "utf8")).toBe(peerText.slice(0, 12));
      await writeFile(peerLog, peerText);
    }
    expect(await peer.handlers.getConversation(params, null)).toMatchObject({
      status: 200,
      body: {
        messages: [
          { text: "A passage question." },
          { text: "Peer question." },
          { text: "Peer answer." },
        ],
      },
    });
    expect(await readFile(peerLog, "utf8")).toBe(peerText);
    expect(await storage.readRecords(sourceId)).not.toContainEqual(
      expect.objectContaining({ kind: "conversationDeleted", conversationId }),
    );
  },
);

it("erases incomplete and unrecognized bytes from a writer log delivered after deletion", async () => {
  agent.script([fauxAssistantMessage("First answer."), fauxAssistantMessage("Peer answer.")]);
  const { conversationId } = await start("First question.");
  await parts.conversations.settled();
  const peer = await openPeer();
  const params = { sourceId, conversationId };
  expect(
    await peer.handlers.sendConversationMessage(params, { versionId, message: "Peer question." }),
  ).toMatchObject({ status: 200 });
  await peer.parts.conversations.settled();

  const directory = recordFolder(conversationId);
  const peerLog = join(directory, `${peer.peer.writerId}.jsonl`);
  const transcript = await readFile(peerLog, "utf8");
  const partial = transcript.slice(0, transcript.indexOf("\n"));
  expect(partial).toContain("Peer question.");
  await rename(peerLog, join(folder, "held-peer.jsonl"));
  expect(await createHandlers(parts).deleteConversation(params, null)).toEqual({ status: 204 });
  const detail = () => peer.handlers.getConversation(params, null);
  expect(await detail()).toMatchObject({ status: 404 });
  await expect(readFile(peerLog)).rejects.toMatchObject({ code: "ENOENT" });

  await mkdir(directory, { recursive: true });
  await writeFile(peerLog, partial);
  const staged = "staged.png";
  const peerStorage = new FileStorage(installation.settings.library, peer.peer.writerId);
  await peerStorage.stageFetched(sourceId, staged, new Uint8Array([1]));
  expect(await peer.library.fetched(sourceId, peer.peer.writerId, staged)).toBeUndefined();
  expect(await readFile(peerLog, "utf8")).toBe(partial);

  expect(await detail()).toMatchObject({ status: 404 });
  const marker = await readFile(peerLog, "utf8");
  expect(marker.split("\n")).toEqual([expect.any(String), ""]);
  expect(JSON.parse(marker)).toMatchObject({ kind: "deleted", writer: peer.peer.writerId });

  await writeFile(peerLog, `${marker}{"kind":"unknown","text":"A late record."}\n`);
  expect(await detail()).toMatchObject({ status: 404 });
  expect(await readFile(peerLog, "utf8")).toBe(marker);
});

it("keeps a foreign tombstone when the creator's log has yet to arrive", async () => {
  agent.script([fauxAssistantMessage("An answer.")]);
  const { conversationId } = await start("A question.");
  await parts.conversations.settled();
  const writer = "writer0002";
  const other = new FileStorage(installation.settings.library, writer);
  await other.eraseConversation(sourceId, conversationId, {
    kind: "deleted",
    writer,
    time: Date.now() + 100,
    counter: 0,
  });
  const directory = recordFolder(conversationId);
  const creatorLog = join(directory, `${installation.writerId}.jsonl`);
  const pending = join(folder, "creator.jsonl");
  await rename(creatorLog, pending);
  const observerStorage = new FileStorage(installation.settings.library, "writer0003");
  const observer = new Library({
    storage: observerStorage,
    installation,
    clock: new HybridClock(),
  });
  expect(await observer.conversation(sourceId, conversationId)).toBeUndefined();
  expect(await readdir(directory)).toEqual([`${writer}.jsonl`]);
  await rename(pending, creatorLog);
  expect(await observer.conversations(sourceId)).toEqual([]);
  expect(await storage.readConversation(sourceId, conversationId)).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: "deleted", writer })]),
  );
  await expect(readdir(directory)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["records", "versions"] as const)(
  "keeps a passage conversation while its source %s are still syncing",
  async (missing) => {
    agent.script([fauxAssistantMessage("A preserved answer.")]);
    const { conversationId } = await start("A passage question.", passage);
    await parts.conversations.settled();
    const sourceFolder = join(installation.settings.library, "sources", sourceId);
    const existing = join(sourceFolder, missing);
    const pending = join(folder, missing);
    await rename(existing, pending);
    const peer = await openPeer();
    const list = () => peer.handlers.listConversations({ sourceId }, null);
    expect(await list()).toMatchObject({
      status: 200,
      body: { conversations: [{ id: conversationId, scope: "passage", passageUnavailable: true }] },
    });
    expect(await peer.handlers.getConversation({ sourceId, conversationId }, null)).toMatchObject({
      status: 200,
      body: {
        passageUnavailable: true,
        messages: [{ text: "A passage question." }, { text: "A preserved answer." }],
      },
    });
    await rename(pending, existing);
    await peer.parts.conversations.open(sourceId, true);
    const restored = await list();
    if (restored.status !== 200) throw new Error("Expected the synced conversation.");
    expect(restored.body?.conversations[0]?.passageUnavailable).toBeUndefined();
    expect(restored.body?.conversations[0]?.messageCount).toBe(2);
  },
);

it.each(["source deletion", "conversation marker"] as const)(
  "removes an anchor that arrives after deletion with the %s synchronized first",
  async (first) => {
    agent.script([fauxAssistantMessage("A passage answer.")]);
    const { conversationId } = await start("A passage question.", passage);
    await parts.conversations.settled();
    const recordsFolder = join(installation.settings.library, "sources", sourceId, "records");
    const patchLog = join(recordsFolder, `${installation.writerId}.jsonl`);
    const pendingPatch = join(folder, "patch.jsonl");
    await rename(patchLog, pendingPatch);

    const receiver = await openPeer();
    const params = { sourceId, conversationId };
    expect(await receiver.handlers.getConversation(params, null)).toMatchObject({
      status: 200,
      body: { passageUnavailable: true },
    });
    expect(await receiver.handlers.deleteConversation(params, null)).toEqual({ status: 204 });

    const delayed =
      first === "source deletion"
        ? join(recordFolder(conversationId), `${receiver.peer.writerId}.jsonl`)
        : join(recordsFolder, `${receiver.peer.writerId}.jsonl`);
    const pending = join(folder, "deletion.jsonl");
    await rename(delayed, pending);
    await rename(pendingPatch, patchLog);
    await createService();
    const handlers = createHandlers(parts);
    expect((await handlers.document({ sourceId }, null)).status).toBe(200);
    expect(await get(conversationId)).toMatchObject({ status: 404 });
    expect((await parts.documents.current(sourceId))?.layer.patches).toEqual([]);
    await mkdir(first === "source deletion" ? recordFolder(conversationId) : recordsFolder, {
      recursive: true,
    });
    await rename(pending, delayed);

    await createService();
    expect(await get(conversationId)).toMatchObject({ status: 404 });
    expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
    expect(await createHandlers(parts).listConversations({ sourceId }, null)).toEqual({
      status: 200,
      body: { conversations: [] },
    });
  },
);

it("erases a passage start when the patch commit is refused", async () => {
  const request = { versionId, scope: passage, message: "A question to retry." };
  const handlers = createHandlers(parts);
  const refuse = vi.spyOn(parts.documents, "commit").mockResolvedValueOnce({
    status: 409,
    body: { error: "versionMismatch", versionId },
  });
  expect(await handlers.startConversation({ sourceId }, request)).toMatchObject({ status: 409 });
  refuse.mockRestore();
  expect(await storage.conversationIds(sourceId)).toEqual([]);
  expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
  expect(agent.calls()).toBe(0);
});

it("leaves the source unchanged when interrupted before the first conversation record", async () => {
  const failure = new Error("The conversation log could not be created.");
  vi.spyOn(storage, "appendConversation").mockRejectedValueOnce(failure);
  const records = await storage.readRecords(sourceId);
  await expect(start("A question that could not be stored.", passage)).rejects.toThrow(failure);
  installation = await Installation.open(folder);
  storage = new FileStorage(installation.settings.library, installation.writerId);
  await createService();
  expect(await library.conversations(sourceId)).toEqual([]);
  expect(await storage.readRecords(sourceId)).toEqual(records);
});

it("confirms the passage during reconciliation when the patch commit throws after storage", async () => {
  const commit = parts.documents.commit.bind(parts.documents);
  const failure = new Error("The patch commit response could not be delivered.");
  let conversationId = "";
  vi.spyOn(parts.documents, "commit").mockImplementationOnce(async (...args) => {
    await commit(...args);
    const patch = (await library.loadLayer(sourceId, versionId)).patches[0];
    if (patch?.operation === "conversation") conversationId = patch.conversationId;
    throw failure;
  });
  await expect(start("A committed passage question.", passage)).rejects.toThrow(failure);
  expect(conversationId).not.toBe("");
  const records = await storage.readConversation(sourceId, conversationId);
  expect(records.filter(({ kind }) => kind === "anchored")).toHaveLength(1);
  expect(await storage.readRecords(sourceId)).not.toContainEqual(
    expect.objectContaining({ kind: "conversationDeleted", conversationId }),
  );
  await createService();
  const recovered = await library.conversation(sourceId, conversationId);
  expect(recovered?.summary.passagePending).toBeUndefined();
  expect(recovered?.messages.map(({ text }) => text)).toEqual(["A committed passage question."]);
});

it.each(["missing", "removed"] as const)(
  "keeps an interrupted conversation with a %s passage patch available for deletion",
  async (patchState) => {
    const failure = new Error("The passage patch could not be written.");
    const reject = vi.spyOn(storage, "appendRecord").mockRejectedValueOnce(failure);
    await expect(start("An interrupted question.", passage)).rejects.toThrow(failure);
    reject.mockRestore();
    const [conversationId] = await storage.conversationIds(sourceId);
    if (conversationId === undefined) throw new Error("Expected the interrupted passage log.");
    if (patchState === "removed") {
      const stored = await library.conversation(sourceId, conversationId);
      const patchId = stored?.summary.patchId;
      if (patchId === undefined) throw new Error("Expected the interrupted passage patch ID.");
      await storage.appendRecord(sourceId, {
        kind: "patches",
        versionId,
        states: [{ patchId, patch: null, erase: true }],
        time: Date.now(),
        counter: 0,
        writer: installation.writerId,
      });
    }
    installation = await Installation.open(folder);
    await createService();
    expect(await get(conversationId)).toMatchObject({
      status: 200,
      body: { passageUnavailable: true, messages: [{ text: "An interrupted question." }] },
    });
    expect(await storage.readRecords(sourceId)).not.toContainEqual(
      expect.objectContaining({ kind: "conversationDeleted", conversationId }),
    );
    expect(
      await createHandlers(parts).deleteConversation({ sourceId, conversationId }, null),
    ).toEqual({
      status: 204,
    });
    expect(await get(conversationId)).toMatchObject({ status: 404 });
  },
);

it("recovers after restart when writing fails before any confirmation byte and accepts a reply", async () => {
  const failure = new Error("The conversation log cannot accept any confirmation bytes.");
  const append = storage.appendConversation.bind(storage);
  const reject = vi.spyOn(storage, "appendConversation").mockImplementation(async (...args) => {
    if (args[2].some(({ kind }) => kind === "anchored")) throw failure;
    return append(...args);
  });
  await expect(start("An interrupted question.", passage)).rejects.toThrow("could not be started");
  reject.mockRestore();
  const [conversationId] = await storage.conversationIds(sourceId);
  if (conversationId === undefined) throw new Error("Expected the interrupted passage log.");
  const creatorLog = join(recordFolder(conversationId), `${installation.writerId}.jsonl`);
  expect(await readFile(creatorLog, "utf8")).not.toContain('"kind":"anchored"');

  installation = await Installation.open(folder);
  storage = new FileStorage(installation.settings.library, installation.writerId);
  await createService();
  const recovered = await library.conversation(sourceId, conversationId);
  expect(recovered?.summary.passagePending).toBeUndefined();
  expect(recovered?.summary.passageUnavailable).toBeUndefined();
  agent.script([fauxAssistantMessage("A reply after recovery.")]);
  expect(await send(conversationId, "Can we continue?")).toMatchObject({ status: 200 });
  await parts.conversations.settled();
  expect(await get(conversationId)).toMatchObject({
    status: 200,
    body: {
      messages: [
        { text: "An interrupted question." },
        { text: "Can we continue?" },
        { text: "A reply after recovery." },
      ],
    },
  });
  expect(await storage.readRecords(sourceId)).not.toContainEqual(
    expect.objectContaining({ kind: "conversationDeleted", conversationId }),
  );
});

it("lets an in-progress passage start finish after a concurrent read", async () => {
  agent.script([fauxAssistantMessage("An anchored answer.")]);
  const entered = hold();
  const resume = hold();
  const commit = parts.documents.commit.bind(parts.documents);
  vi.spyOn(parts.documents, "commit").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await resume.promise;
    return commit(...args);
  });
  const starting = start("A passage question still being anchored.", passage);
  try {
    await entered.promise;
    expect(await library.conversations(sourceId)).toEqual([]);
  } finally {
    resume.resolve();
  }
  const { conversationId } = await starting;
  await parts.conversations.settled();
  expect(await get(conversationId)).toMatchObject({
    status: 200,
    body: {
      messages: [
        { text: "A passage question still being anchored." },
        { text: "An anchored answer." },
      ],
    },
  });
});

it("refuses a peer reply until the creator records that the passage is anchored", async () => {
  agent.script([fauxAssistantMessage("Creator answer."), fauxAssistantMessage("Peer answer.")]);
  const peer = await openPeer();
  const anchoring = hold();
  const resume = hold();
  const append = storage.appendConversation.bind(storage);
  vi.spyOn(storage, "appendConversation").mockImplementation(async (...args) => {
    if (args[2].some(({ kind }) => kind === "anchored")) {
      anchoring.resolve();
      await resume.promise;
    }
    return append(...args);
  });
  const list = () => peer.handlers.listConversations({ sourceId }, null);
  const starting = start("A passage question.", passage);
  try {
    await Promise.race([anchoring.promise, starting]);
    const [conversationId] = await storage.conversationIds(sourceId);
    if (!conversationId) throw new Error("Expected the pending passage conversation.");
    expect(await library.conversations(sourceId)).toEqual([]);
    const params = { sourceId, conversationId };
    const directory = recordFolder(conversationId);
    const creatorLog = join(directory, `${installation.writerId}.jsonl`);
    const original = await readFile(creatorLog, "utf8");

    expect(await list()).toMatchObject({
      status: 200,
      body: { conversations: [{ id: conversationId, scope: "passage", passagePending: true }] },
    });
    expect(await peer.handlers.getConversation(params, null)).toMatchObject({
      status: 200,
      body: { messages: [{ text: "A passage question." }] },
    });
    expect(
      await peer.handlers.sendConversationMessage(params, { versionId, message: "Too early." }),
    ).toEqual({ status: 409, body: { error: "busy" } });
    expect(await readdir(directory)).toEqual([`${installation.writerId}.jsonl`]);
    expect(await readFile(creatorLog, "utf8")).toBe(original);
    expect(agent.calls()).toBe(0);
  } finally {
    resume.resolve();
    await starting;
  }

  const { conversationId } = await starting;
  const params = { sourceId, conversationId };
  await parts.conversations.settled();
  const anchored = await list();
  if (anchored.status !== 200) throw new Error("Expected the anchored passage conversation.");
  expect(anchored.body?.conversations[0]?.passagePending).toBeUndefined();
  expect(
    await peer.handlers.sendConversationMessage(params, { versionId, message: "Ready now." }),
  ).toMatchObject({ status: 200 });
  await peer.parts.conversations.settled();
  expect(await peer.handlers.getConversation(params, null)).toMatchObject({
    status: 200,
    body: {
      messages: [
        { text: "A passage question." },
        { text: "Creator answer." },
        { text: "Ready now." },
        { text: "Peer answer." },
      ],
    },
  });
});

it("keeps a legacy local passage conversation whose patch is not visible", async () => {
  const conversationId = randomUUID();
  await library.recordConversation(sourceId, conversationId, [
    { kind: "started", scope: "passage", patchId: randomUUID() },
    { kind: "message", id: randomUUID(), role: "reader", text: "A legacy passage question." },
  ]);
  expect(await get(conversationId)).toMatchObject({
    status: 200,
    body: { passageUnavailable: true, messages: [{ text: "A legacy passage question." }] },
  });
});

it("keeps an answered passage when a pruned writer log arrives before its successor", async () => {
  agent.script([fauxAssistantMessage("The original answer.")]);
  const { conversationId } = await start("The original question.", passage);
  await parts.conversations.settled();
  const patch = (await library.loadLayer(sourceId, versionId)).patches[0];
  if (patch?.operation !== "conversation") throw new Error("Expected the passage patch.");
  const first = await openPeer();
  const second = await openPeer(await Installation.open(join(folder, "second-peer")));
  const setEnabled = async (parts: Parts, enabled: boolean) => {
    const previous = (await parts.documents.current(sourceId))?.layer.patches[0];
    if (previous?.operation !== "conversation") throw new Error("Expected the passage patch.");
    return parts.documents.submit(sourceId, {
      versionId,
      transactionId: randomUUID(),
      transaction: {
        operations: [{ type: "replace", patch: { ...previous, enabled }, expected: previous }],
      },
    });
  };
  expect((await setEnabled(first.parts, false)).status).toBe(200);
  expect((await library.loadLayer(sourceId, versionId)).patches[0]?.enabled).toBe(false);
  expect((await setEnabled(second.parts, true)).status).toBe(200);
  expect((await first.library.loadLayer(sourceId, versionId)).patches[0]?.enabled).toBe(true);
  const successor = join(
    installation.settings.library,
    "sources",
    sourceId,
    "records",
    `${second.peer.writerId}.jsonl`,
  );
  const undelivered = join(folder, "undelivered.jsonl");
  await rename(successor, undelivered);
  expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
  expect(await get(conversationId)).toMatchObject({
    status: 200,
    body: {
      passageUnavailable: true,
      messages: [{ text: "The original question." }, { text: "The original answer." }],
    },
  });
  const list = () => createHandlers(parts).listConversations({ sourceId }, null);
  expect(await list()).toMatchObject({
    body: { conversations: [{ id: conversationId, passageUnavailable: true, messageCount: 2 }] },
  });
  await rename(undelivered, successor);
  const restored = await list();
  if (restored.status !== 200) throw new Error("Expected the restored list.");
  expect(restored.body?.conversations).toMatchObject([{ id: conversationId, messageCount: 2 }]);
  expect(restored.body?.conversations[0]).not.toHaveProperty("passageUnavailable");
});

it("shows a passage conversation when its records arrive after its patch", async () => {
  agent.script([fauxAssistantMessage("A synced answer.")]);
  const { conversationId } = await start("A synced question.", passage);
  await parts.conversations.settled();
  const directory = recordFolder(conversationId);
  const pending = join(folder, "conversation");
  await rename(directory, pending);
  await createService();
  const list = () => createHandlers(parts).listConversations({ sourceId }, null);
  expect(await list()).toEqual({ status: 200, body: { conversations: [] } });
  expect((await library.loadLayer(sourceId, versionId)).patches).toMatchObject([
    { operation: "conversation", conversationId },
  ]);
  await rename(pending, directory);
  expect(await list()).toMatchObject({
    status: 200,
    body: { conversations: [{ id: conversationId, scope: "passage", messageCount: 2 }] },
  });
});

it("erases a passage's records when its externally removed patch is next opened", async () => {
  agent.script([fauxAssistantMessage("It is a metal.")]);
  const { conversationId } = await start("What is this substance?", passage);
  await parts.conversations.settled();
  const patch = (await library.loadLayer(sourceId, versionId)).patches[0];
  if (patch === undefined) throw new Error("Expected a conversation patch.");
  const writer = "writer0002";
  await new FileStorage(installation.settings.library, writer).appendRecord(sourceId, {
    kind: "patches",
    versionId,
    writer,
    time: Date.now() + 100,
    counter: 0,
    states: [{ patchId: patch.id, patch: null, erase: true }],
  });
  const handlers = createHandlers(parts);
  expect((await handlers.document({ sourceId }, null)).status).toBe(200);
  expect(await handlers.listConversations({ sourceId }, null)).toEqual({
    status: 200,
    body: { conversations: [] },
  });
  await expect(readdir(recordFolder(conversationId))).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["operation", "patch"] as const)(
  "seeds a passage with the agent's result from a %s",
  async (kind) => {
    const handlers = createHandlers(parts);
    const seedText = "This metal is liquid at room temperature.";
    const prompts: string[] = [];
    agent.script([
      fauxAssistantMessage(seedText),
      (context) => {
        prompts.push(JSON.stringify(context.messages));
        return fauxAssistantMessage("It is useful in thermometers.");
      },
    ]);
    const operation = await handlers.startOperation(
      { sourceId },
      {
        versionId,
        transactionId: "seed-operation",
        action: kind === "operation" ? "meaning" : "background",
        readerLanguage: "en",
        selection: { kind: "word", anchor: passage.anchor, text: "Mercury" },
      },
    );
    if (operation.status !== 200 || operation.body === null)
      throw new Error("Expected an agent result.");
    await parts.operations.settled();
    const seed: ConversationSeed =
      kind === "operation"
        ? { kind, operationId: operation.body.operationId }
        : { kind, patchId: (await library.loadLayer(sourceId, versionId)).patches[0]?.id ?? "" };
    const result = await handlers.startConversation(
      { sourceId },
      {
        versionId,
        scope: passage,
        seed,
        message: "What can it do?",
      },
    );
    if (result.status !== 200 || result.body === null)
      throw new Error("Expected a seeded conversation.");
    await parts.conversations.settled();
    expect(prompts[0]).toContain(seedText);
    expect(await get(result.body.conversationId)).toMatchObject({
      body: {
        messages: [
          { role: "agent", text: seedText },
          { role: "reader", text: "What can it do?" },
          { role: "agent", text: "It is useful in thermometers." },
        ],
      },
    });
  },
);

it("preserves the reader's message and redacts the credential when the provider fails", async () => {
  agent.script([
    fauxAssistantMessage("", {
      stopReason: "error",
      errorMessage: `The provider refused ${SCRIPTED_KEY}.`,
    }),
  ]);
  const { conversationId, messageId } = await start("What is this substance?");
  await parts.conversations.settled();
  expect(ended(messageId)).toEqual({
    kind: "failed",
    reason: "provider",
    message: "The provider refused [credential].",
  });
  expect(await get(conversationId)).toMatchObject({
    body: { messages: [{ role: "reader", text: "What is this substance?" }] },
  });
});

it("bounds fiction context and tools to the reading position on every turn", async () => {
  await library.setFiction(sourceId, true);
  const prompts: string[] = [];
  agent.script([
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage(fauxToolCall("search", { phrase: "Mira" }), {
        stopReason: "toolUse",
      });
    },
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("The earlier chapters do not mention Mira.");
    },
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("Mira leaves the city.");
    },
  ]);
  const handlers = createHandlers(parts);
  const result = await handlers.startConversation(
    { sourceId },
    {
      versionId,
      scope: global,
      message: "What has Mira done?",
      position: { chapterId: "current", blockId: "present", offset: 0 },
    },
  );
  if (result.status !== 200 || result.body === null)
    throw new Error("Expected a global conversation.");
  await parts.conversations.settled();
  expect(prompts[0]).not.toContain("Future events");
  expect(prompts[1]).toContain('No block contains \\"Mira\\"');
  await handlers.sendConversationMessage(
    { sourceId, conversationId: result.body.conversationId },
    {
      versionId,
      message: "And what about this passage?",
      position: { chapterId: "later", blockId: "spoiler", offset: 0 },
    },
  );
  await parts.conversations.settled();
  expect(prompts[2]).toContain("[spoiler] The character Mira leaves the city.");
});

it("queues one reply, refuses a second waiting reply, and keeps the cancelled reader message", async () => {
  let release: (() => void) | undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  agent.script([
    async () => {
      await hold;
      return fauxAssistantMessage("Discarded answer.");
    },
    fauxAssistantMessage("Queued answer."),
  ]);
  const { conversationId, messageId } = await start("First question.");
  await vi.waitFor(() => {
    expect(agent.calls()).toBe(1);
  });
  const queued = await send(conversationId, "Queued question.");
  expect(queued.status).toBe(200);
  expect(await send(conversationId, "Another question.")).toEqual({
    status: 409,
    body: { error: "busy" },
  });
  expect(await createHandlers(parts).cancelConversation({ conversationId }, null)).toEqual({
    status: 204,
  });
  release?.();
  await parts.conversations.settled();
  expect(ended(messageId)).toEqual({ kind: "cancelled" });
  expect(await get(conversationId)).toMatchObject({
    body: {
      messages: [
        { role: "reader", text: "First question." },
        { role: "reader", text: "Queued question." },
        { role: "agent", text: "Queued answer." },
      ],
    },
  });
});

it("stores a queued reply before acknowledging it and restores it unanswered", async () => {
  const held = hold();
  agent.script([
    async () => {
      await held.promise;
      return fauxAssistantMessage("Unfinished answer.");
    },
  ]);
  const previous = parts.conversations;
  const { conversationId, messageId } = await start("First question.");
  try {
    await vi.waitFor(() => {
      expect(agent.calls()).toBe(1);
    });
    const queued = await send(conversationId, "Stored reply.");
    if (queued.status !== 200 || queued.body === null) throw new Error("Expected a queued reply.");
    const reopenedLibrary = new Library({ storage, installation, clock: new HybridClock() });
    const restarted = await createScriptedAgent({});
    const restartedParts = createParts(reopenedLibrary, installation, () => undefined, restarted);
    const handlers = createHandlers(restartedParts);
    expect(await handlers.getConversation({ sourceId, conversationId }, null)).toMatchObject({
      status: 200,
      body: {
        messages: [
          { role: "reader", text: "First question.", answerId: messageId },
          { role: "reader", text: "Stored reply.", answerId: queued.body.messageId },
        ],
      },
    });
    expect(restarted.calls()).toBe(0);
    previous.cancelAll();
    held.resolve();
    await previous.settled();
    let prompt = "";
    restarted.script([
      (context) => {
        prompt = JSON.stringify(context.messages);
        return fauxAssistantMessage("A fresh answer.");
      },
    ]);
    expect(
      (
        await handlers.sendConversationMessage(
          { sourceId, conversationId },
          { versionId, message: "Try a fresh question." },
        )
      ).status,
    ).toBe(200);
    await restartedParts.conversations.settled();
    expect(prompt.match(/Stored reply\./gu)).toHaveLength(1);
    expect(await handlers.getConversation({ sourceId, conversationId }, null)).toMatchObject({
      body: {
        messages: [
          { text: "First question." },
          { text: "Stored reply." },
          { text: "Try a fresh question." },
          { text: "A fresh answer." },
        ],
      },
    });
    restartedParts.conversations.cancelAll();
  } finally {
    held.resolve();
  }
});

it("orders queued and synced messages around their own answers and restores the merged history", async () => {
  const held = hold();
  let nextPrompt = "";
  agent.script([
    async () => {
      await held.promise;
      return fauxAssistantMessage("First answer.");
    },
    (context) => {
      nextPrompt = JSON.stringify(context.messages);
      return fauxAssistantMessage("Queued answer.");
    },
  ]);
  const { conversationId } = await start("First question.");
  try {
    await vi.waitFor(() => {
      expect(agent.calls()).toBe(1);
    });
    const writer = "writer0002";
    await new FileStorage(installation.settings.library, writer).appendConversation(
      sourceId,
      conversationId,
      [
        {
          kind: "message",
          role: "reader",
          id: "synced",
          text: "A synced question.",
          writer,
          time: Date.now() + 100,
          counter: 0,
        },
      ],
    );
    expect(await get(conversationId)).toMatchObject({
      body: { messages: [{ text: "First question." }, { text: "A synced question." }] },
    });
    expect((await send(conversationId, "Queued question.")).status).toBe(200);
  } finally {
    held.resolve();
  }
  await parts.conversations.settled();
  expect(nextPrompt).toMatch(/First question.*First answer.*A synced question.*Queued question/su);
  expect(await get(conversationId)).toMatchObject({
    body: {
      messages: [
        { text: "First question." },
        { text: "First answer." },
        { text: "A synced question." },
        { text: "Queued question." },
        { text: "Queued answer." },
      ],
    },
  });
});

it.each(["local", "foreign"] as const)(
  "cancels every acknowledged answer exactly once on %s deletion",
  async (mode) => {
    const held = hold();
    agent.script([
      async () => {
        await held.promise;
        return fauxAssistantMessage(
          [
            fauxToolCall("highlight", { blockId: "present", quote: "Mercury" }),
            fauxToolCall("jump_to_location", { blockId: "present" }),
          ],
          { stopReason: "toolUse" },
        );
      },
    ]);
    const { conversationId, messageId } = await start("First question.");
    try {
      await vi.waitFor(() => {
        expect(agent.calls()).toBe(1);
      });
      const queued = await send(conversationId, "Queued question.");
      if (queued.status !== 200 || queued.body === null)
        throw new Error("Expected the queued reply.");
      const before = events.length;
      if (mode === "local") {
        expect(
          await createHandlers(parts).deleteConversation({ sourceId, conversationId }, null),
        ).toEqual({ status: 204 });
      } else {
        const writer = "writer0002";
        await new FileStorage(installation.settings.library, writer).eraseConversation(
          sourceId,
          conversationId,
          {
            kind: "deleted",
            writer,
            time: Date.now() + 100,
            counter: 0,
          },
        );
      }
      expect(await get(conversationId)).toMatchObject({ status: 404 });
      expect(await get(conversationId)).toMatchObject({ status: 404 });
      expect(await createHandlers(parts).listConversations({ sourceId }, null)).toEqual({
        status: 200,
        body: { conversations: [] },
      });
      const deletionEvents = events.slice(before);
      expect(deletionEvents.filter(({ type }) => type === "conversationChanged")).toEqual([
        { type: "conversationChanged", sourceId, conversationId },
      ]);
      const terminal = [messageId, queued.body.messageId].map((messageId) => ({
        type: "conversationEnded",
        conversationId,
        messageId,
        outcome: { kind: "cancelled" },
      }));
      expect(deletionEvents.filter(({ type }) => type === "conversationEnded")).toEqual(terminal);
      const replayed: ServerMessage[] = [];
      parts.conversations.replay(sourceId, (event) => replayed.push(event));
      expect(replayed).toEqual([]);
      held.resolve();
      await parts.conversations.settled();
      expect(events.filter(({ type }) => type === "conversationEnded")).toEqual(terminal);
    } finally {
      held.resolve();
    }
    expect(agent.calls()).toBe(1);
    expect(events.some(({ type }) => type === "conversationOutput" || type === "navigate")).toBe(
      false,
    );
    expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
  },
);

it.each([
  "another conversation",
  "reader patches",
  "a failed detail read",
  "a failed erasure",
] as const)(
  "cancels the conversation named by a deletion observed while reading %s",
  async (read) => {
    agent.script([fauxAssistantMessage("Another answer.")]);
    const other = await start("Another question.");
    await parts.conversations.settled();
    const response = hold();
    agent.script([
      async () => {
        await response.promise;
        return fauxAssistantMessage("Answer after deletion.");
      },
    ]);
    const { conversationId, messageId } = await start("A question in progress.");
    const writer = "writer0002";
    const peer = new FileStorage(installation.settings.library, writer);
    const stamp = { writer, time: Date.now() + 100, counter: 0 };
    const directory = recordFolder(conversationId);
    const unsynced = join(folder, "unsynced-conversation");
    try {
      await vi.waitFor(() => {
        expect(agent.calls()).toBe(2);
      });
      const queued = await send(conversationId, "A question waiting.");
      if (queued.status !== 200 || queued.body === null)
        throw new Error("Expected a queued reply.");
      const before = events.length;
      if (read === "a failed detail read") {
        await peer.eraseConversation(sourceId, conversationId, { kind: "deleted", ...stamp });
        const failure = new Error("The source records are unavailable.");
        const sourceRecords = vi.spyOn(storage, "readRecords").mockRejectedValueOnce(failure);
        await expect(get(conversationId)).rejects.toThrow(failure);
        sourceRecords.mockRestore();
      } else {
        await peer.appendRecord(sourceId, {
          kind: "conversationDeleted",
          conversationId,
          ...stamp,
        });
        if (read === "another conversation") {
          expect(await get(other.conversationId)).toMatchObject({ status: 200 });
        } else if (read === "reader patches") {
          await rename(directory, unsynced);
          await library.readerPatches(sourceId);
        } else {
          const failure = new Error("The conversation log could not be erased.");
          const erase = vi.spyOn(storage, "eraseConversation").mockRejectedValueOnce(failure);
          await expect(library.readerPatches(sourceId)).rejects.toThrow(failure);
          erase.mockRestore();
        }
      }
      const terminal = [messageId, queued.body.messageId].map((messageId) => ({
        type: "conversationEnded",
        conversationId,
        messageId,
        outcome: { kind: "cancelled" },
      }));
      expect(events.slice(before)).toEqual([
        ...terminal,
        { type: "conversationChanged", sourceId, conversationId },
      ]);
      expect(parts.conversations.cancel(conversationId)).toMatchObject({ status: 404 });
      if (read === "reader patches") await rename(unsynced, directory);
      expect(await get(conversationId)).toMatchObject({ status: 404 });
      await expect(readdir(directory)).rejects.toMatchObject({ code: "ENOENT" });
      response.resolve();
      await parts.conversations.settled();
      expect(events.slice(before)).toEqual([
        ...terminal,
        { type: "conversationChanged", sourceId, conversationId },
      ]);
      expect(agent.calls()).toBe(2);
    } finally {
      response.resolve();
    }
  },
);

it.each(["completes", "fails"] as const)(
  "rejects an idle reply if a read-only request observes deletion before preparation %s",
  async (preparation) => {
    agent.script([fauxAssistantMessage("An answer before deletion.")]);
    const { conversationId } = await start("An idle conversation.");
    await parts.conversations.settled();
    const entered = hold();
    const resume = hold();
    const flagged = library.flagged.bind(library);
    const prepare = vi.spyOn(library, "flagged").mockImplementationOnce(async (...args) => {
      const result = await flagged(...args);
      entered.resolve();
      await resume.promise;
      if (preparation === "fails") throw new Error("Could not finish loading the source.");
      return result;
    });
    const append = vi.spyOn(storage, "appendConversation");
    const erase = vi.spyOn(storage, "eraseConversation");
    const filename = join(recordFolder(conversationId), `${installation.writerId}.jsonl`);
    const transcript = await readFile(filename, "utf8");
    const staged = "pending.png";
    await storage.stageFetched(sourceId, staged, new Uint8Array([1, 2, 3]));
    const reply = createHandlers(parts).sendConversationMessage(
      { sourceId, conversationId },
      {
        versionId,
        message: "This reply must stay off disk.",
        position: { chapterId: "current", blockId: "present", offset: 0 },
      },
    );
    try {
      await entered.promise;
      const writer = "writer0002";
      await new FileStorage(installation.settings.library, writer).appendRecord(sourceId, {
        kind: "conversationDeleted",
        conversationId,
        writer,
        time: Date.now() + 100,
        counter: 0,
      });
      const before = events.length;
      const writeSource = vi.spyOn(storage, "appendRecord");
      expect(await library.fetched(sourceId, installation.writerId, staged)).toBeUndefined();
      expect(events.slice(before)).toEqual([
        { type: "conversationChanged", sourceId, conversationId },
      ]);
      expect(await readFile(filename, "utf8")).toBe(transcript);
      expect(writeSource).not.toHaveBeenCalled();
      expect(erase).not.toHaveBeenCalled();
      resume.resolve();
      expect(await reply).toEqual({ status: 404, body: { error: "notFound" } });
      expect(append).not.toHaveBeenCalled();
      expect(await readFile(filename, "utf8")).toBe(transcript);
      expect(agent.calls()).toBe(1);
      expect(events.slice(before)).toEqual([
        { type: "conversationChanged", sourceId, conversationId },
      ]);
    } finally {
      resume.resolve();
      await reply;
      prepare.mockRestore();
    }
  },
);

it("rejects noncanonical conversation IDs at the HTTP boundary and skips invalid folders", async () => {
  const held = hold();
  const secret = "0123456789abcdef".repeat(4);
  const transport = await startTransport({
    secret,
    webRoot: folder,
    log: (message) => logs.push(message),
    handlers: () => createHandlers(parts),
    asset: () => Promise.resolve(undefined),
    fetched: () => Promise.resolve(undefined),
  });
  const request = (path: string, method: string, body?: object) =>
    fetch(`http://127.0.0.1:${String(transport.port)}/api/${path}`, {
      method,
      headers: { Cookie: `interleaf_secret=${secret}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  try {
    agent.script([
      async () => {
        await held.promise;
        return fauxAssistantMessage("A waiting answer.");
      },
    ]);
    const { conversationId, messageId } = await start("A running question.", passage);
    const invalidFolder = recordFolder("Invalid-conversation");
    await mkdir(invalidFolder);
    const logName = `${installation.writerId}.jsonl`;
    await copyFile(join(recordFolder(conversationId), logName), join(invalidFolder, logName));
    const collection = `sources/${sourceId}/conversations`;
    const uppercase = conversationId.toUpperCase();
    const invalid = `${collection}/${uppercase}`;
    expect((await request(invalid, "GET")).status).toBe(400);
    expect(
      (await request(`${invalid}/messages`, "POST", { versionId, message: "Another question." }))
        .status,
    ).toBe(400);
    expect((await request(`conversations/${uppercase}/cancel`, "POST")).status).toBe(400);
    expect(
      (await request(`${invalid}/messages/${messageId}/allow`, "POST", { itemId: "blocked" }))
        .status,
    ).toBe(400);
    expect((await request(invalid, "DELETE")).status).toBe(400);
    const list = await request(collection, "GET");
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ conversations: [{ id: conversationId }] });
    const exact = await request(`${collection}/${conversationId}`, "GET");
    expect(exact.status).toBe(200);
    expect(await exact.json()).toMatchObject({ id: conversationId, running: { messageId } });
  } finally {
    held.resolve();
    await transport.close();
  }
});

it("replays an answer from offset zero to a subscriber that arrives during the stream", async () => {
  await createService({ tokensPerSecond: 40 });
  const text =
    "I can show you the first passage after a short explanation of the context surrounding this term.";
  agent.script([fauxAssistantMessage(text)]);
  const { conversationId, messageId } = await start("Can you explain this term?");
  await vi.waitFor(() => {
    expect(events.some((event) => event.type === "conversationOutput")).toBe(true);
  });
  const replayed: ServerMessage[] = [];
  const deliver = (event: ServerMessage) => {
    replayed.push(event);
  };
  await createHandlers(parts).subscribeLayer({ type: "subscribeLayer", sourceId }, deliver, {
    id: 1,
    deliver,
  });
  const first = replayed.find((event) => event.type === "conversationOutput");
  expect(first).toMatchObject({ conversationId, messageId, offset: 0 });
  if (first?.type !== "conversationOutput") throw new Error("Missing replayed conversation text.");
  expect(text.startsWith(first.text)).toBe(true);
  await parts.conversations.settled();
  expect(ended(messageId)).toMatchObject({ kind: "answered", message: { text } });
});

it("keeps the compaction summary and continues after compaction and restart", async () => {
  await createService({ contextWindow: 1024 });
  const summary = "Summary of the reader's first question about the early chapter.";
  const prompts: string[] = [];
  let count = 0;
  const answer: Parameters<ScriptedAgent["script"]>[0][number] = (context) => {
    const request = JSON.stringify(context.messages);
    if (request.includes("conversation to summarize") || request.includes("<previous-summary>")) {
      return fauxAssistantMessage(summary);
    }
    prompts.push(request);
    return fauxAssistantMessage(`Reading answer ${String(++count)}.`);
  };
  agent.script(Array.from({ length: 12 }, () => answer));
  const { conversationId } = await start(`First question. ${"details ".repeat(150)}`);
  await parts.conversations.settled();
  await send(conversationId, `Second question. ${"more details ".repeat(160)}`);
  await parts.conversations.settled();
  const stored = await library.conversation(sourceId, conversationId);
  expect(stored?.messages[0]).toMatchObject({ compacted: true });
  expect(stored?.history[0]).toMatchObject({ role: "summary", text: summary });
  const writer = "writer0002";
  await new FileStorage(installation.settings.library, writer).appendConversation(
    sourceId,
    conversationId,
    [
      {
        kind: "message",
        role: "reader",
        id: "synced",
        text: "An earlier synced message.",
        writer,
        time: 1,
        counter: 0,
      },
    ],
  );
  const merged = await get(conversationId);
  if (merged.status !== 200) throw new Error("Expected the merged conversation.");
  expect(merged.body?.messages.find(({ id }) => id === "synced")).toEqual({
    id: "synced",
    role: "reader",
    text: "An earlier synced message.",
    createdAt: 1,
  });
  await send(conversationId, "Continue after compaction.");
  await parts.conversations.settled();
  expect(prompts.at(-1)).toContain(summary);
  expect(prompts.at(-1)).toContain("An earlier synced message.");
  parts.conversations.cancelAll();
  await createService({ contextWindow: 1024 });
  agent.script(Array.from({ length: 6 }, () => answer));
  await send(conversationId, "Continue after restarting.");
  await parts.conversations.settled();
  expect(prompts.at(-1)).toContain(summary);
  expect(prompts.at(-1)).toContain("Continue after compaction.");
  const usage = JSON.parse(
    `[${(await readFile(join(installation.settings.library, "usage", `${installation.writerId}.jsonl`), "utf8")).trim().split("\n").join(",")}]`,
  ) as { operation: string }[];
  expect(usage.map(({ operation }) => operation)).toContain("compaction");
});

it("uses the actual selection kind and cites an earlier compatible whole-word occurrence", async () => {
  const prompts: string[] = [];
  const handlers = createHandlers(parts);
  const run = (action: "meaning" | "translation") =>
    handlers.startOperation(
      { sourceId },
      {
        versionId,
        transactionId: "operation",
        action,
        language: "en",
        readerLanguage: "en",
        selection: { kind: "code", anchor: passage.anchor, text: "Mercury" },
      },
    );
  expect(await run("translation")).toEqual({ status: 422, body: { error: "actionNotOffered" } });
  expect(agent.calls()).toBe(0);
  agent.script([
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage(
        "See [the introduction](#definition) and [the missing passage](#missing).",
      );
    },
  ]);
  expect((await run("meaning")).status).toBe(200);
  await parts.operations.settled();
  const lineage = /<earlier-occurrences>(.*?)<\/earlier-occurrences>/su.exec(prompts[0] ?? "")?.[1];
  expect(lineage).toContain("[definition] ＭＥＲＣＵＲＹ");
  expect(lineage).not.toContain("[similar]");
  expect(events.find((event) => event.type === "operationEnded")).toMatchObject({
    outcome: {
      kind: "popover",
      body: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            { type: "link", target: { kind: "location", blockId: "definition" } },
            { type: "text", text: " and the missing passage." },
          ],
        },
      ],
    },
  });
});

it("protects prior conversation text across sources and allows an item in a stored answer", async () => {
  await writeSource(otherSource);
  const readerWords = "vermilion silver reservoir";
  const agentWords = "The alabaster vista remained visible after sunset";
  agent.script([fauxAssistantMessage(agentWords)]);
  await createHandlers(parts).startConversation(
    { sourceId: otherSource },
    { versionId, scope: global, message: readerWords },
  );
  await parts.conversations.settled();
  const carried = [
    ["plain", (s: string) => s.replaceAll(" ", "")],
    ["percent", (s: string) => s.replace(/./gu, (c) => `%${c.charCodeAt(0).toString(16)}`)],
    ["base64", (s: string) => Buffer.from(s).toString("base64url")],
    ["hex", (s: string) => Buffer.from(s).toString("hex")],
  ] as const;
  const allowedAddress = "https://example.com/reference";
  agent.script([
    fauxAssistantMessage(
      [
        ...carried.flatMap(([encoding, encode]) =>
          [readerWords, agentWords].map(
            (words) => `[${encoding}](https://example.org/lookup?ref=${encode(words)})`,
          ),
        ),
        `[reference](${allowedAddress})`,
      ].join("\n\n"),
    ),
  ]);
  const { conversationId, messageId } = await start(`Please include ${allowedAddress}`);
  await parts.conversations.settled();
  const outcome = ended(messageId);
  if (outcome?.kind !== "answered") throw new Error(`Missing answer: ${JSON.stringify(outcome)}`);
  const links = outcome.message.body.flatMap((block) =>
    block.type === "paragraph"
      ? block.content.flatMap((inline) =>
          inline.type === "link" && inline.target.kind === "external" ? [inline.target] : [],
        )
      : [],
  );
  expect(links.map((link) => link.blocked?.reason)).toEqual([
    ...carried.flatMap(([encoding]) =>
      [0, 1].map(() => ({ by: "policy", material: "conversation", encoding })),
    ),
    undefined,
  ]);
  const itemId = links[0]?.blocked?.id;
  if (itemId === undefined) throw new Error("Expected an item blocked by policy.");
  expect(
    await createHandlers(parts).allowConversationItem(
      { sourceId, conversationId, messageId },
      { itemId },
    ),
  ).toMatchObject({ status: 200 });
  const saved = await get(conversationId);
  expect(JSON.stringify(saved)).not.toContain(itemId);
  expect(agent.calls()).toBe(2);
});

it("delivers navigation to the sender and answer events to the source's subscribers", async () => {
  await writeSource(otherSource);
  const secret = "0123456789abcdef".repeat(4);
  const Cookie = `interleaf_secret=${secret}`;
  let servedParts: Parts | undefined;
  const transport = await startTransport({
    secret,
    webRoot: folder,
    log: (message) => logs.push(message),
    handlers: (broadcast, sendToWindow) => {
      servedParts = createParts(library, installation, broadcast, agent, { sendToWindow });
      return createHandlers(servedParts);
    },
    asset: () => Promise.resolve(undefined),
    fetched: () => Promise.resolve(undefined),
  });
  const address = `127.0.0.1:${String(transport.port)}`;
  const sockets: WebSocket[] = [];
  const connect = async (clientId: string, subscribe: boolean) => {
    const messages: ServerMessage[] = [];
    const socket = new WebSocket(`ws://${address}/events?${CLIENT_ID_QUERY}=${clientId}`, {
      headers: { Cookie },
    });
    sockets.push(socket);
    socket.on("message", (message: Buffer) =>
      messages.push(JSON.parse(message.toString("utf8")) as ServerMessage),
    );
    await vi.waitFor(() => {
      expect(messages[0]?.type).toBe("hello");
    });
    if (subscribe) {
      socket.send(JSON.stringify({ type: "subscribeLayer", sourceId }));
      await vi.waitFor(() => {
        expect(messages[1]?.type).toBe("layerSnapshot");
      });
    }
    return { socket, messages };
  };
  try {
    const sender = await connect("sender", true);
    const subscriber = await connect("subscriber", true);
    const unrelated = await connect("unrelated", false);
    agent.script([
      fauxAssistantMessage(
        [
          fauxToolCall("show_location", { blockId: "definition" }),
          fauxToolCall("jump_to_location", { blockId: "present" }),
          fauxToolCall("show_location", { blockId: "missing" }),
          fauxToolCall("show_popover", { ...passage.anchor, markdown: "A temporary note." }),
        ],
        { stopReason: "toolUse" },
      ),
      (context) => {
        expect(JSON.stringify(context.messages)).toContain("Nearby heading IDs: heading");
        expect(JSON.stringify(context.messages)).toContain("Shown.");
        return fauxAssistantMessage("See [the definition](#definition).");
      },
    ]);
    const post = (clientId: string) =>
      fetch(`http://${address}/api/sources/${sourceId}/conversations`, {
        method: "POST",
        headers: { Cookie, "Content-Type": "application/json", [CLIENT_ID_HEADER]: clientId },
        body: JSON.stringify({ versionId, scope: global, message: "Show me the definition." }),
      });
    expect((await post("bad id")).status).toBe(400);
    const response = await post("sender");
    expect(response.status).toBe(200);
    const ids = (await response.json()) as { conversationId: string; messageId: string };
    await servedParts?.conversations.settled();
    unrelated.socket.send(JSON.stringify({ type: "ping", id: "barrier" }));
    await vi.waitFor(() => {
      for (const view of [sender, subscriber]) {
        expect(view.messages.find((event) => event.type === "conversationEnded")).toMatchObject({
          type: "conversationEnded",
          ...ids,
          outcome: { kind: "answered" },
        });
        expect(view.messages).toContainEqual(
          expect.objectContaining({ type: "conversationOutput", ...ids }),
        );
      }
      expect(unrelated.messages.at(-1)).toEqual({ type: "pong", id: "barrier" });
    });
    expect(sender.messages.filter(({ type }) => type === "navigate")).toEqual([
      { type: "navigate", ...ids, sourceId, kind: "preview", target: { blockId: "definition" } },
      { type: "navigate", ...ids, sourceId, kind: "jump", target: { blockId: "present" } },
    ]);
    expect(subscriber.messages.some(({ type }) => type === "navigate")).toBe(false);
    expect(unrelated.messages.map(({ type }) => type)).toEqual(["hello", "pong"]);
    const popover = sender.messages.find((event) => event.type === "conversationPopover");
    expect(popover).toMatchObject({ sourceId, anchor: passage.anchor });
    if (popover?.type !== "conversationPopover")
      throw new Error("Expected a conversation popover.");
    expect(subscriber.messages.some(({ type }) => type === "conversationPopover")).toBe(false);
    const pin = await createHandlers(servedParts ?? parts).pinPopover(
      { operationId: popover.operationId },
      { transactionId: "pin-conversation-tool" },
    );
    expect(pin.status).toBe(200);
    expect((await library.loadLayer(sourceId, versionId)).patches).toMatchObject([
      { operation: "popover", pinned: true, trigger: { kind: "conversation" } },
    ]);

    const moving = hold();
    agent.script([
      async () => {
        await moving.promise;
        return fauxAssistantMessage(
          [
            fauxToolCall("jump_to_location", { blockId: "present" }),
            fauxToolCall("show_popover", { ...passage.anchor, markdown: "An undeliverable note." }),
          ],
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        const results = context.messages.filter((message) => message.role === "toolResult");
        expect(results).toHaveLength(2);
        expect(results.every((result) => result.isError)).toBe(true);
        return fauxAssistantMessage("See [the passage](#present).");
      },
    ]);
    let switchedIds: { messageId: string };
    try {
      const switched = await post("sender");
      expect(switched.status).toBe(200);
      switchedIds = (await switched.json()) as { messageId: string };
      await vi.waitFor(() => {
        expect(agent.calls()).toBe(3);
      });
      sender.socket.send(JSON.stringify({ type: "unsubscribeLayer", sourceId }));
      sender.socket.send(JSON.stringify({ type: "subscribeLayer", sourceId: otherSource }));
      await vi.waitFor(() => {
        expect(
          sender.messages.find(
            (event) => event.type === "layerSnapshot" && event.snapshot.sourceId === otherSource,
          ),
        ).toBeDefined();
      });
    } finally {
      moving.resolve();
    }
    await servedParts?.conversations.settled();
    await vi.waitFor(() => {
      expect(
        subscriber.messages.find(
          (event) =>
            event.type === "conversationEnded" && event.messageId === switchedIds.messageId,
        ),
      ).toMatchObject({ outcome: { kind: "answered" } });
    });
    expect(sender.messages.filter(({ type }) => type === "navigate")).toHaveLength(2);
    expect(sender.messages.filter(({ type }) => type === "conversationPopover")).toHaveLength(1);
  } finally {
    for (const socket of sockets) socket.terminate();
    servedParts?.conversations.cancelAll();
    await servedParts?.conversations.settled();
    await transport.close();
  }
});
