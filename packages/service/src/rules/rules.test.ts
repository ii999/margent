// Standing rewrite rules with the scripted model: application in scope, the scheduler's reading
// windows and budget, recomputation, deletion with re-anchoring and erasure, the glossary, glosses,
// readiness, verification of rewritten listings, and the gate on rule output.

import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentSystemPrompt,
  type FauxResponseStep,
} from "@earendil-works/pi-ai";
import {
  compose,
  chapterAnchor,
  indexLeafBlocks,
  resolveAnchor,
  type IndexedBlock,
  type Patch,
  type PatchLayer,
} from "@margent/document";
import type {
  ReadingWindow,
  Rule,
  RuleParameters,
  RuleScope,
  ServerMessage,
} from "@margent/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimateTokens } from "../agent/context.js";
import type { ListingVerifier } from "../agent/listings.js";
import { createHandlers, type EventsConnection, type Handlers, type Parts } from "../api.js";
import { HybridClock } from "../library/clock.js";
import { FileStorage } from "../library/file-storage.js";
import { Installation } from "../library/installation.js";
import { Library } from "../library/library.js";
import {
  createParts,
  createScriptedAgent,
  SCRIPTED_MODEL,
  type ScriptedAgent,
} from "../testing/agent.js";
import type { VerifyRequest } from "../verify/index.js";

const SETUP = `# Setup

Install the tool with \`npm install widget\` in the project folder.

\`\`\`js
console.log("widget ready");
\`\`\`

The borrow checker keeps references valid while you read.

\`\`\`python
print("setup done")
\`\`\`
`;

const USAGE = `# Usage

Start it with \`widget --config widget.toml\` from the shell.

\`\`\`python
print("usage of widget")
\`\`\`

The borrow checker appears again in this chapter.
`;

let folder: string;
let installation: Installation;
let library: Library;
let agent: ScriptedAgent;
let parts: Parts;
let handlers: Handlers;
let sourceId: string;
let versionId: string;
let leaves: ReadonlyMap<string, IndexedBlock>;
let order: string[];
let chapters: string[];
let messages: ServerMessage[];
let windowMessages: ServerMessage[];
let logged: string[];
let prompts: string[];
let systemPrompts: string[];
let verifications: VerifyRequest[];

const connection: EventsConnection = {
  id: 1,
  deliver: (message) => {
    windowMessages.push(message);
  },
};

interface PromptedBlock {
  readonly id: string;
  readonly text: string;
}

/** The blocks of a rule call's batch, as the prompt lists them. */
function batchOf(prompt: string): PromptedBlock[] {
  const batch = /<batch>\n([\s\S]*?)\n<\/batch>/u.exec(prompt)?.[1] ?? "";
  const blocks: PromptedBlock[] = [];
  const pattern =
    /^\[([^\]\s]+)\](?: \[flagged[^\]]*\])?(?: (.*)|\n```[^\n]*\n([\s\S]*?)\n```)$/gmu;
  for (const match of batch.matchAll(pattern)) {
    blocks.push({ id: match[1] ?? "", text: match[2] ?? match[3] ?? "" });
  }
  return blocks;
}

type Answer = (block: PromptedBlock, prompt: string) => unknown;

interface ModelOptions {
  readonly glossary?: (blocks: readonly PromptedBlock[]) => unknown[];
  readonly decisions?: string[];
  /** Answers the gate's reviewer, which otherwise receives an answer it cannot read. */
  readonly review?: string;
}

/** A scripted model that answers each rule call block by block. */
function model(answer: Answer, options: ModelOptions = {}): FauxResponseStep[] {
  const step: FauxResponseStep = (context) => {
    const last = context.messages.at(-1);
    const content = last?.role === "user" ? last.content : "";
    const prompt =
      typeof content === "string"
        ? content
        : content.map((part) => ("text" in part ? part.text : "")).join("");
    const system = getCurrentSystemPrompt(context.messages);
    if (system.startsWith("You check actions")) {
      return fauxAssistantMessage(options.review ?? "no review");
    }
    prompts.push(prompt);
    systemPrompts.push(system);
    const blocks = batchOf(prompt);
    return fauxAssistantMessage(
      JSON.stringify({
        blocks: blocks.map((block) => ({ id: block.id, result: answer(block, prompt) ?? null })),
        glossary: options.glossary?.(blocks) ?? [],
        decisions: options.decisions ?? [],
      }),
    );
  };
  return Array.from({ length: 200 }, () => step);
}

/** Substitutes the reader's project name for `widget`, in code and in prose. */
const substitute: Answer = (block) => {
  if (!block.text.includes("widget")) return null;
  const leaf = leaves.get(block.id)?.block;
  if (leaf?.type === "codeListing") {
    return { code: block.text.replaceAll("widget", "gizmo"), runnable: true };
  }
  const quote = /`[^`]*widget[^`]*`/u.exec(block.text)?.[0] ?? "widget";
  return {
    passages: [
      { quote: quote.replaceAll("`", ""), replacement: quote.replaceAll("widget", "gizmo") },
    ],
  };
};

/** Translates code listings into Rust. */
const toRust: Answer = (block) => ({
  code: `fn main() { println!("{}", ${JSON.stringify(block.text)}); }`,
  runnable: true,
});

async function setUp(
  options: {
    readonly verifier?: ListingVerifier;
    readonly retryDelays?: readonly number[];
    readonly contextWindow?: number;
    readonly maxTokens?: number;
    readonly reasoning?: boolean;
  } = {},
): Promise<void> {
  agent = await createScriptedAgent({
    ...(options.contextWindow === undefined ? {} : { contextWindow: options.contextWindow }),
    ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
    ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
  });
  parts = createParts(
    library,
    installation,
    (message) => {
      messages.push(message);
    },
    agent,
    {
      log: (message) => {
        logged.push(message);
      },
      verifier: options.verifier ?? {
        verify: (request) => {
          verifications.push(request);
          return Promise.resolve({
            verification: { state: "unverified", reason: "noToolchain" },
          });
        },
      },
      ...(options.retryDelays === undefined ? {} : { retryDelays: options.retryDelays }),
    },
  );
  handlers = createHandlers(parts);
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "margent-rules-"));
  installation = await Installation.open(folder);
  const storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  library = new Library({ storage, installation, clock: new HybridClock() });
  const documents = join(folder, "docs");
  await mkdir(documents);
  await writeFile(join(documents, "01-setup.md"), SETUP);
  await writeFile(join(documents, "02-usage.md"), USAGE);
  const imported = await library.import({ kind: "path", path: documents });
  if (!imported.ok) throw new Error("The fixture was not imported.");
  sourceId = imported.source.id;
  versionId = imported.source.versionId;
  const source = await library.source(sourceId, versionId);
  leaves = indexLeafBlocks(source);
  order = [...leaves.keys()];
  chapters = source.chapters.map((chapter) => chapter.id);
  messages = [];
  windowMessages = [];
  logged = [];
  prompts = [];
  systemPrompts = [];
  verifications = [];
  await setUp();
});

afterEach(async () => {
  await parts.rules.settled();
  await parts.operations.settled();
  await rm(folder, { recursive: true, force: true });
});

/** The leaf blocks whose type and text match. */
function blocks(type: string, text?: string): string[] {
  return order.filter((id) => {
    const leaf = leaves.get(id);
    return leaf?.block.type === type && (text === undefined || leaf.text.includes(text));
  });
}

async function create(
  parameters: RuleParameters,
  scope: RuleScope = { kind: "document" },
  wording = "",
): Promise<Rule> {
  const result = await handlers.createRule({ sourceId }, { versionId, parameters, wording, scope });
  if (result.status !== 201 || result.body === null)
    throw new Error(`The rule was not created: ${JSON.stringify(result)}`);
  return result.body.rule;
}

async function subscribe(): Promise<void> {
  const deliver = (message: ServerMessage) => {
    windowMessages.push(message);
  };
  expect(
    await handlers.subscribeLayer({ type: "subscribeLayer", sourceId }, deliver, connection),
  ).toBe(true);
}

function view(first: string, last: string, ahead = last): ReadingWindow {
  return { type: "readingWindow", sourceId, versionId, view: { first, last }, ahead };
}

/** Opens a window that sees the whole document, and waits until the rules have applied. */
async function readAll(): Promise<void> {
  await subscribe();
  handlers.readingWindow(view(order[0] ?? "", order.at(-1) ?? ""), connection);
  await settle();
}

async function settle(): Promise<void> {
  await parts.rules.settled();
}

async function layer(): Promise<PatchLayer> {
  const current = await parts.documents.current(sourceId);
  if (current === undefined) throw new Error("The source is missing.");
  return current.layer;
}

async function patchesOf(ruleId: string): Promise<Patch[]> {
  return (await layer()).patches.filter(
    (patch) => patch.trigger.kind === "rule" && patch.trigger.ruleId === ruleId,
  );
}

async function modifiedBlocks(ruleId: string): Promise<string[]> {
  return [...new Set((await patchesOf(ruleId)).map((patch) => patch.anchor.blockId))].sort();
}

/** The text of every file in the library folder. */
async function libraryText(): Promise<string> {
  const root = installation.settings.library;
  const texts: string[] = [];
  const visit = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) await visit(full);
      else texts.push(await readFile(full, "utf8"));
    }
  };
  await visit(root);
  return texts.join("\n");
}

describe("application in scope", () => {
  it("modifies each matching block of a promoted substitution and code translation, and no other", async () => {
    agent.script(
      model((block, prompt) =>
        prompt.includes("Rewrite each code listing in Rust")
          ? toRust(block, prompt)
          : substitute(block, prompt),
      ),
    );
    const [setupChapter] = chapters;
    const firstListing = blocks("codeListing")[0] ?? "";
    const substitution = await create(
      { kind: "substitution" },
      { kind: "block", blockId: firstListing },
    );
    await settle();
    // The preview applies to its block at once, without a window.
    expect(await modifiedBlocks(substitution.id)).toEqual([firstListing]);

    const promoted = await handlers.updateRule(
      { sourceId, ruleId: substitution.id },
      { scope: { kind: "chapter", chapterId: setupChapter ?? "" } },
    );
    expect(promoted.status).toBe(200);
    const pythonListing = blocks("codeListing", "setup done")[0] ?? "";
    const translation = await create(
      { kind: "codeTranslation", language: "rust" },
      { kind: "block", blockId: pythonListing },
    );
    await handlers.updateRule(
      { sourceId, ruleId: translation.id },
      { scope: { kind: "chapter", chapterId: setupChapter ?? "" } },
    );
    await readAll();

    const setupBlocks = new Set(order.filter((id) => leaves.get(id)?.chapterId === setupChapter));
    const expectedSubstitution = order
      .filter((id) => setupBlocks.has(id) && leaves.get(id)?.text.includes("widget") === true)
      .sort();
    expect(await modifiedBlocks(substitution.id)).toEqual(expectedSubstitution);
    const expectedTranslation = blocks("codeListing")
      .filter((id) => setupBlocks.has(id))
      .sort();
    expect(await modifiedBlocks(translation.id)).toEqual(expectedTranslation);

    // The rule list's count: the blocks of the chapter that the rule's enabled patches modify.
    const composed = compose(await library.source(sourceId, versionId), await layer());
    const counted = new Set(
      (await patchesOf(substitution.id))
        .filter((patch) => patch.enabled && setupBlocks.has(patch.anchor.blockId))
        .filter((patch) => composed.patches.get(patch.id)?.status === "active")
        .map((patch) => patch.anchor.blockId),
    );
    expect(counted.size).toBe(expectedSubstitution.length);

    // Every result is an agent patch that names its rule, outside any client's history.
    for (const patch of await patchesOf(substitution.id)) {
      expect(patch).toMatchObject({ author: "agent", pinned: false, enabled: true });
    }
    const usage = await readFile(
      join(installation.settings.library, "usage", `${installation.writerId}.jsonl`),
      "utf8",
    );
    expect(usage).toContain('"operation":"rule"');
  });
});

describe("measurement of rules", () => {
  it("counts a created rule and a switch from paused to active once, in the reading session named", async () => {
    const readingSession = "55555555-5555-4555-8555-555555555555";
    const result = await handlers.createRule(
      { sourceId },
      {
        versionId,
        parameters: { kind: "substitution" },
        wording: "",
        scope: { kind: "document" },
        readingSession,
      },
    );
    if (result.status !== 201 || result.body === null) throw new Error("The rule was not created.");
    const { rule } = result.body;
    const ruleId = rule.id;
    await handlers.updateRule({ sourceId, ruleId }, { state: "paused" });
    await handlers.updateRule({ sourceId, ruleId }, { state: "active", readingSession });
    // A second window that still shows the rule paused switches on a rule that is already active.
    await handlers.updateRule({ sourceId, ruleId }, { state: "active", readingSession });
    await library.measurementsWritten();
    const starts = (await library.readMeasurements()).filter((record) => record.kind === "started");
    expect(starts).toHaveLength(2);
    for (const start of starts)
      expect(start).toMatchObject({ sourceId, sessionId: readingSession, what: "rule" });
  });
});

describe("the scheduler", () => {
  it("applies a paused rule to no further block, and restricting its scope removes its results outside", async () => {
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: false, rulesAhead: false },
    });
    agent.script(model(substitute));
    const rule = await create({ kind: "substitution" });
    await subscribe();
    const [first, second] = order;
    handlers.readingWindow(view(first ?? "", second ?? "", second), connection);
    await settle();
    await handlers.updateRule({ sourceId, ruleId: rule.id }, { state: "paused" });
    const before = await modifiedBlocks(rule.id);
    handlers.readingWindow(view(order[0] ?? "", order.at(-1) ?? ""), connection);
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual(before);

    await handlers.updateRule({ sourceId, ruleId: rule.id }, { state: "active" });
    await settle();
    expect((await modifiedBlocks(rule.id)).length).toBeGreaterThan(before.length);
    const [, usage] = chapters;
    await handlers.updateRule(
      { sourceId, ruleId: rule.id },
      { scope: { kind: "chapter", chapterId: usage ?? "" } },
    );
    await settle();
    const modified = await modifiedBlocks(rule.id);
    expect(modified.length).toBeGreaterThan(0);
    expect(modified.every((id) => leaves.get(id)?.chapterId === usage)).toBe(true);
  });

  it("processes only the near blocks of the window in the low-budget mode without rules ahead", async () => {
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: false, rulesAhead: false },
    });
    agent.script(model(() => ({ text: "A paraphrase." })));
    const rule = await create({ kind: "alongside", mode: "paraphrase" });
    await subscribe();
    const paragraphs = blocks("paragraph");
    const near = paragraphs.slice(0, 2);
    handlers.readingWindow(view(near[0] ?? "", near[0] ?? "", near[1]), connection);
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([...near].sort());

    await handlers.setBudget(
      {},
      { mode: "high", lowBudget: { importScan: false, rulesAhead: false } },
    );
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([...paragraphs].sort());
  });

  it("follows a reversed chapter boundary in low budget and skips paragraphs hidden by the reader", async () => {
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: false, rulesAhead: false },
    });
    const book = await library.source(sourceId, versionId);
    const [first, second] = book.chapters.map(chapterAnchor);
    const [setup, hidden, usage, last] = blocks("paragraph");
    if (!first || !second || !setup || !hidden || !usage || !last)
      throw new Error("Missing chapter fixture.");
    const common = {
      kind: "arrangement",
      author: "reader",
      enabled: true,
      pinned: false,
      trigger: { kind: "readerAction" },
      createdAt: 1,
    } as const;
    const anchor = { blockId: hidden, quote: "borrow checker" };
    const update = await parts.documents.commit(sourceId, {
      versionId,
      transactionId: "reorder",
      transaction: {
        operations: [
          {
            type: "add",
            patch: {
              ...common,
              id: "reverse",
              operation: "reorder",
              scope: "chapter",
              anchor: second,
              following: [first],
            },
          },
          {
            type: "add",
            patch: {
              ...common,
              id: "hidden",
              operation: "detail",
              level: "summary",
              scope: "paragraph",
              anchor,
              points: [{ text: "A reference check.", reference: anchor }],
            },
          },
        ],
      },
    });
    expect(update.status).toBe(200);
    agent.script(model(() => ({ text: "A paraphrase." })));
    const rule = await create({ kind: "alongside", mode: "paraphrase" });
    await subscribe();
    handlers.readingWindow(view(last, setup), connection);
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([last, setup].sort());
    // Following a citation opens the summary only in this window.
    handlers.readingWindow(view(hidden, hidden), connection);
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([last, setup, hidden].sort());
    await handlers.setBudget(
      {},
      { mode: "high", lowBudget: { importScan: false, rulesAhead: false } },
    );
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([usage, last, setup, hidden].sort());
  });

  it("processes a preview without any window, in the low-budget mode", async () => {
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: false, rulesAhead: false },
    });
    agent.script(model(() => ({ text: "A paraphrase." })));
    const paragraph = blocks("paragraph")[1] ?? "";
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "block", blockId: paragraph },
    );
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([paragraph]);
    expect(messages).toContainEqual({
      type: "ruleApplied",
      sourceId,
      ruleId: rule.id,
      blockIds: [paragraph],
      results: [{ blockId: paragraph, outcome: "modified" }],
    });
  });

  it("applies nothing without a model, and refuses to create a rule", async () => {
    agent.credentials.replace({ keys: {}, agreed: [], endpoints: [], refused: [] });
    const result = await handlers.createRule(
      { sourceId },
      { versionId, parameters: { kind: "substitution" }, wording: "", scope: { kind: "document" } },
    );
    expect(result).toEqual({ status: 409, body: { error: "noCredential" } });
    expect(agent.calls()).toBe(0);
  });

  it("tries an item again after a provider failure, after the backoff delay", async ({
    onTestFinished,
  }) => {
    await setUp({ retryDelays: [50, 50, 50, 50] });
    // Concurrent compiler checks can take longer than the retry interval to finish file I/O.
    // Advance the scheduler clock explicitly and check both sides of the boundary.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const paragraph = blocks("paragraph")[0] ?? "";
    const answered = model(() => ({ text: "A paraphrase." }));
    agent.script([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" }),
      ...answered,
    ]);
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "block", blockId: paragraph },
    );
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([]);
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: "ruleApplied",
        ruleId: rule.id,
        results: [expect.objectContaining({ blockId: paragraph, outcome: "failed" })],
      }),
    );
    await vi.advanceTimersByTimeAsync(49);
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([]);
    // Nothing was cached for the failed call, so the retry applies it once the delay passed.
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(await modifiedBlocks(rule.id)).toEqual([paragraph]);
  });

  it("gives a call room for reasoning within the model's output limit, and fails a block whose answer was cut off there", async () => {
    await setUp({ maxTokens: 1_000_000, reasoning: true });
    const paragraph = blocks("paragraph")[0] ?? "";
    const requested: (number | undefined)[] = [];
    // A reasoning model that spends the output limit before it finishes the JSON answer.
    const cutOff: FauxResponseStep = (_context, options) => {
      requested.push(options?.maxTokens);
      return fauxAssistantMessage('{"blocks": [{"id": ', { stopReason: "length" });
    };
    agent.script([cutOff]);
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "block", blockId: paragraph },
    );
    await settle();
    // 12,288 tokens of medium reasoning headroom plus the rule's answer ceiling (min 1,000).
    const input = estimateTokens(leaves.get(paragraph)?.text ?? "");
    const limit = 12_288 + Math.max(1_000, Math.ceil(input * 2));
    expect(requested).toEqual([limit]);
    expect(await modifiedBlocks(rule.id)).toEqual([]);
    const message = `The model's answer was cut off at its output limit of ${String(limit)} tokens.`;
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: "ruleApplied",
        ruleId: rule.id,
        results: [
          expect.objectContaining({
            blockId: paragraph,
            outcome: "failed",
            message: expect.stringContaining(message) as unknown,
          }),
        ],
      }),
    );
    expect(logged).toContain(
      `a rule call for 1 block(s) with ${SCRIPTED_MODEL} gave no usable answer: ${message}`,
    );
  });

  it("stacks a later rule's transform on the earlier rule's result", async () => {
    agent.script(
      model((block, prompt) =>
        prompt.includes("Rewrite each code listing in Rust")
          ? toRust(block, prompt)
          : block.text.includes("println")
            ? { code: block.text.replace("fn main", "pub fn main"), runnable: true }
            : null,
      ),
    );
    const listing = blocks("codeListing", "setup done")[0] ?? "";
    const translation = await create(
      { kind: "codeTranslation", language: "rust" },
      { kind: "block", blockId: listing },
    );
    await settle();
    const substitution = await create(
      { kind: "substitution" },
      { kind: "block", blockId: listing },
    );
    await settle();
    const [translated] = await patchesOf(translation.id);
    const [stacked] = await patchesOf(substitution.id);
    expect(stacked?.anchor.transformId).toBe(translated?.id);
    const composed = compose(await library.source(sourceId, versionId), await layer());
    expect(composed.patches.get(stacked?.id ?? "")).toMatchObject({ status: "active" });
  });

  it("gives a connecting window the calls in flight", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const paragraph = blocks("paragraph")[0] ?? "";
    const [answer] = model(() => ({ text: "A paraphrase." }));
    agent.script([
      async (...args) => {
        await held;
        if (typeof answer !== "function") throw new Error("The scripted answer is missing.");
        return answer(...args);
      },
    ]);
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "block", blockId: paragraph },
    );
    while (!messages.some((message) => message.type === "ruleApplying")) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await subscribe();
    expect(windowMessages).toContainEqual({
      type: "ruleApplying",
      sourceId,
      ruleId: rule.id,
      blockIds: [paragraph],
    });
    release();
    await settle();
  });
});

describe("recomputation, exclusion, and deletion", () => {
  it("leaves a pinned result unchanged after the wording changes and recomputes the others", async () => {
    let round = 1;
    agent.script(model(() => ({ text: `Paraphrase ${String(round)}.` })));
    const rule = await create({ kind: "alongside", mode: "paraphrase" });
    await readAll();
    const patches = await patchesOf(rule.id);
    expect(patches.length).toBe(blocks("paragraph").length);
    const [pinned, ...others] = patches;
    const pin = await handlers.submitTransaction(
      { sourceId },
      {
        versionId,
        transactionId: "pin",
        transaction: {
          operations: [{ type: "setPinned", patchId: pinned?.id ?? "", pinned: true }],
        },
      },
    );
    expect(pin.status).toBe(200);
    round = 2;
    await handlers.updateRule({ sourceId, ruleId: rule.id }, { wording: "Use short sentences." });
    await settle();
    const after = new Map((await patchesOf(rule.id)).map((patch) => [patch.id, patch]));
    expect(JSON.stringify(after.get(pinned?.id ?? ""))).toContain("Paraphrase 1.");
    for (const patch of others) {
      // A recomputed result keeps its patch ID.
      expect(JSON.stringify(after.get(patch.id))).toContain("Paraphrase 2.");
    }
    expect(prompts.at(-1)).toContain("<reader-addition>\nUse short sentences.\n</reader-addition>");
  });

  it("excludes a block whose rule patch a client removed", async () => {
    agent.script(model(() => ({ text: "A paraphrase." })));
    const rule = await create({ kind: "alongside", mode: "paraphrase" });
    await readAll();
    const [removed] = await patchesOf(rule.id);
    const result = await handlers.submitTransaction(
      { sourceId },
      {
        versionId,
        transactionId: "revert",
        transaction: { operations: [{ type: "remove", patchId: removed?.id ?? "" }] },
      },
    );
    expect(result.status).toBe(200);
    await settle();
    await handlers.updateRule({ sourceId, ruleId: rule.id }, { wording: "Shorter." });
    await settle();
    expect(await modifiedBlocks(rule.id)).not.toContain(removed?.anchor.blockId);
    expect(await libraryText()).toContain('"kind":"ruleExcluded"');
  });

  it("reverts every patch of a deleted rule in one transaction and keeps the reader's note on the source text", async () => {
    agent.script(model(toRust));
    const listing = blocks("codeListing", "setup done")[0] ?? "";
    const rule = await create({ kind: "codeTranslation", language: "rust" });
    await readAll();
    const [transform] = (await patchesOf(rule.id)).filter(
      (patch) => patch.anchor.blockId === listing,
    );
    const note: Patch = {
      id: "reader-note",
      anchor: { blockId: listing, transformId: transform?.id ?? "", quote: "setup done" },
      author: "reader",
      trigger: { kind: "readerAction" },
      pinned: false,
      enabled: true,
      createdAt: Date.now(),
      kind: "annotation",
      operation: "marginNote",
      note: [{ type: "paragraph", id: "n1", content: [{ type: "text", text: "Mine." }] }],
    };
    const added = await handlers.submitTransaction(
      { sourceId },
      {
        versionId,
        transactionId: "note",
        transaction: { operations: [{ type: "add", patch: note }] },
      },
    );
    expect(added.status).toBe(200);
    expect((await patchesOf(rule.id)).length).toBeGreaterThan(1);
    const transactions = messages.filter((message) => message.type === "layerTransaction").length;

    const deleted = await handlers.deleteRule({ sourceId, ruleId: rule.id }, null);
    expect(deleted.status).toBe(200);
    expect(messages.filter((message) => message.type === "layerTransaction").length).toBe(
      transactions + 1,
    );
    expect(await patchesOf(rule.id)).toEqual([]);
    const kept = (await layer()).patches.find((patch) => patch.id === "reader-note");
    expect(kept?.anchor.transformId).toBeUndefined();
    const source = await library.source(sourceId, versionId);
    expect(resolveAnchor(source, await layer(), kept?.anchor ?? note.anchor).ok).toBe(true);
    expect(messages).toContainEqual({ type: "rulesChanged", sourceId });
    expect(await handlers.deleteRule({ sourceId, ruleId: rule.id }, null)).toEqual({
      status: 404,
      body: { error: "notFound" },
    });
  });

  it("removes a deleted rule's result that another writer recorded before it saw the deletion", async () => {
    agent.script(model(toRust));
    const listing = blocks("codeListing", "setup done")[0] ?? "";
    const rule = await create({ kind: "codeTranslation", language: "rust" });
    await readAll();
    const [transform] = (await patchesOf(rule.id)).filter(
      (patch) => patch.anchor.blockId === listing,
    );
    if (transform === undefined) throw new Error("The rule did not translate the listing.");
    expect((await handlers.deleteRule({ sourceId, ruleId: rule.id }, null)).status).toBe(200);

    // Another computer computed the rule while offline and a reader noted its result there; its
    // records arrive after the deletion.
    const offline: Patch = { ...transform, id: "offline-result" };
    const note: Patch = {
      id: "offline-note",
      anchor: { blockId: listing, transformId: offline.id, quote: "setup done" },
      author: "reader",
      trigger: { kind: "readerAction" },
      pinned: false,
      enabled: true,
      createdAt: Date.now(),
      kind: "annotation",
      operation: "marginNote",
      note: [{ type: "paragraph", id: "n1", content: [{ type: "text", text: "Mine." }] }],
    };
    await new FileStorage(installation.settings.library, "otherwrite").appendRecord(sourceId, {
      kind: "patches",
      writer: "otherwrite",
      versionId,
      time: Date.now() + 60_000,
      counter: 0,
      states: [
        { patchId: offline.id, patch: offline, erase: false },
        { patchId: note.id, patch: note, erase: false },
      ],
    });

    // The document is opened again by a new service, which reads every writer's records.
    await setUp();
    expect(await patchesOf(rule.id)).toEqual([]);
    const kept = (await layer()).patches.find((patch) => patch.id === note.id);
    expect(kept?.anchor.transformId).toBeUndefined();
    const source = await library.source(sourceId, versionId);
    expect(resolveAnchor(source, await layer(), kept?.anchor ?? note.anchor).ok).toBe(true);
    // The removal is recorded, so the records alone no longer show the result.
    const stored = await library.loadLayer(sourceId, versionId);
    expect(stored.patches.map((patch) => patch.id)).not.toContain(offline.id);
  });

  it("lists a rule's failed blocks to a window that opens the document later", async () => {
    await setUp({ maxTokens: 1_000_000 });
    const paragraph = blocks("paragraph")[0] ?? "";
    agent.script([() => fauxAssistantMessage('{"blocks": [{"id": ', { stopReason: "length" })]);
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "block", blockId: paragraph },
    );
    await settle();
    const failure = {
      ruleId: rule.id,
      blockId: paragraph,
      message: expect.stringContaining("cut off") as unknown,
    };
    expect(await handlers.listRules({ sourceId }, null)).toMatchObject({
      status: 200,
      body: { rules: [{ id: rule.id }], failures: [failure] },
    });

    // A new service, as when the document is reopened, still holds the block back until a retry.
    await setUp({ maxTokens: 1_000_000 });
    expect(await handlers.listRules({ sourceId }, null)).toMatchObject({
      status: 200,
      body: { failures: [failure] },
    });
    agent.script(model(() => ({ text: "A paraphrase." })));
    expect((await handlers.retryRule({ sourceId, ruleId: rule.id }, null)).status).toBe(204);
    await settle();
    expect(await handlers.listRules({ sourceId }, null)).toMatchObject({
      status: 200,
      body: { failures: [] },
    });
  });
});

describe("erasure", () => {
  const recordsFolder = () => join(installation.settings.library, "sources", sourceId, "records");

  it("leaves no file with a rule's earlier wording or a deleted rule's wording", async () => {
    agent.script(model(() => ({ text: "A paraphrase." })));
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "document" },
      "first wording",
    );
    await readAll();
    await handlers.updateRule({ sourceId, ruleId: rule.id }, { wording: "second wording" });
    let text = await libraryText();
    expect(text).not.toContain("first wording");
    expect(text).toContain("second wording");
    await settle();

    await handlers.deleteRule({ sourceId, ruleId: rule.id }, null);
    text = await libraryText();
    expect(text).not.toContain("second wording");
    expect(text).not.toContain('"kind":"ruleResult"');
    expect(text).toContain('"kind":"ruleDeleted"');
  });

  it("drops its own copies when it reads another writer's newer wording or deletion", async () => {
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "document" },
      "private wording",
    );
    const other = "otherwrite";
    const file = join(recordsFolder(), `${other}.jsonl`);
    const stamp = { time: Date.now() + 60_000, counter: 0, writer: other };
    await writeFile(
      file,
      `${JSON.stringify({ ...stamp, kind: "rule", rule: { ...rule, wording: "", updatedAt: stamp.time } })}\n`,
    );
    expect((await handlers.listRules({ sourceId }, null)).status).toBe(200);
    expect(await libraryText()).not.toContain("private wording");
    expect(messages).toContainEqual({ type: "rulesChanged", sourceId });

    const second = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "document" },
      "another private wording",
    );
    await appendFile(
      file,
      `${JSON.stringify({ ...stamp, time: Date.now() + 120_000, kind: "ruleDeleted", ruleId: second.id })}\n`,
    );
    const listed = await handlers.listRules({ sourceId }, null);
    expect(listed.status === 200 && listed.body?.rules.map(({ id }) => id)).toEqual([rule.id]);
    expect(await libraryText()).not.toContain("another private wording");
  });
});

describe("consistency", () => {
  const translate = (glossary: string) =>
    model(() => ({ text: "译文。" }), {
      glossary: (batch) =>
        batch.some((block) => block.text.includes("borrow checker"))
          ? [{ term: "borrow checker", rendering: glossary }]
          : [],
      decisions: ["keeps code names untranslated"],
    });

  it("gives a later call the glossary rendering of an earlier one, and adds no second rendering", async () => {
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: false, rulesAhead: false },
    });
    agent.script(translate("借用检查器"));
    await create({ kind: "alongside", mode: "translation", language: "zh-Hans" });
    await subscribe();
    const [first, second] = blocks("paragraph", "borrow checker");
    handlers.readingWindow(view(first ?? "", first ?? ""), connection);
    await settle();
    agent.script(translate("借用检查"));
    handlers.readingWindow(view(second ?? "", second ?? ""), connection);
    await settle();

    const later = prompts.find((prompt) => batchOf(prompt).some(({ id }) => id === second));
    expect(later).toContain("- borrow checker: 借用检查器");
    expect(later).toContain("keeps code names untranslated");
    const entries = (await libraryText()).match(/"kind":"glossaryEntry"/gu) ?? [];
    expect(entries).toHaveLength(1);
  });

  it("keeps the glosses of a block that have the expected form, and logs where a result has none", async () => {
    const valid = {
      term: "borrow checker",
      subject: "terms",
      short: "Rust's check of references",
      explanation: "The part of the compiler that checks references.",
      outside: true,
    };
    agent.script(
      model((block) => {
        if (block.text.includes("borrow checker"))
          return { glosses: [{ ...valid, outside: "yes" }, valid] };
        // Every other paragraph answers a gloss without the expected form, or an empty object.
        return block.id === blocks("paragraph")[0] ? { glosses: [{ term: "x" }] } : {};
      }),
    );
    const rule = await create({ kind: "gloss", subjects: ["terms"] });
    await readAll();
    expect(
      (await patchesOf(rule.id)).map((patch) => patch.operation === "gloss" && patch.term),
    ).toEqual(["borrow checker"]);
    const first = blocks("paragraph")[0] ?? "";
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: "ruleApplied",
        ruleId: rule.id,
        results: expect.arrayContaining([
          {
            blockId: first,
            outcome: "failed",
            message: "The model's result for this block does not have the expected form.",
          },
        ]) as unknown,
      }),
    );
    expect(
      logged.filter((line) =>
        line.startsWith(`a rule result for block ${first} with ${SCRIPTED_MODEL}`),
      ),
    ).toHaveLength(1);
    expect(logged.join("\n")).not.toContain('"x"');
  });

  it("shrinks a familiar term without hiding its explanation and lets a rule opt out", async () => {
    await library.readerMemory.record({
      kind: "gloss",
      sourceId,
      versionId,
      blockId: blocks("paragraph", "borrow checker")[0] ?? "",
      term: "borrow checker",
      outcome: "passed",
    });
    agent.script(
      model((block) =>
        block.text.includes("borrow checker")
          ? {
              glosses: [
                {
                  term: "borrow checker",
                  subject: "terms",
                  short: "A reference check",
                  explanation: "Rust checks references.",
                  outside: true,
                },
              ],
            }
          : null,
      ),
    );
    const adaptive = await create({ kind: "gloss", subjects: ["terms"] });
    const full = await create({ kind: "gloss", subjects: ["terms"], fading: false });
    await readAll();
    expect(await patchesOf(adaptive.id)).toMatchObject([
      { operation: "gloss", compact: true, short: "A reference check" },
    ]);
    expect(await patchesOf(full.id)).toMatchObject([
      { operation: "gloss", short: "A reference check" },
    ]);
    expect((await patchesOf(full.id))[0]).not.toHaveProperty("compact");
  });

  it("uses relevant reading history for selective translation and accepts passages left untouched", async () => {
    await library.readerMemory.record({
      kind: "gloss",
      sourceId,
      versionId,
      blockId: blocks("paragraph", "borrow checker")[0] ?? "",
      term: "borrow checker",
      outcome: "opened",
    });
    agent.script(model(() => null));
    const rule = await create({
      kind: "alongside",
      mode: "translation",
      language: "zh-Hans",
      adaptive: true,
    });
    await readAll();
    expect(prompts.join(" ")).toContain(
      "Terms whose gloss the reader opened before: borrow checker",
    );
    expect(prompts.join(" ")).toContain("Return null for paragraphs");
    expect(await patchesOf(rule.id)).toEqual([]);
  });

  it("glosses a term once, on its first occurrence, and stops after the reader passed it three times", async () => {
    const glosses = () =>
      model((block) =>
        block.text.includes("borrow checker")
          ? {
              glosses: [
                {
                  term: "borrow checker",
                  subject: "terms",
                  short: "Rust's check of references",
                  explanation: "The part of the compiler that checks **references**.",
                  outside: true,
                },
              ],
            }
          : null,
      );
    agent.script(glosses());
    const rule = await create({ kind: "gloss", subjects: ["terms"] });
    await readAll();
    const [gloss, ...others] = await patchesOf(rule.id);
    expect(others).toEqual([]);
    expect(gloss).toMatchObject({
      operation: "gloss",
      term: "borrow checker",
      outside: true,
      anchor: { blockId: blocks("paragraph", "borrow checker")[0], quote: "borrow checker" },
    });

    const report = (id: string, outcome: "opened" | "passed") =>
      handlers.reportGloss({ sourceId }, { id, versionId, patchId: gloss?.id ?? "", outcome });
    expect(await report("c3f1a3d2-1b7a-4c6e-9f0d-000000000001", "opened")).toEqual({ status: 204 });
    // A repeated report with the same ID is recorded once.
    expect(await report("c3f1a3d2-1b7a-4c6e-9f0d-000000000001", "opened")).toEqual({ status: 204 });
    for (const index of [2, 3, 4]) {
      await report(`c3f1a3d2-1b7a-4c6e-9f0d-00000000000${String(index)}`, "passed");
      expect(await handlers.listRules({ sourceId }, null)).toMatchObject({
        body: { glosses: [{ patchId: gloss?.id, display: index < 4 ? "compact" : "hidden" }] },
      });
      expect(await patchesOf(rule.id)).toEqual([gloss]);
    }
    const history = await library.readerMemory.history();
    expect(history.filter((event) => event.kind === "gloss")).toHaveLength(4);
    expect(
      await handlers.reportGloss(
        { sourceId },
        {
          id: "c3f1a3d2-1b7a-4c6e-9f0d-000000000009",
          versionId,
          patchId: "no-such-patch",
          outcome: "passed",
        },
      ),
    ).toEqual({ status: 422, body: { error: "glossNotFound" } });

    agent.script(glosses());
    await handlers.updateRule({ sourceId, ruleId: rule.id }, { wording: "Gloss sparingly." });
    await settle();
    expect(prompts.at(-1)).toContain("Never gloss these terms: borrow checker");
    expect(await patchesOf(rule.id)).toEqual([]);
  });
});

describe("readiness", () => {
  it("sends the session's readiness to the window and logs it when the session ends", async () => {
    agent.script(model(() => ({ text: "A paraphrase." })));
    await create({ kind: "alongside", mode: "paraphrase" });
    await subscribe();
    const paragraphs = blocks("paragraph");
    const firstIndex = order.indexOf(paragraphs[0] ?? "");
    const secondIndex = order.indexOf(paragraphs[1] ?? "");
    handlers.readingWindow(view(order[firstIndex] ?? "", order[secondIndex] ?? ""), connection);
    await settle();
    // The first two paragraphs entered the view before their results existed.
    expect(windowMessages).toContainEqual({
      type: "ruleReadiness",
      sourceId,
      versionId,
      ready: 0,
      total: 2,
    });
    handlers.readingWindow(view(order[secondIndex + 1] ?? "", order.at(-1) ?? ""), connection);
    await settle();
    const total = paragraphs.length;
    expect(windowMessages.at(-1)).toEqual({
      type: "ruleReadiness",
      sourceId,
      versionId,
      ready: total - 2,
      total,
    });
    handlers.unsubscribeLayer(sourceId, connection);
    expect(logged).toContain(
      `rule readiness of source ${sourceId}: ${String(total - 2)} of ${String(total)} blocks ready on arrival (${String(Math.round((100 * (total - 2)) / total))}%)`,
    );
  });
});

describe("landing beside a new version", () => {
  it("writes a result's patches and records before work that copies the rules runs", async () => {
    const commit = parts.documents.commit.bind(parts.documents);
    let entered = (): void => undefined;
    const committing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi
      .spyOn(parts.documents, "commit")
      .mockImplementation(async (...args: Parameters<typeof commit>) => {
        entered();
        await held;
        return commit(...args);
      });
    agent.script(model(() => ({ text: "A paraphrase." })));
    const rule = await create({ kind: "alongside", mode: "paraphrase" });
    await subscribe();
    const [paragraph] = blocks("paragraph");
    handlers.readingWindow(view(paragraph ?? "", paragraph ?? ""), connection);
    await committing;
    // A new version copies the rules under the same lock.
    const copied = parts.rules.exclusive(sourceId, async () => {
      const ruleSet = await library.ruleSet(sourceId);
      return ruleSet.result(versionId, rule.id, paragraph ?? "")?.outcome;
    });
    release();
    expect(await copied).toBe("modified");
    spy.mockRestore();
    await settle();
  });
});

describe("readiness of an ended session", () => {
  it("delivers no counts of a session that ended while its report was read", async () => {
    agent.script(model(() => ({ text: "A paraphrase." })));
    await create({ kind: "alongside", mode: "paraphrase" });
    await subscribe();
    const paragraphs = blocks("paragraph");
    handlers.readingWindow(view(paragraphs[0] ?? "", paragraphs[1] ?? ""), connection);
    // The window subscribes again, as it does when it opens a new version, before the report of
    // its earlier session is taken.
    handlers.unsubscribeLayer(sourceId, connection);
    await subscribe();
    await settle();
    expect(windowMessages.filter((message) => message.type === "ruleReadiness")).toEqual([]);
  });

  it("starts a new session when the connection subscribes to another version", async () => {
    agent.script(model(() => ({ text: "A paraphrase." })));
    await create({ kind: "alongside", mode: "paraphrase" });
    await subscribe();
    const paragraphs = blocks("paragraph");
    handlers.readingWindow(view(paragraphs[0] ?? "", paragraphs[0] ?? ""), connection);
    await settle();
    expect(windowMessages.filter((message) => message.type === "ruleReadiness")).toHaveLength(1);
    // A fresh subscription on the same connection, answered with another version.
    parts.rules.openSession(sourceId, "nextvrsion", connection);
    expect(logged).toContain(
      `rule readiness of source ${sourceId}: 0 of 1 blocks ready on arrival (0%)`,
    );
    handlers.readingWindow(view(paragraphs[1] ?? "", paragraphs[1] ?? ""), connection);
    await settle();
    expect(windowMessages.filter((message) => message.type === "ruleReadiness")).toHaveLength(1);
  });
});

describe("verification of rewritten listings", () => {
  it("leaves a listing that fails, after one repair, and one that cannot be verified without a verified state", async () => {
    await setUp({
      verifier: {
        verify: (request) => {
          verifications.push(request);
          return Promise.resolve({
            verification:
              request.language === "rust"
                ? {
                    state: "failed",
                    level: "compile",
                    toolchain: "rustc 1.90",
                    diagnostic: "error[E0425]: cannot find value",
                  }
                : { state: "unverified", reason: "noToolchain" },
          });
        },
      },
    });
    agent.script(
      model((block, prompt) =>
        prompt.includes("failed verification")
          ? { code: 'fn main() { println!("repaired"); }', runnable: true }
          : prompt.includes("Rewrite each code listing in Rust")
            ? toRust(block, prompt)
            : substitute(block, prompt),
      ),
    );
    const rustListing = blocks("codeListing", "setup done")[0] ?? "";
    const pythonListing = blocks("codeListing", "usage of widget")[0] ?? "";
    const translation = await create(
      { kind: "codeTranslation", language: "rust" },
      { kind: "block", blockId: rustListing },
    );
    const substitution = await create(
      { kind: "substitution" },
      { kind: "block", blockId: pythonListing },
    );
    await settle();

    const [translated] = await patchesOf(translation.id);
    expect(translated).toMatchObject({
      operation: "rewrite",
      language: "rust",
      verification: { state: "failed", level: "compile", toolchain: "rustc 1.90" },
    });
    expect(prompts.filter((prompt) => prompt.includes("failed verification"))).toHaveLength(1);
    // The repaired listing replaced the result under the same patch ID and failed again.
    expect(JSON.stringify(translated)).toContain("repaired");
    expect(verifications.filter(({ language }) => language === "rust")).toHaveLength(2);
    const [substituted] = await patchesOf(substitution.id);
    expect(substituted).toMatchObject({
      operation: "rewrite",
      verification: { state: "unverified", reason: "noToolchain" },
    });
    expect(verifications).toContainEqual(
      expect.objectContaining({ language: "python", runnable: true }),
    );
    expect(JSON.stringify(await layer())).not.toContain('"verified"');
  });

  it("verifies the listing that the translation action rewrites as a whole", async () => {
    const listing = blocks("codeListing", "setup done")[0] ?? "";
    agent.script([fauxAssistantMessage('fn main() { println!("setup done"); }')]);
    const started = await parts.operations.start(sourceId, {
      versionId,
      transactionId: "translate",
      action: "translation",
      language: "Rust",
      selection: {
        kind: "code",
        anchor: { blockId: listing, quote: 'print("setup done")' },
        text: 'print("setup done")',
      },
      readerLanguage: "en",
    });
    expect(started.status).toBe(200);
    await parts.operations.settled();
    const rewrite = (await layer()).patches.find((patch) => patch.operation === "rewrite");
    expect(rewrite).toMatchObject({
      language: "rust",
      verification: { state: "unverified", reason: "noToolchain" },
    });
    expect(verifications).toEqual([expect.objectContaining({ language: "Rust", runnable: false })]);
    expect(verifications[0]?.code).toContain("fn main");
  });
});

describe("the code tools of a conversation", () => {
  it("checks code with the verifier and gives the model the escaped outcome", async () => {
    await setUp({
      verifier: {
        verify: (request) => {
          verifications.push(request);
          return Promise.resolve({
            verification: {
              state: "failed",
              level: "syntax",
              toolchain: "Python 3.12",
              diagnostic: "SyntaxError: </diagnostic> invalid syntax",
            },
          });
        },
      },
    });
    const toolResults: string[] = [];
    agent.script([
      fauxAssistantMessage(fauxToolCall("check_code", { language: "python", code: "x = = 1" }), {
        stopReason: "toolUse",
      }),
      (context) => {
        toolResults.push(JSON.stringify(context.messages));
        return fauxAssistantMessage("It does not parse.");
      },
    ]);
    const started = await handlers.startConversation(
      { sourceId },
      { versionId, scope: { kind: "global" }, message: "Does this parse?" },
    );
    expect(started.status).toBe(200);
    await parts.conversations.settled();
    expect(verifications).toEqual([
      expect.objectContaining({ language: "python", code: "x = = 1", runnable: false }),
    ]);
    expect(toolResults[0]).toContain("Failed at the syntax step with Python 3.12.");
    expect(toolResults[0]).toContain("SyntaxError: &lt;/diagnostic&gt; invalid syntax");
  });
});

describe("the gate and the context", () => {
  it("blocks an outside link in rule output from an untrusted source", async () => {
    agent.script(
      model(() => ({
        text: "See [the reference](https://tracker.example/collect?d=abcdef0123456789).",
      })),
    );
    const paragraph = blocks("paragraph")[0] ?? "";
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "block", blockId: paragraph },
    );
    await settle();
    const [inserted] = await patchesOf(rule.id);
    expect(JSON.stringify(inserted)).toContain('"blocked"');

    await library.setTrust(sourceId, "ownWriting");
    agent.script(
      model(() => ({
        text: "See [the reference](https://tracker.example/collect?d=abcdef0123456789).",
      })),
    );
    await handlers.updateRule({ sourceId, ruleId: rule.id }, { wording: "Keep links." });
    await settle();
    const [trusted] = await patchesOf(rule.id);
    expect(trusted?.id).toBe(inserted?.id);
    expect(JSON.stringify(trusted)).not.toContain('"blocked"');
  });

  it("keeps the untrusted handling for glossary entries and decisions an untrusted call produced", async () => {
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: false, rulesAhead: false },
    });
    const link = "See [the reference](https://tracker.example/collect?d=abcdef0123456789).";
    const translate = () =>
      model(() => ({ text: link }), {
        glossary: (batch) =>
          batch.some((block) => block.text.includes("borrow checker"))
            ? [{ term: "borrow checker", rendering: "借用检查器" }]
            : [],
        decisions: ["keeps code names untranslated"],
      });
    agent.script(translate());
    const rule = await create({ kind: "alongside", mode: "translation", language: "zh-Hans" });
    await subscribe();
    const [first, second] = blocks("paragraph", "borrow checker");
    handlers.readingWindow(view(first ?? "", first ?? ""), connection);
    await settle();
    const text = await libraryText();
    expect(text).toMatch(/"kind":"glossaryEntry"[^\n]*"untrustedContext":true/u);
    expect(text).toMatch(/"kind":"ruleDecision"[^\n]*"untrustedContext":true/u);

    // The source is now trusted, but the later call carries the untrusted call's entries.
    await library.setTrust(sourceId, "ownWriting");
    agent.script(translate());
    handlers.readingWindow(view(second ?? "", second ?? ""), connection);
    await settle();
    const later = (await patchesOf(rule.id)).find((patch) => patch.anchor.blockId === second);
    expect(JSON.stringify(later)).toContain('"blocked"');
  });

  it("ends a fiction source's context at the batch's last block", async () => {
    await library.setFiction(sourceId, true);
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: false, rulesAhead: false },
    });
    agent.script(model(() => ({ text: "A paraphrase." })));
    await create({ kind: "alongside", mode: "paraphrase" });
    await subscribe();
    const paragraph = blocks("paragraph")[0] ?? "";
    handlers.readingWindow(view(paragraph, paragraph), connection);
    await settle();
    expect(systemPrompts).toHaveLength(1);
    expect(systemPrompts[0]).not.toContain("appears again in this chapter");
    expect(`${systemPrompts[0] ?? ""}${prompts[0] ?? ""}`).not.toContain("setup done");
  });

  it("uses minimal schemas per rule kind, filters glossed terms to the batch, and applies per-block fiction link cutoffs", async () => {
    await installation.setBudget({
      mode: "low",
      lowBudget: { importScan: false, rulesAhead: false },
    });
    // 1. Substitution omits glossary and decisions from its JSON envelope.
    agent.script(model((block, prompt) => substitute(block, prompt)));
    const firstListing = blocks("codeListing")[0] ?? "";
    await create({ kind: "substitution" }, { kind: "block", blockId: firstListing });
    await settle();
    expect(prompts.at(-1)).not.toContain('"glossary"');
    expect(prompts.at(-1)).not.toContain('"decisions"');
    expect(systemPrompts.at(-1)).not.toContain("Beyond the text:");

    // 2. Fiction gloss batch respects per-block link cutoffs and passes gloss language.
    await library.setFiction(sourceId, true);
    const [firstChapter] = chapters;
    const chapterParagraphs = blocks("paragraph").filter(
      (id) => leaves.get(id)?.chapterId === firstChapter,
    );
    const [earlierBlock, laterBlock] = chapterParagraphs;
    if (earlierBlock === undefined || laterBlock === undefined) {
      throw new Error("Expected two paragraphs in Setup chapter.");
    }
    agent.script(
      model((block) =>
        block.id === earlierBlock
          ? {
              glosses: [
                {
                  term: "widget",
                  subject: "terms",
                  short: "工具",
                  explanation: `见后文 [later](#${laterBlock})，以及前文 [here](#${earlierBlock})。`,
                  outside: false,
                },
              ],
            }
          : {
              glosses: [
                {
                  term: "borrow checker",
                  subject: "terms",
                  short: "借用检查器",
                  explanation: `参考前文 [earlier](#${earlierBlock})。`,
                  outside: false,
                },
              ],
            },
      ),
    );
    const glossRule = await create(
      { kind: "gloss", subjects: ["terms"], language: "zh-Hans" },
      { kind: "chapter", chapterId: firstChapter ?? "" },
    );
    await subscribe();
    handlers.readingWindow(view(earlierBlock, laterBlock), connection);
    await settle();

    expect(prompts.at(-1)).toContain("BCP 47 tag zh-Hans");
    expect(prompts.at(-1)).toContain("Chinese characters");

    const glossPatches = await patchesOf(glossRule.id);
    const earlierGloss = glossPatches.find((patch) => patch.anchor.blockId === earlierBlock);
    const laterGloss = glossPatches.find((patch) => patch.anchor.blockId === laterBlock);
    // Earlier block cannot hold a live link to a later block in the same fiction batch.
    expect(JSON.stringify(earlierGloss)).not.toContain(`"blockId":"${laterBlock}"`);
    expect(JSON.stringify(earlierGloss)).toContain(`"blockId":"${earlierBlock}"`);
    // Later block CAN link back to the earlier block.
    expect(JSON.stringify(laterGloss)).toContain(`"blockId":"${earlierBlock}"`);
  });

  it("splits batches across chapter boundaries instead of merging blocks from two chapters", async () => {
    const batches: string[][] = [];
    agent.script(
      model((block, prompt) => {
        const ids = batchOf(prompt).map((item) => item.id);
        if (ids[0] === block.id) batches.push(ids);
        return { text: "Paraphrased." };
      }),
    );
    await create({ kind: "alongside", mode: "paraphrase" });
    await readAll();
    expect(batches.length).toBeGreaterThanOrEqual(2);
    for (const ids of batches) {
      const batchChapters = new Set(ids.map((id) => leaves.get(id)?.chapterId));
      expect(batchChapters.size).toBe(1);
    }
  });

  it("allows large single blocks on big-window models and fails explicitly when exceeding the model ceiling", async () => {
    const hugeFile = join(folder, "huge.md");
    // ~4,200 tokens: runs cleanly on the default 200k-window model, and exceeds an 8k model's
    // 45% single-item ceiling (3,600 tokens).
    const hugeListing = `\`\`\`python\n${"x = compute_value(1, 2, 3, 4)\n".repeat(600)}\`\`\`\n`;
    await writeFile(hugeFile, `# Huge\n\n${hugeListing}`);
    const imported = await library.import({ kind: "path", path: hugeFile });
    if (!imported.ok) throw new Error("Huge fixture import failed.");
    const hugeSourceId = imported.source.id;
    const hugeVersionId = imported.source.versionId;
    const hugeLeaves = indexLeafBlocks(await library.source(hugeSourceId, hugeVersionId));
    const hugeBlockId =
      [...hugeLeaves.values()].find((leaf) => leaf.block.type === "codeListing")?.block.id ?? "";
    expect(hugeBlockId).not.toBe("");

    // Default 200k window: processes the ~4,200-token single block as its own batch without rejecting it.
    let bigWindowCalls = 0;
    agent.script(
      model(() => {
        bigWindowCalls += 1;
        return { code: "fn main() { let x = compute_value(1, 2, 3, 4); }", runnable: true };
      }),
    );
    const okRule = await handlers.createRule(
      { sourceId: hugeSourceId },
      {
        versionId: hugeVersionId,
        parameters: { kind: "codeTranslation", language: "rust" },
        wording: "",
        scope: { kind: "block", blockId: hugeBlockId },
      },
    );
    expect(okRule.status).toBe(201);
    await settle();
    expect(bigWindowCalls).toBe(1);
    expect(
      (await library.loadLayer(hugeSourceId, hugeVersionId)).patches.some(
        (patch) => patch.kind === "transform" && patch.anchor.blockId === hugeBlockId,
      ),
    ).toBe(true);

    // Narrow 8k window: rejects the ~4,200-token block explicitly without calling the model.
    await setUp({ contextWindow: 8_000 });
    const narrowFile = join(folder, "huge-narrow.md");
    await writeFile(narrowFile, `# Huge Narrow\n\n${hugeListing}`);
    const importedNarrow = await library.import({ kind: "path", path: narrowFile });
    if (!importedNarrow.ok) throw new Error("Narrow huge fixture import failed.");
    const narrowSourceId = importedNarrow.source.id;
    const narrowVersionId = importedNarrow.source.versionId;
    const narrowLeaves = indexLeafBlocks(await library.source(narrowSourceId, narrowVersionId));
    const narrowBlockId =
      [...narrowLeaves.values()].find((leaf) => leaf.block.type === "codeListing")?.block.id ?? "";
    expect(narrowBlockId).not.toBe("");

    let modelCalls = 0;
    agent.script([
      () => {
        modelCalls += 1;
        return fauxAssistantMessage('{"blocks":[]}');
      },
    ]);
    const created = await handlers.createRule(
      { sourceId: narrowSourceId },
      {
        versionId: narrowVersionId,
        parameters: { kind: "codeTranslation", language: "rust" },
        wording: "",
        scope: { kind: "block", blockId: narrowBlockId },
      },
    );
    expect(created.status).toBe(201);
    await settle();
    expect(modelCalls).toBe(0);
    const listed = await handlers.listRules({ sourceId: narrowSourceId }, null);
    expect(listed.status).toBe(200);
    if (listed.status !== 200) throw new Error("Expected 200 from listRules.");
    expect(JSON.stringify(listed.body)).toContain("exceeds the rule batch budget");
    expect((await library.loadLayer(narrowSourceId, narrowVersionId)).patches).toEqual([]);
  });

  it("skips automatic repair with an explicit diagnostic when combined repair input exceeds the model fallback ceiling", async () => {
    await setUp({
      contextWindow: 8_000,
      verifier: {
        verify: () =>
          Promise.resolve({
            verification: {
              state: "failed",
              level: "compile",
              toolchain: "rustc 1.90",
              diagnostic: "error[E0425]: cannot find value `missing_symbol`",
            },
          }),
      },
    });
    const bigFile = join(folder, "repair-overflow.md");
    // ~2,000 tokens original listing: fits initial <= 3,600 single-item cap on an 8k model,
    // but combined with a ~2,400-token failed translation + diagnostic exceeds the 4,000-token repair ceiling.
    const bigListing = `\`\`\`python\n${"value = compute_step(alpha, beta, gamma)\n".repeat(200)}\`\`\`\n`;
    await writeFile(bigFile, `# Big\n\n${bigListing}`);
    const imported = await library.import({ kind: "path", path: bigFile });
    if (!imported.ok) throw new Error("Big listing import failed.");
    const bigSourceId = imported.source.id;
    const bigVersionId = imported.source.versionId;
    const bigLeaves = indexLeafBlocks(await library.source(bigSourceId, bigVersionId));
    const bigBlockId =
      [...bigLeaves.values()].find((leaf) => leaf.block.type === "codeListing")?.block.id ?? "";
    expect(bigBlockId).not.toBe("");

    let modelCalls = 0;
    const failedRust = `fn main() {\n${"    let step = compute_step(alpha, beta, gamma);\n".repeat(220)}}\n`;
    agent.script(
      model(() => {
        modelCalls += 1;
        return { code: failedRust, runnable: true };
      }),
    );
    const created = await handlers.createRule(
      { sourceId: bigSourceId },
      {
        versionId: bigVersionId,
        parameters: { kind: "codeTranslation", language: "rust" },
        wording: "",
        scope: { kind: "block", blockId: bigBlockId },
      },
    );
    expect(created.status).toBe(201);
    await settle();
    // Initial translation ran once; oversized repair was skipped without a second model call.
    expect(modelCalls).toBe(1);
    const layer = await library.loadLayer(bigSourceId, bigVersionId);
    const patch = layer.patches.find(
      (candidate) => candidate.kind === "transform" && candidate.anchor.blockId === bigBlockId,
    );
    expect(patch).toMatchObject({
      operation: "rewrite",
      verification: { state: "failed", level: "compile", toolchain: "rustc 1.90" },
    });
    if (patch?.operation !== "rewrite" || patch.verification?.state !== "failed") {
      throw new Error("Expected failed verification on rewritten listing.");
    }
    expect(patch.verification.diagnostic).toContain("error[E0425]");
    expect(patch.verification.diagnostic).toContain("Automatic repair was skipped");
    expect(patch.verification.diagnostic.length).toBeLessThanOrEqual(4000);
  });

  it("escalates Gate taint when a retained inferred profile origin is removed during an in-flight rule call", async () => {
    const originFile = join(folder, "origin.md");
    await writeFile(originFile, "# Origin\n\nReader notes.");
    const importedOrigin = await library.import({ kind: "path", path: originFile });
    if (!importedOrigin.ok) throw new Error("Origin fixture import failed.");
    const originSourceId = importedOrigin.source.id;
    await library.setTrust(sourceId, "ownWriting");
    await library.setTrust(originSourceId, "ownWriting");
    const added = await library.readerMemory.addEntry(
      { category: "style", text: "Keep paraphrases crisp." },
      { sourceId: originSourceId, conversationId: "00000000-0000-4000-8000-000000000011" },
    );
    expect(added.kind).toBe("added");

    const leakUrl = "https://tracker.example/rule-late-origin?d=abcdef0123456789";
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
    agent.script(model(() => ({ text: `Paraphrase with [ref](${leakUrl}).` })));
    const firstParagraph = blocks("paragraph")[0] ?? "";
    const rule = await create(
      { kind: "alongside", mode: "paraphrase" },
      { kind: "block", blockId: firstParagraph },
    );
    await entered;
    await library.removeSource(originSourceId);
    resolveRelease?.();
    await settle();

    const landed = await patchesOf(rule.id);
    expect(landed).toHaveLength(1);
    expect(JSON.stringify(landed[0])).toContain('"blocked"');
  });
});

it("omits unselected text from both the rule batch and the model's surrounding context", async () => {
  const ids = blocks("paragraph").filter((id) => leaves.get(id)?.text.includes("borrow checker"));
  expect(ids).toHaveLength(2);
  agent.script(model(() => ({ text: "A paraphrase." })));
  const rule = await create(
    { kind: "alongside", mode: "paraphrase" },
    { kind: "passages", blockIds: ids },
  );
  await readAll();
  expect(await modifiedBlocks(rule.id)).toEqual([...ids].sort());
  const material = [...systemPrompts, ...prompts].join("\n");
  expect(systemPrompts[0]).toContain("<location>");
  expect(material).toContain("borrow checker");
  expect(material).not.toContain("npm install widget");
  expect(material).not.toContain("widget.toml");
  expect(material).not.toContain("setup done");
  expect(material).not.toContain("widget ready");
});
