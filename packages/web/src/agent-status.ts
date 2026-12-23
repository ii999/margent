import type { AgentStatus } from "@margent/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "./api.js";
import type { Connection } from "./connection.js";

/** One provider snapshot for settings, reading controls and voice startup in this window. */
export function useAgentStatus(connection: Connection, offline: boolean) {
  const [status, setStatus] = useState<AgentStatus | null>();
  const generation = useRef(0);
  const refresh = useCallback(() => {
    if (connection.offline) return;
    const request = ++generation.current;
    setStatus(undefined);
    void call("agent", {}, null).then(
      (next) => {
        if (request === generation.current) setStatus(next);
      },
      () => {
        if (request === generation.current) {
          setStatus(null);
          console.warn("Could not load model provider status.");
        }
      },
    );
  }, [connection]);
  useEffect(() => {
    if (offline) return;
    refresh();
    const unlisten = connection.onMessage((message) => {
      if (
        message.type === "agentChanged" ||
        (message.type === "hello" && connection.reconnections > 0)
      )
        refresh();
    });
    return () => {
      generation.current++;
      unlisten();
    };
  }, [connection, offline, refresh]);
  return {
    status: status ?? undefined,
    failed: status === null,
    refresh,
    update: (next: AgentStatus | null) => {
      generation.current++;
      setStatus(next);
    },
  };
}
