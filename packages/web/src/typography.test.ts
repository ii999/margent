import { describe, expect, it } from "vitest";
import {
  ANDROID_FONT_STACKS,
  WINDOWS_FONT_STACKS,
  CONTENT_WIDTH_PIXELS,
  DEFAULT_TEXT_SIZE,
  DEFAULT_TYPOGRAPHY_PREFERENCES,
  FONT_FAMILIES,
  FONT_STACKS,
  LETTER_SPACING_RATIOS,
  LINE_HEIGHT_RATIOS,
  PARAGRAPH_SPACING_RATIOS,
  applyTypographyToRoot,
  isDefaultTypography,
  resolveContentWidth,
  resolveFontFamily,
  resolveLetterSpacing,
  resolveLineHeight,
  resolveParagraphSpacing,
  resolveTextAlign,
  resolveTextSize,
  resolveTypography,
  typographyKey,
} from "./typography.js";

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

describe("reading typography configuration", () => {
  it("uses the same native font stacks for reading and page measurement", () => {
    for (const android of [true, false]) {
      const platform = { usesWindowsChrome: !android, usesAndroidChrome: android };
      const root = makeFakeRoot();
      for (const fontFamily of FONT_FAMILIES) {
        const preferences = { ...DEFAULT_TYPOGRAPHY_PREFERENCES, fontFamily };
        applyTypographyToRoot(root as unknown as HTMLElement, preferences, platform);
        const { fontStack } = resolveTypography(preferences, platform);
        expect(root.props.get("--doc-font")).toBe(fontStack);
        expect(fontStack).toBe((android ? ANDROID_FONT_STACKS : WINDOWS_FONT_STACKS)[fontFamily]);
      }
    }
  });

  it("uses named font stacks without system-ui or -apple-system for Pretext parity", () => {
    const uniqueStacks = new Set<string>();
    for (const family of FONT_FAMILIES) {
      const stack = FONT_STACKS[family];
      expect(stack.length).toBeGreaterThan(0);
      expect(stack).not.toMatch(/\bsystem-ui\b|-apple-system/u);
      uniqueStacks.add(stack);
    }
    expect(uniqueStacks.size).toBe(FONT_FAMILIES.length);
  });

  it("falls back to safe defaults for missing or invalid preference values", () => {
    expect(resolveFontFamily("unknown")).toBe("serif");
    expect(resolveTextSize(undefined)).toBe(DEFAULT_TEXT_SIZE);
    expect(resolveTextSize(4)).toBe(DEFAULT_TEXT_SIZE);
    expect(resolveTextSize(99)).toBe(DEFAULT_TEXT_SIZE);
    expect(resolveTextSize(21.6)).toBe(22);
    expect(resolveLineHeight("unknown")).toBe("standard");
    expect(resolveParagraphSpacing("unknown")).toBe("standard");
    expect(resolveLetterSpacing("unknown")).toBe("normal");
    expect(resolveContentWidth("unknown")).toBe("standard");
    expect(resolveTextAlign("unknown")).toBe("start");
  });

  it("resolves customized typography presets and detects non-default states", () => {
    expect(isDefaultTypography(undefined)).toBe(true);
    expect(isDefaultTypography(DEFAULT_TYPOGRAPHY_PREFERENCES)).toBe(true);

    const custom = {
      fontFamily: "sans" as const,
      textSize: 22,
      lineHeight: "loose" as const,
      paragraphSpacing: "wide" as const,
      letterSpacing: "wide" as const,
      contentWidth: "wide" as const,
      textAlign: "justify" as const,
    };
    const resolved = resolveTypography(custom);
    expect(isDefaultTypography(custom)).toBe(false);
    expect(resolved.fontStack).toBe(FONT_STACKS.sans);
    expect(resolved.lineHeightRatio).toBe(LINE_HEIGHT_RATIOS.loose);
    expect(resolved.paragraphSpacingRatio).toBe(PARAGRAPH_SPACING_RATIOS.wide);
    expect(resolved.letterSpacingRatio).toBe(LETTER_SPACING_RATIOS.wide);
    expect(resolved.contentWidthPx).toBe(CONTENT_WIDTH_PIXELS.wide);
    expect(resolved.textAlign).toBe("justify");
    expect(typographyKey(resolved)).not.toBe(typographyKey(resolveTypography(undefined)));
  });

  it("applies root dataset attributes and CSS custom properties consistently", () => {
    const root = makeFakeRoot();
    applyTypographyToRoot(root as unknown as HTMLElement, {
      fontFamily: "kai",
      lineHeight: "relaxed",
      paragraphSpacing: "tight",
      letterSpacing: "relaxed",
      contentWidth: "narrow",
      textAlign: "justify",
    });

    expect(root.dataset["fontFamily"]).toBe("kai");
    expect(root.dataset["lineHeight"]).toBe("relaxed");
    expect(root.dataset["paragraphSpacing"]).toBe("tight");
    expect(root.dataset["letterSpacing"]).toBe("relaxed");
    expect(root.dataset["contentWidth"]).toBe("narrow");
    expect(root.dataset["textAlign"]).toBe("justify");
    expect(root.props.get("--doc-font")).toBe(FONT_STACKS.kai);
    expect(root.props.get("--doc-lh")).toBe(String(LINE_HEIGHT_RATIOS.relaxed));
    expect(root.props.get("--doc-gap")).toBe(String(PARAGRAPH_SPACING_RATIOS.tight));
    expect(root.props.get("--doc-tracking")).toBe(String(LETTER_SPACING_RATIOS.relaxed));
    expect(root.props.get("--doc-width")).toBe(`${String(CONTENT_WIDTH_PIXELS.narrow)}px`);
    expect(root.props.get("--doc-align")).toBe("justify");
  });
});
