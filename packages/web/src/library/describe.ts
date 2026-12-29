/**
 * Reader-facing descriptions of sources, import errors, and import warnings.
 */

import type {
  ImportError,
  ImportWarning,
  InputKind,
  ScanStatus,
  SourceSummary,
  UpdateSourceResponse,
} from "@margent/protocol";
import { call, ServiceError } from "../api.js";
import type { Translator } from "../i18n/i18n.js";

export function kindLabel(t: Translator, kind: InputKind): string {
  switch (kind) {
    case "epub":
      return t("kind.epub");
    case "azw3":
      return t("kind.azw3");
    case "mobi":
      return t("kind.mobi");
    case "markdown":
      return t("kind.markdown");
    case "markdownSet":
      return t("kind.markdownSet");
    case "plainText":
      return t("kind.plainText");
    case "webPage":
      return t("kind.webPage");
  }
}

/** Where a source came from: the file's name, or the host of the page. */
export function originLabel(source: SourceSummary): string {
  if (source.origin.kind === "address") {
    try {
      return new URL(source.origin.finalUrl).host;
    } catch {
      return source.origin.finalUrl;
    }
  }
  return source.origin.path.split(/[/\\]/u).filter(Boolean).at(-1) ?? source.origin.path;
}

export function describeImportError(t: Translator, error: ImportError): string {
  switch (error.kind) {
    case "notFound":
      return t("importError.notFound", { path: error.path });
    case "unreadable":
      return t("importError.unreadable", { path: error.path, reason: error.reason });
    case "unsupportedInput":
      return t("importError.unsupportedInput", { path: error.path });
    case "invalidAddress":
      return t("importError.invalidAddress", { url: error.url });
    case "drmProtected":
      return t("importError.drmProtected", { path: error.path, scheme: error.scheme });
    case "malformedEpub":
      return t("importError.malformedEpub", { path: error.path, reason: error.reason });
    case "malformedKindle":
      return t("importError.malformedKindle", { path: error.path, reason: error.reason });
    case "emptyFolder":
      return t("importError.emptyFolder", { path: error.path });
    case "outsideFolder":
      return t("importError.outsideFolder", { path: error.path, folder: error.folder });
    case "fetchFailed":
      return t("importError.fetchFailed", { url: error.url, reason: error.reason });
    case "notWebPage":
      return t("importError.notWebPage", { url: error.url, contentType: error.contentType });
    case "noMainContent":
      return t("importError.noMainContent", { url: error.url });
    case "tooLarge":
      return t("importError.tooLarge", {
        location: error.location,
        size: `${String(Math.round(error.limitBytes / 1024 / 1024))} MB`,
      });
  }
}

export function describeWarning(t: Translator, warning: ImportWarning): string {
  switch (warning.kind) {
    case "imageUnavailable":
      return t("importWarning.imageUnavailable", { src: warning.src, document: warning.document });
    case "imageOnLocalNetwork":
      return t("importWarning.imageOnLocalNetwork", {
        src: warning.src,
        document: warning.document,
      });
    case "imageInTable":
      return t("importWarning.imageInTable", { src: warning.src, document: warning.document });
    case "unresolvedLink":
      return t("importWarning.unresolvedLink", { href: warning.href, document: warning.document });
    case "unresolvedFootnote":
      return t("importWarning.unresolvedFootnote", {
        href: warning.href,
        document: warning.document,
      });
    case "unsupportedContent":
      return t("importWarning.unsupportedContent", {
        element: warning.element,
        document: warning.document,
      });
    case "malformedXhtml":
      return t("importWarning.malformedXhtml", { document: warning.document });
    case "emptyChapter":
      return t("importWarning.emptyChapter", { document: warning.document });
    case "unlistedFile":
      return t("importWarning.unlistedFile", { document: warning.document });
  }
}

export function describeScanStatus(t: Translator, scan: ScanStatus): string | undefined {
  switch (scan.state) {
    case "notNeeded":
      return undefined;
    case "running":
      return t("scan.running");
    case "complete":
      return scan.flagged === 0
        ? t("scan.complete.clean")
        : t.plural("scan.complete.flagged", scan.flagged);
    case "failed":
      return scan.flagged === 0 ? t("scan.failed") : t.plural("scan.failed.flagged", scan.flagged);
    case "notScanned":
      return t(`scan.notScanned.${scan.reason}`);
  }
}

export function describeScanError(t: Translator, error: unknown): string {
  const code = error instanceof ServiceError ? error.code : undefined;
  switch (code) {
    case "noCredential":
      return t("scan.error.noCredential");
    case "notNeeded":
      return t("scan.error.notNeeded");
    case "notFound":
      return t("scan.error.notFound");
    default:
      return t("scan.error.unavailable");
  }
}

/** The outcome of a check for a newer version of a source, as a sentence. */
export function describeUpdate(
  t: Translator,
  title: string,
  outcome: UpdateSourceResponse,
): string {
  switch (outcome.outcome) {
    case "updated":
      return t("update.updated", { title });
    case "unchanged":
      return t("update.unchanged", { title });
    case "failed":
      return t("update.failed", { title, reason: describeImportError(t, outcome.error) });
  }
}

/** Asks the service for a newer version of a source and describes the outcome. */
export async function checkForUpdate(t: Translator, source: SourceSummary): Promise<string> {
  try {
    const outcome = await call("updateSource", { sourceId: source.id }, null);
    return outcome === null ? t("update.unavailable") : describeUpdate(t, source.title, outcome);
  } catch {
    return t("update.unavailable");
  }
}
