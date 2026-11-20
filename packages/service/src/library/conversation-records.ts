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

  const messages = new Map<string, ConversationMessage>();
  let compaction: { summary: string; keptFrom: string } | undefined;
  for (const record of records) {
    switch (record.kind) {
      case "message": {
        const { id, role, text, time: createdAt } = record;
        const message = { id, text, createdAt };
        messages.set(
          id,
          role === "reader" ? { ...message, role } : { ...message, role, body: record.body },
        );
        break;
      }
      case "messageChanged": {
        const message = messages.get(record.id);
        if (message?.role === "agent") messages.set(record.id, { ...message, body: record.body });
        break;
      }
      case "compacted":
        if (messages.has(record.keptFrom)) compaction = record;
        break;
    }
  }
  const ordered = [...messages.values()];
  const firstReader = ordered.find((message) => message.role === "reader");
  const keptIndex =
    compaction === undefined
      ? 0
      : ordered.findIndex((message) => message.id === compaction.keptFrom);
  return {
    created: started,
    summary: {
      id,
      scope: started.scope,
      ...(started.patchId === undefined ? {} : { patchId: started.patchId }),
      title: titleOf(firstReader?.text ?? ""),
      createdAt: started.time,
      updatedAt: ordered.at(-1)?.createdAt ?? started.time,
      messageCount: ordered.length,
    },
    messages: ordered.map((message, index) =>
      index < keptIndex ? { ...message, compacted: true } : message,
    ),
    history: [
      ...(compaction === undefined ? [] : [{ role: "summary" as const, text: compaction.summary }]),
      ...ordered.slice(keptIndex).map(({ id, role, text }) => ({ id, role, text })),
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
