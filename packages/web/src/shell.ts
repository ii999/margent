/**
 * The native shell's services to the web core: file and folder selection, the device's
 * preferences, opening outside addresses in the reader's browser, the window in which the
 * reader adds model credentials, which the web core never sees, the newer release that the
 * shell's update check found, and saving an exported file where the reader chooses.
 *
 * The shell answers messages on the `interleaf` script message handler. Outside the shell, as when
 * the web core is opened in a browser during development, file selection is unavailable,
 * preferences last until the page is reloaded, outside addresses open in a new tab, no update is
 * found, and an exported file is downloaded.
 */

export type Language = "en" | "zh-Hans";
/** A chosen interface language, or `system` to follow the languages the system prefers. */
export type LanguageChoice = Language | "system";
export type Theme = "light" | "sepia" | "dark";

/** Preferences of this device. An absent value follows the default. */
export interface Preferences {
  readonly language?: LanguageChoice;
  readonly theme?: Theme;
  /** The text size of documents in CSS pixels. */
  readonly textSize?: number;
  readonly insertedBlockStyle?: "rule" | "sheet" | "indented";
  readonly marginNoteStyle?: "rule" | "card" | "plain";
  /** The form in which documents are read: scrolling, or one page at a time. */
  readonly view?: "scroll" | "pages";
  /** Whether the application checks for a newer release; on unless the reader switched it off. */
  readonly updateCheck?: boolean;
  /** Whether the reader closed the welcome panel of the library. */
  readonly welcomeClosed?: boolean;
}

/** A published release newer than the running application. */
export interface Update {
  readonly version: string;
  readonly current: string;
  /** The release's page, which opens in the reader's browser. */
  readonly url: string;
}

type Command =
  | { readonly command: "chooseFiles" }
  | { readonly command: "chooseFolder" }
  | { readonly command: "getPreferences" }
  | { readonly command: "setPreferences"; readonly preferences: Preferences }
  | { readonly command: "openExternal"; readonly url: string }
  | { readonly command: "openCredentials"; readonly provider?: string }
  | { readonly command: "getUpdate" }
  | { readonly command: "dismissUpdate"; readonly version: string }
  | { readonly command: "saveFile"; readonly name: string; readonly contents: string }
  | { readonly command: "takeMeasurements" };

interface MessageHandler {
  postMessage(message: Command): Promise<unknown>;
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: { interleaf?: MessageHandler } };
    /** Called by the shell before the application quits or the service stops. */
    interleaf?: typeof interleaf;
  }
}

export const interleaf = {
  prepareToClose: (): Promise<void> => Promise.resolve(),
  preferencesChanged: (preferences: Preferences): void => {
    memoryPreferences = { ...memoryPreferences, ...preferences };
  },
  undo: (): Promise<boolean> => Promise.resolve(false),
  redo: (): Promise<boolean> => Promise.resolve(false),
  /** Called by the shell when the newer release to show changes. */
  updateChanged: (update: unknown): void => {
    for (const listener of updateListeners) listener(updateOf(update));
  },
  /**
   * Called by the shell right before it loads the web core of a restarted service, whose address
   * differs: the measurement events this page has not sent, as JSON, which the shell hands to
   * the next page (`shell.takeMeasurements`). The page records no measurement afterwards.
   */
  unsentMeasurements: (): string | null => null,
};

const updateListeners = new Set<(update: Update | null) => void>();

export function isEditing(): boolean {
  const active = document.activeElement;
  return (
    active instanceof HTMLElement &&
    (active.isContentEditable ||
      active.matches("input, textarea, select") ||
      active.closest('[role="textbox"]') !== null)
  );
}

function handler(): MessageHandler | undefined {
  return window.webkit?.messageHandlers?.interleaf;
}

let memoryPreferences: Preferences = {};

export const shell = {
  /** Whether the shell can select files and folders for import. */
  get canChooseFiles(): boolean {
    return handler() !== undefined;
  },

  /** Asks the reader for files to import. Resolves to no paths when the reader cancels. */
  async chooseFiles(): Promise<string[]> {
    return paths(await handler()?.postMessage({ command: "chooseFiles" }));
  },

  async chooseFolder(): Promise<string[]> {
    return paths(await handler()?.postMessage({ command: "chooseFolder" }));
  },

  async preferences(): Promise<Preferences> {
    const native = handler();
    if (native === undefined) {
      return memoryPreferences;
    }
    const value = await native.postMessage({ command: "getPreferences" });
    return typeof value === "object" && value !== null ? value : {};
  },

  async setPreferences(preferences: Preferences): Promise<void> {
    const native = handler();
    if (native === undefined) {
      memoryPreferences = { ...memoryPreferences, ...preferences };
      return;
    }
    await native.postMessage({ command: "setPreferences", preferences });
  },

  /** Whether the shell has a window for model credentials. */
  get canOpenCredentials(): boolean {
    return handler() !== undefined;
  },

  /** Opens the shell's window for model credentials, with the form for `provider` when given. */
  openCredentials(provider?: string): void {
    void handler()?.postMessage({
      command: "openCredentials",
      ...(provider === undefined ? {} : { provider }),
    });
  },

  /** The newer release that the shell's update check found and the reader has not dismissed. */
  async update(): Promise<Update | null> {
    return updateOf(await handler()?.postMessage({ command: "getUpdate" }));
  },

  /** Calls `listener` whenever the newer release to show changes; returns the unsubscriber. */
  onUpdate(listener: (update: Update | null) => void): () => void {
    updateListeners.add(listener);
    return () => {
      updateListeners.delete(listener);
    };
  },

  /** Hides the notice of `version` until a newer release appears. */
  dismissUpdate(version: string): void {
    void handler()?.postMessage({ command: "dismissUpdate", version });
  },

  /**
   * Saves `contents` as a file that the reader places in a save panel, with `name` suggested.
   * Resolves to whether the file was saved; the reader may cancel.
   */
  async saveFile(name: string, contents: string): Promise<boolean> {
    const native = handler();
    if (native === undefined) {
      const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      URL.revokeObjectURL(url);
      return true;
    }
    return (await native.postMessage({ command: "saveFile", name, contents })) === true;
  },

  /** Whether the shell carries unsent measurement events from one page of the web core to the next. */
  get carriesMeasurements(): boolean {
    return handler() !== undefined;
  },

  /** The measurement events, as JSON, that the page before this one left unsent, or null. */
  async takeMeasurements(): Promise<string | null> {
    const kept = await handler()?.postMessage({ command: "takeMeasurements" });
    return typeof kept === "string" ? kept : null;
  },

  /** Opens an http, https, or mailto address in the reader's browser or mail application. */
  openExternal(url: string): void {
    const native = handler();
    if (native === undefined) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    void native.postMessage({ command: "openExternal", url });
  },
};

function updateOf(value: unknown): Update | null {
  if (typeof value !== "object" || value === null) return null;
  const { version, current, url } = value as Record<string, unknown>;
  return typeof version === "string" && typeof current === "string" && typeof url === "string"
    ? { version, current, url }
    : null;
}

function paths(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}
