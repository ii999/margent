import type { SourceVersion } from "@margent/document";
import { Compile } from "typebox/compile";
import { describe, expect, it } from "vitest";
import {
  BLOCK_MODEL,
  ClientMessage,
  CreateRuleRequest,
  ErrorResponse,
  HistoryRecord,
  PatchSchema,
  RuleParameters,
  ServerMessage,
  UpdateRuleRequest,
  codeLanguageOf,
  pathOf,
  routes,
  ruleCandidates,
} from "./index.js";

const sourceId = "abcdefghij";
const versionId = "jihgfedcba";
const ruleId = "0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b";

const text = (value: string) => ({ type: "text" as const, text: value });

const source: SourceVersion = {
  id: versionId,
  chapters: [
    {
      id: "c1",
      title: "Setup",
      blocks: [
        { type: "heading", id: "h1", level: 1, content: [text("Setup")] },
        { type: "paragraph", id: "p1", content: [text("Install the tools.")] },
        {
          type: "paragraph",
          id: "p2",
          content: [text("Run "), { type: "inlineCode", text: "npm install" }, text(".")],
        },
        { type: "codeListing", id: "k1", language: "py", code: "print(1)" },
        { type: "codeListing", id: "k2", language: "rs", code: "fn main() {}" },
      ],
    },
    {
      id: "c2",
      title: "Use",
      blocks: [
        {
          type: "list",
          id: "l1",
          ordered: false,
          items: [
            {
              blocks: [{ type: "paragraph", id: "p3", content: [text("A nested step.")] }],
            },
          ],
        },
        { type: "codeListing", id: "k3", code: "echo hi" },
        {
          type: "table",
          id: "t1",
          headerRows: 0,
          rows: [
            [{ content: [text("Port")] }, { content: [{ type: "inlineCode", text: "5432" }] }],
          ],
        },
      ],
    },
  ],
};

describe("rule protocol", () => {
  it("validates rule parameters, creation, and partial updates", () => {
    const parameters = Compile(RuleParameters);
    expect(parameters.Check({ kind: "codeTranslation", language: "rust" })).toBe(true);
    expect(parameters.Check({ kind: "codeTranslation", language: "cobol" })).toBe(false);
    expect(parameters.Check({ kind: "gloss", subjects: ["terms", "people"] })).toBe(true);
    expect(parameters.Check({ kind: "gloss", subjects: [] })).toBe(false);
    expect(parameters.Check({ kind: "gloss", subjects: ["terms", "terms"] })).toBe(false);
    expect(parameters.Check({ kind: "alongside", mode: "translation", language: "zh-Hans" })).toBe(
      true,
    );
    expect(parameters.Check({ kind: "alongside", mode: "translation" })).toBe(false);
    expect(parameters.Check({ kind: "alongside", mode: "paraphrase", language: "de" })).toBe(false);

    const create = Compile(CreateRuleRequest);
    const request = {
      versionId,
      parameters: { kind: "substitution" },
      wording: "",
      scope: { kind: "block", blockId: "k1" },
    };
    expect(create.Check(request)).toBe(true);
    expect(create.Check({ ...request, wording: "x".repeat(1001) })).toBe(false);
    expect(create.Check({ ...request, scope: { kind: "everything" } })).toBe(false);

    const update = Compile(UpdateRuleRequest);
    expect(update.Check({ state: "paused" })).toBe(true);
    expect(update.Check({ scope: { kind: "chapter", chapterId: "c1" } })).toBe(true);
    expect(update.Check({})).toBe(false);
    // A reading session alone changes nothing.
    const readingSession = "66666666-6666-4666-8666-666666666666";
    expect(update.Check({ readingSession })).toBe(false);
    expect(update.Check({ state: "active", readingSession })).toBe(true);
    expect(update.Check({ state: "deleted" })).toBe(false);
  });

  it("names programming languages by their usual tags", () => {
    expect(codeLanguageOf("PY")).toBe("python");
    expect(codeLanguageOf(" golang ")).toBe("go");
    expect(codeLanguageOf("c++")).toBe("cpp");
    expect(codeLanguageOf("bash")).toBe("shell");
    expect(codeLanguageOf("brainfuck")).toBeUndefined();
    expect(codeLanguageOf(undefined)).toBeUndefined();
  });

  it("chooses candidate blocks for each kind, in document order and within the scope", () => {
    expect(ruleCandidates(source, { kind: "codeTranslation", language: "rust" })).toEqual([
      "k1",
      "k3",
    ]);
    expect(ruleCandidates(source, { kind: "substitution" })).toEqual([
      "p2",
      "k1",
      "k2",
      "k3",
      "t1",
    ]);
    expect(ruleCandidates(source, { kind: "gloss", subjects: ["terms"] })).toEqual([
      "p1",
      "p2",
      "p3",
    ]);
    expect(
      ruleCandidates(
        source,
        { kind: "alongside", mode: "paraphrase" },
        { kind: "chapter", chapterId: "c2" },
      ),
    ).toEqual(["p3"]);
    expect(
      ruleCandidates(source, { kind: "substitution" }, { kind: "block", blockId: "p1" }),
    ).toEqual([]);
  });

  it("carries gloss patches, rewritten listings with verification, and gloss history", () => {
    const patch = Compile(BLOCK_MODEL, PatchSchema);
    const header = {
      id: "patch-1",
      anchor: { blockId: "k1", quote: "print(1)" },
      author: "agent",
      trigger: { kind: "rule", ruleId },
      pinned: false,
      enabled: true,
      createdAt: 1,
    };
    const listing = {
      ...header,
      kind: "transform",
      operation: "rewrite",
      replacement: [text("fn main() {}")],
      language: "rust",
    };
    expect(patch.Check({ ...listing, verification: { state: "pending" } })).toBe(true);
    expect(
      patch.Check({
        ...listing,
        verification: { state: "verified", level: "run", toolchain: "rustc 1.99.1" },
      }),
    ).toBe(true);
    expect(
      patch.Check({
        ...listing,
        verification: { state: "failed", level: "compile", toolchain: "rustc" },
      }),
    ).toBe(false);
    expect(
      patch.Check({ ...listing, verification: { state: "unverified", reason: "packages" } }),
    ).toBe(true);
    const gloss = {
      ...header,
      anchor: { blockId: "p1", quote: "tools" },
      kind: "annotation",
      operation: "gloss",
      term: "tools",
      short: "the compilers and package managers",
      body: [{ type: "paragraph", id: "g-p", content: [text("Longer.")] }],
      outside: false,
    };
    expect(patch.Check(gloss)).toBe(true);
    expect(patch.Check({ ...gloss, short: "" })).toBe(false);

    expect(
      Compile(HistoryRecord).Check({
        kind: "gloss",
        id: ruleId,
        sourceId,
        versionId,
        blockId: "p1",
        term: "tools",
        outcome: "passed",
      }),
    ).toBe(true);
  });

  it("carries rule events, reading windows, routes, and rejections", () => {
    const server = Compile(BLOCK_MODEL, ServerMessage);
    expect(server.Check({ type: "rulesChanged", sourceId })).toBe(true);
    expect(server.Check({ type: "ruleApplying", sourceId, ruleId, blockIds: ["p1"] })).toBe(true);
    expect(server.Check({ type: "ruleApplying", sourceId, ruleId, blockIds: [] })).toBe(false);
    expect(
      server.Check({
        type: "ruleApplied",
        sourceId,
        ruleId,
        blockIds: ["p1"],
        results: [{ blockId: "p1", outcome: "failed", message: "The answer was not JSON." }],
      }),
    ).toBe(true);
    expect(server.Check({ type: "ruleReadiness", sourceId, versionId, ready: 18, total: 20 })).toBe(
      true,
    );

    const client = Compile(ClientMessage);
    expect(
      client.Check({
        type: "readingWindow",
        sourceId,
        versionId,
        view: { first: "p1", last: "k1" },
        ahead: "t1",
      }),
    ).toBe(true);
    expect(
      client.Check({ type: "readingWindow", sourceId, versionId, view: { first: "p1" } }),
    ).toBe(false);

    expect(routes.updateRule.method).toBe("PATCH");
    expect(pathOf(routes.retryRule.path, { sourceId, ruleId })).toBe(
      `/api/sources/${sourceId}/rules/${ruleId}/retry`,
    );
    expect(pathOf(routes.reportGloss.path, { sourceId })).toBe(
      `/api/sources/${sourceId}/history/glosses`,
    );
    const errors = Compile(ErrorResponse);
    expect(errors.Check({ error: "notCandidate" })).toBe(true);
    expect(errors.Check({ error: "tooManyRules" })).toBe(true);
    expect(errors.Check({ error: "glossNotFound" })).toBe(true);
  });
});
