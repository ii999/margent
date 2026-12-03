import { describe, expect, it } from "vitest";
import type { InputKind } from "@margent/protocol";
import { isBookKind, isSingleChapterScroll, resolveViewForm } from "./view-mode.js";

describe("view mode resolution", () => {
  it("classifies EPUB, AZW3, and MOBI as e-books and other inputs as documents", () => {
    const books: readonly InputKind[] = ["epub", "azw3", "mobi"];
    const docs: readonly InputKind[] = ["markdown", "markdownSet", "plainText", "webPage"];
    for (const kind of books) expect(isBookKind(kind)).toBe(true);
    for (const kind of docs) expect(isBookKind(kind)).toBe(false);
  });

  it("lets e-books choose between pages and scroll, defaulting to pages", () => {
    for (const kind of ["epub", "azw3", "mobi"] as const) {
      expect(resolveViewForm(kind, undefined)).toBe("pages");
      expect(resolveViewForm(kind, "scroll")).toBe("scroll");
      expect(resolveViewForm(kind, "pages")).toBe("pages");
    }
  });

  it("prioritizes scroll mode for markdown, web pages, and plain text even when books use pages", () => {
    for (const kind of ["markdown", "markdownSet", "plainText", "webPage"] as const) {
      expect(resolveViewForm(kind, undefined)).toBe("scroll");
      expect(resolveViewForm(kind, "pages")).toBe("scroll");
      expect(resolveViewForm(kind, "scroll")).toBe("scroll");
      expect(resolveViewForm(kind, "pages", "pages")).toBe("pages");
      expect(resolveViewForm(kind, "pages", "scroll")).toBe("scroll");
    }
  });

  it("enables single-chapter scrolling only for multi-file Markdown folders", () => {
    expect(isSingleChapterScroll("markdownSet")).toBe(true);
    for (const kind of ["epub", "azw3", "mobi", "markdown", "plainText", "webPage"] as const) {
      expect(isSingleChapterScroll(kind)).toBe(false);
    }
  });
});
