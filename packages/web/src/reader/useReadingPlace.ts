/** Where the window is in the document, which loading, navigation and saving the position share. */

import { useRef, useState, type RefObject } from "react";
import type { ViewPosition } from "../surface/surface.js";

/** A move to a chapter whose text is not on display yet. */
export interface PendingMove {
  id: string;
  position?: ViewPosition;
  flash: boolean;
  restorePassage?: boolean;
  startOfBook?: boolean;
  after?: () => void;
  turnDirection?: 1 | -1;
}

export interface ReadingPlace {
  /** The chapter on display, for rendering, and `chapterRef` for events between renders. */
  readonly chapterId: string | undefined;
  readonly setChapterId: (id: string) => void;
  readonly chapterRef: RefObject<string | undefined>;
  /** The version on the surface. */
  readonly versionRef: RefObject<string | undefined>;
  readonly moveRef: RefObject<PendingMove | undefined>;
  /** The chapter a pending move waits for, which the window names to the reader. */
  readonly loadingChapter: string | undefined;
  readonly setLoadingChapter: (id: string | undefined) => void;
}

export function useReadingPlace(): ReadingPlace {
  const [chapterId, setChapterId] = useState<string>();
  const [loadingChapter, setLoadingChapter] = useState<string>();
  const chapterRef = useRef<string | undefined>(undefined);
  const versionRef = useRef<string | undefined>(undefined);
  const moveRef = useRef<PendingMove | undefined>(undefined);
  return {
    chapterId,
    setChapterId,
    chapterRef,
    versionRef,
    moveRef,
    loadingChapter,
    setLoadingChapter,
  };
}
