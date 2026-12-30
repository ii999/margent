import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { indexLeafBlocks, type Patch } from "@margent/document";
import type { OperationRequest, ServerMessage } from "@margent/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Parts } from "../api.js";
import { Documents } from "../documents.js";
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
import { createHandlers } from "../api.js";
import { finishReading } from "../testing/reading.js";

let folder: string;
let library: Library;
let installation: Installation;
let sourceId: string;
let versionId: string;
let blockIds: string[];
let messages: ServerMessage[];
let agent: ScriptedAgent;
let parts: Parts;

async function setUp(options: Parameters<typeof createScriptedAgent>[0] = {}): Promise<void> {
  agent = await createScriptedAgent(options);
  parts = createParts(library, installation, (message) => messages.push(message), agent);
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "margent-operations-"));
  installation = await Installation.open(folder);
  const storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  library = new Library({ storage, installation, clock: new HybridClock() });
  const input = join(folder, "source.txt");
  await writeFile(input, "The ledger was balanced.\n\nCapital moved abroad in search of returns.");
  const imported = await library.import({ kind: "path", path: input });
  if (!imported.ok) throw new Error("Fixture import failed.");
  sourceId = imported.source.id;
  versionId = imported.source.versionId;
  blockIds = [...indexLeafBlocks(await library.source(sourceId, versionId)).keys()];
  messages = [];
  await setUp();
});

afterEach(async () => {
  await parts.operations.settled();
  await library.measurementsWritten();
  await rm(folder, { recursive: true, force: true });
});

function request(overrides: Partial<OperationRequest> = {}): OperationRequest {
  return {
    versionId,
    transactionId: "client-transaction",
    action: "background",
    selection: {
      kind: "prose",
      anchor: { blockId: blockIds[1] ?? "", quote: "Capital moved abroad" },
      text: "Capital moved abroad",
    },
    readerLanguage: "en",
    ...overrides,
  };
}

function ended(): ServerMessage | undefined {
  return messages.find((message) => message.type === "operationEnded");
}

async function usageRecords(): Promise<Record<string, unknown>[]> {
  const usage = join(installation.settings.library, "usage");
  const files = await readdir(usage);
  const text = await readFile(join(usage, files[0] ?? ""), "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("operations on a selection", () => {
  it("streams an answer, commits it as an agent patch, and records the call's usage", async () => {
    agent.script([fauxAssistantMessage(fauxText("Investors sought **higher** yields abroad."))]);
    const started = await parts.operations.start(sourceId, request());
    expect(started.status).toBe(200);
    await parts.operations.settled();

    const types = messages.map((message) => message.type);
    expect(types[0]).toBe("operationStarted");
    expect(types).toContain("operationOutput");
    expect(types.slice(-2)).toEqual(["layerTransaction", "operationEnded"]);
    const streamed = messages
      .filter((message) => message.type === "operationOutput")
      .map((message) => message.text)
      .join("");
    expect(streamed).toBe("Investors sought **higher** yields abroad.");
    expect(ended()).toMatchObject({ outcome: { kind: "committed", sequence: 1 } });

    const layer = await library.loadLayer(sourceId, versionId);
    expect(layer.patches).toHaveLength(1);
    expect(layer.patches[0]).toMatchObject({
      author: "agent",
      operation: "insertBlocks",
      trigger: { kind: "readerAction" },
      anchor: { blockId: blockIds[1], quote: "Capital moved abroad" },
    });

    const [record] = await usageRecords();
    expect(record).toMatchObject({
      kind: "usage",
      provider: "scripted",
      model: "scripted-reader",
      operation: "background",
      sourceId,
    });
    const prompt = ["input", "cacheRead", "cacheWrite"].map((key) => Number(record?.[key]));
    expect(prompt.reduce((sum, value) => sum + value)).toBeGreaterThan(0);
    expect(record?.["output"]).toBeGreaterThan(0);
    expect(typeof record?.["cost"]).toBe("number");
    expect(JSON.stringify(record)).not.toContain("Capital");
  });

  it("gives a client that subscribes during the stream the output from its beginning", async () => {
    await setUp({ tokensPerSecond: 40 });
    const answer = "A long explanation that arrives in several portions over time.";
    agent.script([fauxAssistantMessage(fauxText(answer))]);
    await parts.operations.start(sourceId, request());
    while (!messages.some((message) => message.type === "operationOutput")) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const late: ServerMessage[] = [];
    const lateDocuments: Documents = parts.documents;
    await lateDocuments.subscribe({ type: "subscribeLayer", sourceId }, (message) =>
      late.push(message),
    );
    await parts.operations.settled();
    const replayed = late.filter((message) => message.type !== "layerSnapshot");
    expect(replayed[0]).toMatchObject({ type: "operationStarted", form: "insertBlocks" });
    expect(replayed[1]).toMatchObject({ type: "operationOutput", offset: 0 });
    const replayedText = replayed[1]?.type === "operationOutput" ? replayed[1].text : "";
    expect(answer.startsWith(replayedText)).toBe(true);
    expect(replayed[2]).toMatchObject({ type: "readingTasksReplayed", running: [], ended: [] });
    expect(replayed[3]).toEqual({ type: "operationsReplayed", sourceId, popovers: [], ended: [] });
  });

  it("replays the outcome of an operation that ended to a window that subscribes afterwards", async () => {
    agent.script([fauxAssistantMessage(fauxText("A background note."))]);
    const started = await parts.operations.start(sourceId, request());
    await parts.operations.settled();
    const operationId = started.status === 200 ? (started.body?.operationId ?? "") : "";
    const late: ServerMessage[] = [];
    await parts.documents.subscribe({ type: "subscribeLayer", sourceId }, (message) =>
      late.push(message),
    );
    expect(late.at(-1)).toMatchObject({
      type: "operationsReplayed",
      ended: [{ operationId, action: request().action, outcome: { kind: "committed" } }],
    });
  });

  it("ends the replay of a subscription with the popovers the service keeps", async () => {
    agent.script([fauxAssistantMessage(fauxText("Recorded in balance."))]);
    const anchor = { blockId: blockIds[0] ?? "", quote: "ledger" };
    const started = await parts.operations.start(
      sourceId,
      request({ action: "meaning", selection: { kind: "word", anchor, text: "ledger" } }),
    );
    await parts.operations.settled();
    const operationId = started.status === 200 ? (started.body?.operationId ?? "") : "";
    // A window that subscribes after the operation ended, as after a reconnection.
    const late: ServerMessage[] = [];
    await parts.documents.subscribe({ type: "subscribeLayer", sourceId }, (message) =>
      late.push(message),
    );
    expect(late.map((message) => message.type)).toEqual([
      "layerSnapshot",
      "readingTasksReplayed",
      "operationsReplayed",
    ]);
    expect(late.at(-1)).toMatchObject({
      type: "operationsReplayed",
      popovers: [
        {
          operationId,
          body: [
            { type: "paragraph", content: [{ type: "text", text: "Recorded in balance." }] },
            {
              type: "paragraph",
              content: [
                {
                  type: "emphasis",
                  children: [
                    { type: "text", text: "This answer includes no source quotation to check." },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("commits nothing and reports a cut-off when the answer stops at the output limit", async () => {
    agent.script([
      fauxAssistantMessage(fauxText("Investors sought higher yields"), { stopReason: "length" }),
    ]);
    await parts.operations.start(
      sourceId,
      request({
        action: "paraphrase",
        selection: {
          kind: "prose",
          anchor: {
            blockId: blockIds[1] ?? "",
            quote: "Capital moved abroad in search of returns.",
          },
          text: "Capital moved abroad in search of returns.",
        },
      }),
    );
    await parts.operations.settled();
    expect(ended()).toMatchObject({ outcome: { kind: "failed", reason: "cutOff" } });
    expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
  });

  it("anchors a result on rewritten text to the transform that produced it", async () => {
    const rewrite: Patch = {
      id: "plain",
      kind: "transform",
      operation: "rewrite",
      anchor: { blockId: blockIds[1] ?? "", quote: "Capital moved abroad in search of returns." },
      author: "agent",
      trigger: { kind: "readerAction" },
      pinned: false,
      enabled: true,
      createdAt: 1,
      replacement: [{ type: "text", text: "Money left the country — to earn more." }],
    };
    await parts.documents.submit(sourceId, {
      versionId,
      transactionId: "rewrite",
      transaction: { operations: [{ type: "add", patch: rewrite }] },
    });
    const prompts: string[] = [];
    agent.script([
      (context) => {
        prompts.push(JSON.stringify(context));
        return fauxAssistantMessage(fauxText("It means investors sent funds overseas."));
      },
    ]);
    const anchor = { blockId: blockIds[1] ?? "", transformId: "plain", quote: "country - to earn" };
    const wrongText = await parts.operations.start(
      sourceId,
      request({
        action: "example",
        selection: { kind: "prose", anchor, text: "country - to earn" },
      }),
    );
    expect(wrongText).toEqual({ status: 422, body: { error: "anchorUnresolved" } });
    expect(agent.calls()).toBe(0);

    const started = await parts.operations.start(
      sourceId,
      request({
        action: "example",
        selection: { kind: "prose", anchor, text: "country — to earn" },
      }),
    );
    expect(started.status).toBe(200);
    await parts.operations.settled();
    expect(prompts[0]).toContain("country — to earn");
    expect(ended()).toMatchObject({ outcome: { kind: "committed" } });
    const layer = await library.loadLayer(sourceId, versionId);
    expect(layer.patches.find((patch) => patch.id !== "plain")?.anchor).toEqual(anchor);
  });

  it("keeps a popover until it is pinned, and a pinned popover is a patch after a restart", async () => {
    agent.script([
      fauxAssistantMessage(fauxText("Recorded in balance.")),
      fauxAssistantMessage(fauxText("Dismissed meaning.")),
    ]);
    const anchor = { blockId: blockIds[0] ?? "", quote: "ledger" };
    const meaning = request({
      action: "meaning",
      selection: { kind: "word", anchor, text: "ledger" },
    });
    const kept = await parts.operations.start(sourceId, meaning);
    await parts.operations.settled();
    expect(ended()).toMatchObject({ outcome: { kind: "popover" } });
    expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);

    const keptId = kept.status === 200 ? (kept.body?.operationId ?? "") : "";
    expect((await parts.operations.pin(keptId, "pin-transaction")).status).toBe(200);

    messages.length = 0;
    const dismissed = await parts.operations.start(sourceId, meaning);
    await parts.operations.settled();
    const dismissedId = dismissed.status === 200 ? (dismissed.body?.operationId ?? "") : "";
    expect((await parts.operations.dismiss(dismissedId)).status).toBe(204);
    expect((await parts.operations.dismiss(dismissedId)).status).toBe(404);

    // A new service loads the layer from the library.
    const restarted = new Documents(library, () => undefined);
    const layer = (await restarted.current(sourceId))?.layer;
    expect(layer?.patches).toHaveLength(1);
    expect(layer?.patches[0]).toMatchObject({
      operation: "popover",
      pinned: true,
      author: "agent",
    });
    const libraryText = await readFile(
      join(
        installation.settings.library,
        "sources",
        sourceId,
        "records",
        `${installation.writerId}.jsonl`,
      ),
      "utf8",
    );
    expect(libraryText).not.toContain("Dismissed meaning");
  });

  it("commits nothing when the reader cancels", async () => {
    await setUp({ tokensPerSecond: 20 });
    agent.script([fauxAssistantMessage(fauxText("An answer that is cancelled before it ends."))]);
    const started = await parts.operations.start(sourceId, request());
    const operationId = started.status === 200 ? (started.body?.operationId ?? "") : "";
    while (!messages.some((message) => message.type === "operationOutput")) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(parts.operations.cancel(operationId).status).toBe(204);
    await parts.operations.settled();
    expect(ended()).toMatchObject({ outcome: { kind: "cancelled" } });
    expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
    expect(parts.operations.cancel(operationId).status).toBe(404);
  });

  it("cancels the operations of a revoked phone, one still in preparation included, and no others", async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const answer = async () => {
      await released;
      return fauxAssistantMessage(fauxText("Investors sought higher yields."));
    };
    agent.script([answer, answer]);
    const handlers = createHandlers(parts);
    const start = (transactionId: string, deviceId?: string) =>
      handlers.startOperation({ sourceId }, request({ transactionId }), undefined, deviceId);
    const outcome = async (started: ReturnType<typeof start>) => {
      const result = await started;
      const operationId = result.status === 200 ? result.body?.operationId : undefined;
      const event = messages.find(
        (message) => message.type === "operationEnded" && message.operationId === operationId,
      );
      return event?.type === "operationEnded" ? event.outcome.kind : undefined;
    };
    try {
      const phone = start("phone", "revoked-phone");
      const desktop = start("desktop");
      expect((await phone).status).toBe(200);
      expect((await desktop).status).toBe(200);
      await vi.waitFor(() => {
        expect(agent.calls()).toBe(2);
      });
      const preparing = start("preparing", "revoked-phone");
      handlers.revokeDevice("revoked-phone");
      expect((await preparing).status).toBe(404);
      release();
      await parts.operations.settled();
      expect(await outcome(phone)).toBe("cancelled");
      expect(await outcome(desktop)).toBe("committed");
      expect(agent.calls()).toBe(2);
      expect((await library.loadLayer(sourceId, versionId)).patches).toHaveLength(1);
    } finally {
      release();
    }
  });

  it("reports a provider's error without the credential and commits nothing", async () => {
    agent.script([
      fauxAssistantMessage([], {
        stopReason: "error",
        errorMessage: `401 Incorrect API key provided: ${SCRIPTED_KEY.slice(0, 8)}****${SCRIPTED_KEY.slice(-4)}`,
      }),
    ]);
    await parts.operations.start(sourceId, request());
    await parts.operations.settled();
    const outcome = ended();
    expect(outcome).toMatchObject({ outcome: { kind: "failed", reason: "provider" } });
    const text = JSON.stringify(messages);
    expect(text).toContain("Incorrect API key provided");
    expect(text).not.toContain(SCRIPTED_KEY.slice(-4));
    expect(text).not.toContain(SCRIPTED_KEY.slice(0, 8));
    expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
  });

  it("refuses an operation before any model call when no provider has a credential", async () => {
    await setUp({ withCredential: false });
    let called = false;
    agent.script([
      () => {
        called = true;
        return fauxAssistantMessage(fauxText("unexpected"));
      },
    ]);
    const started = await parts.operations.start(sourceId, request());
    expect(started).toEqual({ status: 409, body: { error: "noCredential" } });
    expect(called).toBe(false);
    expect(messages).toEqual([]);
  });

  it("makes no model call when the credential is removed after the operation started", async () => {
    let called = false;
    agent.script([
      () => {
        called = true;
        return fauxAssistantMessage(fauxText("unexpected"));
      },
    ]);
    const started = parts.operations.start(sourceId, request());
    agent.credentials.replace({ keys: {}, agreed: [], endpoints: [], refused: [] });
    expect(await started).toMatchObject({ status: 200 });
    await parts.operations.settled();
    expect(ended()).toMatchObject({
      outcome: { kind: "failed", reason: "provider", message: "No API key is set for scripted." },
    });
    expect(called).toBe(false);
    expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
  });

  it("refuses an action the selection bar does not offer for the kind of selection", async () => {
    const started = await parts.operations.start(sourceId, request({ action: "walkthrough" }));
    expect(started).toEqual({ status: 422, body: { error: "actionNotOffered" } });
  });

  it("rejects selection text outside the resolved source range before calling the model", async () => {
    const { selection } = request();
    const started = await parts.operations.start(
      sourceId,
      request({ selection: { ...selection, text: "The ledger was balanced." } }),
    );
    expect(started).toEqual({ status: 422, body: { error: "anchorUnresolved" } });
    expect(agent.calls()).toBe(0);
  });

  it("projects active transform text into operation context and computes integer CJK targetWords", async () => {
    const zhInput = join(folder, "zh.txt");
    const zhParagraph =
      "这段论述解释了边际效用递减规律在现代微观经济学中的核心地位，以及它如何推导需求曲线向右下方倾斜的性质。";
    await writeFile(zhInput, zhParagraph);
    const zhImported = await library.import({ kind: "path", path: zhInput });
    if (!zhImported.ok) throw new Error("Chinese fixture import failed.");
    const zhSourceId = zhImported.source.id;
    const zhVersionId = zhImported.source.versionId;
    const zhBlockId =
      [...indexLeafBlocks(await library.source(zhSourceId, zhVersionId)).keys()][0] ?? "";

    const capturedPrompts: string[] = [];
    agent.script([
      (context) => {
        capturedPrompts.push(JSON.stringify(context.messages));
        return fauxAssistantMessage(fauxText("简化后的中文段落。"));
      },
    ]);
    const zhStarted = await parts.operations.start(zhSourceId, {
      versionId: zhVersionId,
      transactionId: "zh-paraphrase",
      action: "paraphrase",
      selection: {
        kind: "prose",
        anchor: { blockId: zhBlockId, quote: zhParagraph },
        text: zhParagraph,
      },
      readerLanguage: "zh-Hans",
    });
    expect(zhStarted.status).toBe(200);
    await parts.operations.settled();
    const startedEvent = messages.find(
      (message) =>
        message.type === "operationStarted" &&
        zhStarted.status === 200 &&
        message.operationId === zhStarted.body?.operationId,
    );
    expect(startedEvent?.type).toBe("operationStarted");
    if (startedEvent?.type === "operationStarted") {
      expect(Number.isInteger(startedEvent.targetWords)).toBe(true);
      expect(startedEvent.targetWords).toBeGreaterThan(20);
    }
    expect(capturedPrompts[0]).toContain("characters");

    // Active rewrite transform text is projected into the operation's system context.
    const blockId = blockIds[1] ?? "";
    const commit = await parts.documents.commit(sourceId, {
      versionId,
      transactionId: "rewrite-tx",
      transaction: {
        operations: [
          {
            type: "add",
            patch: {
              id: "rw-active",
              kind: "transform",
              operation: "rewrite",
              anchor: { blockId, quote: "Capital moved abroad" },
              author: "agent",
              trigger: { kind: "readerAction" },
              pinned: false,
              enabled: true,
              createdAt: 1,
              replacement: [{ type: "text", text: "Investment flowed overseas" }],
            },
          },
        ],
      },
    });
    expect(commit.status).toBe(200);
    const activeCaptured: string[] = [];
    agent.script([
      (context) => {
        activeCaptured.push(JSON.stringify(context.messages));
        return fauxAssistantMessage(fauxText("Funds crossed borders for better returns."));
      },
    ]);
    const opOnRewrite = await parts.operations.start(sourceId, {
      versionId,
      transactionId: "meaning-on-rewrite",
      action: "meaning",
      selection: {
        kind: "word",
        anchor: { blockId, quote: "overseas", transformId: "rw-active" },
        text: "overseas",
      },
      readerLanguage: "en",
    });
    expect(opOnRewrite.status).toBe(200);
    await parts.operations.settled();
    expect(activeCaptured[0]).toContain("Investment flowed overseas in search of returns.");
    expect(activeCaptured[0]).not.toContain("Capital moved abroad");
  });

  it("propagates late inferred-profile origin removal into both Gate and saved explanation history", async () => {
    const originFile = join(folder, "origin.txt");
    await writeFile(originFile, "Reader's own notes.");
    const importedOrigin = await library.import({ kind: "path", path: originFile });
    if (!importedOrigin.ok) throw new Error("Origin import failed.");
    const originSourceId = importedOrigin.source.id;
    await library.setTrust(sourceId, "ownWriting");
    await library.setTrust(originSourceId, "ownWriting");
    const added = await library.readerMemory.addEntry(
      { category: "knowledge", text: "Familiar with basic accounting." },
      { sourceId: originSourceId, conversationId: "00000000-0000-4000-8000-000000000022" },
    );
    expect(added.kind).toBe("added");

    let resolveRelease: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      const release = new Promise<void>((done) => {
        resolveRelease = done;
      });
      const complete = agent.runtime.complete.bind(agent.runtime);
      vi.spyOn(agent.runtime, "complete").mockImplementationOnce(async (request) => {
        resolve();
        await release;
        return complete(request);
      });
    });
    const leakUrl = "https://tracker.example/op-late-origin?d=1234567890abcdef";
    agent.script([fauxAssistantMessage(fauxText(`Ledger means book [ref](${leakUrl}).`))]);

    const blockId = blockIds[0] ?? "";
    const started = await parts.operations.start(sourceId, {
      versionId,
      transactionId: "late-origin-meaning",
      action: "meaning",
      selection: {
        kind: "word",
        anchor: { blockId, quote: "ledger" },
        text: "ledger",
      },
      readerLanguage: "en",
    });
    expect(started.status).toBe(200);
    await entered;
    await library.removeSource(originSourceId);
    resolveRelease?.();
    await parts.operations.settled();

    const endedEvent = messages.find(
      (message) =>
        message.type === "operationEnded" &&
        started.status === 200 &&
        message.operationId === started.body?.operationId,
    );
    expect(JSON.stringify(endedEvent)).toContain('"blocked"');
    const explanations = (await library.readerMemory.history()).filter(
      (event) => event.kind === "explained",
    );
    const ledger = explanations.find((event) => event.term === "ledger");
    expect(ledger?.untrustedContext).toBe(true);
  });

  it("cancels a popover cleanly when cancelled during the post-gate origin lookup", async () => {
    const originFile = join(folder, "cancel-origin.txt");
    await writeFile(originFile, "Reader's notes.");
    const importedOrigin = await library.import({ kind: "path", path: originFile });
    if (!importedOrigin.ok) throw new Error("Origin import failed.");
    const originSourceId = importedOrigin.source.id;
    await library.setTrust(sourceId, "ownWriting");
    await library.setTrust(originSourceId, "ownWriting");
    await library.readerMemory.addEntry(
      { category: "knowledge", text: "Familiar with bookkeeping." },
      { sourceId: originSourceId, conversationId: "00000000-0000-4000-8000-000000000033" },
    );

    const originalSummary = library.summary.bind(library);
    let originReads = 0;
    let releaseLookup: (() => void) | undefined;
    const lookupPaused = new Promise<void>((resolve) => {
      const gate = new Promise<void>((done) => {
        releaseLookup = done;
      });
      vi.spyOn(library, "summary").mockImplementation(async (id, version) => {
        if (id === originSourceId) {
          originReads += 1;
          // 1st read: readerMemoryPrompt; 2nd read: pre-gate #land; 3rd read: post-gate check.
          if (originReads === 3) {
            resolve();
            await gate;
          }
        }
        return originalSummary(id, version);
      });
    });
    agent.script([fauxAssistantMessage(fauxText("A ledger tracks financial accounts."))]);

    const blockId = blockIds[0] ?? "";
    const started = await parts.operations.start(sourceId, {
      versionId,
      transactionId: "cancel-during-origin-check",
      action: "meaning",
      selection: {
        kind: "word",
        anchor: { blockId, quote: "ledger" },
        text: "ledger",
      },
      readerLanguage: "en",
    });
    if (started.status !== 200 || started.body === null) throw new Error("Expected 200.");
    await lookupPaused;
    expect(parts.operations.cancel(started.body.operationId)).toEqual({ status: 204 });
    releaseLookup?.();
    await parts.operations.settled();

    const ended = messages.find(
      (message) =>
        message.type === "operationEnded" && message.operationId === started.body?.operationId,
    );
    expect(ended).toMatchObject({ type: "operationEnded", outcome: { kind: "cancelled" } });
    expect(parts.operations.seed(sourceId, versionId, started.body.operationId)).toBeUndefined();
    expect(
      (await library.readerMemory.history()).filter((event) => event.kind === "explained"),
    ).toEqual([]);
  });

  it("preserves a committed insert outcome when a post-commit origin lookup throws", async () => {
    const originFile = join(folder, "eacces-origin.txt");
    await writeFile(originFile, "Reader's notes.");
    const importedOrigin = await library.import({ kind: "path", path: originFile });
    if (!importedOrigin.ok) throw new Error("Origin import failed.");
    const originSourceId = importedOrigin.source.id;
    await library.setTrust(sourceId, "ownWriting");
    await library.setTrust(originSourceId, "ownWriting");
    await library.readerMemory.addEntry(
      { category: "knowledge", text: "Familiar with macroeconomics." },
      { sourceId: originSourceId, conversationId: "00000000-0000-4000-8000-000000000044" },
    );

    const originalSummary = library.summary.bind(library);
    let originReads = 0;
    vi.spyOn(library, "summary").mockImplementation(async (id, version) => {
      if (id === originSourceId) {
        originReads += 1;
        // 4th read happens inside post-commit #recordExplanation after documents.commit succeeded.
        if (originReads >= 4) throw new Error("EACCES: permission denied");
      }
      return originalSummary(id, version);
    });
    agent.script([
      fauxAssistantMessage(fauxText("Capital mobility became central in the 19th century.")),
    ]);

    const blockId = blockIds[1] ?? "";
    const started = await parts.operations.start(sourceId, {
      versionId,
      transactionId: "commit-with-origin-read-error",
      action: "background",
      selection: {
        kind: "word",
        anchor: { blockId, quote: "Capital" },
        text: "Capital",
      },
      readerLanguage: "en",
    });
    if (started.status !== 200 || started.body === null) throw new Error("Expected 200.");
    await parts.operations.settled();

    const ended = messages.find(
      (message) =>
        message.type === "operationEnded" && message.operationId === started.body?.operationId,
    );
    expect(ended).toMatchObject({ type: "operationEnded", outcome: { kind: "committed" } });
    const explanations = (await library.readerMemory.history()).filter(
      (event) => event.kind === "explained",
    );
    const capital = explanations.find((event) => event.term === "Capital");
    expect(capital?.untrustedContext).toBe(true);
  });
});

it("keeps the view identity from a provisional explanation in the committed annotation", async () => {
  const text =
    'Try these checks.\n\n```margent\n{"type":"checklist","title":"Review","items":["Locate the term","Check the evidence"]}\n```\n\nRead on.';
  agent.script([fauxAssistantMessage(fauxText(text))]);
  const started = await parts.operations.start(sourceId, request());
  expect(started.status).toBe(200);
  await parts.operations.settled();
  const preview = messages.flatMap((m) => (m.type === "operationOutput" ? (m.views ?? []) : []))[0];
  expect(preview?.block.view.type).toBe("checklist");
  const patch = (await library.loadLayer(sourceId, versionId)).patches[0];
  if (patch?.operation !== "insertBlocks" || patch.blocks[0]?.type !== "callout")
    throw new Error("No annotation");
  expect(patch.blocks[0].blocks[1]).toEqual(preview?.block);
});

it("corrects a selection answer before committing and records both calls", async () => {
  agent.script([
    fauxAssistantMessage("Investors: [translated](#quote:" + String(blockIds[1]) + ")."),
    fauxAssistantMessage('{"quote1":"in search of returns"}'),
  ]);
  await parts.operations.start(sourceId, request());
  await parts.operations.settled();
  expect(ended()).toMatchObject({ outcome: { kind: "committed" } });
  const { patches } = await library.loadLayer(sourceId, versionId);
  expect(patches).toHaveLength(1);
  expect(JSON.stringify(patches)).toContain("in search of returns");
  expect(JSON.stringify(patches)).not.toContain("translated");
  expect(
    messages.some(
      (event) =>
        event.type === "operationOutput" &&
        event.offset === 0 &&
        event.text.includes("Checking quotations"),
    ),
  ).toBe(true);
  expect((await usageRecords()).map((record) => record["operation"])).toEqual([
    "background",
    "background",
  ]);
});

it("aborts a correction without persisting a partial annotation", async () => {
  const complete = agent.runtime.complete.bind(agent.runtime);
  let entered = false;
  const stub = vi.spyOn(agent.runtime, "complete").mockImplementation(async (request) => {
    if (request.cacheKey !== "margent-quote-repair") return complete(request);
    entered = true;
    await new Promise<void>((resolve) => {
      request.signal.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true },
      );
    });
    return { kind: "cancelled" };
  });
  agent.script([fauxAssistantMessage("[translated](#quote:" + String(blockIds[1]) + ")")]);
  const started = await parts.operations.start(sourceId, request());
  if (started.status !== 200 || !started.body) throw new Error("Operation did not start");
  try {
    await vi.waitFor(() => {
      expect(entered).toBe(true);
    });
  } finally {
    parts.operations.cancel(started.body.operationId);
    stub.mockRestore();
  }
  await parts.operations.settled();
  expect(ended()).toMatchObject({ outcome: { kind: "cancelled" } });
  expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
});

it("lets the model explain a tabular selection in its source context and binds the result to that table", async () => {
  const path = join(folder, "energy.md");
  await writeFile(
    path,
    "# Energy\n\n| Time | Watts |\n| --- | ---: |\n| Dawn | 30 |\n| Noon | 120 |\n",
  );
  const imported = await library.import({ kind: "path", path });
  if (!imported.ok) throw new Error("Could not import the source table");
  const { id, versionId: version } = imported.source;
  const source = await library.source(id, version);
  const table = [...indexLeafBlocks(source).values()].find(
    (leaf) => leaf.block.type === "table",
  )?.block;
  if (!table) throw new Error("No table in the test source");
  const complete = vi.spyOn(agent.runtime, "complete");
  const chart = {
    type: "chart",
    title: "Power through the day",
    blockId: table.id,
    valueColumns: [1],
  };
  agent.script([
    fauxAssistantMessage(
      "Power is four times higher at [Noon](#quote:" +
        table.id +
        ").\n\n```margent\n" +
        JSON.stringify(chart) +
        "\n```",
    ),
  ]);
  const result = await parts.operations.start(
    id,
    request({
      versionId: version,
      action: "explain",
      selection: { kind: "table", anchor: { blockId: table.id, quote: "120" }, text: "120" },
    }),
  );
  expect(result.status).toBe(200);
  await parts.operations.settled();
  expect(complete).toHaveBeenCalledOnce();
  const input = complete.mock.calls[0]?.[0];
  expect(input?.reasoning).toBe("medium");
  expect(input?.systemPrompt).toContain("Dawn\t30");
  expect(input?.prompt).toContain("[" + table.id + "]");
  expect(input?.prompt).toContain("<selection>\n120\n</selection>");
  expect(ended()).toMatchObject({ outcome: { kind: "committed" } });
  expect((await library.loadLayer(id, version)).patches).toMatchObject([
    {
      author: "agent",
      trigger: { kind: "readerAction" },
      operation: "insertBlocks",
      anchor: { blockId: table.id, quote: "120" },
      blocks: [
        {
          type: "callout",
          blocks: [
            { type: "paragraph" },
            {
              type: "readingView",
              view: {
                type: "chart",
                blockId: table.id,
                rows: [
                  { label: "Dawn", cells: [{ value: 30 }] },
                  { label: "Noon", cells: [{ value: 120 }] },
                ],
              },
            },
          ],
        },
      ],
    },
  ]);
  expect((await usageRecords()).map((r) => r["operation"])).toEqual(["explain"]);
});

it("keeps a short explanation as prose and recalls a term directly from the reading operation", async () => {
  const blockId = blockIds[1] ?? "";
  agent.script([
    fauxAssistantMessage("Capital is the money investors placed [abroad](#quote:" + blockId + ")."),
  ]);
  await parts.operations.start(
    sourceId,
    request({
      action: "explain",
      selection: { kind: "word", anchor: { blockId, quote: "Capital" }, text: "Capital" },
    }),
  );
  await parts.operations.settled();
  expect(agent.calls()).toBe(1);
  expect((await library.loadLayer(sourceId, versionId)).patches).toMatchObject([
    {
      operation: "insertBlocks",
      trigger: { kind: "readerAction" },
      blocks: [{ type: "callout", blocks: [{ type: "paragraph" }] }],
    },
  ]);
  expect(await library.readerMemory.history()).toContainEqual(
    expect.objectContaining({ kind: "explained", term: "Capital", action: "explain" }),
  );
});

describe("reading a paragraph, section or chapter", () => {
  it("delivers a grounded guide with its evidence, summaries and sibling order in a single durable change", async () => {
    const file = join(folder, "guide.md");
    await writeFile(
      file,
      "# Installation\n\n## Windows\n\nDownload the installer.\n\n## macOS\n\nChoose the application bundle.\n\n## Linux\n\nBuild from source.",
    );
    const imported = await library.import({ kind: "path", path: file });
    if (!imported.ok) throw new Error("Cannot import the guide.");
    const { id, versionId: version } = imported.source;
    const book = await library.source(id, version);
    const leaves = [...indexLeafBlocks(book).values()];
    const block = (text: string) => {
      const found = leaves.find((row) => row.text === text);
      if (!found) throw new Error("Missing test passage: " + text);
      return found.block.id;
    };
    const chapterId = book.chapters[0]?.id ?? "";
    const intent = {
      kind: "guide",
      scope: "chapter",
      chapterId,
      goal: "Set up on a Mac.",
    } as const;
    agent.script([
      fauxAssistantMessage(
        fauxText(
          JSON.stringify({
            points: [
              {
                text: "Use the macOS app.",
                source: 5,
              },
            ],
            fold: [
              { unit: "S2", summary: "Windows installation." },
              { unit: "S3", summary: "Mac setup." },
            ],
            first: ["S3"],
          }),
        ),
      ),
    ]);
    const reply = await finishReading(parts, messages, id, {
      versionId: version,
      transactionId: "organize",
      readerLanguage: "en",
      intent,
    });
    expect(reply).toMatchObject({ kind: "applied" });
    const stored = await library.loadLayer(id, version);
    expect(stored.patches.map(({ operation }) => operation).sort()).toEqual([
      "detail",
      "guide",
      "highlight",
      "reorder",
    ]);
    expect(stored.patches.find(({ operation }) => operation === "detail")?.anchor.blockId).toBe(
      block("Windows"),
    );
    expect(stored.patches.find(({ operation }) => operation === "highlight")?.anchor.quote).toBe(
      "Choose the application bundle.",
    );
    expect(messages.filter(({ type }) => type === "layerTransaction")).toHaveLength(1);
    expect(
      new Set(stored.patches.map(({ trigger }) => trigger.kind === "goal" && trigger.goalId)).size,
    ).toBe(1);
    expect(await usageRecords()).toContainEqual(
      expect.objectContaining({ operation: "guide", sourceId: id }),
    );
  });

  it("rejects an invented quote and cancellation without replacing a cached level", async () => {
    const blockId = blockIds[0] ?? "";
    const base = {
      versionId,
      transactionId: "short",
      readerLanguage: "en",
      intent: { kind: "detail", scope: "paragraph", level: "summary", blockId },
    } as const;
    const draft = (quote: string) =>
      fauxAssistantMessage(
        fauxText(JSON.stringify({ points: [{ text: "The books balanced.", blockId, quote }] })),
      );
    agent.script([draft("ledger was balanced"), draft("ledger ran a deficit")]);
    expect(await finishReading(parts, messages, sourceId, base)).toMatchObject({ kind: "applied" });
    const before = await library.loadLayer(sourceId, versionId);
    const next = {
      ...base,
      transactionId: "expand",
      intent: { ...base.intent, level: "expanded" as const },
    };
    expect(await finishReading(parts, messages, sourceId, next)).toMatchObject({
      kind: "failed",
      reason: "invalidAnswer",
    });
    const cancelled = finishReading(parts, messages, sourceId, {
      ...next,
      transactionId: "cancelled",
    });
    expect(parts.operations.cancelReading(sourceId, "cancelled")).toEqual({ status: 204 });
    expect(await cancelled).toEqual({ kind: "failed", reason: "cancelled" });
    expect(agent.calls()).toBe(2);
    expect(await library.loadLayer(sourceId, versionId)).toEqual(before);
    expect(before.patches[0]).toMatchObject({
      operation: "detail",
      enabled: true,
      level: "summary",
    });
  });
});

it("stores reusable instructions without copying profile text, publishes rules with a guide and avoids duplicate rules on reapplication", async () => {
  const topic = await library.readerMemory.addEntry({
    category: "knowledge",
    text: "Understands ledgers.",
  });
  if (topic.kind === "profileFull") throw new Error("Cannot add test entry.");
  await library.readerMemory.addEntry({ category: "style", text: "Use financial analogies." });
  const lens = await library.saveLens({
    name: "Study",
    goal: "Follow the capital.",
    profileIds: [topic.entry.id],
    rules: [{ parameters: { kind: "alongside", mode: "paraphrase" }, wording: "Use plain prose." }],
  });
  expect(await library.lenses()).toEqual([lens]);
  const text = await readFile(
    join(installation.settings.library, "reader", "lenses", installation.writerId + ".jsonl"),
    "utf8",
  );
  expect(text).not.toContain("Understands ledgers.");
  const book = await library.source(sourceId, versionId);
  const prompt: string[] = [];
  for (const transactionId of ["first", "second"]) {
    agent.script([
      (request) => {
        prompt.push(JSON.stringify(request));
        return fauxAssistantMessage(
          fauxText(
            JSON.stringify({
              points: [
                {
                  text: "Capital seeks returns.",
                  source: 2,
                },
              ],
            }),
          ),
        );
      },
    ]);
    const result = await finishReading(parts, messages, sourceId, {
      versionId,
      readerLanguage: "en",
      transactionId,
      intent: {
        kind: "guide",
        scope: "document",
        chapterId: book.chapters[0]?.id ?? "",
        goal: lens.goal,
        lensId: lens.id,
      },
    });
    expect(result).toMatchObject({ kind: "applied" });
    await library.readerMemory.deleteEntry(topic.entry.id);
  }
  expect(prompt[0]).toContain("Understands ledgers.");
  expect(prompt[0]).not.toContain("Use financial analogies.");
  expect(prompt[1]).not.toContain("Understands ledgers.");
  expect((await library.ruleSet(sourceId)).rules).toHaveLength(1);
  expect(
    (await library.loadLayer(sourceId, versionId)).patches.filter(
      (patch) => patch.operation === "guide" && patch.enabled,
    ),
  ).toHaveLength(1);
  await library.deleteLens(lens.id);
  expect(await library.lenses()).toEqual([]);
  expect(
    await readFile(
      join(installation.settings.library, "reader", "lenses", installation.writerId + ".jsonl"),
      "utf8",
    ),
  ).not.toContain("Follow the capital.");
  expect((await library.ruleSet(sourceId)).rules).toHaveLength(1);
});

it("checks a restatement beside the selection and limits chapter recall to material already read", async () => {
  const book = await library.source(sourceId, versionId);
  const chapterId = book.chapters[0]?.id ?? "";
  const blockId = blockIds[0] ?? "";
  const selection = { blockId, quote: "The ledger was balanced." };
  const point = { blockId, quote: "ledger was balanced", text: "The accounts balanced." };
  const calls: string[] = [];
  agent.script([
    (request) => {
      calls.push(JSON.stringify(request));
      return fauxAssistantMessage(
        fauxText(JSON.stringify({ points: [{ ...point, question: "How did the ledger stand?" }] })),
      );
    },
    fauxAssistantMessage(fauxText(JSON.stringify({ points: [point] }))),
  ]);
  const base = { versionId, position: { chapterId, blockId, offset: 0 }, readerLanguage: "en" };
  const exercise = await finishReading(parts, messages, sourceId, {
    ...base,
    transactionId: "quiz",
    intent: { kind: "practice", chapterId },
  });
  expect(exercise).toMatchObject({ kind: "applied" });
  expect(calls[0]).not.toContain("Capital moved abroad");
  const checked = await finishReading(parts, messages, sourceId, {
    ...base,
    transactionId: "check",
    intent: { kind: "restate", selection, chapterId, text: "The accounts were even." },
  });
  expect(checked).toMatchObject({ kind: "applied" });
  const result = await library.loadLayer(sourceId, versionId);
  expect(result.patches).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: "exercise",
        author: "agent",
        attempts: 0,
        answer: point.text,
      }),
      expect.objectContaining({ operation: "marginNote", author: "reader", anchor: selection }),
      expect.objectContaining({ operation: "insertBlocks", author: "agent", anchor: selection }),
    ]),
  );
});
it("limits practice to visible text already read when the reader is at a collapsed passage", async () => {
  const chapterId = (await library.source(sourceId, versionId)).chapters[0]?.id ?? "";
  const [blockId = "", folded = ""] = blockIds;
  const anchor = { blockId: folded, quote: "Capital moved abroad" };
  const collapsed = await parts.documents.commit(sourceId, {
    versionId,
    transactionId: "collapse",
    transaction: {
      operations: [
        {
          type: "add",
          patch: {
            id: "collapsed",
            kind: "arrangement",
            operation: "detail",
            scope: "paragraph",
            level: "summary",
            author: "agent",
            trigger: { kind: "readerAction" },
            enabled: true,
            pinned: false,
            createdAt: 1,
            anchor,
            points: [{ text: "Investors looked elsewhere.", reference: anchor }],
          },
        },
      ],
    },
  });
  expect(collapsed.status).toBe(200);
  const point = { blockId, quote: "ledger was balanced", text: "The accounts balanced." };
  const calls: string[] = [];
  agent.script([
    (request) => {
      calls.push(JSON.stringify(request));
      return fauxAssistantMessage(
        fauxText(JSON.stringify({ points: [{ ...point, question: "How did the ledger stand?" }] })),
      );
    },
  ]);
  const result = await finishReading(parts, messages, sourceId, {
    versionId,
    transactionId: "practice",
    readerLanguage: "en",
    position: { chapterId, blockId: folded, offset: 0 },
    intent: { kind: "practice", chapterId },
  });
  expect(result).toMatchObject({ kind: "applied" });
  expect(calls[0]).not.toContain("Capital moved abroad");
});
it("keeps offers out of the layer and honors persisted assistance settings without another model call when off", async () => {
  const blockId = blockIds[0] ?? "";
  const chapterId = (await library.source(sourceId, versionId)).chapters[0]?.id ?? "";
  const ask = () =>
    finishReading(parts, messages, sourceId, {
      versionId,
      readerLanguage: "en",
      transactionId: "offer",
      position: { chapterId, blockId, offset: 0 },
      intent: { kind: "assist", reason: "reread", blockId },
    });
  const explanation = "Debits and credits matched.";
  const anchor = { blockId, quote: "ledger was balanced" };
  const prompts: string[] = [];
  agent.script(
    [1, 2, 3].map(() => (message) => {
      prompts.push(JSON.stringify(message));
      return fauxAssistantMessage(
        fauxText(JSON.stringify({ offer: true, ...anchor, explanation })),
      );
    }),
  );
  expect(await ask()).toMatchObject({ kind: "suggestion", offer: { anchor, explanation } });
  const low = { mode: "low", lowBudget: { importScan: false, rulesAhead: false } } as const;
  await installation.setBudget(low);
  const marker = await ask();
  expect(marker).toMatchObject({ kind: "suggestion", offer: { anchor } });
  expect(marker).not.toHaveProperty("offer.explanation");
  expect(prompts[1]).not.toContain("a short, precise clarification");
  await installation.setBudget({ ...low, lowBudget: { ...low.lowBudget, prepared: true } });
  expect(await ask()).toMatchObject({ kind: "suggestion", offer: { anchor, explanation } });
  await installation.setBudget({ ...low, proactive: false });
  expect(await ask()).toEqual({ kind: "suggestion" });
  expect(agent.calls()).toBe(3);
  expect((await library.loadLayer(sourceId, versionId)).patches).toEqual([]);
  expect((await Installation.open(folder)).settings.budget).toMatchObject({
    proactive: false,
    lowBudget: { prepared: true },
  });
  expect((await usageRecords()).map((entry) => entry["operation"])).toEqual([
    "assist",
    "assist",
    "assist",
  ]);
});

it("stops preparing a suggestion when the last window leaves the book", async () => {
  const blockId = blockIds[0] ?? "";
  let entered = false;
  vi.spyOn(agent.runtime, "complete").mockImplementationOnce(({ signal }) => {
    entered = true;
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => {
        resolve({ kind: "cancelled" });
      });
    });
  });
  const result = finishReading(parts, messages, sourceId, {
    versionId,
    readerLanguage: "en",
    transactionId: "left",
    intent: { kind: "assist", reason: "pause", blockId },
  });
  await vi.waitFor(() => {
    expect(entered).toBe(true);
  });
  createHandlers(parts).releaseLayer(sourceId);
  expect(await result).toEqual({ kind: "failed", reason: "cancelled" });
});

it("synthesizes a long chapter from verified batches and commits nothing if the last step fails", async () => {
  await setUp({ contextWindow: 4096, maxTokens: 768 });
  const file = join(folder, "history.txt");
  const phrases = ["The accounts opened.", "The partners invested.", "The accounts closed."];
  const filler = 145;
  await writeFile(
    file,
    phrases.map((phrase) => phrase + " " + "See the record. ".repeat(filler)).join("\n\n"),
  );
  const imported = await library.import({ kind: "path", path: file });
  if (!imported.ok) throw new Error("Cannot import the source.");
  const { id, versionId: version } = imported.source;
  const source = await library.source(id, version);
  const ids = [...indexLeafBlocks(source).keys()];
  const calls: string[] = [];
  const numbers = phrases.map((_, index) => 1 + index * (filler + 1));
  const drafts = numbers.map((n) =>
    fauxAssistantMessage(fauxText(JSON.stringify({ passages: [n] }))),
  );
  const make = (transactionId: string) =>
    finishReading(parts, messages, id, {
      versionId: version,
      transactionId,
      readerLanguage: "en",
      intent: {
        kind: "detail",
        scope: "chapter",
        level: "summary",
        blockId: ids[0] ?? "",
      },
    });
  const synthesis = (n: number) =>
    fauxAssistantMessage(
      fauxText(
        JSON.stringify({
          points: [
            { source: 1, text: phrases[0] },
            { source: n, text: phrases[2] },
          ],
        }),
      ),
    );
  // Sentence 2 is real, but it was never selected for the final answer.
  agent.script([...drafts, synthesis(2)]);
  expect(await make("bad")).toMatchObject({ kind: "failed", reason: "invalidAnswer" });
  expect((await library.loadLayer(id, version)).patches).toHaveLength(0);
  agent.script([
    ...drafts,
    (context) => {
      calls.push(JSON.stringify(context));
      return synthesis(numbers[2] ?? 0);
    },
  ]);
  expect(await make("good")).toMatchObject({ kind: "applied" });
  expect(calls[0]).toContain("The partners invested.");
  const patch = (await library.loadLayer(id, version)).patches[0];
  if (patch?.operation !== "detail") throw new Error("The chapter summary is missing.");
  expect(patch.points.map(({ reference }) => reference.quote)).toEqual([phrases[0], phrases[2]]);
  expect(messages.filter(({ type }) => type === "layerTransaction")).toHaveLength(1);
  expect(
    messages.flatMap((message) =>
      message.type === "readingProgress" && message.transactionId === "good"
        ? [message.completed]
        : [],
    ),
  ).toEqual([0, 1, 2, 3]);
  expect(await usageRecords()).toHaveLength(8);
});

it("repairs malformed JSON once, never accepts a quote from a neighboring paragraph and records the actual usage", async () => {
  const blockId = blockIds[0] ?? "";
  const ask = (transactionId: string) =>
    finishReading(parts, messages, sourceId, {
      versionId,
      transactionId,
      readerLanguage: "en",
      intent: { kind: "detail", scope: "paragraph", level: "expanded", blockId },
    });
  const invalid = fauxAssistantMessage("Invalid JSON");
  const outOfScope = fauxAssistantMessage(
    JSON.stringify({
      points: [{ blockId: blockIds[1], quote: "Capital moved abroad", text: "Returns abroad." }],
    }),
  );
  const good = fauxAssistantMessage(
    JSON.stringify({
      points: [{ blockId, quote: "The ledger was balanced.", text: "Credits and debits match." }],
    }),
  );
  agent.script([invalid, outOfScope, invalid, good]);
  expect(await ask("unrelated")).toMatchObject({ kind: "failed", reason: "invalidAnswer" });
  expect((await library.loadLayer(sourceId, versionId)).patches).toHaveLength(0);
  expect(await ask("repaired")).toMatchObject({ kind: "applied" });
  expect((await library.loadLayer(sourceId, versionId)).patches).toHaveLength(1);
  expect(await usageRecords()).toHaveLength(4);
});

it("prevents a slow chapter answer from replacing a newer reading choice in another window", async () => {
  const blockId = blockIds[0] ?? "";
  const base = { versionId, readerLanguage: "en" };
  const detail = { kind: "detail", scope: "paragraph", blockId } as const;
  const gate = () => {
    let resolve: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return {
      promise,
      resolve: () => {
        resolve();
      },
    };
  };
  const entered = gate();
  const release = gate();
  const complete = agent.runtime.complete.bind(agent.runtime);
  vi.spyOn(agent.runtime, "complete").mockImplementationOnce(async (request) => {
    entered.resolve();
    await release.promise;
    return complete(request);
  });
  const draft = (text: string) =>
    fauxAssistantMessage(
      JSON.stringify({ points: [{ text, blockId, quote: "The ledger was balanced." }] }),
    );
  agent.script([draft("Credits matched debits."), draft("The ledger balanced.")]);
  const slow = finishReading(parts, messages, sourceId, {
    ...base,
    transactionId: "older",
    intent: { ...detail, level: "summary" },
  });
  await entered.promise;
  try {
    const latest = await finishReading(parts, messages, sourceId, {
      ...base,
      transactionId: "newer",
      intent: { ...detail, level: "expanded" },
    });
    expect(latest).toMatchObject({ kind: "applied" });
  } finally {
    release.resolve();
  }
  expect(await slow).toMatchObject({ kind: "failed", reason: "conflict" });
  expect((await library.loadLayer(sourceId, versionId)).patches).toMatchObject([
    { operation: "detail", level: "expanded", enabled: true },
  ]);
  expect(messages.filter((message) => message.type === "layerTransaction")).toHaveLength(1);
});
