import { ReadingViewRequest } from "@margent/protocol";
import { Compile } from "typebox/compile";
import { describe, expect, it } from "vitest";
import type { AssembledContext } from "./context.js";
import { actionOutputForm, readingUnits } from "./policy.js";
import {
  actionInstruction,
  actionPrompt,
  conversationPrompt,
  conversationSystemPrompt,
  formatLengthSpec,
  ruleSystemPrompt,
  READING_VIEWS,
  systemPrompt,
  targetWords,
} from "./prompts.js";

const SAMPLE_CONTEXT: AssembledContext = {
  documentContext: "<location>Ch 1 > Intro</location>\n\n<section>\n[b1] Hello world.\n</section>",
  prefix: "<location>Ch 1 > Intro</location>\n\n<section>\n[b1] Hello world.\n</section>",
  breadcrumb: "Ch 1 > Intro",
  includedBlockIds: new Set(["b1"]),
  lineage: "",
  characterMatches: 0,
  cacheKey: "abc",
  lastReadIndex: 0,
  lastReadChapterId: "c1",
  chapterId: "c1",
  fullDocumentIncluded: false,
};

describe("three-layer output contracts", () => {
  it("gives the model only examples that satisfy the live reading view schema", () => {
    const request = Compile(ReadingViewRequest);
    const examples = READING_VIEWS.split("\n").filter((line) => line.startsWith("{"));
    expect(examples.length).toBeGreaterThan(0);
    for (const line of examples) expect(request.Check(JSON.parse(line)), line).toBe(true);
  });
  it("isolates dropInRewrite and ruleJson from prose link and outside-knowledge rules", () => {
    const rewriteSys = systemPrompt("Guide", SAMPLE_CONTEXT, {
      form: actionOutputForm("paraphrase"),
      fiction: false,
    });
    expect(rewriteSys).toContain("Output ONLY the replacement text or code.");
    expect(rewriteSys).not.toContain("Beyond the text:");
    expect(rewriteSys).not.toContain("#c3.p12");
    expect(rewriteSys).not.toContain("This work is fiction.");

    const ruleSys = ruleSystemPrompt("Guide", SAMPLE_CONTEXT, false);
    expect(ruleSys).toContain("Output ONLY one valid JSON object");
    expect(ruleSys).toContain("Return null for any block that needs no change");
    expect(ruleSys).not.toContain("Beyond the text:");
    expect(ruleSys).not.toContain("outside web page");
  });

  it("injects the fiction spoiler boundary only when fiction is true", () => {
    const nonFiction = systemPrompt("Essay", SAMPLE_CONTEXT, {
      form: "popover",
      fiction: false,
    });
    const fiction = systemPrompt("Novel", SAMPLE_CONTEXT, {
      form: "popover",
      fiction: true,
    });
    expect(nonFiction).not.toContain("This work is fiction.");
    expect(fiction).toContain("This work is fiction.");
    expect(fiction).not.toContain("Beyond the text:");

    const inline = systemPrompt("Essay", SAMPLE_CONTEXT, {
      form: "inlineAnnotation",
      fiction: false,
    });
    expect(inline).not.toContain("Beyond the text:");
    expect(inline).toContain("#quote:blockId");
    expect(inline).toContain(":::outside-context");
  });

  it("includes non-repetition guidance and optional readerLanguage fallback in conversation prompts", () => {
    const prompt = conversationSystemPrompt("Book", SAMPLE_CONTEXT.documentContext, {
      scope: "passage",
      fiction: true,
      readerLanguage: "zh-Hans",
    });
    expect(prompt).toContain("This work is fiction.");
    expect(prompt).toContain("do not repeat the full inserted or rewritten text in the chat reply");
    expect(prompt).toContain("default to BCP 47 tag zh-Hans if ambiguous");
  });
});

describe("script-aware length specs and dynamic action instructions", () => {
  it("computes integer readingUnits and targetWords accurately for Chinese prose", () => {
    const zhParagraph =
      "这段论述解释了边际效用递减规律在现代微观经济学中的核心地位，以及它如何推导需求曲线向右下方倾斜的性质。";
    const units = readingUnits(zhParagraph);
    expect(Number.isInteger(units)).toBe(true);
    expect(units).toBeGreaterThan(20);

    const words = targetWords("paraphrase", zhParagraph);
    expect(Number.isInteger(words)).toBe(true);
    expect(words).toBe(units);
    expect(words).toBeGreaterThan(20);
  });

  it("formats length specs in CJK characters for CJK languages and in words for Latin languages", () => {
    const spec = {
      shape: "1–2 concise sentences",
      minWords: 30,
      maxWords: 60,
      minCjk: 45,
      maxCjk: 90,
    };
    expect(formatLengthSpec(spec, "zh-Hans")).toBe(
      "Keep it to 1–2 concise sentences (roughly 45–90 Chinese characters).",
    );
    expect(formatLengthSpec(spec, "ja")).toBe(
      "Keep it to 1–2 concise sentences (roughly 45–90 Japanese characters).",
    );
    expect(formatLengthSpec(spec, "ko")).toBe(
      "Keep it to 1–2 concise sentences (roughly 45–90 Korean characters).",
    );
    expect(formatLengthSpec(spec, "en")).toBe(
      "Keep it to 1–2 concise sentences (roughly 30–60 words).",
    );
  });

  it("tailors instructions by selection shape and scale", () => {
    const spanParaphrase = actionInstruction({
      action: "paraphrase",
      selection: "marginal propensity to consume",
      selectionKind: "prose",
      readerLanguage: "en",
      isWholeBlock: false,
      isInlineCode: false,
    });
    const wholeParaphrase = actionInstruction({
      action: "paraphrase",
      selection: "A full paragraph explaining the marginal propensity to consume in detail.",
      selectionKind: "prose",
      readerLanguage: "en",
      isWholeBlock: true,
      isInlineCode: false,
    });
    expect(spanParaphrase).toContain("span inside a block");
    expect(wholeParaphrase).toContain("single continuous paragraph");

    const inlineTranslation = actionInstruction({
      action: "translation",
      selection: "items.map((x) => x * 2)",
      selectionKind: "code",
      readerLanguage: "en",
      codeLanguage: "Python",
      isWholeBlock: false,
      isInlineCode: true,
    });
    const partialListingTranslation = actionInstruction({
      action: "translation",
      selection: "items.map((x) => x * 2)",
      selectionKind: "code",
      readerLanguage: "en",
      codeLanguage: "Python",
      isWholeBlock: false,
      isInlineCode: false,
    });
    const listingTranslation = actionInstruction({
      action: "translation",
      selection: "function double(items) {\n  return items.map((x) => x * 2);\n}",
      selectionKind: "code",
      readerLanguage: "en",
      codeLanguage: "Python",
      isWholeBlock: true,
      isInlineCode: false,
    });
    expect(inlineTranslation).toContain("inline code expression");
    expect(inlineTranslation).toContain("without imports, wrapper functions, or a code fence");
    expect(partialListingTranslation).toContain("selected code fragment into idiomatic Python");
    expect(partialListingTranslation).toContain("replacement fragment");
    expect(listingTranslation).toContain("selected code listing into idiomatic Python");

    const translationPrompt = actionPrompt({
      action: "translation",
      selectionKind: "code",
      selection: "items.map((x) => x * 2)",
      selectionBlockId: "b1",
      isWholeBlock: false,
      isInlineCode: false,
      codeLanguage: "Python",
      context: SAMPLE_CONTEXT,
      readerLanguage: "en",
    });
    expect(translationPrompt).toContain("idiomatic Python");
    expect(translationPrompt).not.toContain("Keep the language of the selection.");

    const briefChar = actionInstruction({
      action: "character",
      selection: "Mira",
      selectionKind: "word",
      readerLanguage: "en",
      isWholeBlock: false,
      isInlineCode: false,
      characterMatches: 1,
    });
    const richChar = actionInstruction({
      action: "character",
      selection: "Mira",
      selectionKind: "word",
      readerLanguage: "en",
      isWholeBlock: false,
      isInlineCode: false,
      characterMatches: 8,
    });
    expect(briefChar).toContain("1–2 concise sentences");
    expect(richChar).toContain("70–130 words");

    const shortWalk = actionInstruction({
      action: "walkthrough",
      selection: "const x = a + b;",
      selectionKind: "code",
      readerLanguage: "en",
      isWholeBlock: true,
      isInlineCode: false,
    });
    const longWalk = actionInstruction({
      action: "walkthrough",
      selection: Array.from({ length: 30 }, (_, i) => `const v${String(i)} = ${String(i)};`).join(
        "\n",
      ),
      selectionKind: "code",
      readerLanguage: "en",
      isWholeBlock: true,
      isInlineCode: false,
    });
    expect(shortWalk).toContain("2–3 concise sentences");
    expect(longWalk).toContain("logical stages/blocks");
  });

  it("keeps actionPrompt free of duplicated surrounding or readSoFar blocks", () => {
    const prompt = actionPrompt({
      action: "meaning",
      selectionKind: "word",
      selection: "rent",
      selectionBlockId: "b1",
      context: {
        ...SAMPLE_CONTEXT,
        lineage: "[b0] Rent is the portion of the produce of the earth.",
      },
      readerLanguage: "en",
      memory: ["<reader-profile>\n<knowledge>\n- Economist\n</knowledge>\n</reader-profile>"],
    });
    expect(prompt).toContain("Target block: [b1]");
    expect(prompt).toContain("<selection>\nrent\n</selection>");
    expect(prompt).toContain("<earlier-occurrences>");
    expect(prompt).not.toContain("<surrounding>");
    expect(prompt).not.toContain("<read-so-far>");
  });

  it("formats conversationPrompt wrappers only when supplied", () => {
    expect(conversationPrompt("Why?")).toBe("Why?");
    const full = conversationPrompt("Why?", {
      anchoredSelection: { blockId: "b1", quote: "the price of labour", transformId: "t1" },
      newlyRead: "[b2] Next sentence.",
      currentView: "[Location: Ch 2]\n[b9] Later paragraph.",
    });
    expect(full).toContain('<anchored-selection blockId="b1" transformId="t1">');
    expect(full).toContain("<newly-read>\n[b2] Next sentence.\n</newly-read>");
    expect(full).toContain(
      "<current-view>\n[Location: Ch 2]\n[b9] Later paragraph.\n</current-view>",
    );
  });
});
