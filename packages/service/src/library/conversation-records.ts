import type { ConversationMessage, ConversationSummary } from "@interleaf/protocol";
import type { HistoryEntry } from "../agent/runtime.js";
import type { Stamped } from "./clock.js";
import type { StampedConversationRecord } from "./storage.js";

export interface StoredConversation {
  readonly created: Stamped;
  readonly summary: ConversationSummary;
  readonly messages: ConversationMessage[];
  readonly history: HistoryEntry[];
}

/** Folds the records of all writers in hybrid clock order. */
export function conversationOf(
  id: string,
  records: readonly StampedConversationRecord[],
): StoredConversation | undefined {
  const started = records.find((record) => record.kind === "started");
  if (started === undefined || records.some((record) => record.kind === "deleted")) return;
  const passagePending =
    started.scope === "passage" &&
    started.pending === true &&
    !records.some((record) => record.kind === "anchored" && record.writer === started.writer);

  const messages = new Map<string, ConversationMessage>();
  for (const record of records) {
    switch (record.kind) {
      case "message": {
        const { id, role, text, time: createdAt } = record;
        const message = { id, text, createdAt };
        messages.set(
          id,
          role === "reader"
            ? {
                ...message,
                role,
                ...(record.answerId === undefined ? {} : { answerId: record.answerId }),
              }
            : { ...message, role, body: record.body },
        );
        break;
      }
      case "messageChanged": {
        const message = messages.get(record.id);
        if (message?.role === "agent") messages.set(record.id, { ...message, body: record.body });
        break;
      }
    }
  }
  // A queued or synced reader message can be stamped before the preceding answer.
  const linked = new Map<string, string>();
  for (const message of messages.values()) {
    if (message.role !== "reader" || message.answerId === undefined) continue;
    const answer = messages.get(message.answerId);
    if (answer?.role === "agent" && !linked.has(answer.id)) linked.set(answer.id, message.id);
  }
  const ordered = [...messages.values()].flatMap((message) => {
    if (linked.has(message.id)) return [];
    if (
      message.role === "reader" &&
      message.answerId !== undefined &&
      linked.get(message.answerId) === message.id
    ) {
      const answer = messages.get(message.answerId);
      if (answer !== undefined) return [message, answer];
    }
    return [message];
  });
  const compaction = records.findLast(
    (record): record is Extract<StampedConversationRecord, { kind: "compacted" }> =>
      record.kind === "compacted" && messages.has(record.keptFrom),
  );
  const firstReader = ordered.find((message) => message.role === "reader");
  const summarized = new Set(
    compaction?.summarizedIds ??
      (compaction === undefined
        ? []
        : ordered
            .slice(
              0,
              ordered.findIndex(({ id }) => id === compaction.keptFrom),
            )
            .map(({ id }) => id)),
  );
  return {
    created: started,
    summary: {
      id,
      scope: started.scope,
      ...(started.patchId === undefined ? {} : { patchId: started.patchId }),
      ...(passagePending ? { passagePending: true } : {}),
      title: titleOf(firstReader?.text ?? ""),
      createdAt: started.time,
      updatedAt: ordered.reduce(
        (latest, message) => Math.max(latest, message.createdAt),
        started.time,
      ),
      messageCount: ordered.length,
    },
    messages: ordered.map((message) =>
      summarized.has(message.id) ? { ...message, compacted: true } : message,
    ),
    history: [
      ...(compaction === undefined
        ? []
        : [
            {
              role: "summary" as const,
              text: compaction.summary,
              keptFrom: compaction.keptFrom,
              summarizedIds: [...summarized],
            },
          ]),
      ...ordered
        .filter(({ id }) => !summarized.has(id))
        .map(({ id, role, text }) => ({ id, role, text })),
    ],
  };
}

const titleSegments = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function titleOf(text: string): string {
  if (text.length <= 80) return text;
  let end = 0;
  for (const { index, segment } of titleSegments.segment(text)) {
    if (index + segment.length > 80) break;
    end = index + segment.length;
  }
  return text.slice(0, end);
}
