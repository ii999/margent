import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Patch, Transaction } from "@margent/document";
import type { ServerMessage } from "@margent/protocol";
import { Documents } from "./documents.js";
import { HybridClock } from "./library/clock.js";
import { FileStorage } from "./library/file-storage.js";
import { Installation } from "./library/installation.js";
import { Library } from "./library/library.js";
import { prepareLayer } from "./prepare-layer.js";
import { WebSocket } from "ws";
import { createHandlers } from "./api.js";
import { createParts, createScriptedAgent } from "./testing/agent.js";
import { startTransport } from "./transport.js";
import { acquireLibraryLock } from "./library/lock.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

let folder: string;
let root: string;
let sourceId: string;
let versionId: string;
let installation: Installation;
let storage: FileStorage;
let library: Library;
let documents: Documents;
let messages: ServerMessage[];
const secretText = "distinctive deleted note 839a0b25";
const patch: Patch = {
  id: "note",
  author: "reader",
  trigger: { kind: "readerAction" },
  anchor: { blockId: "paragraph", quote: "Source paragraph." },
  enabled: true,
  pinned: false,
  createdAt: 1,
  kind: "annotation",
  operation: "marginNote",
  note: [{ id: "note-body", type: "paragraph", content: [{ type: "text", text: secretText }] }],
};

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "margent-patches-"));
  installation = await Installation.open(folder);
  root = installation.settings.library;
  storage = new FileStorage(root, installation.writerId);
  await storage.initialize();
  library = new Library({ storage, installation, clock: new HybridClock() });
  const input = join(folder, "source.txt");
  await writeFile(input, "Source paragraph.\n\nAnother paragraph.");
  const imported = await library.import({ kind: "path", path: input });
  if (!imported.ok) throw new Error("Fixture import failed.");
  sourceId = imported.source.id;
  const current = await library.currentVersion(sourceId);
  if (current === undefined) throw new Error("Missing imported version.");
  versionId = current;
  messages = [];
  documents = new Documents(library, (message) => messages.push(message));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
});

function submit(transaction: Transaction) {
  return documents.submit(sourceId, { versionId, transactionId: "client-tx", transaction });
}
async function contents(path = root): Promise<string> {
  const entries = await readdir(path, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? contents(join(path, entry.name))
          : readFile(join(path, entry.name), "utf8"),
      ),
    )
  ).join("\n");
}

it("numbers concurrent commits, rejects atomically, and replays or snapshots within an epoch", async () => {
  // An open document: a client subscribes before it submits.
  await documents.subscribe({ type: "subscribeLayer", sourceId }, () => undefined);
  const requests = await Promise.all([
    submit({ operations: [{ type: "add", patch }] }),
    submit({ operations: [{ type: "setPinned", patchId: patch.id, pinned: true }] }),
  ]);
  expect(requests.map((result) => (result.status === 200 ? result.body?.sequence : 0))).toEqual([
    1, 2,
  ]);
  const before = await contents();
  expect(
    await submit({
      operations: [
        { type: "setEnabled", patchId: patch.id, enabled: false },
        { type: "remove", patchId: "absent" },
      ],
    }),
  ).toMatchObject({ status: 409, body: { error: "transactionRejected", operationIndex: 1 } });
  expect(await contents()).toBe(before);
  expect(messages).toHaveLength(2);
  const reply: ServerMessage[] = [];
  await documents.subscribe({ type: "subscribeLayer", sourceId }, (message) => reply.push(message));
  const snapshot = reply[0];
  expect(snapshot?.type).toBe("layerSnapshot");
  if (snapshot?.type !== "layerSnapshot") throw new Error("Missing snapshot.");
  expect(snapshot.snapshot.layer.patches[0]?.enabled).toBe(true);
  await documents.subscribe(
    { type: "subscribeLayer", sourceId, after: { epoch: snapshot.snapshot.epoch, sequence: 1 } },
    (message) => reply.push(message),
  );
  expect(reply[1]).toMatchObject({ type: "layerTransactions", transactions: [{ sequence: 2 }] });
  const reopened = new Documents(library, () => undefined);
  await reopened.subscribe(
    { type: "subscribeLayer", sourceId, after: { epoch: snapshot.snapshot.epoch, sequence: 2 } },
    (message) => reply.push(message),
  );
  expect(reply[2]).toMatchObject({ type: "layerSnapshot", snapshot: { sequence: 0 } });
  expect(
    await documents.submit(sourceId, {
      versionId: "wrongversn",
      transactionId: "wrong",
      transaction: { operations: [] },
    }),
  ).toMatchObject({ status: 409, body: { error: "versionMismatch", versionId } });
});

it("does not advance memory or broadcast when persistence fails", async () => {
  vi.spyOn(storage, "appendRecord").mockRejectedValueOnce(new Error("disk unavailable"));
  await expect(submit({ operations: [{ type: "add", patch }] })).rejects.toThrow(
    "disk unavailable",
  );
  expect(messages).toEqual([]);
  expect(await submit({ operations: [{ type: "add", patch }] })).toMatchObject({
    status: 200,
    body: { sequence: 1 },
  });
});

it("removes deleted content from every library file and retains other states from the same line", async () => {
  const highlight: Patch = {
    id: "other",
    author: patch.author,
    trigger: patch.trigger,
    anchor: patch.anchor,
    enabled: true,
    pinned: false,
    createdAt: 1,
    kind: "annotation",
    operation: "highlight",
  };
  await submit({
    operations: [
      { type: "add", patch },
      { type: "add", patch: highlight },
    ],
  });
  await submit({ operations: [{ type: "setPinned", patchId: patch.id, pinned: true }] });
  expect(await contents()).toContain(secretText);
  await submit({ operations: [{ type: "remove", patchId: patch.id }] });
  expect(await contents()).not.toContain(secretText);
  expect((await library.loadLayer(sourceId, versionId)).patches.map((entry) => entry.id)).toEqual([
    "other",
  ]);
});

it("redacts another writer's earlier content when that writer reads the deletion", async () => {
  const other = new FileStorage(root, "writer0002");
  await other.appendRecord(sourceId, {
    kind: "patches",
    writer: "writer0002",
    versionId,
    time: 1,
    counter: 0,
    states: [{ patchId: patch.id, patch, erase: false }],
  });
  await submit({ operations: [{ type: "remove", patchId: patch.id }] });
  expect(await contents()).toContain(secretText);
  await other.readRecords(sourceId);
  expect(await contents()).not.toContain(secretText);
});

it("erases replaced note content while retaining its new value", async () => {
  await submit({ operations: [{ type: "add", patch }] });
  const replacement: Patch = {
    ...patch,
    note: [
      {
        id: "replacement-body",
        type: "paragraph",
        content: [{ type: "text", text: "Replacement note." }],
      },
    ],
  };
  await submit({ operations: [{ type: "replace", patch: replacement }] });
  expect(await contents()).not.toContain(secretText);
  expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([replacement]);
});

it("merges independently of record order and ignores an incomplete final line", async () => {
  const other = new FileStorage(root, "writer0002");
  await other.appendRecord(sourceId, {
    kind: "patches",
    writer: "writer0002",
    versionId,
    time: 2,
    counter: 0,
    states: [{ patchId: patch.id, patch: { ...patch, pinned: true }, erase: false }],
  });
  await storage.appendRecord(sourceId, {
    kind: "patches",
    writer: installation.writerId,
    versionId,
    time: 1,
    counter: 0,
    states: [{ patchId: patch.id, patch, erase: false }],
  });
  await appendFile(
    join(root, "sources", sourceId, "records", "writer0002.jsonl"),
    JSON.stringify({
      kind: "patches",
      writer: "writer0002",
      versionId,
      time: 99,
      counter: 0,
      states: [{ patchId: patch.id, patch: null, erase: true }],
    }),
  );
  const records = await storage.readRecords(sourceId);
  for (const order of [records, [...records].reverse()]) {
    vi.spyOn(storage, "readRecords").mockResolvedValueOnce(order);
    expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([
      { ...patch, pinned: true },
    ]);
  }
});

it("writes a repeatable prepared layer with both authors and dependent annotations", async () => {
  await prepareLayer(root, sourceId, folder);
  const layer = await library.loadLayer(sourceId, versionId);
  expect(layer.patches).toHaveLength(13);
  for (const author of ["agent", "reader"])
    expect(
      new Set(
        layer.patches.filter((entry) => entry.author === author).map((entry) => entry.operation),
      ).size,
    ).toBe(5);
  expect(layer.patches.some((entry) => entry.anchor.transformId !== undefined)).toBe(true);
  await prepareLayer(root, sourceId, folder);
  expect(await library.loadLayer(sourceId, versionId)).toEqual(layer);
});

it("runs the prepared-layer command and refuses the installation's active lock", async () => {
  const locked = await acquireLibraryLock(root, installation.writerId, process.ppid);
  if (!locked.ok) throw new Error("Cannot acquire fixture lock.");
  try {
    await expect(prepareLayer(root, sourceId, folder)).rejects.toThrow("library is in use");
  } finally {
    await locked.lock.release();
  }
  const npmExecPath = process.env["npm_execpath"];
  const pnpmArgs = [
    "--filter",
    "@margent/service",
    "prepare-layer",
    "--library",
    root,
    "--source",
    sourceId,
    "--data-folder",
    folder,
  ];
  const [command, args] =
    npmExecPath !== undefined && /\.[cm]?js$/iu.test(npmExecPath)
      ? [process.execPath, [npmExecPath, ...pnpmArgs]]
      : [npmExecPath ?? "pnpm", pnpmArgs];
  const { stdout } = await promisify(execFile)(command, args);
  expect(stdout).toContain("Prepared demonstration layer.");
  expect((await library.loadLayer(sourceId, versionId)).patches).toHaveLength(13);
});

it("delivers committed HTTP transactions only to subscribers and stops after unsubscribe", async () => {
  const secret = "0123456789abcdef".repeat(4);
  const agent = await createScriptedAgent({});
  const transport = await startTransport({
    secret,
    webRoot: folder,
    log: () => undefined,
    handlers: (broadcast) => createHandlers(createParts(library, installation, broadcast, agent)),
    asset: () => Promise.resolve(undefined),
    fetched: () => Promise.resolve(undefined),
  });
  const address = `127.0.0.1:${String(transport.port)}`;
  const cookie = `margent_secret=${secret}`;
  const clients: WebSocket[] = [];
  function connect() {
    const socket = new WebSocket(`ws://${address}/events`, { headers: { Cookie: cookie } });
    clients.push(socket);
    const queued: ServerMessage[] = [];
    let waiting: ((message: ServerMessage) => void) | undefined;
    socket.on("message", (data: Buffer) => {
      const message = JSON.parse(data.toString("utf8")) as ServerMessage;
      if (waiting) {
        const resolve = waiting;
        waiting = undefined;
        resolve(message);
      } else queued.push(message);
    });
    return {
      socket,
      next: (): Promise<ServerMessage> => {
        const message = queued.shift();
        return message === undefined
          ? new Promise((resolve) => {
              waiting = resolve;
            })
          : Promise.resolve(message);
      },
    };
  }
  try {
    const first = connect();
    const second = connect();
    expect(await first.next()).toMatchObject({ type: "hello" });
    expect(await second.next()).toMatchObject({ type: "hello" });
    first.socket.send(JSON.stringify({ type: "subscribeLayer", sourceId }));
    expect(await first.next()).toMatchObject({ type: "layerSnapshot", snapshot: { sequence: 0 } });
    expect(await first.next()).toMatchObject({ type: "readingTasksReplayed" });
    expect(await first.next()).toEqual({
      type: "operationsReplayed",
      sourceId,
      popovers: [],
      ended: [],
    });
    const post = (transaction: Transaction) =>
      fetch(`http://${address}/api/sources/${sourceId}/transactions`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ versionId, transactionId: "http-test", transaction }),
      });
    const response = await post({ operations: [{ type: "add", patch }] });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ sequence: 1 });
    expect(await first.next()).toMatchObject({
      type: "layerTransaction",
      transaction: { sequence: 1, transactionId: "http-test" },
    });
    second.socket.send(JSON.stringify({ type: "ping", id: "barrier" }));
    expect(await second.next()).toEqual({ type: "pong", id: "barrier" });
    first.socket.send(JSON.stringify({ type: "unsubscribeLayer", sourceId }));
    first.socket.send(JSON.stringify({ type: "ping", id: "unsubscribed" }));
    expect(await first.next()).toEqual({ type: "pong", id: "unsubscribed" });
    expect((await post({ operations: [{ type: "remove", patchId: patch.id }] })).status).toBe(200);
    first.socket.send(JSON.stringify({ type: "ping", id: "after-removal" }));
    expect(await first.next()).toEqual({ type: "pong", id: "after-removal" });
    // No connection subscribes now, so the next subscription reads the logs again.
    await new FileStorage(root, "writer0002").appendRecord(sourceId, {
      kind: "patches",
      writer: "writer0002",
      versionId,
      time: Date.now() + 1000,
      counter: 0,
      states: [{ patchId: "synchronized", patch: { ...patch, id: "synchronized" }, erase: false }],
    });
    first.socket.send(JSON.stringify({ type: "subscribeLayer", sourceId }));
    expect(await first.next()).toMatchObject({
      type: "layerSnapshot",
      snapshot: { sequence: 0, layer: { patches: [{ id: "synchronized" }] } },
    });
  } finally {
    for (const socket of clients) socket.terminate();
    await transport.close();
  }
});

it("loads the logs again when a released document is subscribed to again", async () => {
  const snapshots: ServerMessage[] = [];
  await documents.subscribe({ type: "subscribeLayer", sourceId }, (message) =>
    snapshots.push(message),
  );
  const other = new FileStorage(root, "writer0002");
  await other.appendRecord(sourceId, {
    kind: "patches",
    writer: "writer0002",
    versionId,
    time: Date.now() + 1000,
    counter: 0,
    states: [{ patchId: patch.id, patch, erase: false }],
  });
  documents.release(sourceId);
  await documents.subscribe({ type: "subscribeLayer", sourceId }, (message) =>
    snapshots.push(message),
  );
  const [before, after] = snapshots.map((message) =>
    message.type === "layerSnapshot" ? message.snapshot : undefined,
  );
  expect(before?.layer.patches).toEqual([]);
  expect(after?.layer.patches).toEqual([patch]);
  expect(after?.epoch).not.toBe(before?.epoch);
});

it("removes copies of the writer's log that an interrupted rewrite left behind", async () => {
  await submit({ operations: [{ type: "add", patch }] });
  const records = join(root, "sources", sourceId, "records");
  const abandoned = join(records, `.${installation.writerId}.0123456789ab.tmp`);
  await writeFile(abandoned, `${secretText}\n`);
  const otherWriters = join(records, ".writer0002.0123456789ab.tmp");
  await writeFile(otherWriters, "another writer's copy\n");
  await submit({ operations: [{ type: "remove", patchId: patch.id }] });
  expect(await contents()).not.toContain(secretText);
  expect(await readFile(otherWriters, "utf8")).toBe("another writer's copy\n");
});

it("keeps a readable incomplete last line and drops an unreadable one when it rewrites the log", async () => {
  await submit({ operations: [{ type: "add", patch }] });
  const log = join(root, "sources", sourceId, "records", `${installation.writerId}.jsonl`);
  const trust = {
    kind: "trust",
    writer: installation.writerId,
    time: Date.now() + 1000,
    counter: 0,
    trust: "ownWriting",
  };
  await appendFile(log, JSON.stringify(trust));
  await submit({ operations: [{ type: "remove", patchId: patch.id }] });
  const lines = (await readFile(log, "utf8")).split("\n");
  expect(lines.at(-1)).toBe("");
  expect(lines).toContain(JSON.stringify(trust));

  await submit({ operations: [{ type: "add", patch: { ...patch, id: "second" } }] });
  await appendFile(log, `{"kind":"patches","states":[{"patch":{"note":"${secretText}`);
  await submit({ operations: [{ type: "remove", patchId: "second" }] });
  expect(await contents()).not.toContain(secretText);
  expect(await readFile(log, "utf8")).toMatch(/\n$/u);
});

it("drops an interrupted fragment that a later append ended, and keeps records of unknown kinds", async () => {
  await submit({ operations: [{ type: "add", patch }] });
  const log = join(root, "sources", sourceId, "records", `${installation.writerId}.jsonl`);
  await appendFile(log, `{"kind":"patches","states":[{"patch":{"note":"${secretText}`);
  await submit({ operations: [{ type: "add", patch: { ...patch, id: "second" } }] });
  const future = JSON.stringify({ kind: "futureKind", writer: installation.writerId });
  await appendFile(log, `${future}\n`);
  await submit({
    operations: [
      { type: "remove", patchId: patch.id },
      { type: "remove", patchId: "second" },
    ],
  });
  expect(await contents()).not.toContain(secretText);
  expect((await readFile(log, "utf8")).split("\n")).toContain(future);
});
