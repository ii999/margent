import { describe, expect, it } from "vitest";

import { actionLabel, defaultLanguage } from "./i18n.js";

describe("defaultLanguage", () => {
  it("follows the first preferred language the interface offers", () => {
    expect(defaultLanguage(["en-US", "zh-Hans-US", "ja-US"])).toBe("en");
    expect(defaultLanguage(["zh-Hans-CN", "en-US"])).toBe("zh-Hans");
    expect(defaultLanguage(["ja-JP", "zh-TW", "en-US"])).toBe("zh-Hans");
  });

  it("falls back to English when no preferred language is offered", () => {
    expect(defaultLanguage(["ja-JP", "fr-FR"])).toBe("en");
    expect(defaultLanguage([])).toBe("en");
  });
});

describe("actionLabel", () => {
  it("strips trailing ellipses when requested", () => {
    expect(actionLabel("Manage…", true)).toBe("Manage");
    expect(actionLabel("管理…", true)).toBe("管理");
    expect(actionLabel("Export...", true)).toBe("Export");
    expect(actionLabel("Export", true)).toBe("Export");
  });

  it("preserves labels when stripping is off", () => {
    expect(actionLabel("Manage…", false)).toBe("Manage…");
    expect(actionLabel("导出…", false)).toBe("导出…");
  });
});
