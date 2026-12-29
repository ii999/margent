/** Stores the reading position a moment after the reader stops moving through the document. */

import { useCallback, useRef, type RefObject } from "react";
import type { SourcePosition } from "@margent/protocol";
import { readingPositions } from "./reading-positions.js";

/** How long after the last scroll the position is stored. */
const POSITION_DELAY_MS = 400;

/**
 * `schedule` replaces a position that still waits, and `flush` stores the waiting one at once.
 * Nothing is stored while `readOnly`, or before `versionRef` holds the version on display.
 */
export function usePositionSaving(
  sourceId: string,
  versionRef: RefObject<string | undefined>,
  readOnly: boolean,
): { schedule: (position: SourcePosition) => void; flush: () => Promise<void> } {
  const pending = useRef<{ position: SourcePosition; timer: number }>(undefined);
  const flush = useCallback(async () => {
    const waiting = pending.current;
    const versionId = versionRef.current;
    if (waiting === undefined || versionId === undefined || readOnly) return;
    window.clearTimeout(waiting.timer);
    pending.current = undefined;
    await readingPositions
      .save(sourceId, { versionId, position: waiting.position })
      .catch((error: unknown) => {
        console.warn("Could not save the reading position", error);
      });
  }, [sourceId, versionRef, readOnly]);
  const schedule = useCallback(
    (position: SourcePosition) => {
      if (pending.current !== undefined) window.clearTimeout(pending.current.timer);
      pending.current = {
        position,
        timer: window.setTimeout(() => void flush(), POSITION_DELAY_MS),
      };
    },
    [flush],
  );
  return { schedule, flush };
}
