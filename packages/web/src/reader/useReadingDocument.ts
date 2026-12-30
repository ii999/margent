/**
 * Loads the document and its chapters, opens it at the stored position, and follows its updates
 * and its removal while the window shows it.
 */

import type { DocumentResponse } from "@margent/protocol";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { isSourceRemoved, ServiceError } from "../api.js";
import type { VersionUpdate } from "../App.js";
import type { Connection } from "../connection.js";
import type { LayerSession } from "../layer-session.js";
import { mobileCache, OfflineError, reportCacheIssue } from "../mobile-cache.js";
import { readingLibrary } from "../reading-library.js";
import type { DocumentSurface } from "../surface/surface.js";
import { ChapterWindow, type WindowSource } from "./chapter-window.js";
import type { ReadingPlace } from "./useReadingPlace.js";
import { isSingleChapterScroll } from "./view-mode.js";

export type LoadState = "loading" | "ready" | "notFound" | "failed";

export function useReadingDocument({
  sourceId,
  earlier,
  connection,
  session,
  offline,
  place,
  surfaceRef,
  onUpdated,
  onRemoved,
}: {
  sourceId: string;
  /** An earlier version to show, and the block to open it at. */
  earlier: { readonly versionId: string; readonly blockId?: string } | undefined;
  connection: Connection;
  session: LayerSession;
  offline: boolean;
  place: ReadingPlace;
  surfaceRef: RefObject<DocumentSurface | undefined>;
  /**
   * Called when the source gained a version. The passage at the top has to be stored before the
   * window moves to it, unless `active` says that the window has left the document meanwhile.
   */
  onUpdated: (update: VersionUpdate, active: () => boolean) => void;
  /** Called once when the source is gone, with its title when it was loaded. */
  onRemoved: (title: string | undefined) => void;
}) {
  const earlierVersion = earlier?.versionId;
  const earlierBlock = earlier?.blockId;
  const { chapterRef, moveRef, setLoadingChapter } = place;
  const [document, setDocument] = useState<DocumentResponse>();
  const [source, setSource] = useState<WindowSource>();
  const [state, setState] = useState<LoadState>("loading");
  const [chapterFailures, setChapterFailures] = useState<ReadonlySet<string>>(new Set());
  const [attempt, setAttempt] = useState(0);
  const [removed, setRemoved] = useState(false);
  const windowRef = useRef<ChapterWindow | undefined>(undefined);

  const titleRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    titleRef.current = document?.source.title;
  }, [document]);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const handlers = useRef({ onUpdated, onRemoved });
  handlers.current = { onUpdated, onRemoved };

  const markRemoved = useCallback(() => {
    setRemoved(true);
  }, []);
  useEffect(() => {
    if (removed) handlers.current.onRemoved(titleRef.current);
  }, [removed]);

  const refresh = useCallback(() => {
    void readingLibrary.document(sourceId, earlierVersion).then(
      (response) => {
        if (!response) return;
        if (windowRef.current && windowRef.current.outline.versionId !== response.versionId) {
          setAttempt((value) => value + 1);
          return;
        }
        setDocument(response);
      },
      (error: unknown) => {
        if (isSourceRemoved(error)) setRemoved(true);
      },
    );
  }, [sourceId, earlierVersion]);

  // Load the document and open it at the stored position.
  useEffect(() => {
    const request = { cancelled: false };
    const cancelled = (): boolean => request.cancelled;
    const reconnections = connection.reconnections;
    const reconnected = (): boolean => connection.reconnections !== reconnections;
    const fail = (error: unknown, failure: LoadState): void => {
      if (isSourceRemoved(error)) {
        setRemoved(true);
        return;
      }
      if (cancelled()) return;
      if (reconnected()) setAttempt((value) => value + 1);
      else setState(failure);
    };
    readingLibrary.document(sourceId, earlierVersion).then(
      (response) => {
        if (cancelled()) return;
        if (response === null) {
          fail(undefined, "notFound");
          return;
        }
        titleRef.current = response.source.title;
        if (mobileCache && !earlierVersion && !session.snapshot) {
          void readingLibrary.layer(sourceId, response.versionId).then((layer) => {
            if (!cancelled() && layer) session.restore(response.versionId, layer);
          });
        }
        const first = response.position?.chapterId ?? response.chapters[0]?.id;
        const target =
          earlierBlock === undefined
            ? first
            : (response.chapters.find((chapter) => chapter.blockIds.includes(earlierBlock))?.id ??
              first);
        if (!target) {
          fail(undefined, "failed");
          return;
        }
        surfaceRef.current?.setSingleChapterScroll(isSingleChapterScroll(response.source.kind));
        surfaceRef.current?.setOutline(response.chapters);
        setDocument(response);
        setChapterFailures(new Set());
        const reader = new ChapterWindow(
          response,
          earlierVersion !== undefined,
          (version) => {
            if (cancelled()) return;
            setSource(version);
            setState("ready");
          },
          (id, error) => {
            if (isSourceRemoved(error)) {
              setRemoved(true);
              return;
            }
            if (cancelled()) return;
            if (error instanceof OfflineError && chapterRef.current) {
              moveRef.current = undefined;
              setLoadingChapter(undefined);
              reportCacheIssue("chapter");
              return;
            }
            if (id === target && !chapterRef.current) {
              if (reconnected()) {
                setAttempt((value) => value + 1);
                return;
              }
              setState("failed");
            }
            console.warn("Could not load a reading chapter", id, error);
            setChapterFailures((previous) => new Set([...previous, id]));
          },
          (id) => {
            setChapterFailures((previous) => {
              if (!previous.has(id)) return previous;
              const next = new Set(previous);
              next.delete(id);
              return next;
            });
          },
        );
        windowRef.current = reader;
        const position =
          earlierBlock !== undefined ? { blockId: earlierBlock, offset: 0 } : response.position;
        moveRef.current = {
          id: target,
          ...(position && { position }),
          flash: earlierBlock !== undefined,
          restorePassage: earlierBlock === undefined && response.position !== undefined,
          startOfBook: earlierVersion === undefined && !position,
        };
        setLoadingChapter(target);
        void reader.focus(target);
        reader.prefetch(target);
        window.document.title = response.source.title;
        if (reconnected()) refresh();
      },
      (error: unknown) => {
        fail(error, error instanceof ServiceError && error.status === 404 ? "notFound" : "failed");
      },
    );
    return () => {
      request.cancelled = true;
      windowRef.current?.close();
      windowRef.current = undefined;
    };
  }, [
    sourceId,
    attempt,
    connection,
    refresh,
    earlierVersion,
    earlierBlock,
    session,
    chapterRef,
    moveRef,
    setLoadingChapter,
    surfaceRef,
  ]);

  useEffect(() => {
    if (offline || !chapterRef.current) return;
    windowRef.current?.prefetch(chapterRef.current);
  }, [offline, chapterRef]);

  useEffect(() => {
    let active = true;
    const unlisten = connection.onMessage((message) => {
      if (message.type === "sourceRemoved" && message.sourceId === sourceId) {
        setRemoved(true);
      } else if (
        message.type === "sourceUpdated" &&
        message.sourceId === sourceId &&
        earlierVersion === undefined
      ) {
        handlers.current.onUpdated(
          {
            sourceId,
            reanchored: message.reanchored,
            detached: message.detached,
            rulesLeft: message.rulesLeft,
          },
          () => active,
        );
      } else if (
        message.type === "hello" &&
        (stateRef.current === "failed" || stateRef.current === "notFound")
      ) {
        setAttempt((value) => value + 1);
      } else if (
        message.type === "libraryChanged" ||
        (message.type === "hello" && titleRef.current !== undefined)
      ) {
        refresh();
      }
    });
    return () => {
      active = false;
      unlisten();
    };
  }, [connection, sourceId, refresh, earlierVersion]);

  return { document, source, state, chapterFailures, windowRef, markRemoved };
}
