import { describe, expect, it, vi } from "vitest";
import type { Block } from "@margent/document";
import type { ServerMessage } from "@margent/protocol";
import { OperationTracker, PROVISIONAL_PREFIX } from "./operations.js";

vi.mock("../api.js", () => ({
  call: vi.fn(() => Promise.resolve({ operationId: "unused" })),
  ServiceError: class extends Error {},
}));

const sourceId = "source0001";
const anchor = { blockId: "p1", quote: "ledger" };
const answer: Block[] = [
  { type: "paragraph", id: "answer", content: [{ type: "text", text: "A kept answer." }] },
];

function started(
  operationId: string,
  transactionId: string,
  form: "insertBlocks" | "popover",
): ServerMessage {
  return {
    type: "operationStarted",
    operationId,
    sourceId,
    versionId: "version001",
    transactionId,
    action: form === "popover" ? "meaning" : "background",
    form,
    anchor,
    targetWords: 60,
  };
}

function output(operationId: string, text: string): ServerMessage {
  return { type: "operationOutput", operationId, sourceId, offset: 0, text };
}

/** The answer to a subscription after a reconnection, as the service sends it. */
const resubscribed: ServerMessage = {
  type: "layerTransactions",
  sourceId,
  versionId: "version001",
  epoch: "epoch",
  transactions: [],
};

function replayed(
  popovers: { operationId: string; body: Block[] }[] = [],
  ended: Extract<ServerMessage, { type: "operationsReplayed" }>["ended"] = [],
): ServerMessage {
  return { type: "operationsReplayed", sourceId, popovers, ended };
}

/** Starts an operation from this window, so that the tracker shows its popover. */
async function startOwn(tracker: OperationTracker): Promise<string> {
  let transactionId = "";
  await tracker.start({
    request: {
      versionId: "version001",
      action: "meaning",
      selection: { kind: "word", anchor, text: "ledger" },
      readerLanguage: "en",
    },
    expect: (id) => {
      transactionId = id;
    },
  });
  return transactionId;
}

describe("operations after a reconnection", () => {
  it("drops the provisional patch and running state of an operation that ended meanwhile", () => {
    const tracker = new OperationTracker(sourceId);
    tracker.receive(started("op-1", "t-1", "insertBlocks"));
    tracker.receive(output("op-1", "A partial answer"));
    expect(tracker.running).toHaveLength(1);

    tracker.receive(resubscribed);
    // Until the replay ends, the provisional patch stays in place.
    expect(tracker.running).toHaveLength(1);
    tracker.receive(replayed());

    expect(tracker.running).toEqual([]);
    const shown = tracker.provisional({ patches: [] }, "version001").patches;
    expect(shown.filter((patch) => patch.id.startsWith(PROVISIONAL_PREFIX))).toEqual([]);
  });

  it("does not notify for a replay that changes nothing, which would display the chapter again", () => {
    const tracker = new OperationTracker(sourceId);
    let notified = 0;
    tracker.onChange(() => {
      notified += 1;
    });
    tracker.receive(resubscribed);
    tracker.receive(replayed([{ operationId: "another-window", body: answer }]));
    expect(notified).toBe(0);
  });

  it("keeps an operation that the service still runs, with its text from the replay", () => {
    const tracker = new OperationTracker(sourceId);
    tracker.receive(started("op-1", "t-1", "insertBlocks"));
    tracker.receive(output("op-1", "A partial"));
    tracker.receive(resubscribed);
    tracker.receive(started("op-1", "t-1", "insertBlocks"));
    tracker.receive(output("op-1", "A partial answer, longer now"));
    tracker.receive(replayed());

    expect(tracker.running.map(({ id, text }) => ({ id, text }))).toEqual([
      { id: "op-1", text: "A partial answer, longer now" },
    ]);
  });

  it("keeps the completed views of a running note until the replay sends its text again", () => {
    const tracker = new OperationTracker(sourceId);
    const view = { type: "checklist" as const, title: "Steps", items: ["Read"] };
    const views = [{ offset: 0, block: { type: "readingView" as const, id: "op-1.view-0", view } }];
    tracker.receive(started("op-1", "t-1", "insertBlocks"));
    tracker.receive({
      type: "operationOutput",
      operationId: "op-1",
      sourceId,
      offset: 0,
      text: "```margent\n{}\n```\n",
      views,
    });
    tracker.receive(resubscribed);
    tracker.receive(started("op-1", "t-1", "insertBlocks"));

    expect(tracker.running[0]?.views).toEqual(views);
  });

  it("shows the kept result of this window's popover that ended while disconnected", async () => {
    const tracker = new OperationTracker(sourceId);
    const transactionId = await startOwn(tracker);
    tracker.receive(started("op-1", transactionId, "popover"));
    tracker.receive(output("op-1", "A kept"));
    expect(tracker.popover?.body).toBeUndefined();

    tracker.receive(resubscribed);
    tracker.receive(replayed([{ operationId: "op-1", body: answer }]));

    expect(tracker.running).toEqual([]);
    expect(tracker.popover).toMatchObject({ operationId: "op-1", body: answer });
    expect(tracker.report).toBeUndefined();
  });

  it("reports the outcome of this window's operation that ended while it subscribed again", async () => {
    const tracker = new OperationTracker(sourceId);
    let transactionId = "";
    await tracker.start({
      request: {
        versionId: "version001",
        action: "background",
        selection: { kind: "prose", anchor, text: "ledger" },
        readerLanguage: "en",
      },
      expect: (id) => {
        transactionId = id;
      },
    });
    tracker.receive(started("op-1", transactionId, "insertBlocks"));
    tracker.receive(output("op-1", "A partial answer"));

    // The window opens a new version; the operation fails before its new subscription is answered.
    tracker.receive(resubscribed);
    const failed = { kind: "failed", reason: "sourceUpdated" } as const;
    tracker.receive(
      replayed(
        [],
        [
          { operationId: "op-1", transactionId, action: "background", outcome: failed },
          { operationId: "op-2", transactionId: "t-other", action: "meaning", outcome: failed },
        ],
      ),
    );
    expect(tracker.running).toEqual([]);
    expect(tracker.report).toEqual({ kind: "sourceUpdated", action: "background" });

    // A later replay repeats the outcome, which the window has already reported.
    tracker.dismissReport();
    tracker.receive(resubscribed);
    tracker.receive(
      replayed([], [{ operationId: "op-1", transactionId, action: "background", outcome: failed }]),
    );
    expect(tracker.report).toBeUndefined();
  });

  it("reports each outcome of one replay, and a popover's failure instead of losing it", async () => {
    const tracker = new OperationTracker(sourceId);
    const first = await startOwn(tracker);
    tracker.receive(started("op-1", first, "popover"));
    let second = "";
    await tracker.start({
      request: {
        versionId: "version001",
        action: "background",
        selection: { kind: "prose", anchor, text: "ledger" },
        readerLanguage: "en",
      },
      expect: (id) => {
        second = id;
      },
    });
    tracker.receive(started("op-2", second, "insertBlocks"));

    tracker.receive(resubscribed);
    tracker.receive(
      replayed(
        [],
        [
          {
            operationId: "op-1",
            transactionId: first,
            action: "meaning",
            outcome: { kind: "failed", reason: "provider", message: "Rate limit reached." },
          },
          {
            operationId: "op-2",
            transactionId: second,
            action: "background",
            outcome: { kind: "failed", reason: "sourceUpdated" },
          },
        ],
      ),
    );
    expect(tracker.popover).toBeUndefined();
    expect(tracker.report).toEqual({
      kind: "provider",
      action: "meaning",
      message: "Rate limit reached.",
    });
    tracker.dismissReport();
    expect(tracker.report).toEqual({ kind: "sourceUpdated", action: "background" });
    tracker.dismissReport();
    expect(tracker.report).toBeUndefined();
  });

  it("reports this window's popover as lost when the service no longer keeps its result", async () => {
    const tracker = new OperationTracker(sourceId);
    const transactionId = await startOwn(tracker);
    tracker.receive(started("op-1", transactionId, "popover"));

    tracker.receive(resubscribed);
    tracker.receive(replayed());

    expect(tracker.popover).toBeUndefined();
    expect(tracker.report).toEqual({ kind: "lost", action: "meaning" });
  });
});
