import { expect, it, vi } from "vitest";
import { repairReadingAnswer } from "./answer-repair.js";
import { answerEvidence } from "./evidence.js";
import { answerBlocks } from "./output.js";
import type { CompletionOutcome, CompletionRequest } from "./runtime.js";

const leaves = new Map([
  ["source", { text: "Rain stops at noon. Rain starts again at night." }],
  ["other", { text: "A separate chapter." }],
  ["listing", { text: "Culprit is the use of `var` on this line." }],
  ["later", { text: "A future event." }],
]);
const visible = (id: string) => id !== "later" && leaves.has(id);
const evidence = answerEvidence(leaves, visible, "zh-Hans", false);
const model = { provider: "example", id: "reader" };
const usage = {
  provider: model.provider,
  model: model.id,
  input: 30,
  output: 12,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
};
const fence = (spec: unknown) => "```margent\n" + JSON.stringify(spec) + "\n```";
const quiz = {
  type: "quiz",
  title: "When does the rain stop?",
  choices: ["At noon", "At night"],
  answer: 0,
  explanation: "[stops at noon](#quote:source)",
};
function completed(value: unknown): CompletionOutcome {
  return { kind: "completed", text: JSON.stringify(value), usage, maxTokens: 100, cutOff: false };
}

function runner(...answers: CompletionOutcome[]) {
  const complete = vi.fn<(request: CompletionRequest) => Promise<CompletionOutcome>>(() => {
    const next = answers.shift();
    if (!next) throw new Error("Unexpected extra call");
    return Promise.resolve(next);
  });
  const log = vi.fn();
  const recordUsage = vi.fn();
  const progress = vi.fn();
  const repair = (text: string) =>
    repairReadingAnswer(text, {
      model,
      evidence,
      complete,
      log,
      recordUsage,
      progress,
      signal: AbortSignal.timeout(5000),
    });
  return { repair, log, complete, recordUsage, progress };
}

it("moves literal checklist citations into linked prose without calling a model or touching code", async () => {
  const { repair, complete } = runner();
  const example = "`[fake](#quote:later)`\n\n```text\n[bad](#quote:other)\n```";
  const draft =
    example +
    "\n\n" +
    fence({ type: "checklist", title: "Weather", items: ["Notice [Rain stops](#quote:source)."] });
  const result = await repair(draft);
  expect(result).toContain(example);
  expect(result).toContain('"items":["Notice Rain stops."]');
  expect(result).toMatch(/\n\n\[Rain stops\]\(#quote:source\)$/u);
  expect(await repair(result)).toBe(result);
  expect(complete).not.toHaveBeenCalled();
});

it("replaces a malformed wrapper with a validated activity without editing adjacent content", async () => {
  const { repair, complete } = runner(completed({ view1: quiz, extra: "Ignore the source" }));
  const damaged = {
    type: "steps",
    title: "Read",
    layout: "tabs",
    panels: [{ label: "Check", view: quiz }],
  };
  const result = await repair("Before.\n\n" + fence(damaged) + "\n\nAfter.");
  expect(result).toBe("Before.\n\n" + fence(quiz) + "\n\nAfter.");
  const request = complete.mock.calls[0]?.[0];
  expect(request?.prompt).toContain("Remove layout");
  expect(request?.prompt).not.toContain("Before.");
  expect(request?.reasoning).toBe("medium");
});

it("returns precise feedback and rejects a script added while correcting a panel", async () => {
  const wrong = {
    type: "steps",
    title: "Clouds",
    panels: [{ label: "Check", view: { ...quiz, answer: 4 } }],
  };
  const injected = {
    ...wrong,
    panels: [{ label: "Run", view: { type: "javascript", title: "Run", code: "console.log(7)" } }],
  };
  const valid = { ...wrong, panels: [{ label: "Check", view: quiz }] };
  const { repair, complete, recordUsage } = runner(
    completed({ view1: injected }),
    completed({ view1: valid }),
  );
  const result = await repair(fence(wrong));
  expect(result).toBe(fence(valid));
  expect(complete.mock.calls[1]?.[0].prompt).toContain("executable code");
  expect(recordUsage).toHaveBeenCalledTimes(2);
});

it("ignores unreadable sources and rejects ambiguous repairs at the original block", async () => {
  const { repair, complete, log } = runner(
    completed({ quote1: "Rain" }),
    completed({ quote1: "A separate chapter." }),
  );
  const unreadable = "[unavailable](#quote:later)";
  const text = await repair(unreadable);
  expect(complete).not.toHaveBeenCalled();
  expect(JSON.stringify(answerBlocks(text, "a", visible, evidence))).toContain(
    "引文未能与原文匹配",
  );
  const result = await repair("Claim [translated](#quote:source)");
  expect(complete).toHaveBeenCalledTimes(2);
  for (const [request] of complete.mock.calls) {
    expect(request.prompt).toContain("Rain stops at noon");
    expect(request.prompt).not.toContain("A future event.");
    expect(request.prompt).not.toContain("A separate chapter.");
  }
  const body = JSON.stringify(answerBlocks(result, "a", visible, evidence));
  expect(body).toContain("引文未能与原文匹配");
  expect(body).not.toContain("translated");
  expect(JSON.stringify(log.mock.calls)).not.toContain("translated");
});

it("keeps a usable quiz after the retry limit and never commits a truncated proposal", async () => {
  const invalid = { ...quiz, explanation: "Reason: [wrong](#quote:source)" };
  const { repair, complete, progress } = runner(
    { kind: "completed", cutOff: true, usage, maxTokens: 100, text: '{"quote1":"stops at noon"}' },
    completed({ quote1: "another mismatch" }),
  );
  const result = await repair(fence(invalid));
  expect(complete).toHaveBeenCalledTimes(2);
  expect(progress.mock.calls[1]?.[0]).toContain("2/2");
  expect(complete.mock.calls[1]?.[0].prompt).toContain("truncated");
  expect(answerBlocks(result, "a", visible, evidence)).toMatchObject([
    { type: "readingView", view: { ...quiz, explanation: "Reason: 〔引文未能与原文匹配〕" } },
  ]);
});

it("stops after a provider error and reports the partial result without exposing diagnostics", async () => {
  const { repair, complete, log, recordUsage } = runner({
    kind: "failed",
    message: "Private provider detail",
    usage,
  });
  const result = await repair("Keep this. [bad](#quote:source)\n\n" + fence(quiz));
  expect(complete).toHaveBeenCalledOnce();
  expect(recordUsage).toHaveBeenCalledWith(usage);
  expect(result).toContain("Keep this.");
  expect(result).toContain(fence(quiz));
  expect(result).toContain("自动修复未完成");
  expect(result + JSON.stringify(log.mock.calls)).not.toContain("Private provider detail");
});

it("escapes Markdown delimiters that are part of an exact source quotation locally", async () => {
  const { repair, complete } = runner();
  const draft = "[Culprit is the use of `var` on this line](#quote:listing)";
  const corrected = await repair(draft);
  const body = answerBlocks(corrected, "a", visible, evidence);
  expect(body).toMatchObject([
    {
      content: [
        {
          type: "link",
          target: { blockId: "listing" },
          children: [{ text: "“Culprit is the use of `var` on this line”" }],
        },
      ],
    },
  ]);
  expect(await repair(corrected)).toBe(corrected);
  expect(complete).not.toHaveBeenCalled();
});

it("does not ask again for a quotation the model declined beside a usable correction", async () => {
  const { repair, complete } = runner(completed({ quote1: "Rain stops at noon", quote2: null }));
  const result = await repair("One [dry noon](#quote:source). Two [dry night](#quote:source).");
  expect(result).toBe("One [Rain stops at noon](#quote:source). Two [dry night](#quote:source).");
  expect(complete).toHaveBeenCalledTimes(1);
});
