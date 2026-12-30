/** What the reader has selected in the document, and where the selection lies on the screen. */

import { createAnchor } from "@margent/document";
import { selectionKind } from "@margent/protocol";
import { useCallback, useState } from "react";
import type { TermMarker } from "../surface/explained-terms.js";
import type { PatchView } from "../surface/patches.js";
import type { SurfaceOptions } from "../surface/surface.js";
import type { AgentSelection } from "./AgentControls.js";
import { PROVISIONAL_PREFIX } from "./operations.js";
import { currentSelectionBox, type AnchorBox } from "./SelectionPill.js";

type SurfaceSelection = Parameters<NonNullable<SurfaceOptions["onSelection"]>>[0];

export function useReaderSelection() {
  const [selection, setSelection] = useState<AgentSelection>();
  const [box, setBox] = useState<AnchorBox>();
  /** The mark of an explained term that the selection covers. */
  const [marker, setMarker] = useState<TermMarker>();

  /** Takes over a change of the selection on the surface, which shows `view`. */
  const select = useCallback(
    (
      selected: SurfaceSelection,
      selectedMarker: TermMarker | undefined,
      view: Pick<PatchView, "source" | "layer"> | undefined,
      fiction: boolean,
    ) => {
      // WebKit can collapse the document selection as keyboard focus enters its actions.
      if (
        !selected &&
        !selectedMarker &&
        document.activeElement?.closest('[role="toolbar"].selection-actions, .explanation-card')
      )
        return;
      setMarker(selectedMarker);
      const created =
        view === undefined || selected === undefined
          ? undefined
          : createAnchor(view.source, view.layer, selected);
      if (
        view === undefined ||
        !created?.ok ||
        created.value.anchor.transformId?.startsWith(PROVISIONAL_PREFIX)
      ) {
        setSelection(undefined);
        setBox(undefined);
        return;
      }
      const anchor = created.value.anchor;
      setBox(currentSelectionBox());
      setSelection({
        anchor,
        text: anchor.quote,
        kind: selectionKind(view.source, view.layer, anchor, fiction),
      });
    },
    [],
  );
  const clear = useCallback((): void => {
    window.getSelection()?.removeAllRanges();
    setMarker(undefined);
    setSelection(undefined);
    setBox(undefined);
  }, []);
  /** Forgets where the selection lies, so that what opens next is not placed beside it. */
  const clearBox = useCallback(() => {
    setBox(undefined);
  }, []);
  return { selection, box, marker, select, clear, clearBox };
}
