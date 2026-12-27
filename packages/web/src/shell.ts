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
import type { MobileEndpoint, MobileHostStatus } from "@margent/protocol";

export type Language = "en" | "zh-Hans";
/** A chosen interface language, or `system` to follow the languages the system prefers. */
export type LanguageChoice = Language | "system";
export type Theme = "light" | "sepia" | "dark" | "oled";
export type ColorPreset = "teal" | "cobalt" | "forest" | "indigo" | "plum" | "graphite";
/** Interface accent color: follow the OS accent color or pick a curated ink palette. */
export type AccentColor = "system" | ColorPreset;
/** Agent annotation color: follow the interface accent color or pick an independent palette. */
export type AgentColor = "match" | ColorPreset;
/** Resolved sRGB hex strings of the OS accent color for light and dark appearances. */
export interface SystemAccentColors {
  readonly light: string;
  readonly dark: string;
}
export type FolioTab = "study" | "plan" | "patches" | "detached" | "rules" | "versions";
export type SettingsTab = "general" | "phones" | "models" | "memory" | "safety" | "insights";
export type LibraryFilter = "all" | "books" | "docs" | "own";
export type LibraryLayout = "grid" | "list";
export type LibrarySize = "small" | "medium" | "large";
export type LibrarySort = "recent" | "title" | "author";
/** Curated reading typeface families (named fonts for accurate Pretext and WebKit layout). */
export type FontFamily = "serif" | "charter" | "sans" | "kai" | "mono";
/** Line-height presets for document body text. */
export type LineHeightPreset = "compact" | "standard" | "relaxed" | "loose";
/** Vertical spacing between blocks and paragraphs. */
export type ParagraphSpacingPreset = "tight" | "standard" | "wide";
/** Character tracking presets for document body text. */
export type LetterSpacingPreset = "normal" | "relaxed" | "wide";
/** Maximum reading column width presets. */
export type ContentWidthPreset = "narrow" | "standard" | "wide";
/** Paragraph alignment for source prose. */
export type TextAlignPreset = "start" | "justify";
/** Optional transition animation played when turning pages in paginated mode. */
export type PageTurnAnimation = "none" | "fade" | "slide" | "cover";

/** Preferences of this device. An absent value follows the default. */
export interface Preferences extends VoicePreferences {
  readonly language?: LanguageChoice;
  readonly theme?: Theme;
  /** Interface accent color for prominent actions, switches, selection rings, and focus indicators. */
  readonly accent?: AccentColor;
  /** Independent color for agent annotations, margin notes, glosses, and chat messages. */
  readonly agentColor?: AgentColor;
  /** Read-only OS accent colors supplied by the native shell when `accent` is `"system"`. */
  readonly systemAccent?: SystemAccentColors;
  /** Reading typeface family for normalized documents. */
  readonly fontFamily?: FontFamily;
  /** The text size of documents in CSS pixels. */
  readonly textSize?: number;
  /** Line-height preset for document prose. */
  readonly lineHeight?: LineHeightPreset;
  /** Paragraph and block spacing preset. */
  readonly paragraphSpacing?: ParagraphSpacingPreset;
  /** Character spacing preset for document prose. */
  readonly letterSpacing?: LetterSpacingPreset;
  /** Reading column width preset. */
  readonly contentWidth?: ContentWidthPreset;
  /** Body paragraph alignment for source prose. */
  readonly textAlign?: TextAlignPreset;
  readonly insertedBlockStyle?: "rule" | "sheet" | "indented";
  readonly marginNoteStyle?: "rule" | "card" | "plain";
  /** The form in which books are read. */
  readonly view?: "scroll" | "pages";
  /** Use a pair of pages when the reading area has room for both. */
  readonly twoPage?: boolean;
  /** Transition style when turning pages in paginated view. */
  readonly pageTurnAnimation?: PageTurnAnimation;
  /** How items in the library are arranged: cover grid or list rows. */
  readonly libraryLayout?: LibraryLayout;
  /** Visual size of each item in the library grid or list. */
  readonly librarySize?: LibrarySize;
  /** Ordering of items in the library. */
  readonly librarySort?: LibrarySort;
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

export interface ChromeHeading {
  readonly blockId: string;
  readonly level: number;
  readonly text: string;
}

export interface ChromeChapter {
  readonly id: string;
  readonly title: string;
  readonly path?: string;
  readonly headings: readonly ChromeHeading[];
}

/** State pushed to the native macOS toolbar and popovers whenever the web core updates. */
export type ChromeState =
  | {
      readonly screen: "library";
      readonly filter: LibraryFilter;
      readonly search: string;
      readonly totalCount: number;
    }
  | {
      readonly screen: "reader";
      readonly title: string;
      readonly authors: readonly string[];
      readonly chapters: readonly ChromeChapter[];
      readonly chapterId: string | undefined;
      readonly readOnly: boolean;
      readonly canGoBack: boolean;
      readonly detachedCount: number;
      readonly ruleCount: number;
      readonly patchCount: number;
      readonly chatOpen: boolean;
      readonly view: "scroll" | "pages";
      readonly toolsVisible: boolean;
      readonly canSpread: boolean;
      readonly twoPage: boolean;
      readonly isBook: boolean;
      readonly isFileSet: boolean;
    };

export interface WindowsLibraryState {
  readonly screen: "library";
  readonly showSetup: boolean;
  readonly showWebDialog: boolean;
  readonly settingsOpen: boolean;
  readonly filter: LibraryFilter;
  readonly search: string;
  readonly layout: LibraryLayout;
  readonly size: LibrarySize;
  readonly sort: LibrarySort;
  readonly rows: readonly {
    readonly id: string;
    readonly title: string;
    readonly detail: string;
    readonly kindLabel: string;
    readonly coverColor: string;
    readonly coverPath?: string;
  }[];
  readonly message: string;
  readonly emptyLibrary: boolean;
  readonly canRetry: boolean;
  readonly notices: readonly {
    readonly id: number;
    readonly text: string;
    readonly canDismiss: boolean;
  }[];
}

type WindowsReaderState = Extract<ChromeState, { screen: "reader" }> & {
  readonly voiceActive: boolean;
  readonly ready: boolean;
  readonly overlayOpen?: boolean;
  readonly page?: {
    readonly label: string;
    readonly canTurnBack: boolean;
    readonly canTurnForward: boolean;
  };
};

export interface IOSLibraryState {
  readonly screen: "library";
  readonly filter: LibraryFilter;
  readonly search: string;
  readonly totalCount: number;
  readonly overlayOpen: boolean;
  readonly preferences: Preferences;
}

export type IOSReaderState = Extract<ChromeState, { screen: "reader" }> & {
  readonly ready: boolean;
  readonly overlayOpen: boolean;
  readonly preferences: Preferences;
  readonly page?: {
    readonly number: number;
    readonly count: number;
    readonly label: string;
    readonly canTurnBack: boolean;
    readonly canTurnForward: boolean;
  };
};

export type IOSChromeState = IOSLibraryState | IOSReaderState;

export type ComputerSettingsSection = Extract<
  SettingsTab,
  "phones" | "models" | "memory" | "safety" | "insights"
>;

export type IOSChromeMessage =
  | (IOSChromeState & { readonly settingsSections?: boolean })
  | { readonly event: "showSettings" }
  | { readonly event: "toggleReaderChrome" }
  | { readonly event: "hideReaderChrome" };

/** Commands sent from a desktop toolbar, popover, or menu to the web core. */
export type ShellAction =
  | { readonly type: "navigateLibrary" }
  | { readonly type: "openSource"; readonly sourceId: string }
  | { readonly type: "showSourceDetails"; readonly sourceId: string }
  | { readonly type: "openLibrarySettings"; readonly section?: ComputerSettingsSection }
  | { readonly type: "dismissLibraryPane" }
  | { readonly type: "refreshLibrary" }
  | { readonly type: "dismissImport"; readonly id: number }
  | { readonly type: "importAddress"; readonly url: string }
  | { readonly type: "openChapter"; readonly chapterId: string; readonly blockId?: string }
  | { readonly type: "goBack" }
  | { readonly type: "openFolio"; readonly tab: FolioTab }
  | { readonly type: "toggleChat" }
  | { readonly type: "toggleVoice" }
  | { readonly type: "stopVoice" }
  | { readonly type: "toggleReaderTools" }
  | { readonly type: "readerToolsVisibility"; readonly visible: boolean }
  | { readonly type: "toggleSpread" }
  | { readonly type: "openCommandPalette" }
  | { readonly type: "openFind"; readonly query?: string }
  | { readonly type: "stepTextSize"; readonly direction: 1 | -1 }
  | { readonly type: "setView"; readonly view: "scroll" | "pages" }
  | {
      readonly type: "turnPage";
      readonly direction: 1 | -1;
      readonly x?: number;
      readonly y?: number;
      readonly axis?: "x" | "y";
    }
  | {
      readonly type: "pageTurnGesture";
      readonly phase: "began" | "changed" | "ended" | "cancelled";
      readonly dx: number;
      readonly dy: number;
      readonly x: number;
      readonly y: number;
      readonly timestamp: number;
    }
  | { readonly type: "checkForUpdates" }
  | { readonly type: "setLibraryFilter"; readonly filter: LibraryFilter }
  | { readonly type: "setLibrarySearch"; readonly query: string }
  | { readonly type: "import"; readonly kind: "file" | "folder" | "address" }
  | { readonly type: "importPaths"; readonly paths: readonly string[] };

export interface NativeMenuItem {
  readonly id: string;
  readonly title: string;
  readonly symbol?: string;
  readonly destructive?: boolean;
  readonly separatorBefore?: boolean;
  readonly disabled?: boolean;
  readonly checked?: boolean;
}

export type PhoneRequest =
  | { action: "status"; suggestPort: boolean }
  | { action: "configure"; endpoint: MobileEndpoint | null }
  | { action: "pair" }
  | { action: "copy"; codeId: number }
  | { action: "revoke"; deviceId: string };

export interface PhoneSettingsReply {
  status: MobileHostStatus;
  suggested: MobileEndpoint | null;
  code: { id: number; size: number; path: string } | null;
  copied: boolean;
}

type Command =
  | { readonly command: "chooseFiles" }
  | { readonly command: "chooseFolder" }
  | { readonly command: "revealLibrary" }
  | { readonly command: "readerReady" }
  | { readonly command: "getPreferences" }
  | { readonly command: "setPreferences"; readonly preferences: Preferences }
  | { readonly command: "openExternal"; readonly url: string }
  | { readonly command: "openCredentials"; readonly provider?: string }
  | ({ readonly command: "phoneSettings" } & PhoneRequest)
  | { readonly command: "openSettings"; readonly tab?: SettingsTab }
  | { readonly command: "updateChromeState"; readonly state: ChromeState }
  | {
      readonly command: "updateWindowsChrome";
      readonly state: WindowsLibraryState | WindowsReaderState;
    }
  | { readonly command: "toggleWindowsContents" }
  | { readonly command: "windowCommand"; readonly action: "newWindow" | "closeWindow" | "quit" }
  | { readonly command: "windowsFullScreen"; readonly exitOnly: boolean }
  | {
      readonly command: "showContextMenu";
      readonly items: readonly NativeMenuItem[];
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly command: "confirmDestructive";
      readonly title: string;
      readonly message: string;
      readonly confirmLabel: string;
      readonly cancelLabel: string;
    }
  | { readonly command: "getUpdate" }
  | { readonly command: "dismissUpdate"; readonly version: string }
  | { readonly command: "saveFile"; readonly name: string; readonly contents: string }
  | { readonly command: "takeMeasurements" };

interface MessageHandler {
  postMessage(message: Command): Promise<unknown>;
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
  postMessage(message: IOSChromeMessage): unknown;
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
    const parsed = parseAction(action);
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
  updateChromeState(state: ChromeState): void {
    if (!this.usesNativeChrome) return;
    void handler()?.postMessage({ command: "updateChromeState", state });
  },

  updateWindowsChrome(state: WindowsLibraryState | WindowsReaderState): void {
    void window.__margentWindows?.postMessage({ command: "updateWindowsChrome", state });
  },

  /** Pushes current library or reader state and active preferences to native mobile chrome. */
  updateIOSChrome(state: IOSChromeState): void {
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

function parseAction(value: unknown): ShellAction | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const type = record["type"];
  switch (type) {
    case "readerToolsVisibility": {
      const visible = record["visible"];
      return typeof visible === "boolean" ? { type, visible } : null;
    }
    case "openLibrarySettings": {
      const section = record["section"];
      return (section === "phones" && shell.usesWindowsChrome) ||
        section === "models" ||
        section === "memory" ||
        section === "safety" ||
        section === "insights"
        ? { type, section }
        : { type };
    }
    case "navigateLibrary":
    case "dismissLibraryPane":
    case "refreshLibrary":
    case "goBack":
    case "toggleChat":
    case "toggleVoice":
    case "stopVoice":
    case "toggleReaderTools":
    case "toggleSpread":
    case "openCommandPalette":
    case "checkForUpdates":
      return { type };
    case "openFind": {
      const query = record["query"];
      return typeof query === "string" && query.trim() !== ""
        ? { type, query: query.trim() }
        : { type };
    }
    case "openSource":
    case "showSourceDetails": {
      const sourceId = record["sourceId"];
      return typeof sourceId === "string" ? { type, sourceId } : null;
    }
    case "importAddress": {
      const url = record["url"];
      return typeof url === "string" ? { type, url } : null;
    }
    case "dismissImport": {
      const id = record["id"];
      return typeof id === "number" && Number.isSafeInteger(id) ? { type, id } : null;
    }
    case "openChapter": {
      const chapterId = record["chapterId"];
      const blockId = record["blockId"];
      if (typeof chapterId !== "string") return null;
      return typeof blockId === "string" ? { type, chapterId, blockId } : { type, chapterId };
    }
    case "openFolio": {
      const tab = record["tab"];
      if (
        tab === "study" ||
        tab === "plan" ||
        tab === "patches" ||
        tab === "detached" ||
        tab === "rules" ||
        tab === "versions"
      ) {
        return { type, tab };
      }
      return null;
    }
    case "stepTextSize": {
      const direction = record["direction"];
      return direction === 1 || direction === -1 ? { type, direction } : null;
    }
    case "setView": {
      const view = record["view"];
      return view === "scroll" || view === "pages" ? { type, view } : null;
    }
    case "turnPage": {
      const direction = record["direction"];
      if (direction !== 1 && direction !== -1) return null;
      const x = record["x"];
      const y = record["y"];
      const axis = record["axis"];
      return {
        type,
        direction,
        ...(typeof x === "number" && Number.isFinite(x) ? { x } : {}),
        ...(typeof y === "number" && Number.isFinite(y) ? { y } : {}),
        ...(axis === "x" || axis === "y" ? { axis } : {}),
      };
    }
    case "pageTurnGesture": {
      const phase = record["phase"];
      if (phase !== "began" && phase !== "changed" && phase !== "ended" && phase !== "cancelled") {
        return null;
      }
      const dx = record["dx"];
      const dy = record["dy"];
      const x = record["x"];
      const y = record["y"];
      const timestamp = record["timestamp"];
      if (
        typeof dx !== "number" ||
        !Number.isFinite(dx) ||
        typeof dy !== "number" ||
        !Number.isFinite(dy) ||
        typeof x !== "number" ||
        !Number.isFinite(x) ||
        typeof y !== "number" ||
        !Number.isFinite(y) ||
        typeof timestamp !== "number" ||
        !Number.isFinite(timestamp)
      ) {
        return null;
      }
      return { type, phase, dx, dy, x, y, timestamp };
    }
    case "setLibraryFilter": {
      const filter = record["filter"];
      if (filter === "all" || filter === "books" || filter === "docs" || filter === "own") {
        return { type, filter };
      }
      return null;
    }
    case "setLibrarySearch": {
      const query = record["query"];
      return typeof query === "string" ? { type, query } : null;
    }
    case "import": {
      const kind = record["kind"];
      if (kind === "file" || kind === "folder" || kind === "address") {
        return { type, kind };
      }
      return null;
    }
    case "importPaths": {
      const rawPaths = paths(record["paths"]);
      return rawPaths.length > 0 ? { type, paths: rawPaths } : null;
    }
    default:
      return null;
  }
}
