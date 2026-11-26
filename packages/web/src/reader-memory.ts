import { useCallback, useEffect, useState } from "react";
import type { ReaderMemoryEvent } from "@interleaf/protocol";
import type { Connection } from "./connection.js";

/** Reloads an open memory view after a change or reconnect. An older read cannot replace a newer one. */
export function useReaderMemory<T>(
  connection: Connection,
  part: ReaderMemoryEvent["part"],
  read: () => Promise<T>,
) {
  const [value, setValue] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => {
    setRevision((previous) => previous + 1);
  }, []);
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (
          message.type === "hello" ||
          (message.type === "readerMemoryChanged" && message.part === part) ||
          (part === "profile" && message.type === "libraryChanged")
        )
          refresh();
      }),
    [connection, part, refresh],
  );
  useEffect(() => {
    let current = true;
    void read().then(
      (result) => {
        if (current) {
          setValue(result);
          setFailed(false);
        }
      },
      (error: unknown) => {
        if (current) {
          console.error("Could not load reader memory", error);
          setValue(undefined);
          setFailed(true);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [read, revision]);
  return { value, failed, refresh };
}
