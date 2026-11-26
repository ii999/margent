/**
 * The native shell's services to the web core: file and folder selection, the device's
 * preferences, opening outside addresses in the reader's browser, and the window in which the
 * reader adds model credentials, which the web core never sees.
 *
 * The shell answers messages on the `interleaf` script message handler. Outside the shell, as when
 * the web core is opened in a browser during development, file selection is unavailable,
 * preferences last until the page is reloaded, and outside addresses open in a new tab.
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
}

type Command =
  | { readonly command: "chooseFiles" }
  | { readonly command: "chooseFolder" }
  | { readonly command: "getPreferences" }
  | { readonly command: "setPreferences"; readonly preferences: Preferences }
  | { readonly command: "openExternal"; readonly url: string }
  | { readonly command: "openCredentials"; readonly provider?: string };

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
};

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

function paths(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}
