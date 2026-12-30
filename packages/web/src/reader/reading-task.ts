/**
 * A reading task of this window. The service answers the request at once and reports the result
 * over the events connection, so a task outlives both a request timeout and an outage.
 */

import type { ReadingRequest, ReadingResult } from "@margent/protocol";
import { call, ServiceError } from "../api.js";
import type { Connection } from "../connection.js";

/**
 * Starts a reading task and waits for its result, also while the window is disconnected. Rejects
 * when the service does not start the task or no longer knows it, and when `signal` aborts, which
 * cancels the task. After any rejection other than a `ServiceError`, a change that the service was
 * already saving can still arrive.
 */
export function runReadingTask(
  connection: Connection,
  sourceId: string,
  request: ReadingRequest,
  signal: AbortSignal,
  onProgress?: (progress: { completed: number; total: number }) => void,
): Promise<ReadingResult> {
  const { transactionId } = request;
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    /** The count of reconnections when the service accepted the task. */
    let accepted: number | undefined;
    const release = () => {
      stop();
      signal.removeEventListener("abort", abort);
    };
    const end = (result: ReadingResult) => {
      release();
      resolve(result);
    };
    const fail = (error: Error) => {
      release();
      reject(error);
    };
    const stop = connection.onMessage((message) => {
      if (message.type === "readingTasksReplayed") {
        if (message.sourceId !== sourceId) return;
        const ended = message.ended.find((entry) => entry.transactionId === transactionId);
        if (ended) end(ended.result);
        // A replay on the connection that saw the task start can predate the task.
        else if (
          accepted !== undefined &&
          connection.reconnections > accepted &&
          !message.running.includes(transactionId)
        )
          fail(new Error("The service no longer knows the reading task."));
      } else if (message.type === "readingEnded") {
        if (message.transactionId === transactionId) end(message.result);
      } else if (message.type === "readingProgress") {
        if (message.transactionId === transactionId)
          onProgress?.({ completed: message.completed, total: message.total });
      }
    });
    const started = call("readingTask", { sourceId }, request);
    /** Waits for the start, because a cancellation that overtakes it would find no task. */
    const cancel = async () => {
      try {
        await started;
      } catch (error) {
        if (error instanceof ServiceError) return;
      }
      await cancelReadingTask(connection, sourceId, transactionId);
    };
    const abort = () => {
      fail(new DOMException("The reading task was cancelled.", "AbortError"));
      void cancel();
    };
    signal.addEventListener("abort", abort);
    started.then(
      () => {
        accepted = connection.reconnections;
      },
      (error: unknown) => {
        if (signal.aborted) return;
        fail(error instanceof Error ? error : new Error(String(error)));
        // The service can have accepted a request whose answer was lost.
        void cancel();
      },
    );
  });
}

/** Cancels a task. While the service cannot be reached, waits for the next connection. */
async function cancelReadingTask(
  connection: Connection,
  sourceId: string,
  transactionId: string,
): Promise<void> {
  for (;;) {
    try {
      await call("cancelReadingTask", { sourceId, transactionId }, null);
      return;
    } catch (error) {
      if (error instanceof ServiceError) return;
    }
    await new Promise<void>((resolve) => {
      const stop = connection.onState((state) => {
        if (state !== "connected") return;
        stop();
        resolve();
      });
    });
  }
}
