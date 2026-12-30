/**
 * The native shell's services to the web core: file and folder selection, the device's
 * preferences, opening outside addresses in the reader's browser, the native settings/credentials
 * window, native window chrome synchronization, the newer release that the shell's update check
 * found, and saving an exported file where the reader chooses.
 *
 * The shell answers messages on the `margent` script message handler. Outside the shell, as when
 * the web core is opened in a browser during development or in Playwright tests, file selection is
 * unavailable, only voice preferences persist across reloads, outside addresses open in a new tab,
 * no update is found, native chrome is off so the web core renders its own Liquid Glass chrome,
 * and an exported file is downloaded.
 */

import { cacheWrite, mobileCache, savedPreferences } from "./mobile-cache.js";
import { voicePreferences, type VoicePreferences } from "./voice-preferences.js";
import {
  parseShellAction,
  type MacChromeState,
  type MobileChromeMessage,
  type MobileChromeState,
  type NativeMenuItem,
  type PhoneRequest,
  type PhoneSettingsReply,
  type Preferences,
  type SettingsTab,
  type ShellAction,
  type ShellCommand,
  type Update,
  type WindowsChromeState,
} from "@margent/protocol";

export type {
  AccentColor,
  AgentColor,
  ColorPreset,
  ComputerSettingsSection,
  ContentWidthPreset,
  FolioTab,
  FontFamily,
  Language,
  LanguageChoice,
  LetterSpacingPreset,
  LibraryFilter,
  LibraryLayout,
  LibrarySize,
  LibrarySort,
  LineHeightPreset,
  MacChromeState,
  NativeMenuItem,
  PageTurnAnimation,
  ParagraphSpacingPreset,
  PhoneRequest,
  PhoneSettingsReply,
  Preferences,
  SettingsTab,
  ShellAction,
  TextAlignPreset,
  Theme,
  Update,
} from "@margent/protocol";

interface MessageHandler {
  postMessage(message: ShellCommand): Promise<unknown>;
}

export interface MobileHost {
  postMessage(
    event: "authorize" | "offline" | "cached" | "live" | "revoked" | "computers",
  ): Promise<boolean>;
  openExternal?(url: string): void;
  copyText?(text: string): void;
}

export interface NativeVoiceBridge {
  postMessage(
    message:
      | { id: string; command: "start" | "stop" | "cut" }
      | { id: string; command: "mute"; muted: boolean }
      | { id: string; command: "play"; data: string; sequence: number },
  ): Promise<unknown>;
}

interface MobileChromeHandler {
  postMessage(message: MobileChromeMessage): unknown;
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        margent?: MessageHandler;
        margentConnection?: MobileHost;
        margentIOS?: MobileChromeHandler;
        margentVoice?: NativeVoiceBridge;
      };
    };
    margentVoiceInput?: (
      id: string,
      kind: "audio" | "played" | "route" | "failed",
      data: string | number,
    ) => void;
    /** Installed at document start by the Android WebView host. */
    __margentMobile?: MobileHost;
    /** Installed at document start by mobile hosts with native floating chrome. */
    __margentMobileChrome?: MobileChromeHandler;
    /** Initial device preferences (such as OS accent colors) seeded by a mobile shell. */
    __margentInitialPreferences?: Preferences;
    /** Installed at document start by the Windows WebView2 host. */
    __margentWindows?: MessageHandler;
    /** Injected at document start by the macOS shell when native toolbar chrome is active. */
    __margentNativeChrome?: boolean;
    /** Injected at document start by the iOS 26+ shell when native Liquid Glass chrome is active. */
    __margentIOSChrome?: boolean;
    /** Injected at document start by the Android shell when native Compose chrome is active. */
    __margentAndroidChrome?: boolean;
    /** Mobile hinge clearance. Android also reports the area with temporary sheets dismissed. */
    __margentReadingArea?:
      { width: number; height: number; hingeGap: number } | { hingeGap: number };
    /** Injected at document start by the macOS shell when native trackpad/wheel paging is active. */
    __margentNativeWheel?: boolean;
    /** Called by the shell before the application quits or the service stops. */
    margent?: typeof margent;
  }
}

const actionListeners = new Set<(action: ShellAction) => void>();

export const margent = {
  prepareToClose: (): Promise<void> => Promise.resolve(),
  preferencesChanged: (preferences: Preferences): void => {
    memoryPreferences = { ...memoryPreferences, ...preferences };
  },
  /** Called by native mobile chrome sheets to apply reading or library display preferences. */
  applyPreferences: (preferences: Preferences): void => {
    memoryPreferences = { ...memoryPreferences, ...preferences };
  },
  undo: (): Promise<boolean> => Promise.resolve(false),
  redo: (): Promise<boolean> => Promise.resolve(false),
  /** Called by the shell when the newer release to show changes. */
  updateChanged: (update: unknown): void => {
    for (const listener of updateListeners) listener(updateOf(update));
  },
  subscriptionWarningsChanged: (providers: unknown): void => {
    if (!shell.usesWindowsChrome || !Array.isArray(providers)) return;
    subscriptionWarnings = new Set(
      providers.filter((id): id is string => typeof id === "string" && id.startsWith("plan-")),
    );
    for (const listener of subscriptionWarningListeners) listener();
  },
  /** Called by the shell when a native toolbar item, popover, or menu invokes a web action. */
  dispatchAction: (action: unknown): void => {
    const parsed = shellAction(action);
    if (parsed === null) return;
    for (const listener of actionListeners) listener(parsed);
  },
  /**
   * Called by the iOS shell when its floating bars move into space the system reserves beside or
   * above the page, or when folding the display changes the gap between pages.
   */
  setBarsReserved: (reserved: boolean, hingeGap = 0): void => {
    if ((window.__margentReadingArea?.hingeGap ?? 0) !== hingeGap) {
      window.__margentReadingArea = { hingeGap };
      window.dispatchEvent(new Event("margent-reading-area"));
    }
    if (shell.barsReserved === reserved) return;
    document.documentElement.toggleAttribute("data-ios-bars-reserved", reserved);
    for (const listener of barsReservedListeners) listener();
  },
  /**
   * Called by the shell right before it loads the web core of a restarted service, whose address
   * differs: the measurement events this page has not sent, as JSON, which the shell hands to
   * the next page (`shell.takeMeasurements`). The page records no measurement afterwards.
   */
  unsentMeasurements: (): string | null => null,
};

const barsReservedListeners = new Set<() => void>();
const updateListeners = new Set<(update: Update | null) => void>();
let subscriptionWarnings = new Set<string>();
const subscriptionWarningListeners = new Set<() => void>();

export function isEditing(): boolean {
  const active = document.activeElement;
  return (
    active instanceof HTMLElement &&
    (active.isContentEditable ||
      active.matches("input, textarea, select") ||
      active.closest('[role="textbox"]') !== null)
  );
}

export function mobileHost(): MobileHost | undefined {
  if (typeof window === "undefined") return undefined;
  return window.__margentMobile ?? window.webkit?.messageHandlers?.margentConnection;
}

function mobileChromeHandler(): MobileChromeHandler | undefined {
  if (typeof window === "undefined") return undefined;
  if (window.__margentMobileChrome !== undefined) return window.__margentMobileChrome;
  if (window.__margentIOSChrome === true) return window.webkit?.messageHandlers?.margentIOS;
  return undefined;
}

function handler(): MessageHandler | undefined {
  return window.webkit?.messageHandlers?.margent ?? window.__margentWindows;
}

function restoredPreferences(preferences: Preferences): Preferences {
  const { voiceModel, voiceSpeaker, voiceAuthorized, ...rest } = preferences;
  return { ...rest, ...voicePreferences({ voiceModel, voiceSpeaker, voiceAuthorized }) };
}

// Native readers persist device preferences in the shell or the paired computer's local cache.
const browserVoiceKey = "margent.voice";
function browserVoicePreferences(): VoicePreferences {
  try {
    const value = window.localStorage.getItem(browserVoiceKey);
    return value ? voicePreferences(JSON.parse(value)) : {};
  } catch {
    console.warn("Could not load voice preferences in this browser.");
    return {};
  }
}

let memoryPreferences: Preferences = {};
let sentReaderReady = false;

export const shell = {
  get isMobileClient(): boolean {
    return mobileHost() !== undefined;
  },
  /** Opens the mobile shell's list of paired computers, where the reader switches or pairs. */
  showComputers(): void {
    void mobileHost()?.postMessage("computers");
  },
  async phoneSettings(request: PhoneRequest): Promise<PhoneSettingsReply | null> {
    const reply = await window.__margentWindows?.postMessage({
      command: "phoneSettings",
      ...request,
    });
    return reply && typeof reply === "object" && "status" in reply
      ? (reply as PhoneSettingsReply)
      : null;
  },
  /** Whether the host renders native macOS window chrome (NSToolbar + NSPopover + Settings). */
  get usesNativeChrome(): boolean {
    return handler() !== undefined && window.__margentNativeChrome === true;
  },

  /** Whether the host renders native mobile floating toolbars and sheets (iOS 26+ or Android). */
  get usesIOSChrome(): boolean {
    return mobileChromeHandler() !== undefined;
  },

  /** Whether the iOS shell's floating bars stay clear of the page; see `margent.setBarsReserved`. */
  get barsReserved(): boolean {
    return document.documentElement.hasAttribute("data-ios-bars-reserved");
  },
  onBarsReservedChange(listener: () => void): () => void {
    barsReservedListeners.add(listener);
    return () => {
      barsReservedListeners.delete(listener);
    };
  },

  /** Whether the host is the Android WebView shell. */
  get usesAndroidChrome(): boolean {
    return typeof window !== "undefined" && window.__margentAndroidChrome === true;
  },

  /** Copies plain text to the device clipboard through the native bridge or Web Clipboard API. */
  async copyText(text: string): Promise<boolean> {
    if (text.length === 0) return false;
    const host = mobileHost();
    if (host?.copyText !== undefined) {
      host.copyText(text);
      return true;
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },

  get usesWindowsChrome(): boolean {
    return window.__margentWindows !== undefined;
  },

  /** Whether the host translates native macOS trackpad/wheel gestures into `turnPage` actions. */
  get usesNativeWheel(): boolean {
    return handler() !== undefined && window.__margentNativeWheel === true;
  },

  /** Whether the shell can select files and folders for import. */
  get canChooseFiles(): boolean {
    return handler() !== undefined;
  },
  /** Tell the Windows window it can reveal the reader after appearance has been applied. */
  readerReady(): void {
    const windows = window.__margentWindows;
    if (windows !== undefined && !sentReaderReady) {
      sentReaderReady = true;
      void windows.postMessage({ command: "readerReady" });
    }
  },

  /** Asks the reader for files to import. Resolves to no paths when the reader cancels. */
  async chooseFiles(): Promise<string[]> {
    return paths(await handler()?.postMessage({ command: "chooseFiles" }));
  },

  async chooseFolder(): Promise<string[]> {
    return paths(await handler()?.postMessage({ command: "chooseFolder" }));
  },

  async revealLibrary(): Promise<boolean> {
    return (await window.__margentWindows?.postMessage({ command: "revealLibrary" })) === true;
  },

  async preferences(): Promise<Preferences> {
    const native = handler();
    if (native === undefined) {
      const seeded =
        typeof window === "undefined" ? {} : (window.__margentInitialPreferences ?? {});
      // Keep the first page turn in sync with Android's native Appearance default.
      const saved = mobileCache
        ? await savedPreferences()
        : typeof window !== "undefined" && !shell.isMobileClient
          ? browserVoicePreferences()
          : {};
      memoryPreferences = restoredPreferences({
        ...(shell.usesAndroidChrome ? { pageTurnAnimation: "slide" as const } : {}),
        ...saved,
        ...seeded,
        ...memoryPreferences,
      });
      return memoryPreferences;
    }
    const value = await native.postMessage({ command: "getPreferences" });
    return typeof value === "object" && value !== null ? restoredPreferences(value) : {};
  },

  async setPreferences(preferences: Preferences): Promise<void> {
    const native = handler();
    if (native === undefined) {
      memoryPreferences = { ...memoryPreferences, ...preferences };
      if (mobileCache) await cacheWrite("preferences", memoryPreferences);
      else if (
        !shell.isMobileClient &&
        ("voiceModel" in preferences ||
          "voiceSpeaker" in preferences ||
          "voiceAuthorized" in preferences)
      ) {
        try {
          window.localStorage.setItem(
            browserVoiceKey,
            JSON.stringify(voicePreferences(memoryPreferences)),
          );
        } catch {
          console.warn(
            "This browser could not save voice preferences. Changes will last until this page closes.",
          );
        }
      }
      return;
    }
    await native.postMessage({ command: "setPreferences", preferences });
  },

  /** Whether the shell has a window for model credentials. */
  get canOpenCredentials(): boolean {
    return handler() !== undefined;
  },

  subscriptionWarnings: (): ReadonlySet<string> => subscriptionWarnings,

  onSubscriptionWarnings: (listener: () => void): (() => void) => {
    subscriptionWarningListeners.add(listener);
    return () => {
      subscriptionWarningListeners.delete(listener);
    };
  },

  /** Opens the shell's window for model credentials, with the form for `provider` when given. */
  openCredentials(provider?: string): void {
    void handler()?.postMessage({
      command: "openCredentials",
      ...(provider === undefined ? {} : { provider }),
    });
  },

  /**
   * Opens the native Settings window when native chrome is active and returns true; otherwise
   * returns false so the web core opens its own Settings dialog.
   */
  openSettings(tab?: SettingsTab): boolean {
    if (!this.usesNativeChrome) return false;
    void handler()?.postMessage({
      command: "openSettings",
      ...(tab === undefined ? {} : { tab }),
    });
    return true;
  },

  /** Pushes current library or reader toolbar state to the native macOS shell. */
  updateChromeState(state: MacChromeState): void {
    if (!this.usesNativeChrome) return;
    void handler()?.postMessage({ command: "updateChromeState", state });
  },

  updateWindowsChrome(state: WindowsChromeState): void {
    void window.__margentWindows?.postMessage({ command: "updateWindowsChrome", state });
  },

  /** Pushes current library or reader state and active preferences to native mobile chrome. */
  updateIOSChrome(state: MobileChromeState): void {
    const host = mobileChromeHandler();
    if (!host) return;
    void host.postMessage(shell.usesAndroidChrome ? state : { ...state, settingsSections: true });
  },

  showIOSSettings(): void {
    void mobileChromeHandler()?.postMessage({ event: "showSettings" });
  },

  /** Toggles native mobile reader toolbars when the reader taps neutral prose. */
  toggleIOSReaderChrome(): void {
    void mobileChromeHandler()?.postMessage({ event: "toggleReaderChrome" });
  },

  /** Hides native mobile reader toolbars when scrolling or turning pages on the canvas. */
  hideIOSReaderChrome(): void {
    void mobileChromeHandler()?.postMessage({ event: "hideReaderChrome" });
  },

  windowsFullScreen(exitOnly: boolean): void {
    void window.__margentWindows?.postMessage({ command: "windowsFullScreen", exitOnly });
  },

  windowsCommand(action: "newWindow" | "closeWindow" | "quit"): void {
    void window.__margentWindows?.postMessage({ command: "windowCommand", action });
  },

  toggleWindowsContents(): void {
    void window.__margentWindows?.postMessage({ command: "toggleWindowsContents" });
  },

  /** Subscribes to commands sent from native macOS toolbar items, popovers, or menus. */
  onAction(listener: (action: ShellAction) => void): () => void {
    actionListeners.add(listener);
    return () => {
      actionListeners.delete(listener);
    };
  },

  /**
   * Shows a native context menu anchored at viewport coordinates `(x, y)` when native chrome is
   * active, resolving to the chosen item ID or `null` when dismissed.
   */
  async showContextMenu(
    items: readonly NativeMenuItem[],
    x: number,
    y: number,
  ): Promise<string | null> {
    if (!this.usesNativeChrome) return null;
    const choice = await handler()?.postMessage({ command: "showContextMenu", items, x, y });
    return typeof choice === "string" ? choice : null;
  },

  /**
   * Shows a native destructive confirmation sheet when native chrome is active. Resolves to
   * `true` when confirmed, `false` when cancelled, or `null` when native confirmation is unused.
   */
  async confirmDestructive(options: {
    readonly title: string;
    readonly message: string;
    readonly confirmLabel: string;
    readonly cancelLabel: string;
  }): Promise<boolean | null> {
    if (!this.usesNativeChrome) return null;
    try {
      const confirmed = await handler()?.postMessage({
        command: "confirmDestructive",
        ...options,
      });
      return confirmed === true;
    } catch {
      return null;
    }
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
      const url = URL.createObjectURL(
        new Blob([contents], {
          type: name.endsWith(".md") ? "text/markdown;charset=utf-8" : "application/json",
        }),
      );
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
    const mobile = mobileHost();
    if (mobile?.openExternal !== undefined) {
      mobile.openExternal(url);
      return;
    }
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

/** Only the Windows application lists paired phones in the settings that the web core draws. */
function shellAction(value: unknown): ShellAction | null {
  const action = parseShellAction(value);
  if (action?.type === "openFind" && action.query !== undefined) {
    return { ...action, query: action.query.trim() };
  }
  return action?.type === "openLibrarySettings" &&
    action.section === "phones" &&
    !shell.usesWindowsChrome
    ? { type: action.type }
    : action;
}
