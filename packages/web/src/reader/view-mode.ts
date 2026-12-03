import type { InputKind } from "@margent/protocol";
import type { ViewForm } from "../surface/surface.js";

/**
 * E-book formats that support selectable scrolling and paginated reading modes with a shared
 * persisted preference across books.
 */
export function isBookKind(kind: InputKind): boolean {
  return kind === "epub" || kind === "azw3" || kind === "mobi";
}

/**
 * Whether scrolling mode displays one chapter/file at a time instead of concatenating every
 * chapter sequentially. Markdown folders open one file per view so reading focus, scrubbing,
 * and navigation stay scoped to the active file.
 */
export function isSingleChapterScroll(kind: InputKind): boolean {
  return kind === "markdownSet";
}

/**
 * Resolves the active reading view mode for a document:
 * - E-books (`epub`, `azw3`, `mobi`) honor the saved e-book preference (`savedBookView`),
 *   defaulting to `"pages"` when unset.
 * - Markdown, Markdown folders, plain text, and web pages prioritize continuous scrolling: they
 *   always open in `"scroll"` regardless of the saved e-book preference, unless the reader
 *   explicitly overrides the view for the currently open document.
 */
export function resolveViewForm(
  kind: InputKind,
  savedBookView: ViewForm | undefined,
  documentOverride?: ViewForm,
): ViewForm {
  if (isBookKind(kind)) {
    return savedBookView ?? "pages";
  }
  return documentOverride ?? "scroll";
}
