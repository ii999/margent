import { describe, expect, it } from "vitest";

import { defaultLanguage } from "./i18n.js";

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
