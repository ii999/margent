/**
 * Import of a Markdown file and of a Markdown file set.
 *
 * A file set is a folder of Markdown files that link to one another, such as the documentation
 * of a software project. Each file is a chapter. The order of the chapters comes from the set's
 * index when it has one, which is an mdBook or GitBook `SUMMARY.md`, the `nav` of an MkDocs
 * `mkdocs.yml`, or a docsify `_sidebar.md`, and from the folder structure otherwise. Files the
 * index does not list follow the listed ones and are reported. Links between the files become
 * location links.
 *
 * The files are only read. The product never writes to a file that the reader keeps on disk.
 */

import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { Result } from "@margent/document";
import type { Link, Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { parse as parseYaml } from "yaml";
import { imageLookup, loadImages, type AssetStore } from "./assets.js";
import {
  convertDocuments,
  imageSources,
  type HtmlDocument,
  type LinkResolution,
} from "./html/convert.js";
import type { IdAllocator } from "./ids.js";
import { parseMarkdown, type MarkdownDocument } from "./markdown.js";
import {
  decodePath,
  externalLink,
  fileImageLocation,
  schemeOf,
  splitFragment,
  type ReaderOutput,
} from "./reader.js";
import { decodeText } from "./text.js";
import type { ImportError, ImportWarning, OriginalFile } from "./types.js";

export const MARKDOWN_EXTENSIONS = [".md", ".markdown", ".mdown", ".mkd"];

interface Environment {
  readonly ids: IdAllocator;
  readonly assets: AssetStore;
  readonly fetch: typeof globalThis.fetch;
}

function isMarkdownFile(name: string): boolean {
  return MARKDOWN_EXTENSIONS.includes(path.extname(name).toLowerCase());
}

async function readBytes(file: string): Promise<Result<Uint8Array, ImportError>> {
  try {
    return { ok: true, value: new Uint8Array(await readFile(file)) };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === "ENOENT"
      ? { ok: false, error: { kind: "notFound", path: file } }
      : { ok: false, error: { kind: "unreadable", path: file, reason: code ?? String(error) } };
  }
}

export async function importMarkdownFile(
  file: string,
  environment: Environment,
): Promise<Result<ReaderOutput, ImportError>> {
  const bytes = await readBytes(file);
  if (!bytes.ok) {
    return bytes;
  }
  const parsed = parseMarkdown(decodeText(bytes.value).text);
  const directory = path.dirname(file);
  const outcomes = await loadImages(
    imageSources(parsed.body),
    (src) => fileImageLocation(src, directory, environment.fetch),
    environment.assets,
  );
  const key = path.basename(file);
  const document: HtmlDocument = {
    key,
    body: parsed.body,
    resolveLink: (href) => {
      if (schemeOf(href) !== undefined) {
        return externalLink(href);
      }
      const { path: target, fragment } = splitFragment(href);
      if (target === "" || path.resolve(directory, decodePath(target)) === file) {
        return { kind: "internal", document: key, ...(fragment === undefined ? {} : { fragment }) };
      }
      return { kind: "unresolved" };
    },
    image: imageLookup(outcomes),
  };
  const conversion = convertDocuments([document], environment.ids);
  return {
    ok: true,
    value: {
      kind: "markdown",
      chapters: conversion.chapters,
      warnings: conversion.warnings,
      title: parsed.title ?? path.basename(file, path.extname(file)),
      authors: parsed.authors,
      ...(parsed.language === undefined ? {} : { language: parsed.language }),
      originals: [{ path: key, bytes: bytes.value }],
    },
  };
}

interface IndexEntry {
  /** The reference as the index writes it, relative to the index's folder or to the root. */
  readonly href: string;
  readonly title?: string;
}

type IndexKind = "summary" | "docsify" | "mkdocs";

interface SetIndex {
  /** The folder whose Markdown files form the set. */
  readonly root: string;
  /** The index file, relative to the selected folder, if the set has one. */
  readonly indexFile?: string;
  /** The index file relative to `root`; references in the index are relative to its folder. */
  readonly indexInRoot?: string;
  readonly kind?: IndexKind;
  readonly entries: readonly IndexEntry[];
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

function toPosix(relative: string): string {
  return relative.split(path.sep).join("/");
}

/** The links of a Markdown index in document order. */
function indexLinks(text: string): IndexEntry[] {
  const tree = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const entries: IndexEntry[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "link") {
      const link: Link = node;
      if (link.url !== "") {
        entries.push({ href: link.url, title: toString(link).trim() });
      }
      return;
    }
    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  visit(tree);
  return entries;
}

function mkdocsNav(nav: unknown, out: IndexEntry[], title?: string): void {
  if (typeof nav === "string") {
    out.push({ href: nav, ...(title === undefined ? {} : { title }) });
    return;
  }
  if (Array.isArray(nav)) {
    for (const entry of nav) {
      mkdocsNav(entry, out);
    }
    return;
  }
  if (typeof nav === "object" && nav !== null) {
    for (const [key, value] of Object.entries(nav)) {
      mkdocsNav(value, out, typeof value === "string" ? key : undefined);
    }
  }
}

async function markdownIndex(
  base: string,
  folder: string,
  root: string,
  file: string,
  kind: IndexKind,
): Promise<SetIndex> {
  return {
    root,
    indexFile: toPosix(path.relative(folder, file)),
    indexInRoot: toPosix(path.relative(root, file)),
    kind,
    entries: indexLinks(await readTextInside(base, file)),
  };
}

/** A file of a Markdown set that resolves outside the folder the reader imported. */
class OutsideFolder extends Error {
  constructor(readonly file: string) {
    super(`${file} lies outside the imported folder.`);
  }
}

function within(base: string, resolved: string): boolean {
  const relative = path.relative(base, resolved);
  return !(relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
}

/**
 * Refuses a file or folder that resolves, through symbolic links, outside `base`, the resolved
 * folder of the set. A path that does not exist is left to the read that follows.
 */
async function insideFolder(base: string, file: string): Promise<void> {
  let resolved: string;
  try {
    resolved = await realpath(file);
  } catch {
    return;
  }
  if (!within(base, resolved)) throw new OutsideFolder(file);
}

/**
 * Reads a file of the set. The file that was opened has to be the one that its path resolves to
 * inside `base` after the opening, so that a link put in place between a check and the read
 * cannot lead the read elsewhere.
 */
async function readInside(base: string, file: string): Promise<Uint8Array> {
  const handle = await open(file, "r");
  try {
    const opened = await handle.stat();
    const resolved = await realpath(file);
    if (!within(base, resolved)) throw new OutsideFolder(file);
    const named = await stat(resolved);
    if (named.dev !== opened.dev || named.ino !== opened.ino) throw new OutsideFolder(file);
    return new Uint8Array(await handle.readFile());
  } finally {
    await handle.close();
  }
}

async function readTextInside(base: string, file: string): Promise<string> {
  return decodeText(await readInside(base, file)).text;
}

/** Reads a file of the set as `readBytes` does, through `readInside`. */
async function readSetBytes(base: string, file: string): Promise<Result<Uint8Array, ImportError>> {
  try {
    return { ok: true, value: await readInside(base, file) };
  } catch (error) {
    if (error instanceof OutsideFolder) throw error;
    const code = (error as { code?: string }).code;
    return code === "ENOENT"
      ? { ok: false, error: { kind: "notFound", path: file } }
      : { ok: false, error: { kind: "unreadable", path: file, reason: code ?? String(error) } };
  }
}

/**
 * Finds the content root of a set and its index, if it has one. The settings, the index, and the
 * content root lie inside the set's folder, so that no text from elsewhere on disk is imported.
 */
async function findIndex(folder: string, base: string): Promise<SetIndex> {
  const index = await locateIndex(folder, base);
  await insideFolder(base, index.root);
  if (index.indexFile !== undefined) await insideFolder(base, path.join(folder, index.indexFile));
  return index;
}

async function locateIndex(folder: string, base: string): Promise<SetIndex> {
  const bookToml = path.join(folder, "book.toml");
  if (await exists(bookToml)) {
    const config = await readTextInside(base, bookToml);
    const source = /^\s*src\s*=\s*"([^"]+)"/mu.exec(config)?.[1] ?? "src";
    const root = path.resolve(folder, source);
    await insideFolder(base, root);
    const summary = path.join(root, "SUMMARY.md");
    if (await exists(summary)) {
      return markdownIndex(base, folder, root, summary, "summary");
    }
  }
  const summary = path.join(folder, "SUMMARY.md");
  if (await exists(summary)) {
    return markdownIndex(base, folder, folder, summary, "summary");
  }
  for (const root of [folder, path.join(folder, "docs")]) {
    const sidebar = path.join(root, "_sidebar.md");
    if (await exists(sidebar)) {
      return markdownIndex(base, folder, root, sidebar, "docsify");
    }
  }
  for (const name of ["mkdocs.yml", "mkdocs.yaml"]) {
    const configFile = path.join(folder, name);
    if (await exists(configFile)) {
      const text = await readTextInside(base, configFile);
      let config: unknown;
      try {
        config = parseYaml(text, {
          logLevel: "silent",
          strict: false,
        });
      } catch {
        config = undefined;
      }
      const record = (typeof config === "object" && config !== null ? config : {}) as Record<
        string,
        unknown
      >;
      const docsDir = typeof record["docs_dir"] === "string" ? record["docs_dir"] : "docs";
      const entries: IndexEntry[] = [];
      mkdocsNav(record["nav"], entries);
      return { root: path.resolve(folder, docsDir), indexFile: name, kind: "mkdocs", entries };
    }
  }
  return { root: folder, entries: [] };
}

const INDEX_NAMES = ["readme.md", "index.md", "_index.md", "readme.markdown", "index.markdown"];
const IGNORED_FOLDERS = new Set(["node_modules"]);
/** docsify's navigation files, which are not pages of the set. */
const DOCSIFY_NAVIGATION = new Set(["_sidebar.md", "_navbar.md", "_coverpage.md"]);

function naturalCompare(a: string, b: string): number {
  return (
    a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0)
  );
}

/**
 * The Markdown files of a folder in reading order: the folder's index file first, then its
 * other files, then its subfolders, each in natural order.
 */
async function folderOrder(root: string, relative = ""): Promise<string[]> {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && isMarkdownFile(entry.name) && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => {
      const indexA = INDEX_NAMES.indexOf(a.toLowerCase());
      const indexB = INDEX_NAMES.indexOf(b.toLowerCase());
      if (indexA !== indexB) {
        return (
          (indexA === -1 ? INDEX_NAMES.length : indexA) -
          (indexB === -1 ? INDEX_NAMES.length : indexB)
        );
      }
      return naturalCompare(a, b);
    });
  const folders = entries
    .filter(
      (entry) =>
        entry.isDirectory() && !entry.name.startsWith(".") && !IGNORED_FOLDERS.has(entry.name),
    )
    .map((entry) => entry.name)
    .sort(naturalCompare);
  const out = files.map((name) => (relative === "" ? name : `${relative}/${name}`));
  for (const folder of folders) {
    out.push(...(await folderOrder(root, relative === "" ? folder : `${relative}/${folder}`)));
  }
  return out;
}

/** The path within the set that a reference names, before it is matched against the files. */
function setPath(
  href: string,
  from: string,
): { readonly path: string; readonly fragment?: string } | undefined {
  const { path: target, fragment: hashFragment } = splitFragment(href);
  const [pathPart = "", query = ""] = target.split("?");
  // docsify writes the heading a link leads to as `?id=heading`.
  const queryFragment = new URLSearchParams(query).get("id") ?? undefined;
  const fragment = hashFragment ?? queryFragment;
  const decoded = decodePath(pathPart);
  if (decoded === "") {
    // A reference with only a fragment or query names the file it appears in.
    return fragment === undefined || fragment === "" ? { path: from } : { path: from, fragment };
  }
  const joined = decoded.startsWith("/")
    ? decoded.replace(/^\/+/u, "")
    : path.posix.join(path.posix.dirname(from), decoded);
  const normalized = path.posix.normalize(joined === "" ? "." : joined).replace(/\/$/u, "");
  if (normalized === ".." || normalized.startsWith("../")) {
    return undefined;
  }
  const resolved = normalized === "." ? "" : normalized;
  return fragment === undefined || fragment === ""
    ? { path: resolved }
    : { path: resolved, fragment };
}

/** The files a path within the set may name, in order of preference. */
function candidates(target: string): string[] {
  const extension = path.posix.extname(target).toLowerCase();
  const stem = extension === "" ? target : target.slice(0, -extension.length);
  const inFolder = (folder: string): string[] =>
    INDEX_NAMES.map((name) => (folder === "" || folder === "." ? name : `${folder}/${name}`));
  const out = target === "" ? [] : [target];
  if (extension === "" || extension === ".html" || extension === ".htm") {
    out.push(`${stem}.md`, `${stem}.markdown`);
    if (path.posix.basename(stem) === "index") {
      out.push(...inFolder(path.posix.dirname(stem)));
    }
  }
  if (extension === "") {
    out.push(...inFolder(target));
  }
  return out;
}

function findFile(target: string, files: ReadonlySet<string>): string | undefined {
  const lower = new Map([...files].map((file) => [file.toLowerCase(), file]));
  for (const candidate of candidates(target)) {
    const match = lower.get(candidate.toLowerCase());
    if (match !== undefined) {
      return match;
    }
  }
  return undefined;
}

/** Resolves a link in the file `from` of a set whose files are `files`. */
function resolveSetLink(href: string, from: string, files: ReadonlySet<string>): LinkResolution {
  if (href.startsWith("//")) {
    return externalLink(`https:${href}`);
  }
  if (schemeOf(href) !== undefined) {
    return externalLink(href);
  }
  const target = setPath(href, from);
  if (target === undefined) {
    return { kind: "unresolved" };
  }
  const fragment = target.fragment === undefined ? {} : { fragment: target.fragment };
  const file = findFile(target.path, files);
  return file === undefined
    ? { kind: "unresolved" }
    : { kind: "internal", document: file, ...fragment };
}

/**
 * The files an index lists, in its order, with the titles it gives them. An entry that names a
 * folder stands for the folder's index page, then the pages that index page links to, as the
 * MkDocs literate-nav plugin reads them, then the folder's other files.
 */
async function listedFiles(
  base: string,
  index: SetIndex,
  available: readonly string[],
): Promise<Map<string, string | undefined>> {
  const listed = new Map<string, string | undefined>();
  const files = new Set(available);
  const add = (file: string, title?: string): void => {
    if (!listed.has(file)) {
      listed.set(file, title === "" ? undefined : title);
    }
  };
  const visit = async (
    entries: readonly IndexEntry[],
    from: string,
    depth: number,
  ): Promise<void> => {
    for (const entry of entries) {
      if (entry.href.startsWith("//") || schemeOf(entry.href) !== undefined) {
        continue;
      }
      const target = setPath(entry.href, from);
      if (target === undefined) {
        continue;
      }
      const file = findFile(target.path, files);
      const isFolder =
        file !== undefined && target.path !== file && path.posix.dirname(file) === target.path;
      if (file !== undefined && !isFolder) {
        add(file, entry.title);
        continue;
      }
      const prefix = target.path === "" ? "" : `${target.path}/`;
      if (file !== undefined) {
        add(file, entry.title);
        if (depth < 4) {
          const text = await readTextInside(base, path.join(index.root, file));
          await visit(indexLinks(text), file, depth + 1);
        }
      }
      for (const candidate of available) {
        if (candidate.startsWith(prefix)) {
          add(candidate);
        }
      }
    }
  };
  await visit(index.entries, index.indexInRoot ?? "index", 0);
  return listed;
}

/**
 * Imports a folder of Markdown files. `authorized` is the resolved folder that an earlier version
 * of the set came from; a folder that resolves elsewhere now, such as after it was replaced by a
 * link, is not read.
 */
export async function importMarkdownSet(
  folder: string,
  environment: Environment,
  authorized?: string,
): Promise<Result<ReaderOutput, ImportError>> {
  try {
    return await readMarkdownSet(folder, environment, authorized);
  } catch (error) {
    if (error instanceof OutsideFolder)
      return { ok: false, error: { kind: "outsideFolder", path: error.file, folder } };
    throw error;
  }
}

async function readMarkdownSet(
  folder: string,
  environment: Environment,
  authorized: string | undefined,
): Promise<Result<ReaderOutput, ImportError>> {
  let base: string;
  let index: SetIndex;
  try {
    base = await realpath(folder);
    if (authorized !== undefined && base !== authorized) throw new OutsideFolder(base);
    index = await findIndex(folder, base);
  } catch (error) {
    if (error instanceof OutsideFolder) throw error;
    return { ok: false, error: { kind: "unreadable", path: folder, reason: String(error) } };
  }
  let available: string[];
  try {
    available = await folderOrder(index.root);
  } catch (error) {
    return { ok: false, error: { kind: "unreadable", path: index.root, reason: String(error) } };
  }
  available = available.filter(
    (file) =>
      file !== index.indexInRoot &&
      !(
        index.kind === "docsify" && DOCSIFY_NAVIGATION.has(path.posix.basename(file).toLowerCase())
      ),
  );
  const availableSet = new Set(available);
  const warnings: ImportWarning[] = [];
  const listed = await listedFiles(base, index, available);
  const ordered = [...listed.keys()];
  // The index page of the set's folder is its home page, which generators show first whether or
  // not the index lists it.
  const home = available.find((file) => INDEX_NAMES.includes(file.toLowerCase()));
  if (home !== undefined && !listed.has(home)) {
    ordered.unshift(home);
  }
  for (const file of available) {
    if (!ordered.includes(file)) {
      if (index.indexFile !== undefined) {
        warnings.push({ kind: "unlistedFile", document: file });
      }
      ordered.push(file);
    }
  }
  if (ordered.length === 0) {
    return { ok: false, error: { kind: "emptyFolder", path: folder } };
  }

  const originals: OriginalFile[] = [];
  if (index.indexFile !== undefined) {
    const bytes = await readSetBytes(base, path.join(folder, index.indexFile));
    if (bytes.ok) {
      originals.push({ path: index.indexFile, bytes: bytes.value });
    }
  }
  const parsed: { file: string; markdown: MarkdownDocument }[] = [];
  for (const file of ordered) {
    const bytes = await readSetBytes(base, path.join(index.root, file));
    if (!bytes.ok) {
      return bytes;
    }
    originals.push({
      path: toPosix(path.relative(folder, path.join(index.root, file))),
      bytes: bytes.value,
    });
    parsed.push({ file, markdown: parseMarkdown(decodeText(bytes.value).text) });
  }

  const documents: HtmlDocument[] = [];
  for (const { file, markdown } of parsed) {
    const directory = path.dirname(path.join(index.root, file));
    const outcomes = await loadImages(
      imageSources(markdown.body),
      (src) => fileImageLocation(src, directory, environment.fetch, index.root),
      environment.assets,
    );
    const title =
      listed.get(file) ?? markdown.title ?? path.posix.basename(file, path.posix.extname(file));
    documents.push({
      key: file,
      title,
      path: file,
      body: markdown.body,
      resolveLink: (href) => resolveSetLink(href, file, availableSet),
      image: imageLookup(outcomes),
    });
  }
  const conversion = convertDocuments(documents, environment.ids);
  const first = parsed[0]?.markdown;
  return {
    ok: true,
    value: {
      kind: "markdownSet",
      folder: base,
      chapters: conversion.chapters,
      warnings: [...warnings, ...conversion.warnings],
      title: path.basename(folder),
      authors: first?.authors ?? [],
      ...(first?.language === undefined ? {} : { language: first.language }),
      originals,
    },
  };
}
