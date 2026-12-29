/** The rules on trial, as the document shows them on the blocks they apply to. */

import { useMemo, useRef } from "react";
import type { Patch } from "@margent/document";
import { useT } from "../i18n/i18n.js";
import type { PreviewState, RulePreviews } from "../surface/patches.js";
import { ruleName, ruleOf, type RuleSession } from "./rules.js";

export function useRulePreviews({
  rules,
  patches,
  chapterOf,
  onEditWording,
  onError,
}: {
  rules: RuleSession;
  patches: readonly Patch[];
  chapterOf: ReadonlyMap<string, string>;
  onEditWording: (ruleId: string) => void;
  onError: (error: unknown) => void;
}): RulePreviews {
  const t = useT();
  const actions = useRef<Omit<RulePreviews, "byBlock">>(undefined);
  actions.current = {
    promote: (id, scope) => {
      const rule = rules.rules?.find((candidate) => candidate.id === id);
      if (rule?.scope.kind !== "block") return;
      const chapter = chapterOf.get(rule.scope.blockId);
      if (scope === "chapter" && chapter === undefined) return;
      rules
        .update(rule, {
          scope:
            scope === "chapter" && chapter !== undefined
              ? { kind: "chapter", chapterId: chapter }
              : { kind: "document" },
        })
        .catch(onError);
    },
    editWording: onEditWording,
    discard: (id) => {
      rules.remove(id).catch(onError);
    },
    retry: (id) => {
      rules.retry(id).catch(onError);
    },
  };

  // What each previewed block shows. The surface displays the chapter again only when this
  // changes, not with every message about the rules.
  const list: [string, PreviewState][] = [];
  for (const rule of rules.rules ?? []) {
    if (rule.scope.kind !== "block") continue;
    const blockId = rule.scope.blockId;
    const result = rules.result(rule.id, blockId);
    const modified = patches.some((patch) => ruleOf(patch) === rule.id);
    const status: PreviewState["status"] = rules.isApplying(rule.id, blockId)
      ? "applying"
      : result?.outcome === "failed"
        ? "failed"
        : !modified && result?.outcome === "unchanged"
          ? "unchanged"
          : "ready";
    list.push([
      blockId,
      {
        ruleId: rule.id,
        name: ruleName(t, rule.parameters),
        status,
        ...(status === "failed" && result?.message !== undefined
          ? { message: result.message }
          : {}),
      },
    ]);
  }
  const key = JSON.stringify(list);
  return useMemo((): RulePreviews => {
    const byBlock = new Map<string, PreviewState[]>();
    for (const [blockId, state] of JSON.parse(key) as [string, PreviewState][])
      byBlock.set(blockId, [...(byBlock.get(blockId) ?? []), state]);
    return {
      byBlock,
      promote: (id, scope) => actions.current?.promote(id, scope),
      editWording: (id) => actions.current?.editWording(id),
      discard: (id) => actions.current?.discard(id),
      retry: (id) => actions.current?.retry(id),
    };
  }, [key]);
}
