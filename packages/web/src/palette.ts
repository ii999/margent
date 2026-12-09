import type { AccentColor, AgentColor, ColorPreset, Preferences, Theme } from "./shell.js";

export interface PaperSwatch {
  readonly value: Theme;
  readonly bg: string;
  readonly surface: string;
  readonly ink: string;
  readonly border: string;
}

export interface PaletteTokens {
  readonly main: string;
  readonly line: string;
  readonly tint: string;
  readonly fg: string;
}

export const THEMES: readonly Theme[] = ["light", "sepia", "dark", "oled"];

export const COLOR_PRESETS: readonly ColorPreset[] = [
  "teal",
  "cobalt",
  "forest",
  "indigo",
  "plum",
  "graphite",
];

export const ACCENT_CHOICES: readonly AccentColor[] = ["system", ...COLOR_PRESETS];

export const AGENT_COLOR_CHOICES: readonly AgentColor[] = ["match", ...COLOR_PRESETS];

export const PAPER_SWATCHES: readonly PaperSwatch[] = [
  {
    value: "light",
    bg: "#FAF8F3",
    surface: "#FFFFFF",
    ink: "#1E1C19",
    border: "rgb(30 28 25 / 16%)",
  },
  {
    value: "sepia",
    bg: "#F4ECDC",
    surface: "#FAF3E5",
    ink: "#342A1E",
    border: "rgb(52 42 30 / 20%)",
  },
  {
    value: "dark",
    bg: "#181715",
    surface: "#22211E",
    ink: "#EAE5DC",
    border: "rgb(234 229 220 / 22%)",
  },
  {
    value: "oled",
    bg: "#000000",
    surface: "#0E0E0D",
    ink: "#E5E1D8",
    border: "rgb(255 255 255 / 24%)",
  },
];

/**
 * Curated ink palettes calibrated across all four paper themes so normal text, tint badges, and
 * prominent button labels meet WCAG AA contrast (>= 4.5:1) while staying distinct from the reader
 * amber (`--reader`) and warning terracotta (`--warn`) hues.
 */
export const PALETTE_TOKENS: Record<ColorPreset, Record<Theme, PaletteTokens>> = {
  teal: {
    light: { main: "#1C6E77", line: "#38929B", tint: "#E5F2F2", fg: "#FAF8F3" },
    sepia: { main: "#1B615D", line: "#42847D", tint: "#DFECE6", fg: "#FAF3E5" },
    dark: { main: "#78C6CE", line: "#3F9199", tint: "#162E2E", fg: "#121515" },
    oled: { main: "#78C6CE", line: "#3F9199", tint: "#0E2223", fg: "#090C0C" },
  },
  cobalt: {
    light: { main: "#1F568A", line: "#3D7BB3", tint: "#E5EFF9", fg: "#FAF8F3" },
    sepia: { main: "#21507E", line: "#4676A3", tint: "#E0E9F0", fg: "#FAF3E5" },
    dark: { main: "#7BB5EB", line: "#4582BA", tint: "#152536", fg: "#0E151D" },
    oled: { main: "#7BB5EB", line: "#4582BA", tint: "#0D1B29", fg: "#080E14" },
  },
  forest: {
    light: { main: "#23684A", line: "#438D6D", tint: "#E4F2EB", fg: "#FAF8F3" },
    sepia: { main: "#245F43", line: "#4A8267", tint: "#DFEADD", fg: "#FAF3E5" },
    dark: { main: "#75C79F", line: "#3D9068", tint: "#142C20", fg: "#0E1612" },
    oled: { main: "#75C79F", line: "#3D9068", tint: "#0C2016", fg: "#080F0B" },
  },
  indigo: {
    light: { main: "#464998", line: "#6C70BE", tint: "#ECECF9", fg: "#FAF8F3" },
    sepia: { main: "#43448A", line: "#6B6CAD", tint: "#E6E3EE", fg: "#FAF3E5" },
    dark: { main: "#9FA3EF", line: "#6A6EC2", tint: "#1E1F38", fg: "#111220" },
    oled: { main: "#9FA3EF", line: "#6A6EC2", tint: "#15162B", fg: "#0B0C17" },
  },
  plum: {
    light: { main: "#7D3559", line: "#A85A80", tint: "#F7E8EF", fg: "#FAF8F3" },
    sepia: { main: "#733252", line: "#9C5677", tint: "#F0DFE5", fg: "#FAF3E5" },
    dark: { main: "#DD90B6", line: "#A85C82", tint: "#321926", fg: "#1D0F16" },
    oled: { main: "#DD90B6", line: "#A85C82", tint: "#26101B", fg: "#14090F" },
  },
  graphite: {
    light: { main: "#3D3A35", line: "#6F6A61", tint: "#ECE9E2", fg: "#FAF8F3" },
    sepia: { main: "#463C30", line: "#756756", tint: "#E7DECB", fg: "#FAF3E5" },
    dark: { main: "#CDC6BC", line: "#8F887E", tint: "#2B2926", fg: "#181715" },
    oled: { main: "#D1CBC1", line: "#8F887E", tint: "#1C1B19", fg: "#0A0A09" },
  },
};

const HEX_COLOR = /^#([0-9a-fA-F]{6})$/u;

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function isColorPreset(value: unknown): value is ColorPreset {
  return typeof value === "string" && (COLOR_PRESETS as readonly string[]).includes(value);
}

export function isAccentColor(value: unknown): value is AccentColor {
  return typeof value === "string" && (ACCENT_CHOICES as readonly string[]).includes(value);
}

export function isAgentColor(value: unknown): value is AgentColor {
  return typeof value === "string" && (AGENT_COLOR_CHOICES as readonly string[]).includes(value);
}

export function resolveTheme(value: unknown): Theme {
  return isTheme(value) ? value : "light";
}

export function resolveAccent(value: unknown): AccentColor {
  return isAccentColor(value) ? value : "teal";
}

export function resolveAgentColor(value: unknown): AgentColor {
  return isAgentColor(value) ? value : "teal";
}

export function isDarkTheme(theme: Theme): boolean {
  return theme === "dark" || theme === "oled";
}

/** Relative WCAG 2.1 luminance of a 6-digit `#RRGGBB` sRGB color. */
export function relativeLuminance(hex: string): number {
  const match = HEX_COLOR.exec(hex);
  if (match === null) return 0;
  const digits = match[1];
  if (digits === undefined) return 0;
  const channels = [0, 2, 4].map((offset) => {
    const channel = Number.parseInt(digits.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const [r = 0, g = 0, b = 0] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio between two `#RRGGBB` colors. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Picks light or dark foreground text with higher contrast against a dynamic accent hex. */
export function contrastingForeground(backgroundHex: string): string {
  const light = "#FAF8F3";
  const dark = "#121210";
  return contrastRatio(backgroundHex, light) >= contrastRatio(backgroundHex, dark) ? light : dark;
}

/** Returns a preview swatch hex for an accent choice under the active theme. */
export function accentSwatchHex(
  accent: AccentColor,
  theme: Theme,
  systemAccent?: Preferences["systemAccent"],
): string {
  if (accent === "system") {
    const candidate = isDarkTheme(theme) ? systemAccent?.dark : systemAccent?.light;
    if (candidate !== undefined && HEX_COLOR.test(candidate)) {
      return candidate;
    }
    return PALETTE_TOKENS.teal[theme].main;
  }
  return PALETTE_TOKENS[accent][theme].main;
}

/** Returns a preview swatch hex for an agent annotation color choice under the active theme. */
export function agentSwatchHex(
  agentColor: AgentColor,
  accent: AccentColor,
  theme: Theme,
  systemAccent?: Preferences["systemAccent"],
): string {
  if (agentColor === "match") {
    return accentSwatchHex(accent, theme, systemAccent);
  }
  return PALETTE_TOKENS[agentColor][theme].main;
}

const SYSTEM_ACCENT_PROPS = ["--accent", "--accent-fg", "--accent-line", "--accent-tint"] as const;

/**
 * Applies paper theme, interface accent color, and independent agent annotation color to the
 * document root. When `accent` is `"system"` and the native shell supplies resolved macOS system
 * accent colors, inline custom properties override the CSS defaults while deriving tints in `oklab`.
 */
/**
 * Publishes the paper color of the applied theme as the page's `theme-color`, which a mobile
 * shell paints into the status bar and home indicator areas around the page.
 */
export function publishThemeColor(document: Document): void {
  const paper = getComputedStyle(document.documentElement).getPropertyValue("--paper").trim();
  if (paper === "") return;
  let meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta === null) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
  }
  meta.content = paper;
}

export function applyAppearanceToRoot(
  root: HTMLElement,
  preferences: Preferences | undefined,
): void {
  const theme = resolveTheme(preferences?.theme);
  const accent = resolveAccent(preferences?.accent);
  const agentColor = resolveAgentColor(preferences?.agentColor);

  root.dataset["theme"] = theme;
  root.dataset["accent"] = accent;
  root.dataset["agentColor"] = agentColor;

  if (accent === "system") {
    const rawHex = isDarkTheme(theme)
      ? preferences?.systemAccent?.dark
      : preferences?.systemAccent?.light;
    if (rawHex !== undefined && HEX_COLOR.test(rawHex)) {
      const dark = isDarkTheme(theme);
      root.style.setProperty("--accent", rawHex);
      root.style.setProperty("--accent-fg", contrastingForeground(rawHex));
      root.style.setProperty(
        "--accent-line",
        dark
          ? `color-mix(in oklab, ${rawHex} 76%, var(--paper))`
          : `color-mix(in oklab, ${rawHex} 82%, var(--paper))`,
      );
      root.style.setProperty(
        "--accent-tint",
        dark
          ? `color-mix(in oklab, ${rawHex} 22%, var(--paper))`
          : `color-mix(in oklab, ${rawHex} 14%, var(--paper))`,
      );
      return;
    }
  }

  for (const prop of SYSTEM_ACCENT_PROPS) {
    root.style.removeProperty(prop);
  }
}
