import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { EVENTS_PATH, PROFILE_LIMIT, type Action, type ServerMessage } from "@interleaf/protocol";
import { parse, stringify } from "smol-toml";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createHandlers, type Parts } from "../api.js";
import { estimateTokens } from "../agent/context.js";
import { Gate } from "../gate/gate.js";
import { createParts, createScriptedAgent, type ScriptedAgent } from "../testing/agent.js";
import { startTransport } from "../transport.js";
import { HybridClock } from "./clock.js";
import { FileStorage } from "./file-storage.js";
import { Installation } from "./installation.js";
import type * as Files from "./files.js";
import { Library } from "./library.js";
import type { StampedHistoryRecord, StampedProfileRecord } from "./storage.js";

/**
 * A change of a log that a test makes right before the storage reads that log to rewrite it, or
 * right before the rewrite publishes its replacement.
 */
const interleaved = vi.hoisted(() => ({
  before: undefined as { path: string; change: () => Promise<void> } | undefined,
  beforePublishing: [] as { path: string; change: () => Promise<void> }[],
}));

vi.mock("./files.js", async (importOriginal) => {
  const files = await importOriginal<typeof Files>();
  return {
    ...files,
    readTextIfExists: async (path: string) => {
      const pending = interleaved.before;
      if (pending?.path === path) {
        interleaved.before = undefined;
        await pending.change();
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

/** Writes a writer's profile log as synchronization delivers it, without compacting it. */
async function publishProfileLog(writer: string, records: readonly StampedProfileRecord[]) {
  await mkdir(path("reader", "profile"), { recursive: true });
  await writeFile(
    readerLog("profile", writer),
    records.map((record) => `${JSON.stringify(record)}\n`).join(""),
  );
}

async function snapshotFiles() {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return Object.fromEntries(
    await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const file = join(entry.parentPath, entry.name);
          return [file, await readFile(file)] as const;
        }),
    ),
  );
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

async function startService(
  options: Parameters<typeof createScriptedAgent>[0] = {},
): Promise<void> {
  storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  library = new Library({ storage, installation, clock: new HybridClock(() => 100) });
  agent = await createScriptedAgent(options);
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

async function addProfile(
  text: string,
  category: "environment" | "style" | "knowledge" = "environment",
) {
  const response = await handlers.addProfileEntry({}, { text, category });
  if (response.status !== 200 || response.body === null) throw new Error("Profile add failed.");
  return response.body.entry;
}

async function startConversation(scope: "global" | "passage" = "global") {
  const response = await handlers.startConversation(
    { sourceId },
    {
      versionId,
      scope: scope === "passage" ? { kind: "passage", anchor } : { kind: "global" },
      message: "Can you explain this passage?",
    },
  );
  if (response.status !== 200 || response.body === null)
    throw new Error("Conversation did not start.");
  return response.body;
}

async function openPeer() {
  const directory = join(folder, "peer");
  await mkdir(directory);
  const peerInstallation = await Installation.open(directory);
  const peerStorage = new FileStorage(path(), peerInstallation.writerId);
  return new Library({
    storage: peerStorage,
    installation: peerInstallation,
    clock: new HybridClock(() => 100),
  });
}

function paragraph(text: string) {
  return { id: "answer", type: "paragraph" as const, content: [{ type: "text" as const, text }] };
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

  expect(
    await handlers.reportPause({ sourceId }, { id: randomUUID(), versionId, blockId }),
  ).toEqual({
    status: 204,
  });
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
    "The metal remains liquid at room temperature. [Reference](https://example.com/ref) and [this passage](#definition).\n\n![Illustration](https://example.com/picture.png)";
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
    {
      kind: "explained",
      action: "meaning",
      text: "The metal remains liquid at room temperature. Reference and [this passage](#definition).\n\nIllustration",
    },
    { kind: "asked", via: "meaning" },
  ]);
  expect(await readFile(readerLog("history"), "utf8")).not.toContain("example.com");
  await operate();
  expect(prompts[0]).toContain("The metal remains liquid at room temperature.");
  expect(prompts[0]).toContain("Go further or take another approach");
  expect(prompts[0]).toContain("The Metals");
  expect(prompts[0]).toContain("[this passage](#definition)");
  expect(prompts[0]).not.toContain("example.com");
});

it("protects profile text erased while the model call that received it is in flight", async () => {
  const entry = await addProfile(environment, "knowledge");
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

it.each(["untrusted profile", "unlisted profile", "untrusted explanation"] as const)(
  "gates operations and conversation turns on own writing with %s in memory",
  async (caseName) => {
    if (caseName !== "unlisted profile") await writeSource(otherSource, versionId);
    const text = "Foreign memory carried into the model call.";
    if (caseName === "untrusted explanation") {
      await library.readerMemory.record({
        kind: "explained",
        sourceId: otherSource,
        versionId,
        blockId,
        term,
        action: "meaning",
        text,
        body: [paragraph(text)],
      });
    } else {
      await library.readerMemory.addEntry(
        { category: "style", text },
        { sourceId: otherSource, conversationId: randomUUID() },
      );
    }
    expect((await library.summary(sourceId))?.trust).toBe("ownWriting");
    const gate = vi.spyOn(Gate.prototype, "apply");
    try {
      agent.script([
        (context) => {
          expect(JSON.stringify(context.messages)).toContain(text);
          return fauxAssistantMessage("A brief definition.");
        },
        (context) => {
          expect(JSON.stringify(context.messages)).toContain(text);
          return fauxAssistantMessage(
            fauxToolCall("add_margin_note", { ...anchor, markdown: "A short note." }),
          );
        },
        fauxAssistantMessage("A longer explanation."),
      ]);
      await operate();
      await startConversation("passage");
      await parts.conversations.settled();
      expect(events.findLast(({ type }) => type === "conversationEnded")).toMatchObject({
        outcome: { kind: "answered" },
      });
      expect(
        gate.mock.calls.map(([, { sourceId, untrusted }]) => ({ sourceId, untrusted })),
      ).toEqual([
        { sourceId, untrusted: true },
        { sourceId, untrusted: true },
        { sourceId, untrusted: true },
      ]);
    } finally {
      gate.mockRestore();
    }
  },
);

it.each(["entry", "explanation"] as const)(
  "keeps a derived %s untrusted after removing the untrusted memory it came from",
  async (kind) => {
    await writeSource(otherSource, versionId);
    const originalText = "Foreign memory supplied to the generating call.";
    // An explanation leaves the history with a profile entry of its prompt, so the explanation
    // derives from an earlier explanation in another source.
    let removeOriginal: () => Promise<unknown>;
    if (kind === "entry") {
      const original = await library.readerMemory.addEntry(
        { category: "style", text: originalText },
        { sourceId: otherSource, conversationId: randomUUID() },
      );
      if (original.kind === "profileFull") throw new Error("The original memory was not added.");
      removeOriginal = () => handlers.deleteProfileEntry({ entryId: original.entry.id }, null);
    } else {
      const original = randomUUID();
      await library.readerMemory.record(
        {
          kind: "explained",
          sourceId: otherSource,
          versionId,
          blockId,
          term,
          action: "meaning",
          text: originalText,
          body: [paragraph(originalText)],
          profile: [],
        },
        original,
      );
      removeOriginal = () => handlers.deleteHistoryRecord({ recordId: original }, null);
    }
    const derivedText = "Text derived from the foreign memory.";
    expect((await library.summary(sourceId))?.trust).toBe("ownWriting");
    agent.script([
      (context) => {
        expect(JSON.stringify(context.messages)).toContain(originalText);
        return fauxAssistantMessage(
          kind === "entry"
            ? fauxToolCall("remember_about_reader", { category: "style", text: derivedText })
            : derivedText,
        );
      },
      ...(kind === "entry" ? [fauxAssistantMessage("I recorded that.")] : []),
    ]);
    if (kind === "entry") {
      await startConversation();
      await parts.conversations.settled();
    } else {
      await operate();
    }

    expect(await removeOriginal()).toEqual({ status: 204 });
    await startService();
    if (kind === "entry") {
      expect(await library.readerMemory.profile()).toMatchObject([
        { origin: "inferred", from: { sourceId }, text: derivedText, untrustedContext: true },
      ]);
    } else {
      expect(await library.readerMemory.profile()).toEqual([]);
      expect(await library.readerMemory.history()).toContainEqual(
        expect.objectContaining({
          kind: "explained",
          sourceId,
          text: derivedText,
          untrustedContext: true,
        }),
      );
    }

    agent.script([
      (context) => {
        const prompt = JSON.stringify(context.messages);
        expect(prompt).toContain(derivedText);
        expect(prompt).not.toContain(originalText);
        return fauxAssistantMessage("A follow-up definition.");
      },
    ]);
    const gate = vi.spyOn(Gate.prototype, "apply");
    try {
      await operate();
      expect(gate).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ untrusted: true }),
      );
    } finally {
      gate.mockRestore();
    }
  },
);

it("protects a tool-added entry until the turn ends when the entry is deleted during the turn", async () => {
  await library.setTrust(sourceId, "untrusted");
  const entered = hold();
  const proceed = hold();
  agent.script([
    fauxAssistantMessage(
      fauxToolCall("remember_about_reader", { category: "style", text: remembered }),
    ),
    async () => {
      entered.resolve();
      await proceed.promise;
      const address = "https://example.com/reference/" + encodeURIComponent(remembered);
      return fauxAssistantMessage("[Reference](" + address + ")");
    },
  ]);
  await startConversation();
  try {
    await Promise.race([entered.promise, parts.conversations.settled()]);
    const [entry] = await library.readerMemory.profile();
    expect(entry?.text).toBe(remembered);
    if (entry === undefined) throw new Error("The entry was never added.");
    expect(await handlers.deleteProfileEntry({ entryId: entry.id }, null)).toEqual({ status: 204 });
  } finally {
    proceed.resolve();
  }
  await parts.conversations.settled();
  expect(events.findLast(({ type }) => type === "conversationEnded")).toMatchObject({
    outcome: {
      kind: "answered",
      message: {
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
    },
  });
  expect(agent.calls()).toBe(2);
});

it("omits remember tool arguments from same-turn compaction and restored history after deletion", async () => {
  await startService({ contextWindow: 4096 });
  const summary = "The reader asked for an explanation of the passage.";
  const compacted: string[] = [];
  let compactionBeforeAnswer: string[] | undefined;
  const finish: Parameters<ScriptedAgent["script"]>[0][number] = (context) => {
    const input = JSON.stringify(context.messages);
    if (
      input.includes("conversation to summarize") ||
      input.includes("<previous-summary>") ||
      input.includes("earlier context from an ongoing conversation")
    ) {
      compacted.push(input);
      return fauxAssistantMessage(
        input.includes(remembered) ? `${summary} ${remembered}` : summary,
      );
    }
    compactionBeforeAnswer ??= [...compacted];
    return fauxAssistantMessage("The passage describes a liquid metal.");
  };
  agent.script([
    fauxAssistantMessage(
      fauxToolCall("remember_about_reader", { category: "style", text: remembered }),
    ),
    (context) => {
      expect(JSON.stringify(context.messages)).toContain(remembered);
      return fauxAssistantMessage(fauxToolCall("search", { phrase: "search query ".repeat(500) }));
    },
    ...Array.from({ length: 6 }, () => finish),
  ]);
  const { conversationId } = await startConversation();
  await parts.conversations.settled();
  expect(events.findLast(({ type }) => type === "conversationEnded")).toMatchObject({
    outcome: { kind: "answered" },
  });
  expect(compactionBeforeAnswer?.join("\n")).toContain("remember_about_reader");
  expect(compacted.join("\n")).not.toContain(remembered);
  const summaryEntry = (await library.conversation(sourceId, conversationId))?.history[0];
  expect(summaryEntry?.role).toBe("summary");
  expect(summaryEntry?.text).toContain(summary);
  const [entry] = await library.readerMemory.profile();
  expect(entry?.text).toBe(remembered);
  if (entry === undefined) throw new Error("The entry was never added.");
  expect(await handlers.deleteProfileEntry({ entryId: entry.id }, null)).toEqual({ status: 204 });
  expect((await libraryFiles()).join("\n")).not.toContain(remembered);

  await startService();
  const restored: string[] = [];
  agent.script([
    (context) => {
      restored.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("A further explanation.");
    },
  ]);
  expect(
    await handlers.sendConversationMessage(
      { sourceId, conversationId },
      { versionId, message: "Please continue." },
    ),
  ).toMatchObject({ status: 200 });
  await parts.conversations.settled();
  expect(restored[0]).toContain(summary);
  expect(restored[0]).not.toContain(remembered);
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
      body: [paragraph(text)],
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

it("keeps the records of a restored history log that arrives while a deletion rewrites it", async () => {
  const deleted = "An explanation that the reader deletes.";
  const kept = "An explanation that stays.";
  agent.script([fauxAssistantMessage(deleted)]);
  await operate();
  agent.script([fauxAssistantMessage(kept)]);
  await operate();
  const target = (await library.readerMemory.history()).find(
    (event) => event.kind === "explained" && event.text === deleted,
  );
  if (target === undefined) throw new Error("The explanation was not recorded.");
  const restored = "An explanation that only the restored copy of the log holds.";
  const record: StampedHistoryRecord = {
    kind: "explained",
    id: randomUUID(),
    sourceId,
    versionId,
    blockId,
    term,
    action: "meaning",
    text: restored,
    body: [paragraph(restored)],
    profile: [],
    writer: installation.writerId,
    time: 500,
    counter: 0,
  };
  // A copy of the log, with the record to delete and one more, replaces it after the deletion read
  // the log and before it publishes the rewritten log.
  const log = readerLog("history");
  interleaved.beforePublishing.push({
    path: log,
    change: async () => {
      const copy = join(folder, "restored-history.jsonl");
      await writeFile(copy, (await readFile(log, "utf8")) + `${JSON.stringify(record)}\n`);
      await rename(copy, log);
    },
  });
  expect(await handlers.deleteHistoryRecord({ recordId: target.id }, null)).toEqual({
    status: 204,
  });
  expect(interleaved.beforePublishing).toEqual([]);

  const text = await readFile(log, "utf8");
  expect(text).not.toContain(deleted);
  expect(text).toContain(kept);
  expect(text).toContain(restored);
  expect(await explainedTexts()).toEqual([restored, kept]);
  expect((await readdir(path("reader", "history"))).filter((name) => name.startsWith("."))).toEqual(
    [],
  );
});

/** Explains the term twice and returns the IDs of the two history records, the first one first. */
async function twoExplanations(first: string, second: string) {
  agent.script([fauxAssistantMessage(first)]);
  await operate();
  agent.script([fauxAssistantMessage(second)]);
  await operate();
  const ids = (await library.readerMemory.history()).flatMap((event) =>
    event.kind === "explained" ? [{ id: event.id, text: event.text }] : [],
  );
  const id = (text: string) => {
    const match = ids.find((event) => event.text === text);
    if (match === undefined) throw new Error("The explanation was not recorded.");
    return match.id;
  };
  return [id(first), id(second)] as const;
}

/** Replaces a file in one step, as a synchronization tool that restores a copy does. */
async function restoreCopy(file: string, text: string) {
  const copy = join(folder, "restored-copy.jsonl");
  await writeFile(copy, text);
  await rename(copy, file);
}

it("keeps a record of a newer version that a restored copy completes while a deletion rewrites the log", async () => {
  const [deleted] = await twoExplanations("An explanation that the reader deletes.", "Another.");
  const log = readerLog("history");
  // A record of a kind that this version does not know, whose newline has not arrived yet.
  const future = JSON.stringify({
    kind: "futureKind",
    id: randomUUID(),
    writer: installation.writerId,
    time: 500,
    counter: 0,
  });
  await writeFile(log, (await readFile(log, "utf8")) + future);
  interleaved.beforePublishing.push({
    path: log,
    change: async () => restoreCopy(log, (await readFile(log, "utf8")) + "\n"),
  });
  expect(await handlers.deleteHistoryRecord({ recordId: deleted }, null)).toEqual({ status: 204 });
  expect(interleaved.beforePublishing).toEqual([]);
  const text = await readFile(log, "utf8");
  expect(text).toContain(future);
  expect(text).not.toContain("An explanation that the reader deletes.");
});

it("recovers the hold files of a profile rewrite that a stopped service left behind", async () => {
  const deleted = await addProfile("Unique text of an entry deleted before the service stopped");
  const before = await readFile(readerLog("profile"), "utf8");
  expect(await handlers.deleteProfileEntry({ entryId: deleted.id }, null)).toEqual({ status: 204 });
  const restored: StampedProfileRecord = {
    kind: "entry",
    entry: { ...deleted, id: randomUUID(), text: "Unique text that only a restored copy holds" },
    writer: installation.writerId,
    time: 500,
    counter: 0,
  };
  const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
  const hold = (text: string, name: string) =>
    writeFile(
      path("reader", "profile", `.${installation.writerId}.${digest(text)}.${name}.held`),
      text,
    );
  // The log that the deletion read, which the deletion already applied, and a copy that replaced
  // the log during a rewrite.
  await hold(before, "aaaaaaaaaaaa");
  await hold(before + `${JSON.stringify(restored)}\n`, "bbbbbbbbbbbb");
  await writeFile(
    path("reader", "profile", `.${installation.writerId}.${digest(before)}.cccccccccccc.held`),
    before + `${JSON.stringify(restored)}\n`,
  );

  await startService();
  expect((await library.readerMemory.profile()).map(({ text }) => text)).toEqual([
    restored.entry.text,
  ]);
  const text = await readFile(readerLog("profile"), "utf8");
  expect(text).not.toContain(deleted.text);
  expect(text).toContain(restored.entry.text);
  expect((await readdir(path("reader", "profile"))).filter((name) => name.startsWith("."))).toEqual(
    [],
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

it("keeps an unfinished profile entry and removal when an unrelated peer record triggers maintenance", async () => {
  const own = await addProfile(environment);
  const peerStorage = new FileStorage(path(), peer);
  const record: StampedProfileRecord = {
    kind: "entry",
    writer: peer,
    time: 200,
    counter: 0,
    entry: { ...own, id: randomUUID(), text: "Peer profile entry" },
  };
  const file = readerLog("profile");
  await writeFile(file, (await readFile(file, "utf8")).trimEnd());
  await peerStorage.writeProfileRecords([record]);
  expect(await library.readerMemory.profile()).toEqual(expect.arrayContaining([own, record.entry]));
  expect(await readFile(file, "utf8")).toMatch(/\n$/u);

  expect(await handlers.deleteProfileEntry({ entryId: record.entry.id }, null)).toEqual({
    status: 204,
  });
  const removal = await readFile(file, "utf8");
  await writeFile(file, removal.trimEnd());
  const unrelated = { ...record.entry, id: randomUUID(), text: "Unrelated profile entry" };
  await peerStorage.writeProfileRecords([{ ...record, counter: 1, entry: unrelated }]);
  const profile = await library.readerMemory.profile();
  expect(profile).toHaveLength(2);
  expect(profile).toEqual(expect.arrayContaining([own, unrelated]));
  expect(await readFile(file, "utf8")).toBe(removal);
});

it("keeps an unfinished history entry and removal when an unrelated peer record triggers maintenance", async () => {
  await library.readerMemory.record({ kind: "paused", sourceId, versionId, blockId });
  const [own] = await library.readerMemory.history();
  const peerStorage = new FileStorage(path(), peer);
  const record: StampedHistoryRecord = {
    kind: "paused",
    id: randomUUID(),
    sourceId,
    versionId,
    blockId: "conclusion",
    writer: peer,
    time: 200,
    counter: 0,
  };
  const file = readerLog("history");
  await writeFile(file, (await readFile(file, "utf8")).trimEnd());
  await peerStorage.writeHistoryRecords([record]);
  expect(await library.readerMemory.history()).toEqual([record, own]);
  expect(await readFile(file, "utf8")).toMatch(/\n$/u);

  expect(await handlers.deleteHistoryRecord({ recordId: record.id }, null)).toEqual({
    status: 204,
  });
  const removal = await readFile(file, "utf8");
  await writeFile(file, removal.trimEnd());
  const unrelated = { ...record, id: randomUUID(), counter: 1 };
  await peerStorage.writeHistoryRecords([unrelated]);
  expect(await library.readerMemory.history()).toEqual([unrelated, own]);
  expect(await readFile(file, "utf8")).toBe(removal);
});

it("drops an unparseable memory fragment when appending to the writer log", async () => {
  const entry = await addProfile(environment);
  const file = readerLog("profile");
  const complete = await readFile(file, "utf8");
  await writeFile(file, complete.trimEnd());
  await addProfile(remembered);
  const recovered = await readFile(file, "utf8");
  expect(recovered.startsWith(complete)).toBe(true);
  expect(recovered).toContain(remembered);
  await writeFile(
    file,
    recovered + '{"kind":"entry","entry":{"text":"fragment from an interrupted write',
  );
  const added = await addProfile("A new reader preference.");
  expect(await library.readerMemory.profile()).toHaveLength(3);
  expect(await library.readerMemory.profile()).toContainEqual(entry);
  expect(await library.readerMemory.profile()).toContainEqual(added);
  expect(await readFile(file, "utf8")).not.toContain("fragment from an interrupted write");
});

it("erases deleted profile text from each writer's log when that writer reads the removal", async () => {
  const original = await addProfile(environment);
  const other = await openPeer();
  const revised = await other.readerMemory.updateEntry(original.id, {
    category: "style",
    text: remembered,
  });
  expect(revised?.text).toBe(remembered);
  expect(await handlers.deleteProfileEntry({ entryId: original.id }, null)).toEqual({
    status: 204,
  });

  const deletingLog = await readFile(readerLog("profile"), "utf8");
  expect(deletingLog).not.toContain(environment);
  expect(deletingLog).not.toContain(remembered);
  expect((await libraryFiles()).join("\n")).toContain(remembered);
  expect(await other.readerMemory.profile()).toEqual([]);
  expect((await libraryFiles()).join("\n")).not.toContain(remembered);
});

async function explainedTexts(memory = library.readerMemory): Promise<string[]> {
  return (await memory.history()).flatMap((event) =>
    event.kind === "explained" ? [event.text] : [],
  );
}

async function historyLog(): Promise<string> {
  return readFile(readerLog("history"), "utf8");
}

async function revisionOf(id: string) {
  const revision = (await library.readerMemory.snapshot()).revisions.find(
    (candidate) => candidate.id === id,
  );
  if (revision === undefined) throw new Error("The entry has no revision.");
  return revision;
}

it.each(["edit", "delete"] as const)(
  "erases the explanations made with an entry's earlier text when the reader chooses to %s it",
  async (change) => {
    const entry = await addProfile(environment, "knowledge");
    const earlier = "An explanation made with the earlier entry.";
    agent.script([fauxAssistantMessage(earlier)]);
    await operate();
    await addProfile(remembered, "knowledge");
    expect(await historyLog()).toContain(earlier);
    expect(await explainedTexts()).toEqual([earlier]);

    if (change === "edit") {
      expect(
        await handlers.updateProfileEntry(
          { entryId: entry.id },
          { category: "knowledge", text: "Package manager npm on this workstation" },
        ),
      ).toMatchObject({ status: 200 });
    } else {
      expect(await handlers.deleteProfileEntry({ entryId: entry.id }, null)).toEqual({
        status: 204,
      });
    }
    expect(await historyLog()).not.toContain(earlier);
    expect(await explainedTexts()).toEqual([]);

    const later = "An explanation made after the change.";
    agent.script([fauxAssistantMessage(later)]);
    await operate();
    expect(await historyLog()).toContain(later);
    expect(await explainedTexts()).toEqual([later]);
  },
);

it("keeps the explanations of an entry that the reader saves unchanged", async () => {
  const inferred = await library.readerMemory.addEntry(
    { category: "knowledge", text: environment },
    { sourceId, conversationId: randomUUID() },
  );
  if (inferred.kind !== "added") throw new Error("The inferred entry was not added.");
  const entry = inferred.entry;
  const earlier = "An explanation made with the inferred entry.";
  agent.script([fauxAssistantMessage(earlier)]);
  await operate();

  const same = { category: entry.category, text: entry.text };
  expect(await handlers.updateProfileEntry({ entryId: entry.id }, same)).toMatchObject({
    status: 200,
    body: { entry: { id: entry.id, origin: "stated", updatedAt: entry.updatedAt } },
  });
  expect(await handlers.updateProfileEntry({ entryId: entry.id }, same)).toMatchObject({
    status: 200,
    body: { entry: { id: entry.id, origin: "stated" } },
  });
  expect(await historyLog()).toContain(earlier);
  expect(await explainedTexts()).toEqual([earlier]);

  expect(
    await handlers.updateProfileEntry(
      { entryId: entry.id },
      { category: "knowledge", text: "Package manager npm on this workstation" },
    ),
  ).toMatchObject({ status: 200 });
  expect(await historyLog()).not.toContain(earlier);
  expect(await explainedTexts()).toEqual([]);
});

it("finishes a deletion's history rewrite that failed when the profile is read again", async () => {
  const entry = await addProfile(environment, "knowledge");
  const earlier = "An explanation made with the deleted entry.";
  agent.script([fauxAssistantMessage(earlier)]);
  await operate();

  vi.spyOn(storage, "readHistoryRecords").mockRejectedValueOnce(new Error("Rewrite failed."));
  await expect(handlers.deleteProfileEntry({ entryId: entry.id }, null)).rejects.toThrow(
    "Rewrite failed.",
  );
  expect(await historyLog()).toContain(earlier);

  expect(await handlers.readerProfile({}, null)).toEqual({ status: 200, body: { entries: [] } });
  expect(await historyLog()).not.toContain(earlier);
  expect(await handlers.deleteProfileEntry({ entryId: entry.id }, null)).toEqual({ status: 204 });
  expect(await explainedTexts()).toEqual([]);
});

it("erases a writer's own stale explanation when it reads another writer's profile change", async () => {
  const entry = await addProfile(environment);
  const other = await openPeer();
  const text = "An explanation the other writer made with the earlier entry.";
  await other.readerMemory.record({
    kind: "explained",
    sourceId,
    versionId,
    blockId,
    term,
    action: "meaning",
    text,
    body: [paragraph(text)],
    profile: [await revisionOf(entry.id)],
  });
  expect(await explainedTexts()).toEqual([text]);

  expect(
    await handlers.updateProfileEntry(
      { entryId: entry.id },
      { category: "style", text: remembered },
    ),
  ).toMatchObject({ status: 200 });
  expect((await libraryFiles()).join("\n")).toContain(text);
  expect(await explainedTexts()).toEqual([]);

  expect(await other.readerMemory.profile()).toMatchObject([{ id: entry.id, text: remembered }]);
  expect((await libraryFiles()).join("\n")).not.toContain(text);
  expect(await explainedTexts(other.readerMemory)).toEqual([]);
});

it("keeps an explanation that depends on a revision that has not arrived", async () => {
  const entry = await addProfile(environment);
  const { revision } = await revisionOf(entry.id);
  const text = "An explanation made with a later revision of the entry.";
  await library.readerMemory.record({
    kind: "explained",
    sourceId,
    versionId,
    blockId,
    term,
    action: "meaning",
    text,
    body: [paragraph(text)],
    profile: [
      { id: entry.id, revision: { ...revision, writer: peer, counter: revision.counter + 5 } },
    ],
  });
  expect(await historyLog()).toContain(text);
  expect(await explainedTexts()).toEqual([text]);
});

it("makes an explanation stale with the earlier explanations its prompt holds", async () => {
  // The other writer's entry has not reached this writer's profile.
  const unread = randomUUID();
  const other = await openPeer();
  const earlier = "An explanation the other writer made with an entry this writer has not read.";
  await other.readerMemory.record({
    kind: "explained",
    sourceId,
    versionId,
    blockId,
    term,
    action: "meaning",
    text: earlier,
    body: [paragraph(earlier)],
    profile: [{ id: unread, revision: { time: 500, counter: 0, writer: peer } }],
  });
  const derived = "A follow-up that can repeat the earlier explanation.";
  agent.script([
    (context) => {
      expect(JSON.stringify(context.messages)).toContain(earlier);
      return fauxAssistantMessage(derived);
    },
  ]);
  await operate();
  expect(await explainedTexts()).toEqual([derived, earlier]);

  const removal: StampedProfileRecord = {
    kind: "entryRemoved",
    id: unread,
    writer: peer,
    time: 600,
    counter: 0,
  };
  await new FileStorage(path(), peer).writeProfileRecords([removal]);
  expect(await handlers.readerProfile({}, null)).toEqual({ status: 200, body: { entries: [] } });
  expect(await historyLog()).not.toContain(derived);
  expect(await explainedTexts()).toEqual([]);
});

it("records the revisions of the profile in the prompt when a peer publishes during the snapshot", async () => {
  const memory = library.readerMemory;
  const peerStorage = new FileStorage(path(), peer);
  const peerText = "A peer entry published while the snapshot is read";
  const published: StampedProfileRecord = {
    kind: "entry",
    writer: peer,
    time: 200,
    counter: 0,
    entry: {
      id: randomUUID(),
      category: "style",
      text: peerText,
      origin: "stated",
      createdAt: 200,
      updatedAt: 200,
    },
  };
  // The peer's profile log appears right after the snapshot's first read of the profile.
  let armed = false;
  const readProfileRecords = storage.readProfileRecords.bind(storage);
  vi.spyOn(storage, "readProfileRecords").mockImplementation(async () => {
    const records = await readProfileRecords();
    if (armed) {
      armed = false;
      await peerStorage.writeProfileRecords([published]);
    }
    return records;
  });
  const snapshot = memory.snapshot.bind(memory);
  vi.spyOn(memory, "snapshot").mockImplementationOnce(() => {
    armed = true;
    return snapshot();
  });
  const text = "An explanation made without the peer entry.";
  agent.script([
    (context) => {
      expect(JSON.stringify(context.messages)).not.toContain(peerText);
      return fauxAssistantMessage(text);
    },
  ]);
  await operate();
  expect(await memory.profile()).toMatchObject([{ text: peerText }]);

  await peerStorage.writeProfileRecords([
    { kind: "entryRemoved", id: published.entry.id, writer: peer, time: 300, counter: 0 },
  ]);
  expect(await handlers.readerProfile({}, null)).toEqual({ status: 200, body: { entries: [] } });
  expect(await historyLog()).toContain(text);
  expect(await explainedTexts()).toEqual([text]);
});

it("keeps an entry removed and erases its explanation although another writer confirmed it later", async () => {
  const added = await library.readerMemory.addEntry(
    { category: "knowledge", text: environment },
    { sourceId, conversationId: randomUUID() },
  );
  if (added.kind !== "added") throw new Error("The inferred entry was not added.");
  const { id, category, text: entryText, createdAt, updatedAt } = added.entry;
  const { revision } = await revisionOf(id);
  const earlier = "An explanation made with the inferred entry.";
  agent.script([fauxAssistantMessage(earlier)]);
  await operate();

  const deleting = "peer000001";
  const confirming = "peer000002";
  await new FileStorage(path(), deleting).writeProfileRecords([
    { kind: "entryRemoved", id, writer: deleting, time: 300, counter: 0 },
  ]);
  await publishProfileLog(confirming, [
    {
      kind: "entry",
      entry: { id, category, text: entryText, origin: "stated", createdAt, updatedAt },
      revision,
      writer: confirming,
      time: 400,
      counter: 0,
    },
  ]);
  expect(await readFile(readerLog("profile", confirming), "utf8")).toContain(entryText);
  // The confirmation keeps the revision that the removal orders after, so the entry stays removed.
  expect(await handlers.readerProfile({}, null)).toEqual({ status: 200, body: { entries: [] } });
  expect(await readFile(readerLog("profile"), "utf8")).not.toContain(entryText);
  expect(await historyLog()).not.toContain(earlier);
  expect(await explainedTexts()).toEqual([]);
});

it("keeps an edit in force and on disk when another writer later confirms the earlier text", async () => {
  const added = await library.readerMemory.addEntry(
    { category: "knowledge", text: environment },
    { sourceId, conversationId: randomUUID() },
  );
  if (added.kind !== "added") throw new Error("The inferred entry was not added.");
  const { id, category, createdAt, updatedAt } = added.entry;
  const { revision: original } = await revisionOf(id);
  const earlier = "An explanation made with the inferred entry.";
  agent.script([fauxAssistantMessage(earlier)]);
  await operate();

  const edited = "Package manager npm on this workstation";
  expect(
    await handlers.updateProfileEntry({ entryId: id }, { category, text: edited }),
  ).toMatchObject({ status: 200 });
  const later = "An explanation made with the edited entry.";
  agent.script([fauxAssistantMessage(later)]);
  await operate();
  const { revision: edit } = await revisionOf(id);

  // A writer that had not read the edit confirms the inferred entry, stamped after the edit.
  const confirming = "peer000002";
  await publishProfileLog(confirming, [
    {
      kind: "entry",
      entry: { id, category, text: environment, origin: "stated", createdAt, updatedAt },
      revision: original,
      writer: confirming,
      time: edit.time + 100,
      counter: 0,
    },
  ]);
  expect(await readFile(readerLog("profile", confirming), "utf8")).toContain(environment);
  expect(await handlers.readerProfile({}, null)).toMatchObject({
    status: 200,
    body: { entries: [{ id, text: edited }] },
  });
  expect(await readFile(readerLog("profile"), "utf8")).toContain(edited);
  expect(await historyLog()).toContain(later);
  expect(await explainedTexts()).toEqual([later]);
});

it("keeps the profile records that reach the writer's log between its scan and its rewrite", async () => {
  const entry = await addProfile(environment);
  const own = installation.writerId;
  const edited = "Package manager npm on this workstation";
  const restored: StampedProfileRecord[] = [
    {
      kind: "entry",
      entry: { ...entry, text: edited, updatedAt: 500 },
      writer: own,
      time: 500,
      counter: 0,
    },
    {
      kind: "entry",
      entry: { ...entry, id: randomUUID(), text: remembered, createdAt: 500, updatedAt: 500 },
      writer: own,
      time: 500,
      counter: 1,
    },
  ];
  // A peer record makes the next read maintain this writer's log. A restored copy of the log, with
  // an edit and an entry that the read's scan has not seen, replaces it before the rewrite reads it.
  await publishProfileLog(peer, [
    {
      kind: "entry",
      entry: {
        ...entry,
        id: randomUUID(),
        text: "Reads on a train",
        createdAt: 200,
        updatedAt: 200,
      },
      writer: peer,
      time: 200,
      counter: 0,
    },
  ]);
  const log = readerLog("profile");
  interleaved.before = {
    path: log,
    change: async () => {
      const current = await readFile(log, "utf8");
      await writeFile(log, current + restored.map((r) => `${JSON.stringify(r)}\n`).join(""));
    },
  };
  await handlers.readerProfile({}, null);
  expect(interleaved.before).toBeUndefined();

  const text = await readFile(log, "utf8");
  expect(text).toContain(edited);
  expect(text).toContain(remembered);
  expect((await library.readerMemory.profile()).map(({ text }) => text).sort()).toEqual(
    [edited, remembered, "Reads on a train"].sort(),
  );
});

it("keeps an explanation whose revision is in transit when a confirmation of an earlier revision and an unrelated removal arrive", async () => {
  const other = await openPeer();
  const entryId = randomUUID();
  const base = {
    id: entryId,
    category: "environment" as const,
    from: { sourceId, conversationId: randomUUID() },
  };
  const unrelated = randomUUID();
  await new FileStorage(path(), "peer000003").writeProfileRecords([
    {
      kind: "entry",
      entry: {
        ...base,
        id: unrelated,
        text: remembered,
        origin: "inferred",
        createdAt: 100,
        updatedAt: 100,
      },
      writer: "peer000003",
      time: 100,
      counter: 1,
    },
  ]);
  expect(await library.readerMemory.deleteEntry(unrelated)).toBe(true);

  // Another writer explains the term with an edit of an entry whose records have not arrived here.
  const edit = { time: 300, counter: 0, writer: "peer000004" };
  const derived = "An explanation made with the edited entry.";
  await other.readerMemory.record({
    kind: "explained",
    sourceId,
    versionId,
    blockId,
    term,
    action: "meaning",
    text: derived,
    body: [paragraph(derived)],
    profile: [{ id: entryId, revision: edit }],
  });
  const followUp = "A follow-up that can repeat the explanation of the edited entry.";
  agent.script([
    (context) => {
      expect(JSON.stringify(context.messages)).toContain(derived);
      expect(JSON.stringify(context.messages)).not.toContain(environment);
      return fauxAssistantMessage(followUp);
    },
  ]);
  await operate();

  // The entry's original record arrives with a confirmation of it by a writer that never read the
  // edit, stamped after the edit.
  const original = { time: 100, counter: 0, writer: "peer000006" };
  const originalEntry = { ...base, text: environment, createdAt: 100, updatedAt: 100 };
  await new FileStorage(path(), original.writer).writeProfileRecords([
    { kind: "entry", entry: { ...originalEntry, origin: "inferred" }, ...original },
  ]);
  await new FileStorage(path(), "peer000005").writeProfileRecords([
    {
      kind: "entry",
      entry: { ...originalEntry, origin: "stated" },
      revision: original,
      writer: "peer000005",
      time: 400,
      counter: 0,
    },
  ]);
  expect(await handlers.readerProfile({}, null)).toMatchObject({
    status: 200,
    body: { entries: [{ id: entryId, text: environment, origin: "stated" }] },
  });
  expect(await historyLog()).toContain(followUp);
  expect(await explainedTexts()).toEqual([followUp, derived]);

  // The edit arrives. It is the revision both explanations were made with, and the confirmation of
  // the earlier revision does not outrank it.
  const editedText = "Package manager npm on this workstation";
  await new FileStorage(path(), edit.writer).writeProfileRecords([
    {
      kind: "entry",
      entry: { ...base, text: editedText, origin: "stated", createdAt: 100, updatedAt: 300 },
      ...edit,
    },
  ]);
  expect(await handlers.readerProfile({}, null)).toMatchObject({
    status: 200,
    body: { entries: [{ id: entryId, text: editedText }] },
  });
  expect(await historyLog()).toContain(followUp);
  expect(await explainedTexts()).toEqual([followUp, derived]);
});

it("makes an explanation stale with an earlier explanation recorded without its prompt's profile", async () => {
  const other = await openPeer();
  const earlier = "An explanation the other writer recorded without the entries of its prompt.";
  await other.readerMemory.record({
    kind: "explained",
    sourceId,
    versionId,
    blockId,
    term,
    action: "meaning",
    text: earlier,
    body: [paragraph(earlier)],
  });
  const derived = "A follow-up that can repeat the earlier explanation.";
  agent.script([
    (context) => {
      expect(JSON.stringify(context.messages)).toContain(earlier);
      return fauxAssistantMessage(derived);
    },
  ]);
  await operate();
  expect(await explainedTexts()).toEqual([derived, earlier]);

  // An edit of an entry that this writer's profile never held.
  const editing = "peer000002";
  await new FileStorage(path(), editing).writeProfileRecords([
    {
      kind: "entry",
      entry: {
        id: randomUUID(),
        category: "style",
        text: remembered,
        origin: "stated",
        createdAt: 100,
        updatedAt: 300,
      },
      writer: editing,
      time: 300,
      counter: 0,
    },
  ]);
  expect(await handlers.readerProfile({}, null)).toMatchObject({ status: 200 });
  expect(await historyLog()).not.toContain(derived);
  expect(await explainedTexts()).toEqual([]);
});

it("erases an explanation recorded without its prompt's profile after a later edit", async () => {
  const entry = await addProfile(environment);
  const text = "An explanation recorded without the entries of its prompt.";
  await library.readerMemory.record({
    kind: "explained",
    sourceId,
    versionId,
    blockId,
    term,
    action: "meaning",
    text,
    body: [paragraph(text)],
  });
  await addProfile(remembered);
  expect(await historyLog()).toContain(text);
  expect(await explainedTexts()).toEqual([text]);

  expect(
    await handlers.updateProfileEntry(
      { entryId: entry.id },
      { category: "environment", text: "Package manager npm on this workstation" },
    ),
  ).toMatchObject({ status: 200 });
  expect(await historyLog()).not.toContain(text);
  expect(await explainedTexts()).toEqual([]);
});

it("preserves concurrent profile additions at the per-writer limit and refuses further additions", async () => {
  const peerStorage = new FileStorage(path(), peer);
  await peerStorage.writeProfileRecords(
    Array.from({ length: PROFILE_LIMIT - 1 }, (_, counter) => ({
      kind: "entry",
      writer: peer,
      time: 100,
      counter,
      entry: {
        id: randomUUID(),
        category: "environment",
        text: `Profile fixture ${String(counter)}`,
        origin: "stated",
        createdAt: 100,
        updatedAt: 100,
      },
    })),
  );
  const other = await openPeer();
  const local = await addProfile(environment);
  const held = join(folder, "local-profile.jsonl");
  await rename(readerLog("profile"), held);
  const remote = await other.readerMemory.addEntry({ category: "style", text: remembered });
  expect(remote.kind).toBe("added");
  if (remote.kind !== "added") throw new Error("The peer did not accept its addition.");
  await rename(held, readerLog("profile"));
  const merged = await library.readerMemory.profile();
  expect(merged).toHaveLength(PROFILE_LIMIT + 1);
  expect(merged).toEqual(expect.arrayContaining([local, remote.entry]));
  expect(
    await other.readerMemory.addEntry({ category: "style", text: "Another preference" }),
  ).toEqual({ kind: "profileFull" });
  expect(
    await handlers.addProfileEntry({}, { category: "style", text: "Another preference" }),
  ).toEqual({ status: 409, body: { error: "profileFull" } });
});

it("broadcasts a peer history clear and external profile changes to two connected clients", async () => {
  const entry = await addProfile(environment);
  const other = await openPeer();
  await library.readerMemory.record({ kind: "paused", sourceId, versionId, blockId });
  expect(await library.readerMemory.historySummary()).toMatchObject({ passages: 1 });
  const secret = "0123456789abcdef".repeat(4);
  const transport = await startTransport({
    secret,
    webRoot: folder,
    log: () => undefined,
    handlers: (broadcast) => createHandlers({ ...parts, broadcast }),
    asset: () => Promise.resolve(undefined),
    fetched: () => Promise.resolve(undefined),
  });
  const host = `127.0.0.1:${String(transport.port)}`;
  const headers = { Cookie: `interleaf_secret=${secret}`, Origin: `http://${host}` };
  const sockets = [0, 1].map(() => new WebSocket(`ws://${host}${EVENTS_PATH}`, { headers }));
  const received = sockets.map((socket) => {
    const changes: unknown[] = [];
    socket.on("message", (bytes: Buffer) => {
      const event = JSON.parse(bytes.toString()) as ServerMessage;
      if (event.type === "readerMemoryChanged") changes.push(event);
    });
    return changes;
  });
  try {
    await Promise.all(sockets.map((socket) => once(socket, "open")));
    await other.readerMemory.clearHistory();
    expect(await readFile(readerLog("history"), "utf8")).toContain('"kind":"paused"');
    const history = await fetch(`http://${host}/api/reader/history`, { headers });
    expect(await history.json()).toEqual({ explained: [], passages: 0 });
    expect(await readFile(readerLog("history"), "utf8")).not.toContain('"kind":"paused"');

    expect(await readFile(readerLog("profile"), "utf8")).toContain(entry.text);
    await rm(readerLog("profile"));
    const profile = await fetch(`http://${host}/api/reader/profile`, { headers });
    expect(await profile.json()).toEqual({ entries: [] });
    const expected = [
      { type: "readerMemoryChanged", part: "history" },
      { type: "readerMemoryChanged", part: "profile" },
    ];
    await vi.waitFor(() => {
      expect(received).toEqual([expected, expected]);
    });
  } finally {
    for (const socket of sockets) socket.close();
    await transport.close();
  }
});

it("deduplicates a retried pause before retention after an answer is lost", async () => {
  const text = "The oldest retained explanation.";
  const explanation: StampedHistoryRecord = {
    kind: "explained",
    id: randomUUID(),
    sourceId,
    versionId,
    blockId,
    term,
    action: "meaning",
    text,
    body: [paragraph(text)],
    writer: installation.writerId,
    time: 1,
    counter: 0,
  };
  const pauses: StampedHistoryRecord[] = Array.from({ length: 1_998 }, (_, counter) => ({
    kind: "paused",
    id: randomUUID(),
    sourceId,
    versionId,
    blockId,
    writer: installation.writerId,
    time: 2,
    counter,
  }));
  const lines = (records: readonly StampedHistoryRecord[]) =>
    records.map((record) => `${JSON.stringify(record)}\n`).join("");
  await mkdir(path("reader", "history"), { recursive: true });
  await writeFile(readerLog("history"), lines([explanation, ...pauses]));

  const request = { id: randomUUID(), versionId, blockId };
  await handlers.reportPause({ sourceId }, request);
  const persisted = await readFile(readerLog("history"), "utf8");
  expect(persisted.trimEnd().split("\n")).toHaveLength(2_000);
  expect(persisted).toContain(`"id":"${request.id}"`);
  expect(persisted).toContain(text);

  await startService();
  expect(await handlers.reportPause({ sourceId }, request)).toEqual({ status: 204 });
  expect(await readFile(readerLog("history"), "utf8")).toBe(persisted);

  const peerRequest = { id: randomUUID(), versionId, blockId };
  await writeFile(
    readerLog("history", peer),
    lines([{ ...explanation, id: peerRequest.id, writer: peer }]),
  );
  expect(await handlers.reportPause({ sourceId }, peerRequest)).toEqual({ status: 204 });
  expect(await readFile(readerLog("history"), "utf8")).toBe(persisted);
});

it.each(["clear", "remove", "delete the history folder"] as const)(
  "deduplicates a pause after the reader chooses to %s",
  async (erase) => {
    const request = { id: randomUUID(), versionId, blockId };
    expect(await handlers.reportPause({ sourceId }, request)).toEqual({ status: 204 });
    if (erase === "clear") {
      expect(await handlers.clearHistory({}, null)).toEqual({ status: 204 });
    } else if (erase === "remove") {
      expect(await handlers.deleteHistoryRecord({ recordId: request.id }, null)).toEqual({
        status: 204,
      });
    } else {
      await rm(path("reader", "history"), { recursive: true });
    }

    installation = await Installation.open(folder);
    await startService();
    const before = await snapshotFiles();
    expect(await handlers.reportPause({ sourceId }, request)).toEqual({ status: 204 });
    expect(await library.readerMemory.history()).toEqual([]);
    expect(await snapshotFiles()).toEqual(before);
  },
);

it("deduplicates a pause after restart when retention has already removed it", async () => {
  const request = { id: randomUUID(), versionId, blockId };
  expect(await handlers.reportPause({ sourceId }, request)).toEqual({ status: 204 });
  const firstPause = await readFile(readerLog("history"), "utf8");
  const text = "The explanation retained after the original pause aged out.";
  const stamp = { sourceId, versionId, blockId, writer: installation.writerId, time: 200 };
  const explanation: StampedHistoryRecord = {
    ...stamp,
    kind: "explained",
    id: randomUUID(),
    term,
    action: "meaning",
    text,
    body: [paragraph(text)],
    counter: 0,
  };
  const questions: StampedHistoryRecord[] = Array.from({ length: 1_999 }, (_, index) => ({
    ...stamp,
    kind: "asked",
    id: randomUUID(),
    via: "conversation",
    counter: index + 1,
  }));
  await writeFile(
    readerLog("history"),
    firstPause +
      [explanation, ...questions].map((record) => JSON.stringify(record) + "\n").join(""),
  );
  const history = await library.readerMemory.history();
  expect(history).toHaveLength(2_000);
  expect(history.at(-1)).toEqual(explanation);
  expect(history.find(({ id }) => id === request.id)).toBeUndefined();
  expect(await readFile(readerLog("history"), "utf8")).not.toContain(request.id);

  installation = await Installation.open(folder);
  await startService();
  const before = await snapshotFiles();
  expect(await handlers.reportPause({ sourceId }, request)).toEqual({ status: 204 });
  expect(await library.readerMemory.history()).toEqual(history);
  expect(await snapshotFiles()).toEqual(before);
  expect(await readFile(readerLog("history"), "utf8")).toContain(text);
});

it("remembers a pause before its history write and retains only the newest 1,000 receipts", async () => {
  const ids = Array.from({ length: 1_000 }, () => randomUUID());
  const receipts = join(folder, "pause-receipts.toml");
  await writeFile(receipts, stringify({ ids }));
  installation = await Installation.open(folder);
  await startService();

  const request = { id: randomUUID(), versionId, blockId };
  const failure = new Error("The history log could not be written.");
  vi.spyOn(storage, "writeHistoryRecords").mockRejectedValueOnce(failure);
  await expect(handlers.reportPause({ sourceId }, request)).rejects.toThrow(failure);
  expect(parse(await readFile(receipts, "utf8"))).toEqual({ ids: [...ids.slice(1), request.id] });

  installation = await Installation.open(folder);
  await startService();
  const before = await snapshotFiles();
  expect(await handlers.reportPause({ sourceId }, request)).toEqual({ status: 204 });
  expect(await library.readerMemory.history()).toEqual([]);
  expect(await snapshotFiles()).toEqual(before);
});

it("maintains the originating history file when a duplicate pause observes a peer removal", async () => {
  const text = "An explanation removed by the other writer.";
  const explanationId = randomUUID();
  await library.readerMemory.record(
    {
      kind: "explained",
      sourceId,
      versionId,
      blockId,
      action: "meaning",
      term,
      text,
      body: [paragraph(text)],
    },
    explanationId,
  );
  const request = { id: randomUUID(), versionId, blockId };
  expect(await handlers.reportPause({ sourceId }, request)).toEqual({ status: 204 });
  const other = await openPeer();
  expect(await other.readerMemory.deleteHistoryRecord(explanationId)).toBe(true);
  expect(await readFile(readerLog("history"), "utf8")).toContain(text);
  events.length = 0;

  expect(await handlers.reportPause({ sourceId }, request)).toEqual({ status: 204 });
  const cleaned = await readFile(readerLog("history"), "utf8");
  expect(cleaned).not.toContain(text);
  expect(cleaned.trim().split("\n")).toEqual([expect.stringContaining(request.id)]);
  expect(events).toEqual([{ type: "readerMemoryChanged", part: "history" }]);
  expect(await library.readerMemory.history()).toEqual([
    expect.objectContaining({ kind: "paused", id: request.id }),
  ]);
});

it("validates pauses, erases removed history and keeps events after a peer clear", async () => {
  expect(
    await handlers.reportPause({ sourceId }, { id: randomUUID(), versionId, blockId: "unknown" }),
  ).toEqual({
    status: 422,
    body: { error: "blockNotFound" },
  });
  expect(
    await handlers.reportPause({ sourceId }, { id: randomUUID(), versionId, blockId }),
  ).toEqual({ status: 204 });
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
  expect(
    await handlers.reportPause({ sourceId }, { id: randomUUID(), versionId, blockId }),
  ).toEqual({ status: 204 });
  expect(await handlers.readingHistory({}, null)).toMatchObject({ body: { passages: 1 } });
  expect(await handlers.clearHistory({}, null)).toEqual({ status: 204 });
  expect(await handlers.readingHistory({}, null)).toEqual({
    status: 200,
    body: { explained: [], passages: 0 },
  });
});

it("keeps reader memory within its share of a small model's context window", async () => {
  await startService({ contextWindow: 8192 });
  const detail =
    "The reader works through each chapter slowly, checks every claim against a second source, and wants the reasoning laid out in full sentences rather than in short lists. ";
  for (let index = 0; index < 100; index += 1) {
    await addProfile(`Entry ${String(index)}. ${detail.repeat(3)}`.slice(0, 490), "style");
  }
  const prompts: string[] = [];
  agent.script([
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("An example within the reader's setup.");
    },
  ]);
  await operate("example");

  const prompt = prompts[0] ?? "";
  const kept = prompt.match(/Entry \d+\./g) ?? [];
  expect(kept.length).toBeGreaterThan(0);
  expect(kept.length).toBeLessThan(100);
  expect(estimateTokens(prompt)).toBeLessThan(8192 * 0.75);
});

it("filters reader profile categories by task policy (excluding environment from meaning)", async () => {
  await addProfile(environment, "environment");
  await addProfile("Graduate student in inorganic chemistry.", "knowledge");

  const prompts: string[] = [];
  agent.script([
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("A concise definition.");
    },
    (context) => {
      prompts.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("A concrete workstation example.");
    },
  ]);

  await operate("meaning");
  await operate("example");

  expect(prompts[0]).toContain("Graduate student in inorganic chemistry.");
  expect(prompts[0]).not.toContain(environment);
  expect(prompts[1]).toContain(environment);
  expect(prompts[1]).toContain("Graduate student in inorganic chemistry.");
});
