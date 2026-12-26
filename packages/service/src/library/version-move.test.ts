// The move of a layer and its rules to a new source version.
import { compose, type Patch, type SourceVersion } from "@margent/document";
import type { Rule } from "@margent/protocol";
import { describe, expect, it } from "vitest";
import { ruleSetOf, type UnstampedRuleRecord } from "./rule-records.js";
import type { SourceRecord } from "./storage.js";
import { planMove } from "./version-move.js";

function version(id: string, chapters: readonly (readonly string[])[]): SourceVersion {
  let next = 0;
  return {
    id,
    chapters: chapters.map((paragraphs) => ({
      id: `${id}.${(next++).toString(36)}`,
      title: "Chapter",
      blocks: paragraphs.map((text) => ({
        type: "paragraph" as const,
        id: `${id}.${(next++).toString(36)}`,
        content: [{ type: "text" as const, text }],
      })),
    })),
  };
}

const KEEP = "This paragraph stays as it was.";
const CHANGE = "This paragraph is about to change.";
const OTHER = "A second chapter keeps its text.";
const previous = version("aaaaaaaaaa", [[KEEP, CHANGE], [OTHER]]);
const next = version("bbbbbbbbbb", [[KEEP, "This paragraph changed its wording."], [OTHER]]);
// Block IDs: previous chapter 0 holds .1 and .2, chapter 3 holds .4; next likewise.
const keepBlock = "aaaaaaaaaa.1";
const changeBlock = "aaaaaaaaaa.2";

const RULE: Omit<Rule, "id" | "scope"> = {
  versionId: previous.id,
  parameters: { kind: "alongside", mode: "paraphrase" },
  wording: "",
  state: "active",
  revision: "r".repeat(64),
  createdAt: 1,
  updatedAt: 1,
};
const documentRule = "11111111-1111-4111-8111-111111111111";
const chapterRule = "22222222-2222-4222-8222-222222222222";
const blockRule = "33333333-3333-4333-8333-333333333333";

function result(id: string, blockId: string, text: string, ruleId = documentRule): Patch {
  return {
    id,
    author: "agent",
    trigger: { kind: "rule", ruleId },
    anchor: { blockId, quote: text },
    enabled: true,
    pinned: false,
    createdAt: 2,
    kind: "annotation",
    operation: "insertBlocks",
    blocks: [
      {
        type: "callout",
        id: `${id}-c`,
        blocks: [
          { type: "paragraph", id: `${id}-p`, content: [{ type: "text", text: "Paraphrase." }] },
        ],
      },
    ],
  };
}

function note(id: string, blockId: string, quote: string): Patch {
  return {
    id,
    author: "reader",
    trigger: { kind: "readerAction" },
    anchor: { blockId, quote },
    enabled: true,
    pinned: false,
    createdAt: 3,
    kind: "annotation",
    operation: "highlight",
  };
}

let time = 0;
function stamped(record: UnstampedRuleRecord): SourceRecord {
  time += 1;
  return { ...record, time, counter: 0, writer: "writer0000" };
}

function ruleRecords(): SourceRecord[] {
  return [
    stamped({ kind: "rule", rule: { ...RULE, id: documentRule, scope: { kind: "document" } } }),
    stamped({
      kind: "rule",
      rule: { ...RULE, id: chapterRule, scope: { kind: "chapter", chapterId: "aaaaaaaaaa.3" } },
    }),
    stamped({
      kind: "rule",
      rule: { ...RULE, id: blockRule, scope: { kind: "block", blockId: changeBlock } },
    }),
    stamped({
      kind: "ruleResult",
      ruleId: documentRule,
      versionId: previous.id,
      blockId: keepBlock,
      key: "a".repeat(64),
      outcome: "modified",
      patchIds: ["kept"],
      glossary: ["entry"],
    }),
    stamped({
      kind: "ruleResult",
      ruleId: documentRule,
      versionId: previous.id,
      blockId: changeBlock,
      key: "b".repeat(64),
      outcome: "modified",
      patchIds: ["stale"],
      glossary: [],
    }),
    stamped({
      kind: "ruleExcluded",
      ruleId: chapterRule,
      versionId: previous.id,
      blockId: "aaaaaaaaaa.4",
    }),
    stamped({
      kind: "glossaryEntry",
      id: "entry",
      versionId: previous.id,
      purpose: "gloss",
      term: "paragraph",
      rendering: "a unit of text",
      ruleId: documentRule,
      blockId: keepBlock,
    }),
    stamped({
      kind: "ruleDecision",
      id: "first",
      versionId: previous.id,
      ruleId: documentRule,
      text: "Keep the term paragraph.",
    }),
    stamped({
      kind: "ruleDecision",
      id: "second",
      versionId: previous.id,
      ruleId: documentRule,
      text: "Write short sentences.",
    }),
  ];
}

describe("planMove", () => {
  const layer = {
    patches: [
      result("kept", keepBlock, KEEP),
      result("stale", changeBlock, CHANGE),
      note("kept-note", keepBlock, "stays as it was"),
      note("lost-note", changeBlock, "about to change"),
    ],
  };
  const plan = planMove({ previous, next, layer, ruleSet: ruleSetOf(ruleRecords()) });
  const copies = plan.records.filter((record) => record.kind === "rule").map((r) => r.rule);

  it("copies rules under new IDs with mapped scopes and leaves behind a block that changed", () => {
    expect(copies.map((rule) => rule.scope)).toEqual([
      { kind: "document" },
      { kind: "chapter", chapterId: "bbbbbbbbbb.3" },
    ]);
    expect(copies.every((rule) => rule.versionId === next.id)).toBe(true);
    expect(copies.map((rule) => rule.id)).not.toContain(documentRule);
    expect(plan.rulesLeft).toBe(1);
  });

  it("moves the results of unchanged blocks with their records and drops the others", () => {
    const [documentCopy] = copies;
    const kept = plan.layer.patches.find((patch) => patch.id === "kept");
    expect(kept?.anchor.blockId).toBe("bbbbbbbbbb.1");
    expect(kept?.trigger).toEqual({ kind: "rule", ruleId: documentCopy?.id });
    expect(plan.layer.patches.some((patch) => patch.id === "stale")).toBe(false);
    const results = plan.records.filter((record) => record.kind === "ruleResult");
    expect(results).toHaveLength(1);
    const entry = plan.records.find((record) => record.kind === "glossaryEntry");
    expect(results[0]).toMatchObject({
      ruleId: documentCopy?.id,
      versionId: next.id,
      blockId: "bbbbbbbbbb.1",
      key: "a".repeat(64),
      patchIds: ["kept"],
      glossary: [entry?.kind === "glossaryEntry" ? entry.id : ""],
    });
    expect(entry).toMatchObject({ versionId: next.id, blockId: "bbbbbbbbbb.1" });
  });

  it("carries the glossary of the version on, including an entry whose rule stays behind", () => {
    const records = [
      ...ruleRecords(),
      stamped({
        kind: "glossaryEntry",
        id: "left-entry",
        versionId: previous.id,
        purpose: "gloss",
        term: "unit",
        rendering: "a measure",
        ruleId: blockRule,
        blockId: changeBlock,
      }),
    ];
    const moved = planMove({ previous, next, layer, ruleSet: ruleSetOf(records) });
    const glossary = ruleSetOf([...records, ...moved.records.map(stamped)]).glossary(
      next.id,
      "gloss",
    );
    expect(glossary.map(({ term, rendering, ruleId }) => ({ term, rendering, ruleId }))).toEqual([
      { term: "paragraph", rendering: "a unit of text", ruleId: copies[0]?.id },
      { term: "unit", rendering: "a measure", ruleId: blockRule },
    ]);
  });

  it("re-anchors patches whose quotation remains and keeps the others detached", () => {
    const states = compose(next, plan.layer).patches;
    expect(states.get("kept-note")?.status).not.toBe("detached");
    expect(states.get("lost-note")?.status).toBe("detached");
    expect(plan.layer.patches.find((patch) => patch.id === "lost-note")?.anchor.blockId).toBe(
      changeBlock,
    );
    expect({ reanchored: plan.reanchored, detached: plan.detached }).toEqual({
      reanchored: 2,
      detached: 1,
    });
  });

  it("copies exclusions of mapped blocks and decisions in their order", () => {
    expect(plan.records.filter((record) => record.kind === "ruleExcluded")).toMatchObject([
      { ruleId: copies[1]?.id, versionId: next.id, blockId: "bbbbbbbbbb.4" },
    ]);
    expect(
      plan.records.flatMap((record) => (record.kind === "ruleDecision" ? [record.text] : [])),
    ).toEqual(["Keep the term paragraph.", "Write short sentences."]);
  });

  it("derives the same copies on every writer", () => {
    const again = planMove({ previous, next, layer, ruleSet: ruleSetOf(ruleRecords()) });
    expect(again.records).toEqual(plan.records);
  });
});

describe("planMove with results that cannot move", () => {
  it("drops a result whose quotation survives a change of its block, and one with a losing entry", () => {
    const surviving = version("bbbbbbbbbb", [[`${KEEP} A sentence was added.`, CHANGE], [OTHER]]);
    const records = ruleRecords();
    records.push(
      stamped({
        kind: "glossaryEntry",
        id: "loser",
        versionId: previous.id,
        purpose: "gloss",
        term: "paragraph",
        rendering: "another rendering",
        ruleId: documentRule,
        blockId: changeBlock,
      }),
      stamped({
        kind: "ruleResult",
        ruleId: documentRule,
        versionId: previous.id,
        blockId: changeBlock,
        key: "c".repeat(64),
        outcome: "modified",
        patchIds: ["losing"],
        glossary: ["loser"],
      }),
    );
    const moved = planMove({
      previous,
      next: surviving,
      layer: {
        patches: [result("kept", keepBlock, KEEP), result("losing", changeBlock, CHANGE)],
      },
      ruleSet: ruleSetOf(records),
    });
    expect(moved.layer.patches.map((patch) => patch.id)).toEqual([]);
    expect(moved.records.filter((record) => record.kind === "ruleResult")).toEqual([]);
  });

  it("keeps the order of rules created in the same millisecond", () => {
    const moved = planMove({
      previous,
      next,
      layer: { patches: [] },
      ruleSet: ruleSetOf(ruleRecords()),
    });
    const copies = moved.records.flatMap((record) => (record.kind === "rule" ? [record.rule] : []));
    expect(copies.map((rule) => rule.createdAt)).toEqual([1, 2]);
    const folded = ruleSetOf(moved.records.map((record) => stamped(record))).rules.map(
      (rule) => rule.id,
    );
    expect(folded).toEqual(copies.map((rule) => rule.id));
  });

  it("drops a chapter rule's result and exclusion on a block that landed outside its mapped chapter, and drops a later rule's result whose input changed", () => {
    const movedA = "First paragraph moves to chapter two.";
    const movedB = "Second paragraph moves to chapter two.";
    const stayedC = "Third paragraph stays in chapter one.";
    const from = version("cccccccccc", [[movedA, movedB, stayedC], ["Other chapter text."]]);
    // Most of chapter 0's blocks moved to chapter 1, so the chapter rule maps to chapter 1 while
    // stayedC remains in chapter 0.
    const to = version("dddddddddd", [[stayedC], [movedA, movedB, "Other chapter text."]]);
    const stayedBlock = "cccccccccc.3";
    const rewriteRule: Rule = {
      ...RULE,
      id: chapterRule,
      versionId: from.id,
      parameters: { kind: "substitution" },
      scope: { kind: "chapter", chapterId: "cccccccccc.0" },
      createdAt: 1,
    };
    const followRule: Rule = {
      ...RULE,
      id: documentRule,
      versionId: from.id,
      scope: { kind: "document" },
      createdAt: 2,
    };
    const rewritePatch: Patch = {
      id: "rw",
      author: "agent",
      trigger: { kind: "rule", ruleId: chapterRule },
      anchor: { blockId: stayedBlock, quote: "Third" },
      enabled: true,
      pinned: false,
      createdAt: 2,
      kind: "transform",
      operation: "rewrite",
      replacement: [{ type: "text", text: "3rd" }],
    };
    // Computed after rewriteRule, quoting text that still matches the source block below.
    const followPatch = result("follow", stayedBlock, "stays in chapter one", documentRule);
    const records: SourceRecord[] = [
      stamped({ kind: "rule", rule: rewriteRule }),
      stamped({ kind: "rule", rule: followRule }),
      stamped({
        kind: "ruleResult",
        ruleId: chapterRule,
        versionId: from.id,
        blockId: stayedBlock,
        key: "a".repeat(64),
        outcome: "modified",
        patchIds: ["rw"],
        glossary: [],
      }),
      stamped({
        kind: "ruleResult",
        ruleId: documentRule,
        versionId: from.id,
        blockId: stayedBlock,
        key: "b".repeat(64),
        outcome: "modified",
        patchIds: ["follow"],
        glossary: [],
      }),
      stamped({
        kind: "ruleExcluded",
        ruleId: chapterRule,
        versionId: from.id,
        blockId: stayedBlock,
      }),
    ];
    const moved = planMove({
      previous: from,
      next: to,
      layer: { patches: [rewritePatch, followPatch] },
      ruleSet: ruleSetOf(records),
    });
    expect(moved.layer.patches).toEqual([]);
    expect(moved.records.filter((record) => record.kind === "ruleResult")).toEqual([]);
    expect(moved.records.filter((record) => record.kind === "ruleExcluded")).toEqual([]);
  });
});

it("keeps unchanged chapter details, retires stale summaries and goals, and resolves every order target on the new edition", () => {
  const first = { blockId: keepBlock, quote: KEEP };
  const second = { blockId: "aaaaaaaaaa.4", quote: OTHER };
  const header = {
    author: "agent",
    trigger: { kind: "readerAction" },
    enabled: true,
    pinned: true,
    createdAt: 5,
    kind: "arrangement",
  } as const;
  const detail = { ...header, operation: "detail", scope: "chapter", level: "summary" } as const;
  const trigger = { kind: "goal", goalId: "purpose" } as const;
  const entries: Patch[] = [
    {
      ...detail,
      id: "changed",
      range: { chapters: [first] },
      anchor: first,
      points: [{ text: "Earlier overview.", reference: first }],
    },
    {
      ...detail,
      id: "same",
      range: { chapters: [second] },
      anchor: second,
      points: [{ text: "Second chapter.", reference: second }],
    },
    {
      ...header,
      id: "manual",
      anchor: second,
      following: [first],
      operation: "reorder",
      scope: "chapter",
    },
    {
      ...header,
      id: "guide",
      anchor: first,
      trigger,
      operation: "guide",
      scope: "document",
      goal: "Follow the argument.",
      points: [{ text: "Check chapter two.", reference: second }],
    },
    {
      ...header,
      kind: "annotation",
      operation: "highlight",
      id: "evidence",
      anchor: first,
      trigger,
    },
  ];
  const moved = planMove({ previous, next, layer: { patches: entries }, ruleSet: ruleSetOf([]) });
  expect(moved.detached).toBe(0);
  const patch = (id: string) => moved.layer.patches.find((item) => item.id === id);
  expect(patch("changed")).toMatchObject({ enabled: false, pinned: true, previousVersion: true });
  expect(patch("same")).toMatchObject({
    enabled: true,
    points: [{ reference: { blockId: "bbbbbbbbbb.4" } }],
  });
  expect(patch("manual")).toMatchObject({
    enabled: true,
    anchor: { blockId: "bbbbbbbbbb.4" },
    following: [{ blockId: "bbbbbbbbbb.1" }],
  });
  expect(patch("guide")).toMatchObject({ enabled: false, previousVersion: true });
  expect(patch("evidence")?.enabled).toBe(false);
  const view = compose(next, moved.layer);
  expect(view.chapterOrder).toEqual(["bbbbbbbbbb.3", "bbbbbbbbbb.0"]);
  expect(view.hiddenBy.has("bbbbbbbbbb.2")).toBe(false);
  expect(view.hiddenBy.get("bbbbbbbbbb.4")).toBe("same");
});

it("moves a passage rule only onto its surviving selected text", () => {
  const rule: Rule = {
    ...RULE,
    id: chapterRule,
    scope: { kind: "passages", blockIds: [keepBlock, changeBlock, "aaaaaaaaaa.4"] },
  };
  const records = [stamped({ kind: "rule", rule })];
  const moved = planMove({ previous, next, layer: { patches: [] }, ruleSet: ruleSetOf(records) });
  expect(moved.records.find((r) => r.kind === "rule")?.rule.scope).toEqual({
    kind: "passages",
    blockIds: ["bbbbbbbbbb.1", "bbbbbbbbbb.4"],
  });
});
