import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type Api,
  type AssistantMessage,
  type Model,
  type Provider,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import type { SourceVersion } from "@interleaf/document";
import { describe, expect, it } from "vitest";
import { createScriptedAgent, SCRIPTED_MODEL, SCRIPTED_PROVIDER } from "../testing/agent.js";
import { Credentials } from "./credentials.js";
import { PiRuntime, resolveCompletionBudget, resolveModelThinkingLevel } from "./pi.js";
import {
  actionContextProfile,
  actionMaxAnswerTokens,
  actionMemoryPolicy,
  actionOutputSpec,
  actionReasoning,
  CONTEXT_FALLBACK_CEILING,
  DEFAULT_TOKEN_BUDGET_TIER,
  contextBudget,
  conversationBaseReasoning,
  conversationContextProfile,
  conversationMemoryPolicy,
  conversationTurnReasoning,
  fullDocumentThreshold,
  hasCodeBlocks,
  lineageMaxMatches,
  maxWindowInputBudget,
  memoryBudgetTokens,
  newlyReadBudget,
  readingUnits,
  readToolBudget,
  readToolLimits,
  reserveOutputTokens,
  reviewerReasoning,
  ruleBatchTokens,
  ruleContextProfile,
  ruleMaxAnswerTokens,
  ruleMemoryPolicy,
  ruleReasoning,
  ruleRepairBudget,
  ruleSingleItemCap,
  searchToolBudget,
  searchToolLimits,
  viewSliceBudget,
  type TokenBudgetTier,
} from "./policy.js";

function modelWith(overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: "test-model",
    name: "Test Model",
    api: "openai-responses",
    provider: "openai",
    baseUrl: "https://example.invalid",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 64_000,
    ...overrides,
  };
}

describe("agent policy", () => {
  it("computes script-aware integer readingUnits for Latin and CJK selections", () => {
    expect(readingUnits("Capital moved abroad in search of returns.")).toBe(7);
    expect(readingUnits("这是一个包含十六个汉字的中文段落")).toBe(10);
    expect(readingUnits("   ")).toBe(1);
    expect(Number.isInteger(readingUnits("混合 mixed text 测试"))).toBe(true);
  });

  it("detects code listings and inline code across a source", () => {
    const proseOnly: SourceVersion = {
      id: "v1",
      chapters: [
        {
          id: "c1",
          title: "Ch 1",
          blocks: [{ type: "paragraph", id: "p1", content: [{ type: "text", text: "Plain." }] }],
        },
      ],
    };
    const withInline: SourceVersion = {
      id: "v2",
      chapters: [
        {
          id: "c1",
          title: "Ch 1",
          blocks: [
            {
              type: "paragraph",
              id: "p1",
              content: [{ type: "inlineCode", text: "npm test" }],
            },
          ],
        },
      ],
    };
    expect(hasCodeBlocks(proseOnly)).toBe(false);
    expect(hasCodeBlocks(withInline)).toBe(true);
  });

  it("assigns lean context profiles and task-relevant memory policies", () => {
    expect(actionContextProfile("paraphrase")).toBe("local");
    expect(actionContextProfile("meaning")).toBe("section");
    expect(actionContextProfile("background")).toBe("chapterMap");
    expect(actionContextProfile("character")).toBe("chapterMap");
    expect(ruleContextProfile({ kind: "substitution" })).toBe("local");
    expect(ruleContextProfile({ kind: "gloss", subjects: ["terms"] })).toBe("section");
    expect(conversationContextProfile("passage")).toBe("chapterMap");
    expect(conversationContextProfile("global")).toBe("globalMap");

    expect(actionMemoryPolicy("character", true).profileCategories).toEqual(["style"]);
    expect(actionMemoryPolicy("meaning", false).profileCategories).toEqual(["knowledge", "style"]);
    expect(actionMemoryPolicy("example", false).profileCategories).toContain("environment");
    expect(actionMemoryPolicy("example", true).profileCategories).not.toContain("environment");
    expect(ruleMemoryPolicy({ kind: "substitution" }).profileCategories).toEqual(["environment"]);
    expect(ruleMemoryPolicy({ kind: "alongside", mode: "paraphrase" }).profileCategories).toEqual([
      "style",
    ]);
    expect(conversationMemoryPolicy("global", false).profileCategories).toContain("environment");
    expect(conversationMemoryPolicy("global", true).profileCategories).not.toContain("environment");
  });

  it("defaults reasoning to medium and escalates complex operations, rules, conversations, and reviews", () => {
    expect(actionReasoning("meaning", "ledger", "paragraph")).toBe("medium");
    expect(actionReasoning("paraphrase", "A sentence.", "paragraph")).toBe("medium");
    expect(actionReasoning("derivation", "E = mc^2", "formula")).toBe("high");
    expect(
      actionReasoning("derivation", "\\begin{align}a &= b \\\\ b &= c\\end{align}", "formula"),
    ).toBe("xhigh");
    expect(actionReasoning("failureAnalysis", "return x + 1;", "codeListing")).toBe("high");
    expect(
      actionReasoning(
        "failureAnalysis",
        Array.from({ length: 55 }, () => "x += 1;").join("\n"),
        "codeListing",
      ),
    ).toBe("xhigh");
    expect(actionReasoning("walkthrough", "const x = 1;", "codeListing")).toBe("medium");
    expect(
      actionReasoning(
        "walkthrough",
        Array.from({ length: 45 }, () => "x += 1;").join("\n"),
        "codeListing",
      ),
    ).toBe("high");

    expect(ruleReasoning({ kind: "gloss", subjects: ["terms"] }, [{ text: "Short." }])).toBe(
      "medium",
    );
    expect(
      ruleReasoning({ kind: "codeTranslation", language: "rust" }, [
        { text: Array.from({ length: 42 }, () => "let x = 1;").join("\n") },
      ]),
    ).toBe("high");
    expect(
      ruleReasoning(
        { kind: "codeTranslation", language: "rust" },
        [{ text: "let x = 1;" }],
        "syntax error",
      ),
    ).toBe("high");
    expect(
      ruleReasoning(
        { kind: "codeTranslation", language: "rust" },
        [{ text: "let x = 1;" }],
        "error: line 1\nerror: line 2",
      ),
    ).toBe("xhigh");

    expect(conversationBaseReasoning("passage", "paragraph")).toBe("medium");
    expect(conversationBaseReasoning("passage", "formula")).toBe("high");
    expect(conversationBaseReasoning("global")).toBe("high");
    expect(conversationTurnReasoning("passage", "Why?")).toBe("medium");
    expect(
      conversationTurnReasoning(
        "passage",
        "Please compare and critique this argument across sections.",
      ),
    ).toBe("high");
    expect(
      conversationTurnReasoning(
        "global",
        "Compare chapter 1 and chapter 3 arguments across chapters.",
      ),
    ).toBe("xhigh");
    expect(reviewerReasoning(1, false)).toBe("medium");
    expect(reviewerReasoning(5, false)).toBe("high");
    expect(actionMaxAnswerTokens("meaning", "word")).toBe(400);
    expect(ruleMaxAnswerTokens({ kind: "substitution" }, 200)).toBe(800);
    expect(actionOutputSpec("translation", "const x = 1;")).toMatchObject({
      form: "dropInRewrite",
      language: "targetCode",
      maxAnswerTokens: 400,
    });
    expect(actionOutputSpec("meaning", "term")).toMatchObject({
      form: "popover",
      language: "reader",
      targetWords: 50,
    });
  });

  it("scales fallback context and tool budgets across all four tiers and reserves output budget at max", () => {
    expect(DEFAULT_TOKEN_BUDGET_TIER).toBe("medium");
    expect(CONTEXT_FALLBACK_CEILING).toBe(120_000);

    // Medium (default) tier.
    expect(contextBudget(8_000)).toBe(4_000);
    expect(contextBudget(32_000)).toBe(19_200);
    expect(contextBudget(128_000)).toBe(76_800);
    expect(contextBudget(200_000)).toBe(120_000);
    expect(contextBudget(1_000_000)).toBe(120_000);
    expect(contextBudget(200_000, { maxContextTokens: 10_000 })).toBe(10_000);
    expect(readToolBudget(200_000)).toBe(32_000);
    expect(readToolBudget(16_000)).toBe(4_000);
    expect(searchToolBudget(200_000)).toBe(24_000);
    expect(searchToolBudget(16_000)).toBe(3_200);
    expect(newlyReadBudget(200_000)).toBe(24_000);
    expect(viewSliceBudget(200_000)).toBe(12_000);

    // Low and high tiers.
    expect(contextBudget(1_000_000, { tier: "low" })).toBe(32_000);
    expect(contextBudget(1_000_000, { tier: "high" })).toBe(256_000);
    expect(fullDocumentThreshold(1_000_000, { tier: "low" })).toBe(8_000);
    expect(fullDocumentThreshold(1_000_000, { tier: "medium" })).toBe(24_000);
    expect(fullDocumentThreshold(1_000_000, { tier: "high" })).toBe(64_000);
    expect(lineageMaxMatches("low")).toBe(5);
    expect(lineageMaxMatches("medium")).toBe(8);
    expect(lineageMaxMatches("high")).toBe(15);
    expect(lineageMaxMatches("max")).toBe(Number.POSITIVE_INFINITY);

    // Max tier imposes no fixed token cap and reserves model output budget + 10% safety buffer.
    expect(reserveOutputTokens(1_000_000, 65_536)).toBe(65_536);
    expect(maxWindowInputBudget(1_000_000, 65_536)).toBe(Math.floor((1_000_000 - 65_536) * 0.9));
    expect(contextBudget(1_000_000, { tier: "max", maxOutputTokens: 65_536 })).toBe(841_017);
    expect(fullDocumentThreshold(1_000_000, { tier: "max", maxOutputTokens: 65_536 })).toBe(
      841_017,
    );
    expect(contextBudget(200_000, { tier: "max", maxOutputTokens: 64_000 })).toBe(122_400);
    // Small window whose declared maxTokens exceeds contextWindow caps output reservation at 35%.
    expect(reserveOutputTokens(8_000, 8_192)).toBe(2_800);
    expect(contextBudget(8_000, { tier: "max", maxOutputTokens: 8_192 })).toBe(4_680);

    // Monotonic ordering low <= medium <= high <= max holds across all windows and budget functions.
    const tiers: readonly TokenBudgetTier[] = ["low", "medium", "high", "max"];
    const samplePolicy = conversationMemoryPolicy("global", false);
    for (const [cw, out] of [
      [8_000, 8_192],
      [16_000, 4_096],
      [32_000, 8_192],
      [128_000, 16_384],
      [200_000, 64_000],
      [1_000_000, 65_536],
    ] as const) {
      const cap = maxWindowInputBudget(cw, out);
      const checkMonotonic = (values: readonly number[]) => {
        for (let i = 1; i < values.length; i += 1) {
          const current = values[i];
          const previous = values[i - 1];
          if (current === undefined || previous === undefined)
            throw new Error("Missing tier value.");
          expect(current).toBeGreaterThanOrEqual(previous);
        }
        const highest = values.at(-1);
        if (highest === undefined) throw new Error("Empty tier values.");
        expect(highest).toBeLessThanOrEqual(cap);
      };
      checkMonotonic(tiers.map((tier) => contextBudget(cw, { tier, maxOutputTokens: out })));
      checkMonotonic(
        tiers.map((tier) => fullDocumentThreshold(cw, { tier, maxOutputTokens: out })),
      );
      checkMonotonic(
        tiers.map((tier) => memoryBudgetTokens(cw, samplePolicy, { tier, maxOutputTokens: out })),
      );
      checkMonotonic(
        tiers.map(
          (tier) => readToolLimits({ contextWindow: cw, maxOutputTokens: out, tier }).maxTokens,
        ),
      );
      checkMonotonic(
        tiers.map(
          (tier) => searchToolLimits({ contextWindow: cw, maxOutputTokens: out, tier }).maxTokens,
        ),
      );
      checkMonotonic(tiers.map((tier) => newlyReadBudget(cw, tier, out)));
      checkMonotonic(tiers.map((tier) => viewSliceBudget(cw, tier, out)));
      checkMonotonic(tiers.map((tier) => ruleBatchTokens(cw, tier, out)));
      checkMonotonic(tiers.map((tier) => ruleSingleItemCap(cw, tier, out)));
      checkMonotonic(tiers.map((tier) => ruleRepairBudget(cw, tier, out)));
    }
  });
});

describe("PiRuntime thinking level clamping and budgets", () => {
  it("clamps xhigh downward to high instead of upgrading to max", () => {
    const claudeLike = modelWith({
      provider: "anthropic",
      api: "anthropic-messages",
      thinkingLevelMap: { off: null, low: "low", medium: "medium", high: "high", max: "max" },
    });
    expect(resolveModelThinkingLevel(claudeLike, "xhigh")).toBe("high");
    expect(resolveModelThinkingLevel(claudeLike, "medium")).toBe("medium");
  });

  it("falls back upward only when no non-off level at or below requested exists", () => {
    const highOnly = modelWith({
      thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: "high" },
    });
    expect(resolveModelThinkingLevel(highOnly, "medium")).toBe("high");
    expect(resolveModelThinkingLevel(modelWith({ reasoning: false }), "high")).toBeUndefined();
  });

  it("computes provider-safe budgets for non-reasoning, Anthropic budget, and shared-ceiling models", () => {
    const plain = resolveCompletionBudget(modelWith({ reasoning: false }), 400, "medium");
    expect(plain).toEqual({ maxTokens: 400, effectiveMaxTokens: 400 });

    const anthropicBudget = resolveCompletionBudget(
      modelWith({
        provider: "anthropic",
        api: "anthropic-messages",
        thinkingLevelMap: { off: null, low: "low", medium: "medium", high: "high", max: "max" },
      }),
      400,
      "medium",
    );
    expect(anthropicBudget.reasoning).toBe("medium");
    expect(anthropicBudget.maxTokens).toBe(1_024);
    expect(anthropicBudget.effectiveMaxTokens).toBe(1_024 + 4_096);
    expect(anthropicBudget.thinkingBudgets?.medium).toBe(4_096);

    const anthropicXhigh = resolveCompletionBudget(
      modelWith({
        provider: "anthropic",
        api: "anthropic-messages",
        thinkingLevelMap: { off: null, low: "low", medium: "medium", high: "high", max: "max" },
      }),
      1_600,
      "xhigh",
    );
    expect(anthropicXhigh.reasoning).toBe("high");
    expect(anthropicXhigh.thinkingBudgets?.high).toBe(24_576);

    const shared = resolveCompletionBudget(modelWith({ api: "openai-responses" }), 400, "medium");
    expect(shared.reasoning).toBe("medium");
    expect(shared.maxTokens).toBe(400 + 12_288);
    expect(shared.effectiveMaxTokens).toBe(400 + 12_288);

    // Legacy Anthropic on a tight 8,000-token window clamps effectiveMaxTokens to pi-ai's context room.
    const smallWindowAnthropic = resolveCompletionBudget(
      modelWith({
        provider: "anthropic",
        api: "anthropic-messages",
        contextWindow: 8_000,
        maxTokens: 16_384,
        thinkingLevelMap: { off: null, low: "low", medium: "medium", high: "high", max: "max" },
      }),
      400,
      "medium",
      8,
    );
    expect(smallWindowAnthropic.effectiveMaxTokens).toBe(3_896);
  });

  it("passes reasoning and thinkingBudgets in complete() and resets per-turn session levels", async () => {
    const agent = await createScriptedAgent({ maxTokens: 64_000, reasoning: true });
    const seen: (SimpleStreamOptions | undefined)[] = [];
    agent.script([
      (_ctx, options) => {
        seen.push(options);
        return fauxAssistantMessage(fauxText("Concise answer."));
      },
      (_ctx, options) => {
        seen.push(options);
        return fauxAssistantMessage(fauxText("Turn 1"));
      },
      (_ctx, options) => {
        seen.push(options);
        return fauxAssistantMessage(fauxText("Turn 2"));
      },
    ]);

    const outcome = await agent.runtime.complete({
      model: { provider: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
      systemPrompt: "System",
      prompt: "Define term",
      maxAnswerTokens: 400,
      reasoning: "medium",
      cacheKey: "k1",
      signal: new AbortController().signal,
      onText: () => undefined,
    });
    expect(outcome.kind).toBe("completed");
    if (outcome.kind === "completed") {
      expect(outcome.maxTokens).toBe(400 + 12_288);
      expect(outcome.usage.reasoning).toBeUndefined();
    }
    expect(seen[0]?.reasoning).toBe("medium");
    expect(seen[0]?.thinkingBudgets?.medium).toBe(4_096);

    const session = await agent.runtime.startSession({
      model: { provider: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
      systemPrompt: "System",
      tools: [],
      history: [],
      thinkingLevel: "medium",
      onUsage: () => undefined,
    });
    const controller = new AbortController();
    await session.prompt("Deep question", {
      readerId: "r1",
      agentId: "a1",
      signal: controller.signal,
      thinkingLevel: "high",
    });
    await session.prompt("Follow up", {
      readerId: "r2",
      agentId: "a2",
      signal: controller.signal,
    });
    session.dispose();

    expect(seen[1]?.reasoning).toBe("high");
    expect(seen[2]?.reasoning).toBe("medium");
  });

  it("captures non-zero usage.reasoning and omits zero reasoning counts", async () => {
    let nextReasoning: number | undefined = 320;
    const faux = fauxProvider({
      provider: "custom-reasoner",
      models: [{ id: "reasoner", contextWindow: 200_000, maxTokens: 64_000, reasoning: true }],
    });
    const providerModel = faux.getModel();
    const streamFn = () => {
      const s = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "Done." }],
        api: providerModel.api,
        provider: providerModel.provider,
        model: providerModel.id,
        usage: {
          input: 50,
          output: 360,
          cacheRead: 0,
          cacheWrite: 0,
          ...(nextReasoning === undefined ? {} : { reasoning: nextReasoning }),
          totalTokens: 410,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      s.push({ type: "done", reason: "stop", message });
      return s;
    };
    const provider: Provider = {
      ...faux.provider,
      stream: streamFn,
      streamSimple: streamFn,
    };
    const credentials = new Credentials([{ id: "custom-reasoner", defaultModel: "reasoner" }]);
    credentials.replace({
      keys: { "custom-reasoner": "sk-test" },
      agreed: ["custom-reasoner"],
      endpoints: [],
      refused: [],
    });
    const runtime = await PiRuntime.create({ credentials, providers: [provider] });
    const first = await runtime.complete({
      model: { provider: "custom-reasoner", id: "reasoner" },
      systemPrompt: "Sys",
      prompt: "Q",
      maxAnswerTokens: 400,
      reasoning: "medium",
      cacheKey: "k",
      signal: new AbortController().signal,
      onText: () => undefined,
    });
    expect(first.kind).toBe("completed");
    if (first.kind === "completed") expect(first.usage.reasoning).toBe(320);

    nextReasoning = 0;
    const second = await runtime.complete({
      model: { provider: "custom-reasoner", id: "reasoner" },
      systemPrompt: "Sys",
      prompt: "Q2",
      maxAnswerTokens: 400,
      reasoning: "medium",
      cacheKey: "k",
      signal: new AbortController().signal,
      onText: () => undefined,
    });
    expect(second.kind).toBe("completed");
    if (second.kind === "completed") expect(second.usage.reasoning).toBeUndefined();
  });
});
