import type { ReadingRequest, ReadingResult, ServerMessage } from "@margent/protocol";
import { vi } from "vitest";
import type { Parts } from "../api.js";

/** Starts a reading task and returns the result it broadcasts to `messages`. */
export async function finishReading(
  parts: Parts,
  messages: readonly ServerMessage[],
  sourceId: string,
  request: ReadingRequest,
): Promise<ReadingResult> {
  const from = messages.length;
  const reply = await parts.operations.read(sourceId, request, parts.rules);
  if (reply.status !== 202) throw new Error(`The task did not start: ${JSON.stringify(reply)}`);
  return vi.waitFor(
    () => {
      for (const message of messages.slice(from))
        if (message.type === "readingEnded" && message.transactionId === request.transactionId)
          return message.result;
      throw new Error("The reading task has not ended.");
    },
    { timeout: 4000, interval: 2 },
  );
}
