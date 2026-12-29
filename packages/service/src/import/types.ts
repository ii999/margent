import type { SourceVersion } from "@margent/document";
import type {
  ImportError,
  ImportInput,
  ImportWarning,
  InputKind,
  SourceOrigin,
  TrustLevel,
} from "@margent/protocol";

export type { ImportError, ImportInput, ImportWarning, InputKind, SourceOrigin, TrustLevel };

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
  /** Whether the reader marked the source itself, on an earlier import, as their own writing. */
  readonly trusted?: boolean;
  /**
   * The network client for web pages and remote images. The default connects to the reader's
   * computer and local network only for a page there that the reader opened and for the reader's
   * own writing.
   */
  readonly fetch?: typeof globalThis.fetch;
  /**
   * The resolved folder that a Markdown file set's text must come from, kept from the version
   * that a new import of the same origin is compared with. Without it the selected folder is
   * resolved.
   */
  readonly folder?: string;
}

export interface SourceMetadata {
  readonly kind: InputKind;
  readonly title: string;
  readonly authors: readonly string[];
  /** A BCP 47 language tag, when the input declares one. */
  readonly language?: string;
  /** The importer's suggestion whether the source is fiction. */
  readonly fiction: boolean;
  /** Asset name of the source's cover image, when the input carries one. */
  readonly cover?: string;
  readonly origin: SourceOrigin;
  readonly importedAt: number;
  /** For a Markdown file set, the resolved folder its text came from. */
  readonly folder?: string;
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

export interface ImportedSource {
  readonly version: SourceVersion;
  readonly metadata: SourceMetadata;
  readonly trust: TrustLevel;
  readonly assets: readonly Asset[];
  readonly originals: readonly OriginalFile[];
  readonly warnings: readonly ImportWarning[];
}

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
    case "malformedKindle":
      return `${error.path} is not a valid AZW3 or MOBI file: ${error.reason}`;
    case "emptyFolder":
      return `${error.path} contains no Markdown files.`;
    case "outsideFolder":
      return `${error.path} leads outside ${error.folder}, so it was not read.`;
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
