/**
 * The import of an input into a source version.
 *
 * `importSource` is the one entry point. It takes a path on disk or the address of a web page,
 * infers the kind of input, and returns the source version with its metadata, trust level,
 * local copies of its images, the original files, and warnings about anything it could not
 * carry over; or an error that says why the input was not imported. It writes nothing: storing
 * the result is the library's task.
 */

import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { Result } from "@margent/document";
import { AssetStore } from "./assets.js";
import { extractEpubCoverFromBytes, importEpub } from "./epub.js";
import { IdAllocator } from "./ids.js";
import { extractKindleCoverFromBytes, importKindle, KINDLE_EXTENSIONS } from "./kindle/index.js";
import { importMarkdownFile, importMarkdownSet, MARKDOWN_EXTENSIONS } from "./markdown-files.js";
import { openedPageFetch, publicFetch } from "./public-fetch.js";
import type { ReaderOutput } from "./reader.js";
import { decodeText, plainTextBlocks, plainTextMetadata } from "./text.js";
import type {
  Asset,
  ImportedSource,
  ImportError,
  ImportInput,
  ImportOptions,
  InputKind,
  SourceOrigin,
  TrustLevel,
} from "./types.js";
import { importWebPage } from "./web.js";

export type * from "./types.js";
export { describeImportError } from "./types.js";

/** Extracts the cover image from an already-stored original e-book file, when present. */
export function extractCoverFromOriginal(kind: InputKind, bytes: Uint8Array): Asset | undefined {
  switch (kind) {
    case "epub":
      return extractEpubCoverFromBytes(bytes);
    case "azw3":
    case "mobi":
      return extractKindleCoverFromBytes(bytes);
    default:
      return undefined;
  }
}

const PLAIN_TEXT_EXTENSIONS = [".txt", ".text"];
const SUPPORTED = [
  ".epub",
  ...KINDLE_EXTENSIONS,
  ...MARKDOWN_EXTENSIONS,
  ...PLAIN_TEXT_EXTENSIONS,
  "a folder of Markdown files",
];

async function canonical(file: string): Promise<string | undefined> {
  try {
    return await realpath(file);
  } catch {
    return undefined;
  }
}

/** A file or folder is the reader's own writing if it is, or lies inside, a marked path. */
export async function trustOfPath(
  file: string,
  ownWriting: readonly string[],
): Promise<TrustLevel> {
  const target = await canonical(file);
  if (target === undefined) {
    return "untrusted";
  }
  for (const marked of ownWriting) {
    const root = await canonical(marked);
    if (
      root !== undefined &&
      (target === root || target.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`))
    ) {
      return "ownWriting";
    }
  }
  return "untrusted";
}

async function readPath(
  file: string,
  environment: { ids: IdAllocator; assets: AssetStore; fetch: typeof globalThis.fetch },
  folder: string | undefined,
): Promise<Result<ReaderOutput, ImportError>> {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === "ENOENT"
      ? { ok: false, error: { kind: "notFound", path: file } }
      : { ok: false, error: { kind: "unreadable", path: file, reason: code ?? String(error) } };
  }
  if (info.isDirectory()) {
    return importMarkdownSet(file, environment, folder);
  }
  // A Markdown set whose folder now resolves to a file is not read as that file.
  if (folder !== undefined) {
    return { ok: false, error: { kind: "outsideFolder", path: file, folder } };
  }
  const extension = path.extname(file).toLowerCase();
  if (extension === ".epub") {
    return importEpub(file, environment);
  }
  if ((KINDLE_EXTENSIONS as readonly string[]).includes(extension)) {
    return importKindle(file, environment);
  }
  if (MARKDOWN_EXTENSIONS.includes(extension)) {
    return importMarkdownFile(file, environment);
  }
  if (PLAIN_TEXT_EXTENSIONS.includes(extension)) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(file));
    } catch (error) {
      return { ok: false, error: { kind: "unreadable", path: file, reason: String(error) } };
    }
    const text = decodeText(bytes).text;
    const metadata = plainTextMetadata(text);
    const blocks = plainTextBlocks(text, environment.ids);
    const title = metadata.title ?? path.basename(file, extension);
    return {
      ok: true,
      value: {
        kind: "plainText",
        chapters: blocks.length === 0 ? [] : [{ id: environment.ids.allocate(), title, blocks }],
        warnings: [],
        title,
        authors: metadata.author === undefined ? [] : [metadata.author],
        originals: [{ path: path.basename(file), bytes }],
      },
    };
  }
  return { ok: false, error: { kind: "unsupportedInput", path: file, supported: SUPPORTED } };
}

/** Imports a file, a folder of Markdown files, or a web page as a new source version. */
export async function importSource(
  input: ImportInput,
  options: ImportOptions,
): Promise<Result<ImportedSource, ImportError>> {
  const environment = { ids: new IdAllocator(options.versionId), assets: new AssetStore() };
  const trusted = options.trusted === true;
  let output: ReaderOutput;
  let origin: SourceOrigin;
  let trust: TrustLevel;
  if (input.kind === "address") {
    const read = await importWebPage(input.url, {
      ...environment,
      fetch: options.fetch ?? (trusted ? globalThis.fetch : openedPageFetch()),
    });
    if (!read.ok) {
      return read;
    }
    output = read.value;
    origin = { kind: "address", url: input.url, finalUrl: read.value.finalUrl };
    trust = "untrusted";
  } else {
    const file = path.resolve(input.path);
    trust = await trustOfPath(file, options.ownWriting);
    // The reader's own notes may show images of a server at home or at work.
    const own = trusted || trust === "ownWriting";
    const read = await readPath(
      file,
      { ...environment, fetch: options.fetch ?? (own ? globalThis.fetch : publicFetch) },
      options.folder,
    );
    if (!read.ok) {
      return read;
    }
    output = read.value;
    origin = { kind: "path", path: file };
  }
  return {
    ok: true,
    value: {
      version: { id: options.versionId, chapters: output.chapters },
      metadata: {
        kind: output.kind,
        title: output.title,
        authors: output.authors,
        ...(output.language === undefined ? {} : { language: output.language }),
        fiction: output.fiction ?? false,
        ...(output.cover === undefined ? {} : { cover: output.cover }),
        origin,
        importedAt: options.importedAt,
        ...(output.folder === undefined ? {} : { folder: output.folder }),
      },
      trust,
      assets: environment.assets.list(),
      originals: output.originals,
      warnings: output.warnings,
    },
  };
}
