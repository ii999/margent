/** The surface that displays the document, kept to the reader's typography and view. */

import type { ComposedDocument } from "@margent/document";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { shell } from "../shell.js";
import {
  DocumentSurface,
  type PageReport,
  type SurfaceOptions,
  type ViewForm,
} from "../surface/surface.js";
import { TrackpadPageTurn } from "./page-turning.js";

/** What the window does when something happens on the surface. */
export type SurfaceHandlers = Pick<
  Required<SurfaceOptions>,
  | "onPosition"
  | "onChapterNeeded"
  | "onPreview"
  | "onNavigate"
  | "onBlocked"
  | "onMarker"
  | "onReadingView"
  | "onPatchesShown"
  | "onSelection"
>;

export function useReaderSurface({
  surfaceRef,
  containerRef,
  hostRef,
  toolbarRef,
  handlers,
  chapters,
  typography,
  pageTurnAnimation,
  viewForm,
  spread,
  hingeGap,
}: {
  surfaceRef: RefObject<DocumentSurface | undefined>;
  containerRef: RefObject<HTMLElement | null>;
  hostRef: RefObject<HTMLElement | null>;
  toolbarRef: RefObject<HTMLElement | null>;
  /** The handlers of the latest render, set before the surface is created. */
  handlers: RefObject<SurfaceHandlers | undefined>;
  chapters: ComposedDocument["chapters"] | undefined;
  typography: Parameters<DocumentSurface["setTypography"]>[0];
  pageTurnAnimation: Parameters<DocumentSurface["setPageTurnAnimation"]>[0];
  viewForm: ViewForm;
  /** Whether two pages are shown side by side. */
  spread: boolean;
  hingeGap: number;
}) {
  const [page, setPage] = useState<PageReport>();
  const pageRef = useRef<PageReport | undefined>(undefined);
  const trackpadRef = useRef(new TrackpadPageTurn());

  useLayoutEffect(() => {
    const container = containerRef.current;
    const host = hostRef.current;
    if (container === null || host === null) {
      return;
    }
    const surface = new DocumentSurface({
      toolbar: () =>
        toolbarRef.current?.closest('[data-tools="visible"]') ? toolbarRef.current : null,
      container,
      host,
      onPosition: (position) => handlers.current?.onPosition(position),
      onChapterNeeded: (id) => handlers.current?.onChapterNeeded(id),
      onPreview: (id, link) => handlers.current?.onPreview(id, link),
      onNavigate: (blockId) => handlers.current?.onNavigate(blockId),
      openExternal: (url) => {
        shell.openExternal(url);
      },
      onBlocked: (blocked) => handlers.current?.onBlocked(blocked),
      onMarker: (marker) => handlers.current?.onMarker(marker),
      onReadingView: (view) => handlers.current?.onReadingView(view),
      onPatchesShown: (patchIds) => handlers.current?.onPatchesShown(patchIds),
      onPage: (report) => {
        pageRef.current = report;
        setPage(report);
      },
      onSelection: (selected, marker) => handlers.current?.onSelection(selected, marker),
    });
    surfaceRef.current = surface;
    return () => {
      surface.destroy();
      surfaceRef.current = undefined;
    };
  }, [surfaceRef, containerRef, hostRef, toolbarRef, handlers]);

  useEffect(() => {
    surfaceRef.current?.setTypography(typography);
  }, [surfaceRef, typography]);

  // A trackpad gesture can start as soon as the new appearance is painted.
  useLayoutEffect(() => {
    trackpadRef.current.reset();
    surfaceRef.current?.setPageTurnAnimation(pageTurnAnimation);
  }, [surfaceRef, pageTurnAnimation]);

  // Switch the document layout before the new navigation controls become visible.
  useLayoutEffect(() => {
    trackpadRef.current.reset();
    surfaceRef.current?.setSpread(spread);
    surfaceRef.current?.setView(viewForm);
    if (viewForm === "scroll") {
      pageRef.current = undefined;
      setPage(undefined);
    }
  }, [surfaceRef, viewForm, spread]);

  useEffect(() => {
    if (chapters !== undefined) surfaceRef.current?.setChapters(chapters);
  }, [surfaceRef, chapters]);

  useEffect(
    () => shell.onBarsReservedChange(() => surfaceRef.current?.surroundingsChanged()),
    [surfaceRef],
  );
  useLayoutEffect(() => {
    surfaceRef.current?.surroundingsChanged();
  }, [surfaceRef, hingeGap]);

  return { page, pageRef, trackpadRef };
}
