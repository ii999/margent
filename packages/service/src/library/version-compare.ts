// Comparisons that decide whether an origin's new import is a new version, and what a version that
// was made from another already holds of it.

import type { SourceVersion } from "@margent/document";
import type { UnstampedRuleRecord } from "./rule-records.js";
import type { SourceRecord, StoredFile } from "./storage.js";

/** Whether two versions keep the same original files. */
export function sameFiles(a: readonly StoredFile[], b: readonly StoredFile[]): boolean {
  if (a.length !== b.length) return false;
  const byPath = new Map(a.map((file) => [file.path, file.bytes]));
  return b.every((file) => {
    const bytes = byPath.get(file.path);
    return bytes !== undefined && Buffer.from(bytes).equals(Buffer.from(file.bytes));
  });
}

/**
 * A version's block tree with the IDs of version `from` renamed to those of version `to`. Chapter
 * and block IDs are the version's ID followed by a counter, so an unchanged document imported as
 * `to` equals the renamed tree.
 */
export function renameVersion(document: SourceVersion, from: string, to: string): SourceVersion {
  const prefix = `${from}.`;
  const renameId = (value: string): string =>
    value === from ? to : value.startsWith(prefix) ? `${to}.${value.slice(prefix.length)}` : value;
  const rename = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rename);
    if (typeof value === "object" && value !== null)
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
          key,
          typeof child === "string" && ID_FIELDS.has(key) ? renameId(child) : rename(child),
        ]),
      );
    return value;
  };
  return rename(document) as SourceVersion;
}

/** The state of a version that records already give: its rules, results, entries, and patches. */
export function presentState(records: readonly SourceRecord[], versionId: string) {
  const rules = new Set<string>();
  const deletedRules = new Set<string>();
  const results = new Set<string>();
  const entries = new Set<string>();
  const patches = new Set<string>();
  for (const record of records) {
    switch (record.kind) {
      case "rule":
        if (record.rule.versionId === versionId) rules.add(record.rule.id);
        break;
      case "ruleDeleted":
        deletedRules.add(record.ruleId);
        rules.add(record.ruleId);
        break;
      case "ruleResult":
        if (record.versionId === versionId) results.add(`${record.ruleId}\u0000${record.blockId}`);
        break;
      case "ruleExcluded":
        if (record.versionId === versionId)
          results.add(`excluded\u0000${record.ruleId}\u0000${record.blockId}`);
        break;
      case "glossaryEntry":
      case "ruleDecision":
        if (record.versionId === versionId) entries.add(record.id);
        break;
      case "patches":
        if (record.versionId === versionId)
          for (const state of record.states) patches.add(state.patchId);
        break;
      default:
        break;
    }
  }
  return {
    patches,
    deletedRules,
    has(record: UnstampedRuleRecord): boolean {
      switch (record.kind) {
        case "rule":
          return rules.has(record.rule.id);
        case "ruleResult":
          return (
            deletedRules.has(record.ruleId) ||
            results.has(`${record.ruleId}\u0000${record.blockId}`)
          );
        case "ruleExcluded":
          return (
            deletedRules.has(record.ruleId) ||
            results.has(`excluded\u0000${record.ruleId}\u0000${record.blockId}`)
          );
        case "glossaryEntry":
        case "ruleDecision":
          return deletedRules.has(record.ruleId) || entries.has(record.id);
        default:
          return false;
      }
    },
  };
}

/** The fields of a block tree that hold a chapter, block, or footnote ID, or the version's ID. */
const ID_FIELDS: ReadonlySet<string> = new Set(["id", "blockId", "chapterId", "footnoteId"]);
