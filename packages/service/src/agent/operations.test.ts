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
    expect(replayed[2]).toEqual({ type: "operationsReplayed", sourceId, popovers: [], ended: [] });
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
    expect(late.map((message) => message.type)).toEqual(["layerSnapshot", "operationsReplayed"]);
    expect(late[1]).toMatchObject({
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
