import type {
  ContentWidthPreset,
  FontFamily,
  LetterSpacingPreset,
  LineHeightPreset,
  ParagraphSpacingPreset,
  Preferences,
  TextAlignPreset,
} from "./shell.js";

export const DEFAULT_TEXT_SIZE = 18;
export const TEXT_SIZES = [14, 16, 18, 20, 22, 24, 28, 32] as const;
export const MIN_TEXT_SIZE = 14;
export const MAX_TEXT_SIZE = 32;

export const FONT_FAMILIES: readonly FontFamily[] = ["serif", "charter", "sans", "kai", "mono"];
export const LINE_HEIGHT_PRESETS: readonly LineHeightPreset[] = [
  "compact",
  "standard",
  "relaxed",
  "loose",
];
export const PARAGRAPH_SPACING_PRESETS: readonly ParagraphSpacingPreset[] = [
  "tight",
  "standard",
  "wide",
];
export const LETTER_SPACING_PRESETS: readonly LetterSpacingPreset[] = ["normal", "relaxed", "wide"];
export const CONTENT_WIDTH_PRESETS: readonly ContentWidthPreset[] = ["narrow", "standard", "wide"];
export const TEXT_ALIGN_PRESETS: readonly TextAlignPreset[] = ["start", "justify"];

/**
 * Named font stacks shared by CSS (`--doc-font`) and Pretext text measurement. Every preset avoids
 * `system-ui` / `-apple-system` so canvas width measurements match WebKit on macOS, while pairing
 * distinct Latin and Simplified Chinese system faces for every reading choice.
 */
export const FONT_STACKS: Readonly<Record<FontFamily, string>> = {
  serif: '"Iowan Old Style", "Songti SC", Georgia, serif',
  charter: '"Charter", "STFangsong", "Songti SC", Georgia, serif',
  sans: '"Avenir Next", "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", sans-serif',
  kai: '"Palatino", "Kaiti SC", "STKaiti", "Songti SC", Georgia, serif',
  mono: 'Menlo, "PingFang SC", monospace',
};

export const WINDOWS_FONT_STACKS: Readonly<Record<FontFamily, string>> = {
  serif: 'Cambria, SimSun, "Microsoft YaHei", serif',
  charter: "Georgia, FangSong, SimSun, serif",
  sans: '"Segoe UI", "Microsoft YaHei", sans-serif',
  kai: '"Palatino Linotype", KaiTi, SimSun, serif',
  mono: 'Consolas, "Microsoft YaHei", monospace',
};

// Keep stored preference IDs portable, but use families Android can resolve locally.
export const ANDROID_FONT_STACKS: Readonly<Record<FontFamily, string>> = {
  serif: "serif",
  charter: '"serif-monospace", monospace',
  sans: "sans-serif",
  kai: "cursive, serif",
  mono: "monospace",
};

interface TypographyPlatform {
  readonly usesWindowsChrome: boolean;
  readonly usesAndroidChrome: boolean;
}

export function fontStacksFor(platform?: TypographyPlatform) {
  if (platform?.usesWindowsChrome) return WINDOWS_FONT_STACKS;
  if (platform?.usesAndroidChrome) return ANDROID_FONT_STACKS;
  return FONT_STACKS;
}

export const LINE_HEIGHT_RATIOS: Readonly<Record<LineHeightPreset, number>> = {
  compact: 1.4,
  standard: 1.6,
  relaxed: 1.8,
  loose: 2.0,
};

export const PARAGRAPH_SPACING_RATIOS: Readonly<Record<ParagraphSpacingPreset, number>> = {
  tight: 0.55,
  standard: 0.9,
  wide: 1.35,
};

export const LETTER_SPACING_RATIOS: Readonly<Record<LetterSpacingPreset, number>> = {
  normal: 0,
  relaxed: 0.025,
  wide: 0.06,
};

export const CONTENT_WIDTH_PIXELS: Readonly<Record<ContentWidthPreset, number>> = {
  narrow: 580,
  standard: 680,
  wide: 800,
};

export interface TypographyConfig {
  readonly fontFamily: FontFamily;
  readonly fontStack: string;
  readonly textSize: number;
  readonly lineHeight: LineHeightPreset;
  readonly lineHeightRatio: number;
  readonly paragraphSpacing: ParagraphSpacingPreset;
  readonly paragraphSpacingRatio: number;
  readonly letterSpacing: LetterSpacingPreset;
  readonly letterSpacingRatio: number;
  readonly contentWidth: ContentWidthPreset;
  readonly contentWidthPx: number;
  readonly textAlign: TextAlignPreset;
}

export const DEFAULT_TYPOGRAPHY_PREFERENCES = {
  fontFamily: "serif",
  textSize: DEFAULT_TEXT_SIZE,
  lineHeight: "standard",
  paragraphSpacing: "standard",
  letterSpacing: "normal",
  contentWidth: "standard",
  textAlign: "start",
} as const satisfies Pick<
  Preferences,
  | "fontFamily"
  | "textSize"
  | "lineHeight"
  | "paragraphSpacing"
  | "letterSpacing"
  | "contentWidth"
  | "textAlign"
>;

export function isFontFamily(value: unknown): value is FontFamily {
  return typeof value === "string" && (FONT_FAMILIES as readonly string[]).includes(value);
}

export function isLineHeightPreset(value: unknown): value is LineHeightPreset {
  return typeof value === "string" && (LINE_HEIGHT_PRESETS as readonly string[]).includes(value);
}

export function isParagraphSpacingPreset(value: unknown): value is ParagraphSpacingPreset {
  return (
    typeof value === "string" && (PARAGRAPH_SPACING_PRESETS as readonly string[]).includes(value)
  );
}

export function isLetterSpacingPreset(value: unknown): value is LetterSpacingPreset {
  return typeof value === "string" && (LETTER_SPACING_PRESETS as readonly string[]).includes(value);
}

export function isContentWidthPreset(value: unknown): value is ContentWidthPreset {
  return typeof value === "string" && (CONTENT_WIDTH_PRESETS as readonly string[]).includes(value);
}

export function isTextAlignPreset(value: unknown): value is TextAlignPreset {
  return typeof value === "string" && (TEXT_ALIGN_PRESETS as readonly string[]).includes(value);
}

export function resolveFontFamily(value: unknown): FontFamily {
  return isFontFamily(value) ? value : "serif";
}

export function resolveTextSize(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 10 && value <= 48) {
    return Math.round(value);
  }
  return DEFAULT_TEXT_SIZE;
}

export function resolveLineHeight(value: unknown): LineHeightPreset {
  return isLineHeightPreset(value) ? value : "standard";
}

export function resolveParagraphSpacing(value: unknown): ParagraphSpacingPreset {
  return isParagraphSpacingPreset(value) ? value : "standard";
}

export function resolveLetterSpacing(value: unknown): LetterSpacingPreset {
  return isLetterSpacingPreset(value) ? value : "normal";
}

export function resolveContentWidth(value: unknown): ContentWidthPreset {
  return isContentWidthPreset(value) ? value : "standard";
}

export function resolveTextAlign(value: unknown): TextAlignPreset {
  return isTextAlignPreset(value) ? value : "start";
}

export function resolveTypography(
  preferences: Preferences | undefined,
  platform?: TypographyPlatform,
): TypographyConfig {
  const fontFamily = resolveFontFamily(preferences?.fontFamily);
  const textSize = resolveTextSize(preferences?.textSize);
  const lineHeight = resolveLineHeight(preferences?.lineHeight);
  const paragraphSpacing = resolveParagraphSpacing(preferences?.paragraphSpacing);
  const letterSpacing = resolveLetterSpacing(preferences?.letterSpacing);
  const contentWidth = resolveContentWidth(preferences?.contentWidth);
  const textAlign = resolveTextAlign(preferences?.textAlign);

  return {
    fontFamily,
    fontStack: fontStacksFor(platform)[fontFamily],
    textSize,
    lineHeight,
    lineHeightRatio: LINE_HEIGHT_RATIOS[lineHeight],
    paragraphSpacing,
    paragraphSpacingRatio: PARAGRAPH_SPACING_RATIOS[paragraphSpacing],
    letterSpacing,
    letterSpacingRatio: LETTER_SPACING_RATIOS[letterSpacing],
    contentWidth,
    contentWidthPx: CONTENT_WIDTH_PIXELS[contentWidth],
    textAlign,
  };
}

export function isDefaultTypography(preferences: Preferences | undefined): boolean {
  const resolved = resolveTypography(preferences);
  return (
    resolved.fontFamily === DEFAULT_TYPOGRAPHY_PREFERENCES.fontFamily &&
    resolved.textSize === DEFAULT_TYPOGRAPHY_PREFERENCES.textSize &&
    resolved.lineHeight === DEFAULT_TYPOGRAPHY_PREFERENCES.lineHeight &&
    resolved.paragraphSpacing === DEFAULT_TYPOGRAPHY_PREFERENCES.paragraphSpacing &&
    resolved.letterSpacing === DEFAULT_TYPOGRAPHY_PREFERENCES.letterSpacing &&
    resolved.contentWidth === DEFAULT_TYPOGRAPHY_PREFERENCES.contentWidth &&
    resolved.textAlign === DEFAULT_TYPOGRAPHY_PREFERENCES.textAlign
  );
}

/** Stable serialization key for comparing typography state and invalidating layout caches. */
export function typographyKey(typography: TypographyConfig): string {
  return [
    typography.fontFamily,
    ...(typography.fontStack === FONT_STACKS[typography.fontFamily] ? [] : [typography.fontStack]),
    String(typography.textSize),
    typography.lineHeight,
    typography.paragraphSpacing,
    typography.letterSpacing,
    typography.contentWidth,
    typography.textAlign,
  ].join("|");
}

/** Applies the resolved typography tokens to an element (`:root` or `.doc`). */
export function applyTypographyVars(element: HTMLElement, typography: TypographyConfig): void {
  element.style.setProperty("--doc-font", typography.fontStack);
  element.style.setProperty("--doc-lh", String(typography.lineHeightRatio));
  element.style.setProperty("--doc-gap", String(typography.paragraphSpacingRatio));
  element.style.setProperty("--doc-tracking", String(typography.letterSpacingRatio));
  element.style.setProperty("--doc-width", `${String(typography.contentWidthPx)}px`);
  element.style.setProperty("--doc-align", typography.textAlign);
}

/** Applies reading typography attributes and CSS custom properties to the document root. */
export function applyTypographyToRoot(
  root: HTMLElement,
  preferences: Preferences | undefined,
  platform?: TypographyPlatform,
): void {
  const typography = resolveTypography(preferences, platform);
  root.dataset["fontFamily"] = typography.fontFamily;
  root.dataset["lineHeight"] = typography.lineHeight;
  root.dataset["paragraphSpacing"] = typography.paragraphSpacing;
  root.dataset["letterSpacing"] = typography.letterSpacing;
  root.dataset["contentWidth"] = typography.contentWidth;
  root.dataset["textAlign"] = typography.textAlign;
  applyTypographyVars(root, typography);
}
