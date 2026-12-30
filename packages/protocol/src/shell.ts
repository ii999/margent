/**
 * The messages between the web core and the native applications that host it.
 *
 * The web core describes the current screen with a chrome state, and the application draws its
 * toolbars and menus from it. The application answers with a `ShellAction`. Both share the
 * preferences of the device. `packages/protocol/fixtures/shell` holds samples of the states and
 * the preferences, which the checks of every native application decode.
 */

import { Type, type Static, type TSchema } from "typebox";
import { Check } from "typebox/value";
import type { MobileEndpoint, MobileHostStatus } from "./mobile.js";
import { VoiceModelId } from "./voice.js";

const object = <Fields extends Record<string, TSchema>>(fields: Fields) =>
  Type.Object(fields, { additionalProperties: false });

const count = Type.Integer({ minimum: 0 });

const COLOR_PRESETS = ["teal", "cobalt", "forest", "indigo", "plum", "graphite"] as const;

/** A chosen interface language, or `system` to follow the languages the system prefers. */
export const LanguageChoice = Type.Enum(["system", "en", "zh-Hans"]);
export type LanguageChoice = Static<typeof LanguageChoice>;
export type Language = Exclude<LanguageChoice, "system">;

export const Theme = Type.Enum(["light", "sepia", "dark", "oled"]);
export type Theme = Static<typeof Theme>;

export type ColorPreset = (typeof COLOR_PRESETS)[number];

/** Interface accent color: follow the OS accent color or pick a curated ink palette. */
export const AccentColor = Type.Enum(["system", ...COLOR_PRESETS]);
export type AccentColor = Static<typeof AccentColor>;

/** Agent annotation color: follow the interface accent color or pick an independent palette. */
export const AgentColor = Type.Enum(["match", ...COLOR_PRESETS]);
export type AgentColor = Static<typeof AgentColor>;

/** Resolved sRGB hex strings of the OS accent color for light and dark appearances. */
export const SystemAccentColors = object({ light: Type.String(), dark: Type.String() });
export type SystemAccentColors = Static<typeof SystemAccentColors>;

/** Curated reading typeface families (named fonts for accurate Pretext and WebKit layout). */
export const FontFamily = Type.Enum(["serif", "charter", "sans", "kai", "mono"]);
export type FontFamily = Static<typeof FontFamily>;

/** The text sizes that every application offers, in CSS pixels. */
export const TEXT_SIZES = [14, 16, 18, 20, 22, 24, 28, 32] as const;

/** Line-height presets for document body text. */
export const LineHeightPreset = Type.Enum(["compact", "standard", "relaxed", "loose"]);
export type LineHeightPreset = Static<typeof LineHeightPreset>;

/** Vertical spacing between blocks and paragraphs. */
export const ParagraphSpacingPreset = Type.Enum(["tight", "standard", "wide"]);
export type ParagraphSpacingPreset = Static<typeof ParagraphSpacingPreset>;

/** Character tracking presets for document body text. */
export const LetterSpacingPreset = Type.Enum(["normal", "relaxed", "wide"]);
export type LetterSpacingPreset = Static<typeof LetterSpacingPreset>;

/** Maximum reading column width presets. */
export const ContentWidthPreset = Type.Enum(["narrow", "standard", "wide"]);
export type ContentWidthPreset = Static<typeof ContentWidthPreset>;

/** Paragraph alignment for source prose. */
export const TextAlignPreset = Type.Enum(["start", "justify"]);
export type TextAlignPreset = Static<typeof TextAlignPreset>;

/** The form in which books are read. */
export const DocumentView = Type.Enum(["scroll", "pages"]);
export type DocumentView = Static<typeof DocumentView>;

/** Optional transition animation played when turning pages in paginated mode. */
export const PageTurnAnimation = Type.Enum(["none", "fade", "slide", "cover"]);
export type PageTurnAnimation = Static<typeof PageTurnAnimation>;

export const LibraryFilter = Type.Enum(["all", "books", "docs", "own"]);
export type LibraryFilter = Static<typeof LibraryFilter>;

/** How items in the library are arranged: cover grid or list rows. */
export const LibraryLayout = Type.Enum(["grid", "list"]);
export type LibraryLayout = Static<typeof LibraryLayout>;

/** Visual size of each item in the library grid or list. */
export const LibrarySize = Type.Enum(["small", "medium", "large"]);
export type LibrarySize = Static<typeof LibrarySize>;

/** Ordering of items in the library. */
export const LibrarySort = Type.Enum(["recent", "title", "author"]);
export type LibrarySort = Static<typeof LibrarySort>;

export const FolioTab = Type.Enum(["study", "plan", "patches", "detached", "rules", "versions"]);
export type FolioTab = Static<typeof FolioTab>;

/** The sections of Settings that concern the computer rather than the device in hand. */
export const ComputerSettingsSection = Type.Enum([
  "phones",
  "models",
  "memory",
  "safety",
  "insights",
]);
export type ComputerSettingsSection = Static<typeof ComputerSettingsSection>;
export type SettingsTab = "general" | ComputerSettingsSection;

/** Preferences of one device. An absent value follows the default. */
export const Preferences = object({
  language: Type.Optional(LanguageChoice),
  theme: Type.Optional(Theme),
  /** Interface accent color for prominent actions, switches, selection rings, and focus indicators. */
  accent: Type.Optional(AccentColor),
  /** Independent color for agent annotations, margin notes, glosses, and chat messages. */
  agentColor: Type.Optional(AgentColor),
  /** Read-only OS accent colors supplied by the native shell when `accent` is `"system"`. */
  systemAccent: Type.Optional(SystemAccentColors),
  fontFamily: Type.Optional(FontFamily),
  /** The text size of documents in CSS pixels. */
  textSize: Type.Optional(Type.Number()),
  lineHeight: Type.Optional(LineHeightPreset),
  paragraphSpacing: Type.Optional(ParagraphSpacingPreset),
  letterSpacing: Type.Optional(LetterSpacingPreset),
  contentWidth: Type.Optional(ContentWidthPreset),
  textAlign: Type.Optional(TextAlignPreset),
  insertedBlockStyle: Type.Optional(Type.Enum(["rule", "sheet", "indented"])),
  marginNoteStyle: Type.Optional(Type.Enum(["rule", "card", "plain"])),
  view: Type.Optional(DocumentView),
  /** Use a pair of pages when the reading area has room for both. */
  twoPage: Type.Optional(Type.Boolean()),
  pageTurnAnimation: Type.Optional(PageTurnAnimation),
  libraryLayout: Type.Optional(LibraryLayout),
  librarySize: Type.Optional(LibrarySize),
  librarySort: Type.Optional(LibrarySort),
  voiceModel: Type.Optional(VoiceModelId),
  voiceSpeaker: Type.Optional(Type.Boolean()),
  /** Whether the reader agreed to send microphone audio to the provider of `voiceModel`. */
  voiceAuthorized: Type.Optional(Type.Boolean()),
  /** Whether the application checks for a newer release; on unless the reader switched it off. */
  updateCheck: Type.Optional(Type.Boolean()),
  /** Whether the reader closed the welcome panel of the library. */
  welcomeClosed: Type.Optional(Type.Boolean()),
});
export type Preferences = Readonly<Static<typeof Preferences>>;

/** A published release newer than the running application. */
export interface Update {
  readonly version: string;
  readonly current: string;
  /** The release's page, which opens in the reader's browser. */
  readonly url: string;
}

export const ChromeHeading = object({
  blockId: Type.String(),
  level: Type.Integer({ minimum: 1, maximum: 6 }),
  text: Type.String(),
});
export type ChromeHeading = Static<typeof ChromeHeading>;

export const ChromeChapter = object({
  id: Type.String(),
  title: Type.String(),
  /** The file's path within its folder; absent in a book. */
  path: Type.Optional(Type.String()),
  headings: Type.Array(ChromeHeading),
});
export type ChromeChapter = Static<typeof ChromeChapter>;

const library = {
  screen: Type.Literal("library"),
  filter: LibraryFilter,
  search: Type.String(),
};

const reader = {
  screen: Type.Literal("reader"),
  title: Type.String(),
  authors: Type.Array(Type.String()),
  chapters: Type.Array(ChromeChapter),
  chapterId: Type.Optional(Type.String()),
  readOnly: Type.Boolean(),
  canGoBack: Type.Boolean(),
  detachedCount: count,
  ruleCount: count,
  patchCount: count,
  chatOpen: Type.Boolean(),
  view: DocumentView,
  toolsVisible: Type.Boolean(),
  canSpread: Type.Boolean(),
  twoPage: Type.Boolean(),
  isBook: Type.Boolean(),
  isFileSet: Type.Boolean(),
};

const page = {
  label: Type.String(),
  canTurnBack: Type.Boolean(),
  canTurnForward: Type.Boolean(),
};

/** What the macOS toolbar and popovers show. */
export const MacChromeState = Type.Union([
  object({ ...library, totalCount: count }),
  object(reader),
]);
export type MacChromeState = Static<typeof MacChromeState>;

/** What the Windows library pane, toolbar and contents pane show. */
export const WindowsChromeState = Type.Union([
  object({
    ...library,
    showSetup: Type.Boolean(),
    showWebDialog: Type.Boolean(),
    settingsOpen: Type.Boolean(),
    layout: LibraryLayout,
    size: LibrarySize,
    sort: LibrarySort,
    rows: Type.Array(
      object({
        id: Type.String(),
        title: Type.String(),
        detail: Type.String(),
        kindLabel: Type.String(),
        coverColor: Type.String(),
        coverPath: Type.Optional(Type.String()),
      }),
    ),
    message: Type.String(),
    emptyLibrary: Type.Boolean(),
    canRetry: Type.Boolean(),
    notices: Type.Array(
      object({ id: Type.Integer(), text: Type.String(), canDismiss: Type.Boolean() }),
    ),
  }),
  object({
    ...reader,
    voiceActive: Type.Boolean(),
    ready: Type.Boolean(),
    overlayOpen: Type.Boolean(),
    page: Type.Optional(object(page)),
  }),
]);
export type WindowsChromeState = Static<typeof WindowsChromeState>;

const mobile = {
  overlayOpen: Type.Boolean(),
  preferences: Preferences,
  /** Set for iOS, whose settings list links to the sections about the computer. */
  settingsSections: Type.Optional(Type.Literal(true)),
};

/** What the floating bars and sheets of the iOS and Android applications show. */
export const MobileChromeState = Type.Union([
  object({ ...library, ...mobile, totalCount: count }),
  object({
    ...reader,
    ...mobile,
    ready: Type.Boolean(),
    page: Type.Optional(
      object({
        ...page,
        number: Type.Integer({ minimum: 1 }),
        count: Type.Integer({ minimum: 1 }),
      }),
    ),
  }),
]);
export type MobileChromeState = Static<typeof MobileChromeState>;

/** A message to the native chrome of a phone: a new state, or a request to change what it shows. */
export type MobileChromeMessage =
  | MobileChromeState
  | { readonly event: "showSettings" | "toggleReaderChrome" | "hideReaderChrome" };

const direction = Type.Union([Type.Literal(1), Type.Literal(-1)]);

/** The fields of each command that a toolbar, popover or menu sends to the web core. */
const ACTIONS = {
  navigateLibrary: Type.Object({}),
  openSource: Type.Object({ sourceId: Type.String() }),
  showSourceDetails: Type.Object({ sourceId: Type.String() }),
  openLibrarySettings: Type.Object({ section: Type.Optional(ComputerSettingsSection) }),
  dismissLibraryPane: Type.Object({}),
  refreshLibrary: Type.Object({}),
  dismissImport: Type.Object({ id: Type.Integer() }),
  importAddress: Type.Object({ url: Type.String() }),
  openChapter: Type.Object({
    chapterId: Type.String(),
    blockId: Type.Optional(Type.String()),
  }),
  goBack: Type.Object({}),
  openFolio: Type.Object({ tab: FolioTab }),
  toggleChat: Type.Object({}),
  toggleVoice: Type.Object({}),
  stopVoice: Type.Object({}),
  toggleReaderTools: Type.Object({}),
  readerToolsVisibility: Type.Object({ visible: Type.Boolean() }),
  toggleSpread: Type.Object({}),
  openCommandPalette: Type.Object({}),
  /** A query that is absent or blank opens an empty search field. */
  openFind: Type.Object({ query: Type.Optional(Type.String({ pattern: /\S/ })) }),
  stepTextSize: Type.Object({ direction }),
  setView: Type.Object({ view: DocumentView }),
  turnPage: Type.Object({
    direction,
    x: Type.Optional(Type.Number()),
    y: Type.Optional(Type.Number()),
    axis: Type.Optional(Type.Enum(["x", "y"])),
  }),
  pageTurnGesture: Type.Object({
    phase: Type.Enum(["began", "changed", "ended", "cancelled"]),
    dx: Type.Number(),
    dy: Type.Number(),
    x: Type.Number(),
    y: Type.Number(),
    timestamp: Type.Number(),
  }),
  checkForUpdates: Type.Object({}),
  setLibraryFilter: Type.Object({ filter: LibraryFilter }),
  setLibrarySearch: Type.Object({ query: Type.String() }),
  import: Type.Object({ kind: Type.Enum(["file", "folder", "address"]) }),
  importPaths: Type.Object({ paths: Type.Array(Type.String(), { minItems: 1 }) }),
};

type ActionFields = { [Name in keyof typeof ACTIONS]: Static<(typeof ACTIONS)[Name]> };

/** A command from a native toolbar, popover, or menu to the web core. */
export type ShellAction = {
  [Name in keyof ActionFields]: Readonly<{ type: Name } & ActionFields[Name]>;
}[keyof ActionFields];

/** The schema of one action's fields, or undefined for an action that the web core does not know. */
export function shellActionFields(
  type: unknown,
): { properties: Record<string, TSchema>; required: readonly string[] } | undefined {
  if (typeof type !== "string" || !Object.hasOwn(ACTIONS, type)) return undefined;
  const { properties, required = [] } = ACTIONS[type as keyof typeof ACTIONS] as {
    properties: Record<string, TSchema>;
    required?: readonly string[];
  };
  return { properties, required };
}

/**
 * Reads an action that a native application sent. An unknown action, or one whose required field is
 * missing or wrong, gives null. An optional field with an unusable value is left out, so the action
 * still does its default.
 */
export function parseShellAction(value: unknown): ShellAction | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const fields = shellActionFields(record["type"]);
  if (fields === undefined) return null;
  const action: Record<string, unknown> = { type: record["type"] };
  for (const [name, schema] of Object.entries(fields.properties)) {
    if (Check(schema, record[name])) action[name] = record[name];
    else if (fields.required.includes(name)) return null;
  }
  return action as ShellAction;
}

/** An item of a native context menu that the web core asks for. */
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

/** A request from the web core to the macOS or Windows application. */
export type ShellCommand =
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
  | { readonly command: "updateChromeState"; readonly state: MacChromeState }
  | { readonly command: "updateWindowsChrome"; readonly state: WindowsChromeState }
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
