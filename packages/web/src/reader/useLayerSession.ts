/** The patch layer of the document in the window, followed while the window shows the document. */

import { useEffect, useMemo, useState } from "react";
import type { Connection } from "../connection.js";
import { readingLibrary } from "../reading-library.js";

/** `revision` changes with every change of the layer, whose session keeps its identity. */
export function useLayerSession(
  sourceId: string,
  connection: Connection,
  earlierVersion: string | undefined,
) {
  const session = useMemo(() => connection.createLayer(sourceId), [connection, sourceId]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const unsubscribe = session.onChange(() => {
      setRevision((value) => value + 1);
    });
    if (earlierVersion !== undefined) {
      // An earlier version's layer is read once; no client changes it.
      void readingLibrary.earlierLayer(sourceId, earlierVersion).then(
        (layer) => {
          if (layer)
            session.receive({
              type: "layerSnapshot",
              snapshot: {
                sourceId,
                versionId: earlierVersion,
                epoch: "earlier",
                sequence: 0,
                layer,
              },
            });
        },
        () => undefined,
      );
      return unsubscribe;
    }
    connection.subscribeLayer(sourceId, session);
    return () => {
      unsubscribe();
      connection.closeLayer(sourceId);
    };
  }, [connection, session, sourceId, earlierVersion]);
  return { session, revision };
}
