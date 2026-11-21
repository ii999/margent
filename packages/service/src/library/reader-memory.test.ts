import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import type { Action, ServerMessage } from "@interleaf/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHandlers, type Parts } from "../api.js";
import { createParts, createScriptedAgent, type ScriptedAgent } from "../testing/agent.js";
import { HybridClock } from "./clock.js";
import { FileStorage } from "./file-storage.js";
import { Installation } from "./installation.js";
import { Library } from "./library.js";
import type { StampedHistoryRecord, StampedProfileRecord } from "./storage.js";

const sourceId = "source0001";
const otherSource = "source0002";
const versionId = "version001";
const laterVersion = "version002";
const peer = "peer000001";
const term = "Mercury";
const blockId = "definition";
const anchor = { blockId, quote: term };
const environment = "Package manager pnpm on this workstation";
const remembered = "Prefers direct answers with a small runnable example";

let folder: string;
let installation: Installation;
let storage: FileStorage;
let library: Library;
let agent: ScriptedAgent;
let parts: Parts;
let handlers: ReturnType<typeof createHandlers>;
let events: ServerMessage[];

function path(...parts: string[]): string {
  return join(installation.settings.library, ...parts);
}

function readerLog(part: "profile" | "history", writer = installation.writerId): string {
  return path("reader", part, writer + ".jsonl");
}

async function writeSource(id: string, version: string, importedAt = 1): Promise<void> {
  await storage.writeVersion(id, version, {
    metadata: {
      kind: "markdown",
      title: "The Metals",
      authors: [],
      importedAt,
      origin: { kind: "path", path: join(folder, id + ".md") },
    },
    document: {
      id: version,
      chapters: ["Introduction", "Conclusion"].map((title, index) => ({
        id: title,
        title,
        blocks: [
          {
            type: "paragraph",
            id: index === 0 ? blockId : "conclusion",
            content: [{ type: "text", text: term + " was once used in thermometers." }],
          },
        ],
      })),
    },
    assets: [],
    originals: [],
  });
}

async function startService(): Promise<void> {
  storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  library = new Library({ storage, installation, clock: new HybridClock(() => 100) });
  agent = await createScriptedAgent({});
  parts = createParts(library, installation, (event) => events.push(event), agent, {
    fetch: () =>
      Promise.resolve(
        new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]), {
          headers: { "content-type": "image/png" },
        }),
      ),
  });
  handlers = createHandlers(parts);
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "interleaf-memory-"));
  installation = await Installation.open(folder);
  events = [];
  await startService();
  await writeSource(sourceId, versionId);
  await library.setTrust(sourceId, "ownWriting");
});

afterEach(async () => {
  parts.conversations.cancelAll();
  await parts.conversations.settled();
  await parts.operations.settled();
  await rm(folder, { recursive: true, force: true });
});

async function addProfile(text: string, category: "environment" | "style" = "environment") {
  const response = await handlers.addProfileEntry({}, { text, category });
  if (response.status !== 200 || response.body === null) throw new Error("Profile add failed.");
  return response.body.entry;
}

async function operate(action: Action = "meaning"): Promise<void> {
  const accepted = await handlers.startOperation(
    { sourceId },
    {
      versionId,
      transactionId: randomUUID(),
      action,
      selection: { kind: "word", anchor, text: term },
      readerLanguage: "en",
    },
  );
  expect(accepted.status).toBe(200);
  await parts.operations.settled();
  expect(events.findLast(({ type }) => type === "operationEnded")).toMatchObject({
    outcome: { kind: action === "meaning" ? "popover" : "committed" },
  });
}

async function libraryFiles(directory = path()): Promise<string[]> {
  const files = await readdir(directory, { withFileTypes: true });
  return (
    await Promise.all(
      files.map((file) => {
        const target = join(directory, file.name);
        return file.isDirectory() ? libraryFiles(target) : readFile(target, "utf8");
      }),
    )
  ).flat();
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

it("sends stated and inferred entries in later model prompts outside the cached prefix", async () => {
  const stated = await addProfile(environment);
  expect(await addProfile("PACKAGE-MANAGER: PNPM ON THIS WORKSTATION")).toEqual(stated);

  const prompts: { system: string; messages: string }[] = [];
  const capture = (messages: TranscriptContext["messages"]) => {
    prompts.push({
      system: JSON.stringify(messages.filter(({ role }) => role === "system")),
      messages: JSON.stringify(messages),
    });
  };
  agent.script([
    (context) => {
      capture(context.messages);
      return fauxAssistantMessage("Install it with the package manager.");
    },
    (context) => {
      capture(context.messages);
      return fauxAssistantMessage(
        fauxToolCall("remember_about_reader", {
          category: "style",
          text: remembered,
        }),
      );
    },
    (context) => {
      const result = context.messages.find((message) => message.role === "toolResult");
      expect(result).toMatchObject({ isError: false });
      return fauxAssistantMessage("I recorded your preferred explanation style.");
    },
    (context) => {
      capture(context.messages);
      return fauxAssistantMessage("Here is a runnable example.");
    },
  ]);
  await operate("example");
  const start = await handlers.startConversation(
    { sourceId },
    {
      versionId,
      scope: { kind: "passage", anchor },
      message: "I prefer direct answers with one small runnable example.",
    },
  );
  if (start.status !== 200 || start.body === null) throw new Error("Conversation did not start.");
  await parts.conversations.settled();
  expect(events.findLast(({ type }) => type === "conversationEnded")).toMatchObject({
    outcome: { kind: "answered" },
  });
  const { conversationId } = start.body;
  expect(await handlers.readerProfile({}, null)).toMatchObject({
    body: {
      entries: [
        {
          origin: "inferred",
          category: "style",
          text: remembered,
          from: { sourceId, conversationId },
        },
        stated,
      ],
    },
  });
  const log = await readFile(readerLog("profile"), "utf8");
  expect(log).toContain(environment);
  expect(log).toContain(remembered);
  await operate("example");

  expect(prompts[0]?.messages).toContain(environment);
  expect(prompts[1]?.system).toContain(environment);
  expect(prompts[1]?.system).toContain("remember_about_reader");
  expect(prompts[2]?.messages).toContain(remembered);
  expect(prompts[2]?.system).toBe(prompts[0]?.system);
  expect(prompts[2]?.system).not.toContain(environment);
  expect(prompts[2]?.system).not.toContain(remembered);
  expect(
    events.filter((event) => event.type === "readerMemoryChanged" && event.part === "profile"),
  ).toHaveLength(2);

  const history = await library.readerMemory.history();
  expect(
    history.filter((event) => event.kind === "asked" && event.via === "conversation"),
  ).toMatchObject([{ blockId }]);
});

it("restores a conversation with the edited profile and leaves memory out of reader turns", async () => {
  const original = await addProfile(environment);
  const revised = "Package manager uv on this workstation";
  const sessions = vi.spyOn(agent.runtime, "startSession");
  const turns: string[] = [];
  const captureTurn = ({ messages }: TranscriptContext) => {
    turns.push(JSON.stringify(messages.filter(({ role }) => role === "user")));
    return fauxAssistantMessage("Here is an example.");
  };
  agent.script([captureTurn, captureTurn, captureTurn, captureTurn]);
  const start = await handlers.startConversation(
    { sourceId },
    {
      versionId,
      scope: { kind: "global" },
      message: "Can you explain this?",
    },
  );
  if (start.status !== 200 || start.body === null) throw new Error("Conversation did not start.");
  const { conversationId } = start.body;
  await parts.conversations.settled();
  expect(
    (
      await handlers.updateProfileEntry(
        { entryId: original.id },
        {
          category: "environment",
          text: revised,
        },
      )
    ).status,
  ).toBe(200);
  for (const message of ["Please continue.", "Give another example."]) {
    expect(
      (await handlers.sendConversationMessage({ sourceId, conversationId }, { versionId, message }))
        .status,
    ).toBe(200);
    await parts.conversations.settled();
  }
  expect(sessions).toHaveBeenCalledTimes(2);
  const first = sessions.mock.calls[0]?.[0].systemPrompt ?? "";
  const second = sessions.mock.calls[1]?.[0].systemPrompt ?? "";
  expect(first).toContain(environment);
  expect(second).toContain(revised);
  expect(second).not.toContain(environment);
  expect(second.split("</document>")[0]).toBe(first.split("</document>")[0]);
  expect(turns.join("\n")).not.toContain("<reader-profile>");
  expect(turns.join("\n")).not.toContain(environment);
  expect(turns.join("\n")).not.toContain(revised);
  expect(turns[1]).toContain("Can you explain this?");
  expect(await handlers.readingHistory({}, null)).toMatchObject({ body: { passages: 0 } });

  expect(await handlers.reportPause({ sourceId }, { versionId, blockId })).toEqual({ status: 204 });
  expect(
    (
      await handlers.sendConversationMessage(
        { sourceId, conversationId },
        { versionId, message: "Say more about the passage." },
      )
    ).status,
  ).toBe(200);
  await parts.conversations.settled();
  expect(sessions).toHaveBeenCalledTimes(3);
  expect(sessions.mock.calls[2]?.[0].systemPrompt).toContain("<reader-history>");
  expect(turns[3]).not.toContain("<reader-history>");
});

it("stores delivered explanation text and supplies it to the next meaning operation", async () => {
  const answer =
    "The metal remains liquid at room temperature. [Reference](https://example.com/ref)\n\n![Illustration](https://example.com/picture.png)";
  const prompts: string[] = [];
  agent.script([
    fauxAssistantMessage(answer),
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage(
        "Its melting point is much lower than the usual room temperature.",
      );
    },
  ]);
  await operate();
  const result = await handlers.explainedTerms({ sourceId, versionId }, null);
  expect(result).toMatchObject({
    status: 200,
    body: {
      terms: [
        {
          term,
          explanations: [{ term, blockId, sourceId, versionId, sourceTitle: "The Metals" }],
        },
      ],
    },
  });
  const summary = JSON.stringify(result);
  expect(summary).toContain("Reference");
  expect(summary).toContain("Illustration");
  expect(summary).not.toContain("example.com");
  expect(summary).not.toContain("figure");
  expect(summary).not.toContain("fetchedFrom");
  expect(await library.readerMemory.history()).toMatchObject([
    { kind: "explained", action: "meaning", text: answer },
    { kind: "asked", via: "meaning" },
  ]);
  await operate();
  expect(prompts[0]).toContain("The metal remains liquid at room temperature.");
  expect(prompts[0]).toContain("Go further or take another approach");
  expect(prompts[0]).toContain("The Metals");
});

it("protects profile text erased while the model call that received it is in flight", async () => {
  const entry = await addProfile(environment);
  await library.setTrust(sourceId, "untrusted");
  const entered = hold();
  const proceed = hold();
  agent.script([
    async (context) => {
      entered.resolve();
      await proceed.promise;
      expect(JSON.stringify(context.messages)).toContain(environment);
      const address = "https://example.com/reference/" + encodeURIComponent(environment);
      return fauxAssistantMessage("[Reference](" + address + ")");
    },
  ]);
  const operation = operate();
  try {
    await Promise.race([entered.promise, operation]);
    expect(await handlers.deleteProfileEntry({ entryId: entry.id }, null)).toEqual({
      status: 204,
    });
  } finally {
    proceed.resolve();
  }
  await operation;
  expect(events.findLast(({ type }) => type === "operationEnded")).toMatchObject({
    outcome: {
      kind: "popover",
      body: [
        {
          content: [
            {
              type: "link",
              target: { blocked: { reason: { by: "policy", material: "memory" } } },
            },
          ],
        },
      ],
    },
  });
  expect(agent.calls()).toBe(1);
});

it("includes the newest three explanations plus every older explanation in the requested version", async () => {
  await writeSource(otherSource, versionId);
  await writeSource(sourceId, laterVersion, 2);
  const locations = [
    { sourceId, versionId, blockId },
    { sourceId: otherSource, versionId, blockId },
    { sourceId, versionId, blockId: "conclusion" },
    { sourceId, versionId: laterVersion, blockId },
    { sourceId: otherSource, versionId, blockId: "conclusion" },
    { sourceId, versionId: laterVersion, blockId: "conclusion" },
  ];
  for (const location of locations) {
    await library.readerMemory.record({
      ...location,
      kind: "explained",
      term,
      action: "meaning",
      text: "A definition.",
      body: [],
    });
  }
  expect(await handlers.explainedTerms({ sourceId, versionId }, null)).toMatchObject({
    body: {
      terms: [
        {
          term,
          explanations: [locations[5], locations[4], locations[3], locations[2], locations[0]],
        },
      ],
    },
  });
});

it("omits later fiction explanations and explanations of absent sources from model prompts", async () => {
  await library.setFiction(sourceId, true);
  for (const [source, block, text] of [
    [sourceId, "conclusion", "A late plot development."],
    [otherSource, blockId, "An explanation for a source still syncing."],
    [sourceId, blockId, "A readable explanation."],
  ] as const) {
    await library.readerMemory.record({
      kind: "explained",
      action: "meaning",
      term,
      text,
      body: [],
      sourceId: source,
      blockId: block,
      versionId,
    });
  }
  const prompts: string[] = [];
  agent.script([
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("This answer leaves later events alone.");
    },
  ]);
  const markers = await handlers.explainedTerms({ sourceId, versionId }, null);
  expect(JSON.stringify(markers)).not.toContain(otherSource);
  const summary = await handlers.readingHistory({}, null);
  expect(JSON.stringify(summary)).toContain('"sourceTitle":""');
  expect(JSON.stringify(summary)).toContain(otherSource);
  await operate();
  expect(prompts[0]).toContain("A readable explanation.");
  expect(prompts[0]).not.toContain("A late plot development.");
  expect(prompts[0]).not.toContain("An explanation for a source still syncing.");
});

it("recreates externally deleted history while running and after restart", async () => {
  const empty = { status: 200, body: { explained: [], passages: 0 } };
  const ask = () => handlers.readingHistory({}, null);
  const historyFolder = path("reader", "history");
  agent.script([fauxAssistantMessage("A stored explanation.")]);
  await operate();
  expect(await ask()).not.toEqual(empty);
  await rm(historyFolder, { recursive: true });
  expect(await ask()).toEqual(empty);
  agent.script([fauxAssistantMessage("An explanation written after deletion.")]);
  await operate();
  expect(await readFile(readerLog("history"), "utf8")).toContain(
    "An explanation written after deletion.",
  );

  await rm(historyFolder, { recursive: true });
  await startService();
  expect(await ask()).toEqual(empty);
  agent.script([fauxAssistantMessage("An explanation written after restart.")]);
  await operate("background");
  expect(await readFile(readerLog("history"), "utf8")).toContain(
    "An explanation written after restart.",
  );
});

it("erases earlier profile text from the whole library after local changes and peer changes", async () => {
  const deleted = await addProfile("Unique text of a locally deleted entry");
  const edited = await addProfile("Unique text of a locally edited entry");
  const peerDeleted = await addProfile("Unique text of a remotely deleted entry");
  const peerEdited = await addProfile("Unique text of a remotely edited entry");
  const log = await readFile(readerLog("profile"), "utf8");
  await writeFile(path("reader", "profile", "." + installation.writerId + ".abandoned.tmp"), log);
  expect(await handlers.deleteProfileEntry({ entryId: deleted.id }, null)).toEqual({ status: 204 });
  expect(
    await handlers.updateProfileEntry(
      { entryId: edited.id },
      {
        category: "style",
        text: "A replacement in the local log.",
      },
    ),
  ).toMatchObject({ body: { entry: { id: edited.id, origin: "stated" } } });
  const local = (await libraryFiles()).join("\n");
  expect(local).not.toContain(deleted.text);
  expect(local).not.toContain(edited.text);
  expect(local).toContain(peerDeleted.text);
  expect(local).toContain(peerEdited.text);
  const records: StampedProfileRecord[] = [
    { kind: "entryRemoved", id: peerDeleted.id, writer: peer, time: 200, counter: 0 },
    {
      kind: "entry",
      entry: { ...peerEdited, text: "A replacement in the peer log.", updatedAt: 200 },
      writer: peer,
      time: 200,
      counter: 1,
    },
  ];
  await writeFile(
    readerLog("profile", peer),
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
  expect(await handlers.readerProfile({}, null)).toMatchObject({
    body: {
      entries: [
        { id: edited.id, text: "A replacement in the local log." },
        { id: peerEdited.id, text: "A replacement in the peer log." },
      ],
    },
  });
  const synchronized = (await libraryFiles()).join("\n");
  for (const entry of [deleted, edited, peerDeleted, peerEdited]) {
    expect(synchronized).not.toContain(entry.text);
  }
});

it("validates pauses, erases removed history and keeps events after a peer clear", async () => {
  expect(await handlers.reportPause({ sourceId }, { versionId, blockId: "unknown" })).toEqual({
    status: 422,
    body: { error: "blockNotFound" },
  });
  expect(await handlers.reportPause({ sourceId }, { versionId, blockId })).toEqual({ status: 204 });
  agent.script([fauxAssistantMessage("A removable explanation with distinctive text.")]);
  await operate();
  expect(await handlers.readingHistory({}, null)).toMatchObject({ body: { passages: 1 } });
  const explanation = (await library.readerMemory.history()).find(
    (event) => event.kind === "explained",
  );
  if (explanation === undefined) throw new Error("The explanation was not logged.");
  expect(await handlers.deleteHistoryRecord({ recordId: explanation.id }, null)).toEqual({
    status: 204,
  });
  expect(await readFile(readerLog("history"), "utf8")).not.toContain(explanation.text);
  expect(await handlers.deleteHistoryRecord({ recordId: explanation.id }, null)).toMatchObject({
    status: 404,
  });

  const clear: StampedHistoryRecord = { kind: "cleared", writer: peer, time: 200, counter: 0 };
  await writeFile(readerLog("history", peer), JSON.stringify(clear) + "\n");
  expect(await handlers.readingHistory({}, null)).toEqual({
    status: 200,
    body: { explained: [], passages: 0 },
  });
  expect(await readFile(readerLog("history"), "utf8")).not.toContain('"kind":"asked"');
  expect(await handlers.reportPause({ sourceId }, { versionId, blockId })).toEqual({ status: 204 });
  expect(await handlers.readingHistory({}, null)).toMatchObject({ body: { passages: 1 } });
  expect(await handlers.clearHistory({}, null)).toEqual({ status: 204 });
  expect(await handlers.readingHistory({}, null)).toEqual({
    status: 200,
    body: { explained: [], passages: 0 },
  });
});
