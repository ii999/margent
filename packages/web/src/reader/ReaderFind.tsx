import type { ReadingSearchHit } from "@margent/protocol";
import { useEffect, useRef } from "react";
import { navigate, type AppContext } from "../App.js";

/** Deliver the chosen location once the reader has restored its original position. */
export function ReaderFind({
  app,
  sourceId,
  shownVersion,
  versionId,
  ready,
  onVisit,
}: {
  app: AppContext;
  sourceId: string;
  shownVersion: string | undefined;
  versionId: string | undefined;
  ready: boolean;
  onVisit: (hit: ReadingSearchHit) => void;
}) {
  const { findTarget, clearFindTarget } = app;
  const delivered = useRef<ReadingSearchHit | undefined>(undefined);
  useEffect(() => {
    if (!findTarget) {
      delivered.current = undefined;
      return;
    }
    if (
      !ready ||
      !shownVersion ||
      findTarget.sourceId !== sourceId ||
      delivered.current === findTarget
    )
      return;
    if (shownVersion !== findTarget.versionId && versionId === undefined) {
      navigate({
        screen: "reader",
        sourceId,
        versionId: findTarget.versionId,
        blockId: findTarget.blockId,
      });
      return;
    }
    delivered.current = findTarget;
    clearFindTarget();
    onVisit(findTarget);
  }, [findTarget, clearFindTarget, onVisit, sourceId, shownVersion, versionId, ready]);
  return null;
}
