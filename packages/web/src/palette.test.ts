import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COLOR_PRESETS,
  PALETTE_TOKENS,
  PAPER_SWATCHES,
  THEMES,
  applyAppearanceToRoot,
  contrastRatio,
  contrastingForeground,
  resolveAccent,
  resolveAgentColor,
  resolveTheme,
} from "./palette.js";

function makeFakeRoot() {
  const dataset: Record<string, string | undefined> = {};
  const props = new Map<string, string>();
  return {
    dataset,
    style: {
      setProperty(name: string, value: string) {
        props.set(name, value);
      },
      removeProperty(name: string) {
        props.delete(name);
      },
    },
    props,
  };
}

describe("palette contrast and synchronization", () => {
  it("meets WCAG AA contrast (>= 4.5:1) for every curated preset across all four paper themes", () => {
    for (const preset of COLOR_PRESETS) {
      for (const swatch of PAPER_SWATCHES) {
        const tokens = PALETTE_TOKENS[preset][swatch.value];
        expect(
          contrastRatio(tokens.main, swatch.bg),
          `${preset}/${swatch.value} on paper`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(tokens.main, swatch.surface),
          `${preset}/${swatch.value} on surface`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(tokens.main, tokens.tint),
          `${preset}/${swatch.value} on tint`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(tokens.main, tokens.fg),
          `${preset}/${swatch.value} button fg`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("matches every preset hex defined in styles.css", () => {
    const cssPath = fileURLToPath(new URL("./styles.css", import.meta.url));
    const css = readFileSync(cssPath, "utf8").toLowerCase();
    for (const preset of COLOR_PRESETS) {
      for (const theme of THEMES) {
        const tokens = PALETTE_TOKENS[preset][theme];
        expect(css, `missing ${preset}/${theme} main`).toContain(tokens.main.toLowerCase());
        expect(css, `missing ${preset}/${theme} line`).toContain(tokens.line.toLowerCase());
        expect(css, `missing ${preset}/${theme} tint`).toContain(tokens.tint.toLowerCase());
        expect(css, `missing ${preset}/${theme} fg`).toContain(tokens.fg.toLowerCase());
      }
    }
    expect(css).toContain(':root[data-theme="oled"]');
    expect(css).toContain(':root[data-agent-color="match"]');
  });

  it("selects readable foregrounds for bright and dark dynamic system accents", () => {
    const onYellow = contrastingForeground("#FFC600");
    expect(contrastRatio("#FFC600", onYellow)).toBeGreaterThanOrEqual(4.5);

    const onBlue = contrastingForeground("#007AFF");
    expect(contrastRatio("#007AFF", onBlue)).toBeGreaterThanOrEqual(4.5);

    const onNavy = contrastingForeground("#12244D");
    expect(contrastRatio("#12244D", onNavy)).toBeGreaterThanOrEqual(4.5);
  });

  it("resolves invalid preference values back to safe defaults", () => {
    expect(resolveTheme("unknown")).toBe("light");
    expect(resolveTheme("oled")).toBe("oled");
    expect(resolveAccent("invalid")).toBe("teal");
    expect(resolveAccent("system")).toBe("system");
    expect(resolveAgentColor("invalid")).toBe("teal");
    expect(resolveAgentColor("match")).toBe("match");
  });

  it("applies system accent inline properties in oklab and clears them for curated presets", () => {
    const root = makeFakeRoot();
    applyAppearanceToRoot(root as unknown as HTMLElement, {
      theme: "oled",
      accent: "system",
      agentColor: "match",
      systemAccent: { light: "#007AFF", dark: "#0A84FF" },
    });

    expect(root.dataset["theme"]).toBe("oled");
    expect(root.dataset["accent"]).toBe("system");
    expect(root.dataset["agentColor"]).toBe("match");
    expect(root.props.get("--accent")).toBe("#0A84FF");
    expect(root.props.get("--accent-fg")).toBe(contrastingForeground("#0A84FF"));
    expect(root.props.get("--accent-tint")).toContain("color-mix(in oklab");
    expect(root.props.get("--accent-tint")).not.toContain("oklch");

    applyAppearanceToRoot(root as unknown as HTMLElement, {
      theme: "light",
      accent: "cobalt",
      agentColor: "plum",
      systemAccent: { light: "#007AFF", dark: "#0A84FF" },
    });

    expect(root.dataset["theme"]).toBe("light");
    expect(root.dataset["accent"]).toBe("cobalt");
    expect(root.dataset["agentColor"]).toBe("plum");
    expect(root.props.size).toBe(0);
  });
});
