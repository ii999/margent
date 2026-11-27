import { describe, expect, it, vi } from "vitest";
import type { Rule, RulesResponse } from "@interleaf/protocol";
import { RuleSession } from "./rules.js";

const listed = vi.hoisted(() => ({ response: undefined as RulesResponse | undefined }));

vi.mock("../api.js", () => ({
  call: vi.fn(() => Promise.resolve(listed.response)),
  ServiceError: class extends Error {},
}));

const sourceId = "source0001";
const rule: Rule = {
  id: "rule-1",
  versionId: "version001",
  parameters: { kind: "alongside", mode: "paraphrase" },
  wording: "",
  scope: { kind: "document" },
  state: "active",
  revision: "0".repeat(64),
  createdAt: 1,
  updatedAt: 1,
};

describe("the failures of a rule in a window that opens the document", () => {
  it("shows the failures the service lists, with their reason", async () => {
    listed.response = {
      versionId: "version001",
      rules: [rule],
      failures: [{ ruleId: rule.id, blockId: "p1", message: "The answer was cut off." }],
    };
    const session = new RuleSession(sourceId);
    await session.load();
    expect(session.failures(rule.id)).toEqual([
      { blockId: "p1", message: "The answer was cut off.", retrying: false },
    ]);
  });

  it("keeps an outcome the window received itself over a listed failure", async () => {
    const session = new RuleSession(sourceId);
    session.receive({
      type: "ruleApplied",
      sourceId,
      ruleId: rule.id,
      blockIds: ["p1"],
      results: [{ blockId: "p1", outcome: "modified" }],
    });
    listed.response = {
      versionId: "version001",
      rules: [rule],
      failures: [{ ruleId: rule.id, blockId: "p1" }],
    };
    await session.load();
    expect(session.failures(rule.id)).toEqual([]);
    expect(session.result(rule.id, "p1")).toEqual({ outcome: "modified" });
  });
});
