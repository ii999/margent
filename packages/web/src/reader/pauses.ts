import { useEffect, useRef } from "react";
import { call } from "../api.js";

/** A pause requires a continuous minute on one block with the window visible and focused. */
export function usePauseReport(
  sourceId: string,
  versionId: string | undefined,
  blockId: string | undefined,
): void {
  const reported = useRef(new Set<string>());
  useEffect(() => {
    if (!versionId || !blockId) return;
    const key = JSON.stringify([versionId, blockId]);
    if (reported.current.has(key)) return;
    let timer: number | undefined;
    const active = () => document.visibilityState === "visible" && document.hasFocus();
    const stop = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    const update = () => {
      if (!active()) {
        stop();
      } else if (timer === undefined && !reported.current.has(key)) {
        timer = window.setTimeout(() => {
          timer = undefined;
          if (!active()) return;
          reported.current.add(key);
          void call("reportPause", { sourceId }, { versionId, blockId }).catch((error: unknown) => {
            console.error("Could not record a reading pause", error);
          });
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
  }, [sourceId, versionId, blockId]);
}
