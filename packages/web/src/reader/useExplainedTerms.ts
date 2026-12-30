/** The terms the reader has asked about before, and the card that recalls an explanation. */

import { termKey } from "@margent/protocol";
import { useCallback, useEffect, useState } from "react";
import { call } from "../api.js";
import type { Connection } from "../connection.js";
import { useReaderMemory } from "../reader-memory.js";
import type { TermMarker } from "../surface/explained-terms.js";

export function useExplainedTerms({
  connection,
  sourceId,
  versionId,
  offline,
  onClose,
}: {
  connection: Connection;
  sourceId: string;
  /** The version on display, once its text is loaded. */
  versionId: string | undefined;
  offline: boolean;
  /** Called when the card closes. It must keep its identity between renders. */
  onClose: () => void;
}) {
  const read = useCallback(
    async () =>
      versionId ? await call("explainedTerms", { sourceId, versionId }, null) : undefined,
    [sourceId, versionId],
  );
  const { value } = useReaderMemory(connection, "history", read, !offline);
  const terms = value?.terms;
  const [marker, setMarker] = useState<TermMarker>();
  const close = useCallback(() => {
    setMarker(undefined);
    onClose();
  }, [onClose]);
  const entry = marker && terms?.find((candidate) => termKey(candidate.term) === marker.term);
  useEffect(() => {
    if (
      marker &&
      (!entry ||
        entry.explanations.some(
          (item) =>
            item.sourceId === sourceId &&
            item.versionId === versionId &&
            item.blockId === marker.blockId,
        ))
    )
      close();
  }, [marker, entry, sourceId, versionId, close]);
  return { terms, visits: value?.visits, marker, entry, open: setMarker, close };
}
