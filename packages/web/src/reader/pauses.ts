import type { PauseRequest } from "@interleaf/protocol";
import { useCallback, useEffect, useRef } from "react";
import { call } from "../api.js";
import type { Connection } from "../connection.js";

interface PauseReport {
  request: PauseRequest;
  qualifiedAt: number;
  status: "pending" | "sending" | "reported" | "expired";
}

/**
 * How long an undelivered pause report is retried. The service keeps receipts of the newest pause
 * IDs, enough for every pause that can qualify within this time; a retry after it could record the
 * pause a second time.
 */
const RETRY_LIMIT_MS = 60 * 60_000;

/** A pause requires a continuous minute on one block with the window visible and focused. */
export function usePauseReport(
  connection: Connection,
  sourceId: string,
  versionId: string | undefined,
  blockId: string | undefined,
): void {
  const reports = useRef(new Map<string, PauseReport>());
  const reconnects = useRef(0);
  const send = useCallback(
    async (report: PauseReport) => {
      if (report.status !== "pending") return;
      report.status = "sending";
      let attempt: number;
      do {
        if (Date.now() - report.qualifiedAt > RETRY_LIMIT_MS) {
          report.status = "expired";
          console.error(
            "A reading pause was not recorded because it could not be sent within an hour",
          );
          return;
        }
        attempt = reconnects.current;
        try {
          await call("reportPause", { sourceId }, report.request);
          report.status = "reported";
          return;
        } catch (error) {
          console.error("Could not record a reading pause", error);
        }
        // A reconnect can arrive before the failed request settles.
      } while (attempt !== reconnects.current);
      report.status = "pending";
    },
    [sourceId],
  );
  useEffect(
    () =>
      connection.onState((state) => {
        if (state !== "connected") return;
        reconnects.current++;
        for (const report of reports.current.values()) void send(report);
      }),
    [connection, send],
  );
  useEffect(() => {
    if (!versionId || !blockId) return;
    const key = JSON.stringify([versionId, blockId]);
    if (reports.current.has(key)) return;
    let timer: number | undefined;
    const active = () => document.visibilityState === "visible" && document.hasFocus();
    const stop = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    const update = () => {
      if (!active()) {
        stop();
      } else if (timer === undefined && !reports.current.has(key)) {
        timer = window.setTimeout(() => {
          timer = undefined;
          if (!active()) return;
          const report: PauseReport = {
            request: { id: crypto.randomUUID(), versionId, blockId },
            qualifiedAt: Date.now(),
            status: "pending",
          };
          reports.current.set(key, report);
          void send(report);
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
  }, [send, versionId, blockId]);
}
