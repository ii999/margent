import { win32 } from "node:path";
import type {
  ImportError,
  MobileImportError,
  ImportResponse,
  ImportWarning,
  MobileSettings,
  MobileSourceSummary,
  RouteName,
  RouteResponse,
  SourceSummary,
  UpdateSourceResponse,
} from "@margent/protocol";

function fileName(path: string): string {
  return win32.basename(path) || "File";
}
function webAddress(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    /* Invalid addresses may also contain filesystem paths. */
  }
  return "";
}
function source(value: SourceSummary): MobileSourceSummary {
  const {
    id,
    versionId,
    kind,
    title,
    authors,
    importedAt,
    updatedAt,
    versionCount,
    language,
    observed,
    trust,
    trustBasis,
    fiction,
    fictionBasis,
    scan,
    cover,
  } = value;
  const origin =
    value.origin.kind === "path"
      ? { kind: "path" as const, path: fileName(value.origin.path) }
      : {
          kind: "address" as const,
          url: webAddress(value.origin.url),
          finalUrl: webAddress(value.origin.finalUrl),
        };
  return {
    id,
    versionId,
    kind,
    title,
    authors,
    origin,
    importedAt,
    versionCount,
    observed,
    trust,
    trustBasis,
    fiction,
    fictionBasis,
    scan:
      scan.state === "complete" || scan.state === "failed"
        ? { state: scan.state, flagged: scan.flagged }
        : scan.state === "notScanned"
          ? { state: scan.state, reason: scan.reason }
          : { state: scan.state },
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(language !== undefined ? { language } : {}),
    ...(cover !== undefined ? { cover } : {}),
  };
}

function importError(error: ImportError): MobileImportError {
  switch (error.kind) {
    case "notFound":
    case "emptyFolder":
    case "unsupportedInput":
      return error.kind === "unsupportedInput"
        ? { kind: error.kind, path: fileName(error.path), supported: error.supported }
        : { kind: error.kind, path: fileName(error.path) };
    case "outsideFolder":
      return { kind: error.kind, path: fileName(error.path), folder: fileName(error.folder) };
    case "unreadable":
    case "malformedEpub":
    case "malformedKindle":
      return {
        kind: error.kind,
        path: fileName(error.path),
        reason: "Check the original file on the desktop.",
      };
    case "drmProtected":
      return { kind: error.kind, path: fileName(error.path), scheme: "DRM" };
    case "tooLarge":
      return { kind: error.kind, location: fileName(error.location), limitBytes: error.limitBytes };
    case "fetchFailed":
      return {
        kind: error.kind,
        url: webAddress(error.url),
        reason: "Check the address and try again.",
      };
    case "notWebPage":
      return { kind: error.kind, url: webAddress(error.url), contentType: "non-HTML" };
    case "noMainContent":
    case "invalidAddress":
      return { kind: error.kind, url: webAddress(error.url) };
  }
}
function warning(value: ImportWarning): ImportWarning {
  const document = fileName(value.document);
  switch (value.kind) {
    case "imageUnavailable":
      return { kind: value.kind, document, src: fileName(value.src), reason: "Image unavailable." };
    case "imageOnLocalNetwork":
    case "imageInTable":
      return { kind: value.kind, document, src: fileName(value.src) };
    case "unresolvedLink":
    case "unresolvedFootnote":
      return { kind: value.kind, document, href: fileName(value.href) };
    case "malformedXhtml":
      return { kind: value.kind, document, reason: "Check the markup on the desktop." };
    case "unsupportedContent":
      return { kind: value.kind, document, element: fileName(value.element) };
    default:
      return { kind: value.kind, document };
  }
}
export function mobileResponse(name: RouteName, value: unknown): unknown {
  if (name === "settings" || name === "setBudget") {
    const { budget, gate } = value as NonNullable<RouteResponse<"settings">>;
    return {
      budget: {
        mode: budget.mode,
        ...(budget.proactive !== undefined && { proactive: budget.proactive }),
        lowBudget: {
          importScan: budget.lowBudget.importScan,
          rulesAhead: budget.lowBudget.rulesAhead,
          ...(budget.lowBudget.markers !== undefined && { markers: budget.lowBudget.markers }),
          ...(budget.lowBudget.prepared !== undefined && { prepared: budget.lowBudget.prepared }),
        },
        ...(budget.tokenBudget ? { tokenBudget: budget.tokenBudget } : {}),
      },
      gate: { link: gate.link, image: gate.image },
    } satisfies MobileSettings;
  }
  if (name === "library") {
    const { sources, unreadable } = value as NonNullable<RouteResponse<"library">>;
    return {
      sources: sources.map(source),
      ...(unreadable === undefined
        ? {}
        : {
            unreadable: unreadable.map(({ id, title }) => ({
              id,
              ...(title === undefined ? {} : { title }),
            })),
          }),
    };
  }
  if (name === "setSourceFiction")
    return { source: source((value as NonNullable<RouteResponse<"setSourceFiction">>).source) };
  if (name === "document" || name === "versionDocument") {
    const record = value as NonNullable<RouteResponse<"document">>;
    return { ...record, source: source(record.source) };
  }
  if (name === "updateSource") {
    const record = value as UpdateSourceResponse;
    if (record.outcome === "updated") return { ...record, source: source(record.source) };
    if (record.outcome === "failed") return { ...record, error: importError(record.error) };
  }
  if (name === "importSource") {
    const record = value as ImportResponse;
    return record.ok
      ? { ...record, source: source(record.source), warnings: record.warnings.map(warning) }
      : { ...record, error: importError(record.error) };
  }
  return value;
}
