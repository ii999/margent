/** What the reader tells the native window around it, and the commands that window sends back. */

import type { DocumentResponse, OutlineChapter } from "@margent/protocol";
import { useEffect, useRef } from "react";
import { useT } from "../i18n/i18n.js";
import type { LayerSession } from "../layer-session.js";
import { measurements } from "../measurement.js";
import {
  isEditing,
  margent,
  shell,
  type MacChromeState,
  type Preferences,
  type ShellAction,
} from "../shell.js";
import type { PageReport } from "../surface/surface.js";
import { pageLabel } from "./PageControls.js";

type ReaderChromeState = Extract<MacChromeState, { screen: "reader" }>;

/** Publishes the document's navigation state to the desktop or native mobile shell. */
export function usePublishedChrome({
  source,
  chapters,
  chapterId,
  page,
  ready,
  overlayOpen,
  voiceActive,
  preferences,
  readOnly,
  canGoBack,
  detachedCount,
  ruleCount,
  patchCount,
  chatOpen,
  view,
  toolsVisible,
  canSpread,
  twoPage,
  isBook,
  isFileSet,
}: Omit<ReaderChromeState, "screen" | "title" | "authors" | "chapters" | "chapterId"> & {
  source: DocumentResponse["source"] | undefined;
  chapters: readonly OutlineChapter[];
  chapterId: string | undefined;
  page: PageReport | undefined;
  ready: boolean;
  /** Whether something covers the document, so that the shell sets its own controls aside. */
  overlayOpen: boolean;
  voiceActive: boolean;
  preferences: Preferences;
}): void {
  const t = useT();
  const windowsChrome = shell.usesWindowsChrome;
  const iosChrome = shell.usesIOSChrome;
  // The other shells do not take these, so their changes are not worth a message.
  const detailed = windowsChrome || iosChrome;
  const hostPage = detailed && view === "pages" ? page : undefined;
  const hostReady = detailed && ready;
  const hostOverlay = detailed && overlayOpen;
  const hostVoice = windowsChrome && voiceActive;
  const hostPreferences = iosChrome ? preferences : undefined;
  const title = source?.title;
  const authors = source?.authors;
  useEffect(() => {
    const chrome: ReaderChromeState = {
      screen: "reader",
      title: title ?? "",
      authors: authors ?? [],
      chapters: chapters.map((chapter, index) => ({
        id: chapter.id,
        title: chapter.title || t("reader.untitledChapter", { number: index + 1 }),
        ...(chapter.path === undefined ? {} : { path: chapter.path }),
        headings: chapter.headings
          .filter((heading) => heading.level <= 3)
          .map(({ blockId, level, text }) => ({ blockId, level, text })),
      })),
      ...(chapterId !== undefined && { chapterId }),
      readOnly,
      canGoBack,
      detachedCount,
      ruleCount,
      patchCount,
      chatOpen,
      view,
      toolsVisible,
      canSpread,
      twoPage,
      isBook,
      isFileSet,
    };
    if (!windowsChrome && !iosChrome) {
      shell.updateChromeState(chrome);
      return;
    }
    const current = chapters.findIndex((chapter) => chapter.id === chapterId);
    const turning =
      hostPage === undefined || current < 0
        ? undefined
        : {
            label: pageLabel(t, hostPage),
            canTurnBack: !hostPage.first || current > 0,
            canTurnForward: !hostPage.last || current < chapters.length - 1,
          };
    if (windowsChrome) {
      shell.updateWindowsChrome({
        ...chrome,
        voiceActive: hostVoice,
        ready: hostReady,
        overlayOpen: hostOverlay,
        ...(turning && { page: turning }),
      });
    } else {
      shell.updateIOSChrome({
        ...chrome,
        ready: hostReady,
        overlayOpen: hostOverlay,
        preferences: hostPreferences ?? {},
        ...(turning &&
          hostPage && { page: { number: hostPage.number, count: hostPage.count, ...turning } }),
      });
    }
  }, [
    title,
    authors,
    chapters,
    chapterId,
    readOnly,
    canGoBack,
    detachedCount,
    ruleCount,
    patchCount,
    chatOpen,
    view,
    toolsVisible,
    canSpread,
    twoPage,
    isBook,
    isFileSet,
    windowsChrome,
    iosChrome,
    hostPage,
    hostReady,
    hostOverlay,
    hostVoice,
    hostPreferences,
    t,
  ]);
}

/** Handles the commands of native toolbar items, popovers and menus with the latest `handle`. */
export function useShellActions(handle: (action: ShellAction) => void): void {
  const latest = useRef(handle);
  latest.current = handle;
  useEffect(
    () =>
      shell.onAction((action) => {
        latest.current(action);
      }),
    [],
  );
}

/**
 * Answers the window's requests while the document is open: undo, redo, and storing what is
 * pending before the window closes. The position is also stored when the window is hidden.
 */
export function useWindowRequests({
  session,
  readOnly,
  flushPosition,
  closeMeasurement,
  stopVoice,
}: {
  session: LayerSession;
  readOnly: boolean;
  flushPosition: () => Promise<void>;
  closeMeasurement: () => Promise<void> | undefined;
  stopVoice: () => void;
}): void {
  const closing = useRef({ closeMeasurement, stopVoice });
  closing.current = { closeMeasurement, stopVoice };
  useEffect(() => {
    const onHidden = (): void => {
      if (document.visibilityState === "hidden") {
        void flushPosition();
        void measurements.flush();
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    margent.prepareToClose = async () => {
      closing.current.stopVoice();
      await Promise.all([flushPosition(), closing.current.closeMeasurement()]);
    };
    margent.undo = async () => (isEditing() || readOnly ? false : session.undo());
    margent.redo = async () => (isEditing() || readOnly ? false : session.redo());
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      margent.prepareToClose = () => measurements.flush();
      margent.undo = () => Promise.resolve(false);
      margent.redo = () => Promise.resolve(false);
      void flushPosition();
    };
  }, [flushPosition, session, readOnly]);
}
