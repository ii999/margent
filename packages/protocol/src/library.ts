/**
 * Sources in the library and their import.
 */

import { Type, type Static } from "typebox";

/** The ID of a source or a source version: ten lowercase letters and digits. */
export const Id = Type.String({ pattern: "^[a-z0-9]{10}$" });

/** The content-addressed filename of an image asset stored with a source version. */
export const AssetName = Type.String({ pattern: "^[0-9a-f]{32}\\.(png|jpg|gif|webp|avif|svg)$" });

/**
 * The ID of a window's reading session of a source, which also names the requests the reader
 * makes in it: a lowercase version-4 UUID that the window creates.
 */
export const SessionId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});

/** A conversation ID is one directory segment in the library. */
export const ConversationId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});

/** The kinds of input that the service imports. */
export const InputKind = Type.Union([
  Type.Literal("epub"),
  Type.Literal("azw3"),
  Type.Literal("mobi"),
  Type.Literal("markdown"),
  Type.Literal("markdownSet"),
  Type.Literal("plainText"),
  Type.Literal("webPage"),
]);
export type InputKind = Static<typeof InputKind>;

/** What the reader asked to import: a file or folder on disk, or the address of a web page. */
export const ImportInput = Type.Union([
  Type.Object({ kind: Type.Literal("path"), path: Type.String({ minLength: 1 }) }),
  Type.Object({ kind: Type.Literal("address"), url: Type.String({ minLength: 1 }) }),
]);
export type ImportInput = Static<typeof ImportInput>;

/**
 * The trust level of a source. A source is untrusted unless the reader has marked it, or the
 * folder it comes from, as their own writing.
 */
export const TrustLevel = Type.Union([Type.Literal("ownWriting"), Type.Literal("untrusted")]);
export type TrustLevel = Static<typeof TrustLevel>;

/**
 * Why a source has its trust level: the reader marked the source itself, a folder marked as the
 * reader's own writing contains its file, or nothing marks it.
 */
export const TrustBasis = Type.Union([
  Type.Literal("source"),
  Type.Literal("folder"),
  Type.Literal("default"),
]);
export type TrustBasis = Static<typeof TrustBasis>;

export const SourceOrigin = Type.Union([
  Type.Object({ kind: Type.Literal("path"), path: Type.String() }),
  Type.Object({ kind: Type.Literal("address"), url: Type.String(), finalUrl: Type.String() }),
]);
export type SourceOrigin = Static<typeof SourceOrigin>;

/**
 * Whether the latest version of a source was scanned for passages that address an AI agent. A
 * trusted source needs no scan. An untrusted source that was not scanned says why: the budget mode
 * switched the scan off, no model had a credential, or it was imported before the scan existed.
 */
export const ScanStatus = Type.Union([
  Type.Object({ state: Type.Literal("notNeeded") }),
  Type.Object({ state: Type.Literal("running") }),
  Type.Object({ state: Type.Literal("complete"), flagged: Type.Integer({ minimum: 0 }) }),
  /** A scan that ended before the end of the document, with the passages flagged until then. */
  Type.Object({ state: Type.Literal("failed"), flagged: Type.Integer({ minimum: 0 }) }),
  Type.Object({
    state: Type.Literal("notScanned"),
    reason: Type.Union([
      Type.Literal("budget"),
      Type.Literal("noCredential"),
      Type.Literal("notRun"),
    ]),
  }),
]);
export type ScanStatus = Static<typeof ScanStatus>;

/** A source as the library lists it, described by its latest version. */
export const SourceSummary = Type.Object({
  id: Id,
  versionId: Id,
  kind: InputKind,
  title: Type.String(),
  authors: Type.Array(Type.String()),
  language: Type.Optional(Type.String()),
  origin: SourceOrigin,
  /** When the source was added to the library: the import of its first version, in milliseconds since the Unix epoch. */
  importedAt: Type.Number(),
  /** When the latest version was made, if the source has more than one. */
  updatedAt: Type.Optional(Type.Number()),
  /** How many versions the source has. */
  versionCount: Type.Integer({ minimum: 1 }),
  /**
   * Whether the service follows the source's origin, a Markdown file, a Markdown file set, or a
   * plain-text file, and makes a new version when it changes.
   */
  observed: Type.Boolean(),
  trust: TrustLevel,
  trustBasis: TrustBasis,
  /**
   * Whether the source is fiction, which keeps answers within the part already read. The reader
   * sets it; until then it is the importer's suggestion.
   */
  fiction: Type.Boolean(),
  /** Whether the reader set `fiction` or it is the importer's suggestion. */
  fictionBasis: Type.Union([Type.Literal("source"), Type.Literal("importer")]),
  scan: ScanStatus,
  /** Content-addressed asset name of the source's cover image in this version, when available. */
  cover: Type.Optional(AssetName),
});
export type SourceSummary = Static<typeof SourceSummary>;

/**
 * Something the importer could not carry over. None of them prevents the import. `document` names
 * the file or page of the input that contained it.
 */
export const ImportWarning = Type.Union([
  Type.Object({
    kind: Type.Literal("imageUnavailable"),
    document: Type.String(),
    src: Type.String(),
    reason: Type.String(),
  }),
  /** An image that was not fetched because its address leads to this computer or its network. */
  Type.Object({
    kind: Type.Literal("imageOnLocalNetwork"),
    document: Type.String(),
    src: Type.String(),
  }),
  Type.Object({ kind: Type.Literal("imageInTable"), document: Type.String(), src: Type.String() }),
  Type.Object({
    kind: Type.Literal("unresolvedLink"),
    document: Type.String(),
    href: Type.String(),
  }),
  Type.Object({
    kind: Type.Literal("unresolvedFootnote"),
    document: Type.String(),
    href: Type.String(),
  }),
  Type.Object({
    kind: Type.Literal("unsupportedContent"),
    document: Type.String(),
    element: Type.String(),
  }),
  Type.Object({
    kind: Type.Literal("malformedXhtml"),
    document: Type.String(),
    reason: Type.String(),
  }),
  Type.Object({ kind: Type.Literal("emptyChapter"), document: Type.String() }),
  Type.Object({ kind: Type.Literal("unlistedFile"), document: Type.String() }),
]);
export type ImportWarning = Static<typeof ImportWarning>;

/** Why an input was not imported. Each error carries what the reader needs to act on it. */
export const ImportError = Type.Union([
  Type.Object({ kind: Type.Literal("notFound"), path: Type.String() }),
  Type.Object({ kind: Type.Literal("unreadable"), path: Type.String(), reason: Type.String() }),
  Type.Object({
    kind: Type.Literal("unsupportedInput"),
    path: Type.String(),
    supported: Type.Array(Type.String()),
  }),
  Type.Object({ kind: Type.Literal("invalidAddress"), url: Type.String() }),
  Type.Object({ kind: Type.Literal("drmProtected"), path: Type.String(), scheme: Type.String() }),
  Type.Object({ kind: Type.Literal("malformedEpub"), path: Type.String(), reason: Type.String() }),
  Type.Object({
    kind: Type.Literal("malformedKindle"),
    path: Type.String(),
    reason: Type.String(),
  }),
  Type.Object({ kind: Type.Literal("emptyFolder"), path: Type.String() }),
  /** A file that a Markdown set's settings or index name resolves outside the imported folder. */
  Type.Object({ kind: Type.Literal("outsideFolder"), path: Type.String(), folder: Type.String() }),
  Type.Object({ kind: Type.Literal("fetchFailed"), url: Type.String(), reason: Type.String() }),
  Type.Object({
    kind: Type.Literal("notWebPage"),
    url: Type.String(),
    contentType: Type.String(),
  }),
  Type.Object({ kind: Type.Literal("noMainContent"), url: Type.String() }),
  Type.Object({
    kind: Type.Literal("tooLarge"),
    location: Type.String(),
    limitBytes: Type.Number(),
  }),
]);
export type ImportError = Static<typeof ImportError>;

/** A document in the library whose files are damaged or still arriving from synchronization. */
export const UnreadableDocument = Type.Object({
  id: Id,
  /** Its title or the name of the file it was imported from, when either can still be read. */
  title: Type.Optional(Type.String()),
});
export type UnreadableDocument = Static<typeof UnreadableDocument>;

export const LibraryResponse = Type.Object({
  sources: Type.Array(SourceSummary),
  /** The documents that cannot be read, which `sources` leaves out. Absent when there are none. */
  unreadable: Type.Optional(Type.Array(UnreadableDocument)),
});

/** One version of a source. */
export const VersionSummary = Type.Object({
  id: Id,
  title: Type.String(),
  /** Milliseconds since the Unix epoch. */
  importedAt: Type.Number(),
  current: Type.Boolean(),
});
export type VersionSummary = Static<typeof VersionSummary>;

/** The versions of a source, the latest last. */
export const VersionsResponse = Type.Object({ versions: Type.Array(VersionSummary) });
export type VersionsResponse = Static<typeof VersionsResponse>;

/**
 * The outcome of checking a source's origin for a newer version.
 *
 * - `updated`: the origin changed, and `source` describes the new version. `reanchored` and
 *   `detached` count the patches of the new layer that are attached and detached in it, and
 *   `rulesLeft` the rules whose chapter or block the new version no longer has.
 * - `unchanged`: the origin holds the content of the latest version.
 * - `failed`: the origin could not be read or imported, for `error`.
 */
export const UpdateSourceResponse = Type.Union([
  Type.Object({
    outcome: Type.Literal("updated"),
    source: SourceSummary,
    reanchored: Type.Integer({ minimum: 0 }),
    detached: Type.Integer({ minimum: 0 }),
    rulesLeft: Type.Integer({ minimum: 0 }),
  }),
  Type.Object({ outcome: Type.Literal("unchanged") }),
  Type.Object({ outcome: Type.Literal("failed"), error: ImportError }),
]);
export type UpdateSourceResponse = Static<typeof UpdateSourceResponse>;
export type LibraryResponse = Static<typeof LibraryResponse>;

export const ImportRequest = Type.Object({ input: ImportInput });
export type ImportRequest = Static<typeof ImportRequest>;

export const ImportResponse = Type.Union([
  Type.Object({
    ok: Type.Literal(true),
    source: SourceSummary,
    warnings: Type.Array(ImportWarning),
  }),
  Type.Object({ ok: Type.Literal(false), error: ImportError }),
]);
export type ImportResponse = Static<typeof ImportResponse>;

/** Marks a source as the reader's own writing, or removes the mark with `null`. */
export const SourceTrustRequest = Type.Object({
  trust: Type.Union([TrustLevel, Type.Null()]),
});
export type SourceTrustRequest = Static<typeof SourceTrustRequest>;

/** The answer to a change of a source's trust level or of its fiction property. */
export const SourceResponse = Type.Object({ source: SourceSummary });
export type SourceResponse = Static<typeof SourceResponse>;
