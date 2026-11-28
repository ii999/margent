// The records of standing rewrite rules in a source's records logs, and the state they fold to.
//
// A rule's state is its latest `rule` record in the order of the hybrid logical clock, unless a
// `ruleDeleted` record of any writer names it: deletion is permanent, and a `rule` record of a
// deleted rule is ignored. The latest `ruleResult` of a rule and a block applies. Of the glossary
// entries that writers added for one purpose and term, the earliest applies; a result that added a
// losing entry is recomputed. A rule keeps its newest decisions.

import { createHash } from "node:crypto";
import { Rule, RuleBlockOutcome, RuleId, type RuleParameters } from "@interleaf/protocol";
import { Type } from "typebox";
import { compareStamped, type Stamped } from "./clock.js";
import { ID_PATTERN } from "./ids.js";
import type { SourceRecord } from "./storage.js";

/** The newest decisions a rule keeps. */
export const DECISION_LIMIT = 200;

const VersionId = Type.String({ pattern: ID_PATTERN.source });
const BlockId = Type.String({ minLength: 1, maxLength: 200 });
const EntryId = Type.String({ minLength: 1, maxLength: 100 });

/** The schemas of the rule records' payloads, which the storage adapter extends with the stamp. */
export const RULE_RECORD_SCHEMAS = [
  Type.Object({ kind: Type.Literal("rule"), rule: Rule }),
  Type.Object({ kind: Type.Literal("ruleDeleted"), ruleId: RuleId }),
  Type.Object({
    kind: Type.Literal("ruleResult"),
    ruleId: RuleId,
    versionId: VersionId,
    blockId: BlockId,
    key: Type.String({ pattern: "^[0-9a-f]{64}$" }),
    outcome: RuleBlockOutcome,
    patchIds: Type.Array(Type.String({ minLength: 1 })),
    message: Type.Optional(Type.String({ maxLength: 2000 })),
    glossary: Type.Array(EntryId),
  }),
  Type.Object({
    kind: Type.Literal("ruleExcluded"),
    ruleId: RuleId,
    versionId: VersionId,
    blockId: BlockId,
  }),
  Type.Object({
    kind: Type.Literal("glossaryEntry"),
    id: EntryId,
    versionId: VersionId,
    purpose: Type.String({ minLength: 1, maxLength: 80 }),
    term: Type.String({ minLength: 1, maxLength: 200 }),
    rendering: Type.String({ minLength: 1, maxLength: 500 }),
    ruleId: RuleId,
    blockId: BlockId,
    /** The call that produced the entry held untrusted material in its context. */
    untrustedContext: Type.Optional(Type.Literal(true)),
  }),
  Type.Object({
    kind: Type.Literal("ruleDecision"),
    id: EntryId,
    versionId: VersionId,
    ruleId: RuleId,
    text: Type.String({ minLength: 1, maxLength: 300 }),
    /** The call that produced the decision held untrusted material in its context. */
    untrustedContext: Type.Optional(Type.Literal(true)),
  }),
] as const;

export type RuleRecord = Stamped & { readonly kind: "rule"; readonly rule: Rule };
export type RuleDeletedRecord = Stamped & { readonly kind: "ruleDeleted"; readonly ruleId: string };
export type RuleResultRecord = Stamped & {
  readonly kind: "ruleResult";
  readonly ruleId: string;
  readonly versionId: string;
  readonly blockId: string;
  /** The SHA-256 of the block's input text, the rule's revision, and the model. */
  readonly key: string;
  readonly outcome: RuleBlockOutcome;
  readonly patchIds: readonly string[];
  readonly message?: string;
  /** The IDs of the glossary entries this result added. */
  readonly glossary: readonly string[];
};
export type RuleExcludedRecord = Stamped & {
  readonly kind: "ruleExcluded";
  readonly ruleId: string;
  readonly versionId: string;
  readonly blockId: string;
};
export type GlossaryEntryRecord = Stamped & {
  readonly kind: "glossaryEntry";
  readonly id: string;
  readonly versionId: string;
  /** `translation:<language>`, `code:<language>`, or `gloss`. */
  readonly purpose: string;
  /** The term as the term key of the shared matcher. */
  readonly term: string;
  readonly rendering: string;
  readonly ruleId: string;
  readonly blockId: string;
  readonly untrustedContext?: true;
};
export type RuleDecisionRecord = Stamped & {
  readonly kind: "ruleDecision";
  readonly id: string;
  readonly versionId: string;
  readonly ruleId: string;
  readonly text: string;
  readonly untrustedContext?: true;
};

export type AnyRuleRecord =
  | RuleRecord
  | RuleDeletedRecord
  | RuleResultRecord
  | RuleExcludedRecord
  | GlossaryEntryRecord
  | RuleDecisionRecord;

/** A rule record before the clock stamps it. */
export type UnstampedRuleRecord = AnyRuleRecord extends infer Record
  ? Record extends AnyRuleRecord
    ? Omit<Record, "time" | "counter" | "writer">
    : never
  : never;

const RULE_KINDS: ReadonlySet<string> = new Set([
  "rule",
  "ruleDeleted",
  "ruleResult",
  "ruleExcluded",
  "glossaryEntry",
  "ruleDecision",
]);

export function isRuleRecord(record: SourceRecord): record is AnyRuleRecord {
  return RULE_KINDS.has(record.kind);
}

/** The revision of a rule: the SHA-256 of the canonical JSON of its parameters and wording. */
export function ruleRevision(parameters: RuleParameters, wording: string): string {
  return createHash("sha256").update(canonicalJson({ parameters, wording })).digest("hex");
}

/** JSON with the keys of every object in code-unit order and no insignificant whitespace. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The state whose earlier records a rule record supersedes: a rule's wording and parameters, the
 * result of a rule and block, or the decisions of a rule, whose newest apply. Undefined for a
 * record whose effect does not depend on its place in the order: a deletion, an exclusion, and a
 * glossary entry, of which the earliest applies.
 */
export function ruleStateOf(record: UnstampedRuleRecord): string | undefined {
  switch (record.kind) {
    case "rule":
      return `rule\u0000${record.rule.id}`;
    case "ruleResult":
      return `result\u0000${record.versionId}\u0000${itemKey(record.ruleId, record.blockId)}`;
    case "ruleDecision":
      return `decision\u0000${record.versionId}\u0000${record.ruleId}`;
    default:
      return undefined;
  }
}

export function itemKey(ruleId: string, blockId: string): string {
  return `${ruleId}\u0000${blockId}`;
}

function glossaryKey(versionId: string, purpose: string, term: string): string {
  return `${versionId}\u0000${purpose}\u0000${term}`;
}

/** The state of the rules of one source that its records fold to. */
export interface RuleSet {
  /** The live rules of every version, oldest first. */
  readonly rules: readonly Rule[];
  readonly deleted: ReadonlySet<string>;
  /** The latest result of each rule and block of a version. */
  result(versionId: string, ruleId: string, blockId: string): RuleResultRecord | undefined;
  /** Every latest result of a rule in a version. */
  results(versionId: string, ruleId: string): readonly RuleResultRecord[];
  excluded(versionId: string, ruleId: string, blockId: string): boolean;
  /** The blocks of a version that the reader excluded from a rule. */
  exclusions(versionId: string, ruleId: string): readonly string[];
  /** Every glossary entry of a version that applies, in the order of the clock. */
  glossaryEntries(versionId: string): readonly GlossaryEntryRecord[];
  /** The glossary entries of a version that apply, by purpose. */
  glossary(versionId: string, purpose: string): readonly GlossaryEntryRecord[];
  /** Whether an entry for the purpose and term exists in the version. */
  hasGlossaryEntry(versionId: string, purpose: string, term: string): boolean;
  /** The IDs of entries that lost to an earlier entry for the same purpose and term. */
  readonly losingEntries: ReadonlySet<string>;
  /** The decisions of a rule in a version, newest first. */
  decisions(versionId: string, ruleId: string): readonly RuleDecisionRecord[];
}

export function ruleSetOf(records: readonly SourceRecord[]): RuleSet {
  const sorted = records.filter(isRuleRecord).sort(compareStamped);
  const deleted = new Set<string>();
  for (const record of sorted) if (record.kind === "ruleDeleted") deleted.add(record.ruleId);
  const rules = new Map<string, Rule>();
  const results = new Map<string, Map<string, RuleResultRecord>>();
  const excluded = new Set<string>();
  const exclusions = new Map<string, Set<string>>();
  const winners = new Map<string, GlossaryEntryRecord>();
  const losingEntries = new Set<string>();
  const decisions = new Map<string, RuleDecisionRecord[]>();
  for (const record of sorted) {
    if (record.kind === "ruleDeleted") continue;
    const ruleId = record.kind === "rule" ? record.rule.id : record.ruleId;
    if (deleted.has(ruleId)) continue;
    switch (record.kind) {
      case "rule":
        rules.set(ruleId, record.rule);
        break;
      case "ruleResult": {
        const key = `${record.versionId}\u0000${ruleId}`;
        const byBlock = results.get(key) ?? new Map<string, RuleResultRecord>();
        byBlock.set(record.blockId, record);
        results.set(key, byBlock);
        break;
      }
      case "ruleExcluded": {
        excluded.add(`${record.versionId}\u0000${itemKey(ruleId, record.blockId)}`);
        const key = `${record.versionId}\u0000${ruleId}`;
        const blocks = exclusions.get(key) ?? new Set<string>();
        blocks.add(record.blockId);
        exclusions.set(key, blocks);
        break;
      }
      case "glossaryEntry": {
        const key = glossaryKey(record.versionId, record.purpose, record.term);
        // Writers that move one layer to a new version write the same entry under the same ID.
        const winner = winners.get(key);
        if (winner === undefined) winners.set(key, record);
        else if (winner.id !== record.id) losingEntries.add(record.id);
        break;
      }
      case "ruleDecision": {
        const key = `${record.versionId}\u0000${ruleId}`;
        const list = decisions.get(key) ?? [];
        if (!list.some((known) => known.id === record.id)) list.unshift(record);
        decisions.set(key, list);
        break;
      }
    }
  }
  // A result's rule may be missing while its `rule` record has yet to arrive by synchronization.
  const live = [...rules.values()].sort((a, b) => a.createdAt - b.createdAt || compareIds(a, b));
  const glossaryByPurpose = new Map<string, GlossaryEntryRecord[]>();
  for (const entry of winners.values()) {
    const key = `${entry.versionId}\u0000${entry.purpose}`;
    const list = glossaryByPurpose.get(key) ?? [];
    list.push(entry);
    glossaryByPurpose.set(key, list);
  }
  return {
    rules: live,
    deleted,
    result: (versionId, ruleId, blockId) =>
      results.get(`${versionId}\u0000${ruleId}`)?.get(blockId),
    results: (versionId, ruleId) => [
      ...(results.get(`${versionId}\u0000${ruleId}`)?.values() ?? []),
    ],
    excluded: (versionId, ruleId, blockId) =>
      excluded.has(`${versionId}\u0000${itemKey(ruleId, blockId)}`),
    exclusions: (versionId, ruleId) => [...(exclusions.get(`${versionId}\u0000${ruleId}`) ?? [])],
    glossaryEntries: (versionId) =>
      [...winners.values()].filter((entry) => entry.versionId === versionId),
    glossary: (versionId, purpose) => glossaryByPurpose.get(`${versionId}\u0000${purpose}`) ?? [],
    hasGlossaryEntry: (versionId, purpose, term) =>
      winners.has(glossaryKey(versionId, purpose, term)),
    losingEntries,
    decisions: (versionId, ruleId) =>
      (decisions.get(`${versionId}\u0000${ruleId}`) ?? []).slice(0, DECISION_LIMIT),
  };
}

function compareIds(a: Rule, b: Rule): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Which rule records among `records` a writer drops from its own log: a `rule` record that a newer
 * record of the rule supersedes, every record of a deleted rule other than its deletion, a result
 * that a newer result of the same rule and block supersedes, and decisions beyond a rule's newest
 * `DECISION_LIMIT`. Records of other kinds are never superseded here.
 */
export function supersededRuleRecord(
  records: readonly SourceRecord[],
): (record: SourceRecord) => boolean {
  const ruleRecords = records.filter(isRuleRecord);
  if (ruleRecords.length === 0) return () => false;
  const deleted = new Set<string>();
  const latestRule = new Map<string, Stamped>();
  const latestResult = new Map<string, Stamped>();
  const decisions = new Map<string, RuleDecisionRecord[]>();
  for (const record of ruleRecords) {
    switch (record.kind) {
      case "ruleDeleted":
        deleted.add(record.ruleId);
        break;
      case "rule":
        keepLatest(latestRule, record.rule.id, record);
        break;
      case "ruleResult":
        keepLatest(latestResult, resultKey(record), record);
        break;
      case "ruleDecision": {
        const key = `${record.versionId}\u0000${record.ruleId}`;
        const list = decisions.get(key) ?? [];
        list.push(record);
        decisions.set(key, list);
        break;
      }
      default:
        break;
    }
  }
  // The oldest decision kept of each rule and version beyond the limit, counted by decision ID,
  // since writers that move one layer to a new version copy a decision under the same ID; a
  // decision takes the place of its earliest record, as in the fold. A record older than the
  // cutoff leaves; a record that these records do not hold, such as one of a copy arriving during
  // a rewrite, stays unless it is older.
  const earliestDecision = new Map<string, RuleDecisionRecord>();
  const decisionCutoffs = new Map<string, Stamped>();
  for (const [key, list] of decisions) {
    const earliest = new Map<string, RuleDecisionRecord>();
    for (const record of list) {
      const known = earliest.get(record.id);
      if (known === undefined || compareStamped(record, known) < 0) earliest.set(record.id, record);
    }
    for (const [id, record] of earliest) earliestDecision.set(id, record);
    if (earliest.size <= DECISION_LIMIT) continue;
    const cutoff = [...earliest.values()].sort((a, b) => compareStamped(b, a))[DECISION_LIMIT - 1];
    if (cutoff !== undefined) decisionCutoffs.set(key, cutoff);
  }
  return (record) => {
    if (!isRuleRecord(record) || record.kind === "ruleDeleted") return false;
    const ruleId = record.kind === "rule" ? record.rule.id : record.ruleId;
    if (deleted.has(ruleId)) return true;
    switch (record.kind) {
      case "rule":
        return isOlder(record, latestRule.get(ruleId));
      case "ruleResult":
        return isOlder(record, latestResult.get(resultKey(record)));
      case "ruleDecision": {
        const cutoff = decisionCutoffs.get(`${record.versionId}\u0000${record.ruleId}`);
        const first = earliestDecision.get(record.id);
        return cutoff !== undefined && compareStamped(first ?? record, cutoff) < 0;
      }
      default:
        return false;
    }
  };
}

function resultKey(record: RuleResultRecord): string {
  return `${record.versionId}\u0000${itemKey(record.ruleId, record.blockId)}`;
}

function keepLatest(latest: Map<string, Stamped>, key: string, record: Stamped): void {
  const known = latest.get(key);
  if (known === undefined || compareStamped(record, known) > 0) latest.set(key, record);
}

function isOlder(record: Stamped, latest: Stamped | undefined): boolean {
  return latest !== undefined && compareStamped(latest, record) > 0;
}
