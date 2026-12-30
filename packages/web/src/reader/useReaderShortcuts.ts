/** The keyboard shortcuts of the reader that no native menu handles. */

import { useEffect, useRef } from "react";
import { isEditing, margent, shell } from "../shell.js";

export interface ReaderShortcuts {
  readonly goBack: () => void;
  readonly stepTextSize: (direction: 1 | -1) => void;
  readonly openPatches: () => void;
  readonly toggleCommands: () => void;
  readonly toggleContents: () => void;
  /** Absent where the document takes no conversations. */
  readonly toggleChat: (() => void) | undefined;
}

/** The keys of the Windows shell. Returns whether the event was one of them. */
function handleWindowsKey(event: KeyboardEvent, shortcuts: ReaderShortcuts): boolean {
  const key = event.key.toLowerCase();
  if (event.altKey && !event.ctrlKey && !event.shiftKey && key === "arrowleft") {
    event.preventDefault();
    if (!event.repeat) shortcuts.goBack();
    return true;
  }
  if (!event.ctrlKey || event.altKey) return false;
  if (key === "+" || key === "=" || key === "-") {
    event.preventDefault();
    shortcuts.stepTextSize(key === "-" ? -1 : 1);
    return true;
  }
  if (event.shiftKey || (key !== "/" && key !== "y")) return false;
  event.preventDefault();
  if (key === "y") void margent.redo();
  else if (!event.repeat) shortcuts.openPatches();
  return true;
}

function handleKey(event: KeyboardEvent, shortcuts: ReaderShortcuts): void {
  if (event.defaultPrevented || event.isComposing) return;
  if (
    shell.usesWindowsChrome &&
    !isEditing() &&
    !document.querySelector('[aria-modal="true"], dialog:modal') &&
    handleWindowsKey(event, shortcuts)
  )
    return;
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === "z" && !isEditing()) {
    event.preventDefault();
    void (event.shiftKey ? margent.redo() : margent.undo());
  } else if (key === "k" && !event.shiftKey) {
    event.preventDefault();
    if (!event.repeat) shortcuts.toggleCommands();
  } else if (key === "o" && event.shiftKey && !isEditing() && !shell.usesNativeChrome) {
    event.preventDefault();
    if (!event.repeat) shortcuts.toggleContents();
  } else if (key === "j" && !event.shiftKey && !isEditing() && shortcuts.toggleChat) {
    event.preventDefault();
    if (!event.repeat) shortcuts.toggleChat();
  }
}

export function useReaderShortcuts(shortcuts: ReaderShortcuts): void {
  const latest = useRef(shortcuts);
  latest.current = shortcuts;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      handleKey(event, latest.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
}
