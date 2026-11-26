import type { PauseRequest } from "@interleaf/protocol";
import { useEffect, useMemo, useRef } from "react";
import { call } from "../api.js";
import type { Connection } from "../connection.js";
import { ReportQueue } from "./reports.js";

/** A pause requires a continuous minute on one block with the window visible and focused. */
export function usePauseReport(
  connection: Connection,
  sourceId: string,
  versionId: string | undefined,
  blockId: string | undefined,
): void {
  const queue = useMemo(
    () =>
      new ReportQueue<PauseRequest>(
        (request) => call("reportPause", { sourceId }, request),
        "a reading pause",
      ),
    [sourceId],
  );
  const qualified = useRef(new Set<string>());
  useEffect(() => queue.follow(connection), [connection, queue]);
  useEffect(() => {
    if (!versionId || !blockId) return;
    const key = JSON.stringify([versionId, blockId]);
    if (qualified.current.has(key)) return;
    let timer: number | undefined;
    const active = () => document.visibilityState === "visible" && document.hasFocus();
    const stop = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    const update = () => {
      if (!active()) {
        stop();
      } else if (timer === undefined && !qualified.current.has(key)) {
        timer = window.setTimeout(() => {
          timer = undefined;
          if (!active()) return;
          qualified.current.add(key);
          queue.add({ id: crypto.randomUUID(), versionId, blockId });
        }, 60_000);
      }
    };
    window.addEventListener("focus", update);
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      stop();
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", update);
    };
  }, [queue, versionId, blockId]);
}
