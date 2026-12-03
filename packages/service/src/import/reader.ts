/** What every input reader produces, and the reference handling that readers share. */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Chapter, Result } from "@margent/document";
import { decodeDataUri, type ImageLocation } from "./assets.js";
import type { LinkResolution } from "./html/convert.js";
import { remoteImage } from "./network.js";
import type { ImportWarning, InputKind, OriginalFile } from "./types.js";

export interface ReaderOutput {
  readonly kind: InputKind;
  readonly chapters: readonly Chapter[];
  readonly warnings: readonly ImportWarning[];
  readonly title: string;
  readonly authors: readonly string[];
  readonly language?: string;
  /** Whether the input declares itself fiction, such as by the subjects of an EPUB file. */
  readonly fiction?: boolean;
  /** Asset name of the input's cover image, when available. */
  readonly cover?: string;
  readonly originals: readonly OriginalFile[];
  /** For a Markdown file set, the resolved folder its text came from. */
  readonly folder?: string;
}

const SCHEME = /^([a-z][a-z0-9+.-]*):/iu;

/** The scheme of an address, in lowercase, or `undefined` for a relative reference. */
export function schemeOf(href: string): string | undefined {
  return SCHEME.exec(href)?.[1]?.toLowerCase();
}

/** Links to outside addresses that a reader can open: web addresses and e-mail addresses. */
export function externalLink(href: string): LinkResolution {
  const scheme = schemeOf(href);
  if (scheme === "http" || scheme === "https" || scheme === "mailto") {
    return { kind: "external", href };
  }
  return { kind: "unresolved" };
}

/** Splits a reference into its path and its decoded fragment. */
export function splitFragment(href: string): { path: string; fragment?: string } {
  const hash = href.indexOf("#");
  if (hash === -1) {
    return { path: href };
  }
  const raw = href.slice(hash + 1);
  let fragment = raw;
  try {
    fragment = decodeURIComponent(raw);
  } catch {
    // A fragment that is not valid percent-encoding is matched as written.
  }
  return { path: href.slice(0, hash), ...(fragment === "" ? {} : { fragment }) };
}

export function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Whether a subject of an e-book names fiction, such as "Fiction", "Detective and mystery
 * stories", or "Love stories", and not nonfiction.
 */
export function namesFiction(subject: string): boolean {
  return (
    /\b(fiction|novels?|stories|novellas?)\b|小说/iu.test(subject) &&
    !/\bnon-?fiction\b/iu.test(subject)
  );
}

async function readLocal(file: string): Promise<Result<Uint8Array, string>> {
  try {
    return { ok: true, value: new Uint8Array(await readFile(file)) };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      ok: false,
      error: code === "ENOENT" ? "file not found" : `cannot read file (${code ?? "error"})`,
    };
  }
}

async function readFirst(files: readonly string[]): Promise<Result<Uint8Array, string>> {
  let last: Result<Uint8Array, string> = { ok: false, error: "file not found" };
  for (const file of files) {
    last = await readLocal(file);
    if (last.ok) {
      return last;
    }
  }
  return last;
}

/** Folders that documentation generators serve at the root of a site. */
const SITE_ROOT_FOLDERS = ["", "public", "static"];

/**
 * Locates an image that a file on disk refers to: a data URI, a remote address, or a path
 * relative to the file's folder. In a file set, `siteRoot` is the set's folder: a path that
 * begins with `/` refers to it, or to its `public` or `static` folder, as documentation
 * generators serve them; outside a set such a path is an absolute path on disk.
 */
export function fileImageLocation(
  src: string,
  directory: string,
  fetchImpl: typeof globalThis.fetch,
  siteRoot?: string,
): ImageLocation {
  const scheme = schemeOf(src);
  if (scheme === "data") {
    const decoded = decodeDataUri(src);
    return { kind: "bytes", load: () => Promise.resolve(decoded) };
  }
  if (scheme === "http" || scheme === "https") {
    return { kind: "bytes", load: remoteImage(fetchImpl, src) };
  }
  if (scheme === "file") {
    try {
      const file = fileURLToPath(src);
      return { kind: "bytes", load: () => readLocal(file) };
    } catch {
      return { kind: "invalid", reason: "invalid file address" };
    }
  }
  if (scheme !== undefined) {
    return { kind: "invalid", reason: `unsupported scheme ${scheme}` };
  }
  const { path: relative } = splitFragment(src.split("?")[0] ?? src);
  const decoded = decodePath(relative);
  if (siteRoot !== undefined && decoded.startsWith("/")) {
    const files = SITE_ROOT_FOLDERS.map((folder) => path.join(siteRoot, folder, decoded));
    return { kind: "bytes", load: () => readFirst(files) };
  }
  const file = path.resolve(directory, decoded);
  return { kind: "bytes", load: () => readLocal(file) };
}
