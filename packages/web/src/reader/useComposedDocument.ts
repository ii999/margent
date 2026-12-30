/** The document as the reader sees it: the source with its patches applied, and its outline. */

import { compose, indexLeafBlocks, type PatchLayer } from "@margent/document";
import type { DocumentResponse } from "@margent/protocol";
import { useEffect, useMemo, useState } from "react";
import type { WindowSource } from "./chapter-window.js";
import { indexLocations } from "./locations.js";
import { readingOutline } from "./reading-outline.js";
import type { KindOptions } from "./rules.js";

export function useComposedDocument({
  document,
  source,
  layer,
  readOnly,
}: {
  document: DocumentResponse | undefined;
  source: WindowSource | undefined;
  layer: PatchLayer;
  readOnly: boolean;
}) {
  const outline = document?.chapters;
  /** The block inside a summary that a jump opened, which shows its original. */
  const [revealed, setRevealed] = useState<string>();
  /** The changes of detail in a read-only document, which nothing stores. */
  const [localDetails, setLocalDetails] = useState<ReadonlyMap<string, boolean>>();
  useEffect(() => {
    setLocalDetails(undefined);
    setRevealed(undefined);
  }, [readOnly, source?.id]);
  const composed = useMemo(() => {
    if (!source) return;
    const view = compose(source, layer, {
      ...(outline && { outline }),
      ...(revealed && { reveal: revealed }),
      ...(readOnly && localDetails && { enabled: localDetails }),
    });
    if (!source.visibleIds && !view.dependencies?.size) return view;
    const loaded = new Set(source.chapters.map((c) => c.id));
    return {
      ...view,
      chapters: view.chapters.filter(
        ({ id }) =>
          (!source.visibleIds || source.visibleIds.has(id)) &&
          (view.dependencies?.get(id) ?? []).every((key) => loaded.has(key)),
      ),
    };
  }, [source, layer, outline, revealed, readOnly, localDetails]);
  const chapters = useMemo(() => readingOutline(outline ?? [], composed), [outline, composed]);
  const leafIndex = useMemo(
    () => (source === undefined ? undefined : indexLeafBlocks(source)),
    [source],
  );
  const locations = useMemo(() => indexLocations(source), [source]);
  const chapterOf = useMemo(
    () =>
      new Map(
        chapters.flatMap((chapter) => chapter.blockIds.map((id) => [id, chapter.id] as const)),
      ),
    [chapters],
  );
  const originalChapterOf = useMemo(
    () =>
      new Map(
        outline?.flatMap((chapter) => chapter.blockIds.map((id) => [id, chapter.id] as const)) ??
          [],
      ),
    [outline],
  );
  const detached = useMemo(() => {
    const loaded = new Set(source?.chapters.map((chapter) => chapter.id));
    return new Set(
      layer.patches
        .filter((patch) => {
          if (composed?.patches.get(patch.id)?.status !== "detached") return false;
          const owner = originalChapterOf.get(patch.anchor.blockId);
          return owner === undefined || loaded.has(owner);
        })
        .map((patch) => patch.id),
    );
  }, [composed, layer, source, originalChapterOf]);
  const blockIds = useMemo(() => [...chapterOf.keys()], [chapterOf]);
  /** The kinds of rule that some chapter has text for. */
  const ruleOptions = useMemo((): KindOptions => {
    const all = outline ?? [];
    const gloss = all.some((chapter) => chapter.gloss);
    return {
      substitution: all.some((chapter) => chapter.substitution),
      gloss,
      alongside: gloss,
      codeTranslation: [...new Set(all.flatMap((chapter) => chapter.codeTranslation))],
    };
  }, [outline]);

  return {
    composed,
    /** The outline in the displayed order. */
    chapters,
    leafIndex,
    locations,
    /** The displayed chapter of each block, and the chapter that holds it in the source. */
    chapterOf,
    originalChapterOf,
    detached,
    blockIds,
    ruleOptions,
    revealed,
    setRevealed,
    localDetails,
    setLocalDetails,
  };
}
