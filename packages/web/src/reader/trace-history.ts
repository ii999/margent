import { pointReferences, type TracePatch, type Patch } from "@margent/document";
import {
  termOccurrences,
  type ConversationSummary,
  type ExplainedTermsResponse,
} from "@margent/protocol";

export interface TraceHistory {
  readonly entries: readonly ConversationSummary[];
  readonly visits: NonNullable<ExplainedTermsResponse["visits"]>;
  readonly open: (id: string) => void;
}

/** Resolve earlier questions from the live library. Private titles never enter the patch. */
export function earlierQuestions(
  entries: readonly ConversationSummary[],
  trace: TracePatch,
  byId: ReadonlyMap<string, Patch>,
) {
  const evidence = new Set(trace.points.flatMap(pointReferences).map((r) => r.blockId));
  const contains = (text: string) => termOccurrences(text, trace.anchor.quote).length > 0;
  return entries.filter((entry) => {
    if (
      entry.createdAt >= trace.createdAt ||
      entry.passageUnavailable ||
      entry.passagePending ||
      !entry.title.trim() ||
      !entry.patchId
    )
      return false;
    const patch = byId.get(entry.patchId);
    return (
      patch?.operation === "conversation" &&
      patch.conversationId === entry.id &&
      (evidence.has(patch.anchor.blockId) || contains(patch.anchor.quote) || contains(entry.title))
    );
  });
}
