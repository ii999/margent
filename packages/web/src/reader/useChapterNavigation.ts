/**
 * Moves through the document: shows chapters and passages on the surface, waits for the text of a
 * chapter that is still loading, turns pages across chapters, and returns along the reader's jumps.
 */

import type { Anchor, Patch } from "@margent/document";
import type { SourcePosition } from "@margent/protocol";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { call } from "../api.js";
import type { LayerSession } from "../layer-session.js";
import type { PatchView } from "../surface/patches.js";
import type { RenderContext } from "../surface/render.js";
import type { DocumentSurface, PageReport, ViewPosition } from "../surface/surface.js";
import type { ChapterWindow, WindowSource } from "./chapter-window.js";
import { bookmarkPosition, forgetBookmark, historyFor, remember } from "./locations.js";
import { PROVISIONAL_PREFIX, type OperationTracker } from "./operations.js";
import type { TrackpadPageTurn } from "./page-turning.js";
import type { useComposedDocument } from "./useComposedDocument.js";
import type { ReadingPlace } from "./useReadingPlace.js";

export interface TurnOptions {
  readonly animate?: boolean;
  /** Called when the turn has ended, with whether the page changed. */
  readonly moved?: (success: boolean) => void;
}

export function useChapterNavigation({
  sourceId,
  source,
  session,
  tracker,
  readOnly,
  reading,
  view,
  context,
  typography,
  place,
  surfaceRef,
  windowRef,
  pageRef,
  trackpadRef,
  schedulePosition,
  onReadingBlock,
  closePreview,
  closePagePreview,
  closeTerm,
}: {
  sourceId: string;
  source: WindowSource | undefined;
  session: LayerSession;
  tracker: OperationTracker;
  readOnly: boolean;
  reading: ReturnType<typeof useComposedDocument>;
  /** The view of the latest render, which the surface shows once its chapter is loaded. */
  view: PatchView | undefined;
  context: RenderContext;
  typography: Parameters<DocumentSurface["setTypography"]>[0];
  place: ReadingPlace;
  surfaceRef: RefObject<DocumentSurface | undefined>;
  windowRef: RefObject<ChapterWindow | undefined>;
  pageRef: RefObject<PageReport | undefined>;
  trackpadRef: RefObject<TrackpadPageTurn>;
  /** Saves the position a moment later. */
  schedulePosition: (position: SourcePosition) => void;
  /** Called with the block at the top of the view, or `undefined` while a chapter opens. */
  onReadingBlock: (blockId: string | undefined) => void;
  closePreview: () => void;
  /** Closes a preview that covers part of the page. */
  closePagePreview: () => void;
  closeTerm: () => void;
}) {
  const { composed, chapterOf, originalChapterOf, locations, revealed, setRevealed } = reading;
  const { chapterRef, versionRef, moveRef, setChapterId, setLoadingChapter } = place;
  const [history, setHistory] = useState(() => historyFor(sourceId));
  const viewRef = useRef(view);
  viewRef.current = view;
  const owners = useRef(chapterOf);
  owners.current = chapterOf;
  /** The view that the surface displays. */
  const renderedRef = useRef<PatchView>(undefined);
  const revealedOperations = useRef(new Set<string>());

  const reportPosition = useCallback(
    (position: ViewPosition) => {
      const current = position.chapterId ?? chapterRef.current;
      if (current === undefined) {
        return;
      }
      if (chapterRef.current !== current) {
        chapterRef.current = current;
        setChapterId(current);
        if (!moveRef.current) void windowRef.current?.focus(current);
      }
      onReadingBlock(position.blockId);
      schedulePosition({
        chapterId: originalChapterOf.get(position.blockId) ?? current,
        blockId: position.blockId,
        offset: position.offset,
        ...(position.arrangement && { arrangement: position.arrangement }),
      });
    },
    [
      schedulePosition,
      originalChapterOf,
      onReadingBlock,
      chapterRef,
      moveRef,
      setChapterId,
      windowRef,
    ],
  );

  /** Shows a loaded chapter, or scrolls to it in continuous scrolling mode. */
  const showChapter = useCallback(
    (id: string, position?: ViewPosition, flash = false, restorePassage = false) => {
      const surface = surfaceRef.current;
      const view = viewRef.current;
      if (surface === undefined || view === undefined) {
        return;
      }
      if (
        surface.form === "scroll" &&
        surface.hasDocument &&
        renderedRef.current === view &&
        (!surface.singleChapterScroll || chapterRef.current === id)
      ) {
        chapterRef.current = id;
        setChapterId(id);
        closeTerm();
        if (position !== undefined) {
          surface.scrollTo(position, { flash, restorePassage });
        } else {
          surface.scrollToChapter(id);
        }
        return;
      }
      if (
        renderedRef.current === view &&
        chapterRef.current === id &&
        surface.contains(position?.blockId ?? "")
      ) {
        if (position !== undefined) {
          surface.scrollTo(position, { flash, restorePassage });
        }
        return;
      }
      const chapter = view.composed.chapters.find((entry) => entry.id === id);
      if (chapter === undefined) {
        return;
      }
      versionRef.current = view.source.id;
      chapterRef.current = id;
      onReadingBlock(undefined);
      closeTerm();
      setChapterId(id);
      renderedRef.current = view;
      surface.show(view.composed.chapters, id, context, surface.typography, view);
      if (position !== undefined) {
        surface.scrollTo(position, { flash, restorePassage });
      } else if (
        surface.form === "scroll" &&
        !surface.singleChapterScroll &&
        id !== view.composed.chapterOrder[0]
      ) {
        surface.scrollToChapter(id);
      } else {
        const top = surface.topPosition();
        if (top !== undefined) {
          reportPosition(top);
        }
      }
    },
    [
      context,
      reportPosition,
      closeTerm,
      onReadingBlock,
      chapterRef,
      versionRef,
      setChapterId,
      surfaceRef,
    ],
  );

  /** Moves to a chapter, at once when its text is loaded and otherwise when it arrives. */
  const openChapter = useCallback(
    (
      id: string,
      position?: ViewPosition,
      flash = false,
      after?: () => void,
      turnDirection?: 1 | -1,
    ) => {
      const view = viewRef.current;
      setLoadingChapter(undefined);
      if (position) {
        id = owners.current.get(position.blockId) ?? id;
        if (position.chapterId && position.chapterId !== id)
          position = { ...position, chapterId: id };
      }
      const reveal = flash ? position?.blockId : undefined;
      const updateProjection =
        reveal !== revealed &&
        view?.layer.patches.some(
          (patch) => patch.operation === "detail" && patch.level === "summary" && patch.enabled,
        );
      if (updateProjection) setRevealed(reveal);
      if (!updateProjection && view?.composed.chapters.some((chapter) => chapter.id === id)) {
        moveRef.current = undefined;
        const apply = (): void => {
          showChapter(id, position, flash);
          after?.();
        };
        if (turnDirection !== undefined && surfaceRef.current !== undefined) {
          surfaceRef.current.animateTurn(turnDirection, apply);
        } else {
          apply();
        }
      } else {
        setLoadingChapter(id);
        moveRef.current = {
          id,
          ...(position && { position }),
          flash,
          ...(after && { after }),
          ...(turnDirection !== undefined && { turnDirection }),
        };
      }
      void windowRef.current?.focus(id);
    },
    [showChapter, revealed, setRevealed, moveRef, setLoadingChapter, surfaceRef, windowRef],
  );

  const followLink = useCallback(
    async (blockId: string) => {
      const chapterId = windowRef.current?.outline.chapters.find((entry) =>
        entry.blockIds.includes(blockId),
      )?.id;
      if (chapterId) {
        openChapter(chapterId, { blockId, offset: 0 }, true);
        return;
      }
      const located = await call("locate", { sourceId, blockId }, null).catch(() => null);
      if (located !== null) {
        openChapter(located.chapterId, { blockId, offset: 0 }, true);
      }
    },
    [sourceId, openChapter, windowRef],
  );

  /** The passage at the top of the view, in the displayed chapter. */
  const position = () => {
    const top = surfaceRef.current?.topPosition();
    return top && chapterRef.current ? { chapterId: chapterRef.current, ...top } : undefined;
  };
  /** Takes the place the reader leaves, and returns what adds it to the history after the jump. */
  const captureReturn = () => {
    const current = position();
    if (!current || !source) return undefined;
    const location = locations.get(current.blockId);
    const screenOffset = surfaceRef.current?.screenOffset(current);
    const { layer } = session;
    return () => {
      setHistory(
        remember(
          sourceId,
          current,
          screenOffset,
          source,
          layer,
          location?.siblings[location.index],
        ),
      );
    };
  };
  const jump = (blockId: string, offset = 0, citation?: Anchor) => {
    const chapter = chapterOf.get(blockId);
    if (!chapter || !source) return;
    const capture = captureReturn();
    closePreview();
    openChapter(chapter, { blockId, offset, ...(citation && { citation }) }, true, capture);
  };
  /** Opens a step of an arrangement that a patch shows, such as a stop of a reading route. */
  const showStep = (patch: Patch, point: number) => {
    const { blockId } = patch.anchor;
    const chapter = chapterOf.get(blockId);
    if (chapter)
      openChapter(
        chapter,
        { blockId, offset: 0, arrangement: { patchId: patch.id, point, offset: 0 } },
        true,
        captureReturn(),
      );
  };
  const goBack = useCallback(() => {
    surfaceRef.current?.clearMatch();
    const last = history.at(-1);
    if (!last || !source) return;
    const target = bookmarkPosition(last, source, session.layer);
    closePreview();
    openChapter(target.chapterId, target, false, () => {
      if (last.screenOffset !== undefined)
        surfaceRef.current?.restoreOffset(target, last.screenOffset);
      setHistory(forgetBookmark(last));
    });
  }, [history, source, session.layer, openChapter, closePreview, surfaceRef]);

  /** Turns the page, and past the end or the start of a chapter opens the next or previous one. */
  const turnPage = useCallback(
    (direction: 1 | -1, options?: TurnOptions) => {
      const surface = surfaceRef.current;
      if (surface === undefined) return options?.moved?.(false);
      closePagePreview();
      const animate = options?.animate !== false;
      if (animate) trackpadRef.current.reset();
      const result = surface.turn(direction, options);
      if (result === "moved") return options?.moved?.(true);
      const from = pageRef.current;
      const order = viewRef.current?.composed.chapterOrder ?? [];
      const index = order.findIndex((id) => id === chapterRef.current);
      const target = order[index + direction];
      if (index === -1 || target === undefined) return options?.moved?.(false);
      openChapter(
        target,
        undefined,
        false,
        () => {
          if (result === "chapterStart") surface.goToEnd();
          if (from !== undefined)
            surface.setPageNumber(
              from.number + (direction === 1 ? from.span : -(pageRef.current?.span ?? 1)),
            );
          options?.moved?.(chapterRef.current === target);
        },
        animate ? direction : undefined,
      );
    },
    [openChapter, closePagePreview, chapterRef, pageRef, surfaceRef, trackpadRef],
  );

  // Carry out a move whose chapter has arrived, or show the changes of the displayed chapter.
  useLayoutEffect(() => {
    if (!view || !composed) return;
    const move = moveRef.current;
    if (move?.position) {
      const destination = chapterOf.get(move.position.blockId);
      if (destination && destination !== move.id) {
        move.id = destination;
        move.position = { ...move.position, chapterId: destination };
        setLoadingChapter(destination);
        void windowRef.current?.focus(destination);
      }
    }
    const start = composed.chapterOrder[0];
    if (move?.startOfBook && start && start !== move.id && !readOnly) {
      move.id = start;
      move.startOfBook = false;
      setLoadingChapter(start);
      void windowRef.current?.focus(start);
      if (!composed.chapters.some((chapter) => chapter.id === start)) return;
    }
    if (move && composed.chapters.some((chapter) => chapter.id === move.id)) {
      moveRef.current = undefined;
      setLoadingChapter(undefined);
      const apply = (): void => {
        surfaceRef.current?.setTypography(typography);
        showChapter(move.id, move.position, move.flash, move.restorePassage);
        move.after?.();
      };
      if (move.turnDirection !== undefined && surfaceRef.current !== undefined) {
        surfaceRef.current.animateTurn(move.turnDirection, apply);
      } else {
        apply();
      }
    } else if (chapterRef.current !== undefined && renderedRef.current !== view) {
      if (renderedRef.current?.layer !== view.layer) {
        closeTerm();
        // A transfer, undo or restored order can move the passage under the reader.
        const here = surfaceRef.current?.topPosition();
        const destination = here && chapterOf.get(here.blockId);
        if (
          !move &&
          here &&
          destination &&
          destination !== chapterRef.current &&
          (!here.chapterId || here.chapterId === chapterRef.current)
        ) {
          openChapter(destination, { ...here, chapterId: destination });
          return;
        }
      }
      // Wait for the bodies of incoming sections only while this window still owns
      // the chapter. A scroll to an unloaded placeholder replaces the whole window.
      const current = chapterRef.current;
      if (
        composed.dependencies?.has(current) &&
        (source?.visibleIds?.has(current) ??
          view.source.chapters.some(({ id }) => id === current)) &&
        !composed.chapters.some(({ id }) => id === current)
      )
        return;
      renderedRef.current = view;
      surfaceRef.current?.update(composed.chapters, context, view);
    }
    if (!readOnly) {
      for (const operation of tracker.runningOn(session.versionId)) {
        if (
          operation.mine &&
          operation.form === "insertBlocks" &&
          !revealedOperations.current.has(operation.id)
        ) {
          revealedOperations.current.add(operation.id);
          surfaceRef.current?.revealBlock(
            `${PROVISIONAL_PREFIX}${operation.id}`,
            operation.anchor.blockId,
          );
        }
      }
    }
  }, [
    source,
    view,
    composed,
    chapterOf,
    openChapter,
    context,
    closeTerm,
    showChapter,
    typography,
    readOnly,
    tracker,
    session.versionId,
    chapterRef,
    moveRef,
    setLoadingChapter,
    surfaceRef,
    windowRef,
  ]);

  return {
    viewRef,
    canGoBack: history.length > 0,
    reportPosition,
    openChapter,
    followLink,
    position,
    captureReturn,
    jump,
    showStep,
    goBack,
    turnPage,
  };
}
