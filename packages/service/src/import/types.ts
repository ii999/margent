import type { SourceVersion } from "@interleaf/document";

/** The kinds of input that stage 1 imports. */
export type InputKind = "epub" | "markdown" | "markdownSet" | "plainText" | "webPage";

/** What the reader asked to import: a file or folder on disk, or the address of a web page. */
export type ImportInput =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "address"; readonly url: string };

export interface ImportOptions {
  /** The ID of the new source version. Block and chapter IDs are derived from it. */
  readonly versionId: string;
  /** The time of import in milliseconds since the Unix epoch. */
  readonly importedAt: number;
  /**
   * Absolute paths of files and folders that the reader has marked as their own writing. A file
   * at one of these paths, or inside one of these folders, is imported as trusted.
   */
  readonly ownWriting: readonly string[];
  /** The network client for web pages and remote images. Defaults to the global `fetch`. */
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * The trust level of a source. A source is untrusted unless the reader has marked it, or the
 * folder it comes from, as their own writing.
 */
export type TrustLevel = "ownWriting" | "untrusted";

export type SourceOrigin =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "address"; readonly url: string; readonly finalUrl: string };

export interface SourceMetadata {
  readonly kind: InputKind;
  readonly title: string;
  readonly authors: readonly string[];
  /** A BCP 47 language tag, when the input declares one. */
  readonly language?: string;
  readonly origin: SourceOrigin;
  readonly importedAt: number;
}

/** A local copy of an image. Figures refer to it by `name`, which is unique within the version. */
export interface Asset {
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/** A file the content was read from, kept as it was read. Images are in `assets` instead. */
export interface OriginalFile {
  /** Path relative to the version's folder of originals, with `/` as separator. */
  readonly path: string;
  readonly bytes: Uint8Array;
}

/**
 * Something the importer could not carry over, reported with the source version so that the
 * reader can see what is missing. None of them prevents the import.
 */
export type ImportWarning =
  | {
      readonly kind: "imageUnavailable";
      readonly document: string;
      readonly src: string;
      readonly reason: string;
    }
  | { readonly kind: "imageInTable"; readonly document: string; readonly src: string }
  | { readonly kind: "unresolvedLink"; readonly document: string; readonly href: string }
  | { readonly kind: "unresolvedFootnote"; readonly document: string; readonly href: string }
  | { readonly kind: "unsupportedContent"; readonly document: string; readonly element: string }
  | { readonly kind: "malformedXhtml"; readonly document: string; readonly reason: string }
  | { readonly kind: "emptyChapter"; readonly document: string }
  | { readonly kind: "unlistedFile"; readonly document: string };

export interface ImportedSource {
  readonly version: SourceVersion;
  readonly metadata: SourceMetadata;
  readonly trust: TrustLevel;
  readonly assets: readonly Asset[];
  readonly originals: readonly OriginalFile[];
  readonly warnings: readonly ImportWarning[];
}

/** Why an input was not imported. Each error carries what the reader needs to act on it. */
export type ImportError =
  | { readonly kind: "notFound"; readonly path: string }
  | { readonly kind: "unreadable"; readonly path: string; readonly reason: string }
  | {
      readonly kind: "unsupportedInput";
      readonly path: string;
      readonly supported: readonly string[];
    }
  | { readonly kind: "invalidAddress"; readonly url: string }
  | { readonly kind: "drmProtected"; readonly path: string; readonly scheme: string }
  | { readonly kind: "malformedEpub"; readonly path: string; readonly reason: string }
  | { readonly kind: "emptyFolder"; readonly path: string }
  | { readonly kind: "fetchFailed"; readonly url: string; readonly reason: string }
  | { readonly kind: "notWebPage"; readonly url: string; readonly contentType: string }
  | { readonly kind: "noMainContent"; readonly url: string }
  | { readonly kind: "tooLarge"; readonly location: string; readonly limitBytes: number };

/** An English description of an import error for logs and developer tools. */
export function describeImportError(error: ImportError): string {
  switch (error.kind) {
    case "notFound":
      return `Nothing exists at ${error.path}.`;
    case "unreadable":
      return `${error.path} could not be read: ${error.reason}`;
    case "unsupportedInput":
      return `${error.path} is not a supported input. Supported: ${error.supported.join(", ")}.`;
    case "invalidAddress":
      return `${error.url} is not an http or https address.`;
    case "drmProtected":
      return `${error.path} is protected by DRM (${error.scheme}) and cannot be imported.`;
    case "malformedEpub":
      return `${error.path} is not a valid EPUB file: ${error.reason}`;
    case "emptyFolder":
      return `${error.path} contains no Markdown files.`;
    case "fetchFailed":
      return `${error.url} could not be fetched: ${error.reason}`;
    case "notWebPage":
      return `${error.url} is not a web page (content type ${error.contentType}).`;
    case "noMainContent":
      return `No main content was found on ${error.url}.`;
    case "tooLarge":
      return `${error.location} exceeds the limit of ${String(error.limitBytes)} bytes.`;
  }
}
