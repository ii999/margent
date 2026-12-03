/**
 * Import of EPUB files.
 *
 * The reader opens the container, reads the package document for the metadata, the reading
 * order, and the table of contents, and converts each XHTML document of the reading order into
 * a chapter. A file whose content is encrypted is refused, because the product does not import
 * DRM-protected files. Font obfuscation, which EPUB defines to protect embedded fonts and which
 * leaves the text readable, does not count as encryption.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Result } from "@margent/document";
import { characterEntities } from "character-entities";
import { unzipSync } from "fflate";
import { fromHtml } from "hast-util-from-html";
import type { Element as XastElement, Root as XastRoot } from "xast";
import { fromXml } from "xast-util-from-xml";
import { toXml } from "xast-util-to-xml";
import {
  AssetStore,
  decodeDataUri,
  imageLookup,
  loadImages,
  sniffRasterMediaType,
  type ImageLocation,
} from "./assets.js";
import {
  convertDocuments,
  imageSources,
  type HtmlDocument,
  type LinkResolution,
} from "./html/convert.js";
import {
  attr,
  findElement,
  fromHast,
  fromXast,
  semanticTypes,
  textContent,
  walkElements,
  type HtmlElement,
} from "./html/tree.js";
import type { IdAllocator } from "./ids.js";
import { remoteImage } from "./network.js";
import {
  decodePath,
  externalLink,
  namesFiction,
  schemeOf,
  splitFragment,
  type ReaderOutput,
} from "./reader.js";
import { decodeText } from "./text.js";
import type { Asset, ImportError, ImportWarning } from "./types.js";

interface Environment {
  readonly ids: IdAllocator;
  readonly assets: AssetStore;
  readonly fetch: typeof globalThis.fetch;
}

/** Algorithms that obfuscate embedded fonts and leave the content readable. */
const FONT_OBFUSCATION = new Set([
  "http://www.idpf.org/2008/embedding",
  "http://ns.adobe.com/pdf/enc#RC",
]);

/** The total uncompressed size above which a file is refused rather than unpacked. */
const MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;

const ARCHIVE_BASE = "http://epub.invalid/";

function localName(name: string): string {
  return name.slice(name.indexOf(":") + 1).toLowerCase();
}

function xmlElements(root: XastRoot | XastElement, name: string): XastElement[] {
  const out: XastElement[] = [];
  const visit = (node: XastRoot | XastElement): void => {
    for (const child of node.children) {
      if (child.type === "element") {
        if (localName(child.name) === name) {
          out.push(child);
        }
        visit(child);
      }
    }
  };
  visit(root);
  return out;
}

function xmlText(node: XastElement): string {
  return node.children
    .map((child) =>
      child.type === "text" || child.type === "cdata"
        ? child.value
        : child.type === "element"
          ? xmlText(child)
          : "",
    )
    .join("");
}

function xmlAttribute(node: XastElement, name: string): string | undefined {
  for (const [key, value] of Object.entries(node.attributes)) {
    if (localName(key) === name && typeof value === "string") {
      return value;
    }
  }
  return undefined;
}

function parseXml(bytes: Uint8Array): XastRoot | undefined {
  try {
    return fromXml(decodeText(bytes).text);
  } catch {
    return undefined;
  }
}

/** Resolves a reference inside the archive against the path of the file that contains it. */
function archivePath(href: string, from: string): string | undefined {
  try {
    const url = new URL(
      href,
      `${ARCHIVE_BASE}${from.split("/").map(encodeURIComponent).join("/")}`,
    );
    if (`${url.origin}/` !== ARCHIVE_BASE) {
      return undefined;
    }
    return decodePath(url.pathname.slice(1));
  } catch {
    return undefined;
  }
}

/** Names the DRM scheme of an EPUB file, or returns `undefined` when the content is readable. */
function drmScheme(entries: Readonly<Record<string, Uint8Array>>): string | undefined {
  const names = Object.keys(entries);
  const find = (name: string): Uint8Array | undefined => {
    const match = names.find((entry) => entry.toLowerCase() === name);
    return match === undefined ? undefined : entries[match];
  };
  if (find("meta-inf/sinf.xml") !== undefined) {
    return "Apple FairPlay";
  }
  const rights = find("meta-inf/rights.xml");
  if (rights !== undefined) {
    return /adobe|adept/iu.test(decodeText(rights).text)
      ? "Adobe Adept"
      : "a rights management scheme";
  }
  const encryption = find("meta-inf/encryption.xml");
  if (encryption === undefined) {
    return undefined;
  }
  const tree = parseXml(encryption);
  if (tree === undefined) {
    return "an unreadable encryption declaration";
  }
  for (const method of xmlElements(tree, "encryptionmethod")) {
    const algorithm = xmlAttribute(method, "algorithm") ?? "";
    if (!FONT_OBFUSCATION.has(algorithm)) {
      if (find("meta-inf/license.lcpl") !== undefined) {
        return "Readium LCP";
      }
      return `encryption (${algorithm || "unknown algorithm"})`;
    }
  }
  return undefined;
}

interface PackageDocument {
  readonly path: string;
  readonly title?: string;
  readonly authors: readonly string[];
  readonly language?: string;
  readonly subjects: readonly string[];
  readonly manifest: ReadonlyMap<
    string,
    { href: string; mediaType: string; properties: readonly string[] }
  >;
  readonly spine: readonly string[];
  readonly ncxId?: string;
  readonly coverMeta?: string;
  readonly guideCoverHref?: string;
}

function findEntry(
  entries: Readonly<Record<string, Uint8Array>>,
  target: string,
): Uint8Array | undefined {
  const exact = entries[target];
  if (exact !== undefined) {
    return exact;
  }
  const lower = target.toLowerCase();
  for (const [name, value] of Object.entries(entries)) {
    if (name.toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

function readPackage(
  entries: Readonly<Record<string, Uint8Array>>,
): Result<PackageDocument, string> {
  const containerBytes = findEntry(entries, "META-INF/container.xml");
  if (containerBytes === undefined) {
    return { ok: false, error: "META-INF/container.xml is missing" };
  }
  const container = parseXml(containerBytes);
  const rootfile = container === undefined ? undefined : xmlElements(container, "rootfile")[0];
  const packagePath = rootfile === undefined ? undefined : xmlAttribute(rootfile, "full-path");
  if (packagePath === undefined) {
    return { ok: false, error: "the container names no package document" };
  }
  const packageBytes = findEntry(entries, packagePath);
  const tree = packageBytes === undefined ? undefined : parseXml(packageBytes);
  if (tree === undefined) {
    return { ok: false, error: `the package document ${packagePath} is missing or not valid XML` };
  }
  const metadata = xmlElements(tree, "metadata")[0];
  const firstText = (name: string): string | undefined => {
    const node = metadata === undefined ? undefined : xmlElements(metadata, name)[0];
    const text = node === undefined ? "" : xmlText(node).trim();
    return text === "" ? undefined : text;
  };
  const manifest = new Map<
    string,
    { href: string; mediaType: string; properties: readonly string[] }
  >();
  for (const item of xmlElements(tree, "item")) {
    const id = xmlAttribute(item, "id");
    const href = xmlAttribute(item, "href");
    if (id === undefined || href === undefined) {
      continue;
    }
    const resolved = archivePath(href, packagePath);
    if (resolved === undefined) {
      continue;
    }
    manifest.set(id, {
      href: resolved,
      mediaType: (xmlAttribute(item, "media-type") ?? "").toLowerCase(),
      properties: (xmlAttribute(item, "properties") ?? "")
        .split(/\s+/u)
        .filter((value) => value !== ""),
    });
  }
  const spineElement = xmlElements(tree, "spine")[0];
  const spine =
    spineElement === undefined
      ? []
      : xmlElements(spineElement, "itemref").flatMap((ref) => {
          const idref = xmlAttribute(ref, "idref");
          return idref === undefined ? [] : [idref];
        });
  const authors =
    metadata === undefined
      ? []
      : xmlElements(metadata, "creator")
          .map((node) => xmlText(node).trim())
          .filter((name) => name !== "");
  const title = firstText("title");
  const language = firstText("language");
  const subjects =
    metadata === undefined
      ? []
      : xmlElements(metadata, "subject")
          .map((node) => xmlText(node).trim())
          .filter((subject) => subject !== "");
  const ncxId = spineElement === undefined ? undefined : xmlAttribute(spineElement, "toc");
  let coverMeta: string | undefined;
  if (metadata !== undefined) {
    for (const meta of xmlElements(metadata, "meta")) {
      if (xmlAttribute(meta, "name")?.trim().toLowerCase() === "cover") {
        const content = xmlAttribute(meta, "content")?.trim();
        if (content !== undefined && content !== "") {
          coverMeta = content;
          break;
        }
      }
    }
  }
  let guideCoverHref: string | undefined;
  const guide = xmlElements(tree, "guide")[0];
  if (guide !== undefined) {
    for (const ref of xmlElements(guide, "reference")) {
      if (xmlAttribute(ref, "type")?.trim().toLowerCase() === "cover") {
        const href = xmlAttribute(ref, "href")?.trim();
        if (href !== undefined && href !== "") {
          const resolved = archivePath(splitFragment(href).path, packagePath);
          if (resolved !== undefined) {
            guideCoverHref = resolved;
            break;
          }
        }
      }
    }
  }
  return {
    ok: true,
    value: {
      path: packagePath,
      ...(title === undefined ? {} : { title }),
      authors,
      ...(language === undefined ? {} : { language }),
      subjects,
      manifest,
      spine,
      ...(ncxId === undefined ? {} : { ncxId }),
      ...(coverMeta === undefined ? {} : { coverMeta }),
      ...(guideCoverHref === undefined ? {} : { guideCoverHref }),
    },
  };
}

function collapse(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** Chapter titles by document path, from the EPUB 3 navigation document or the EPUB 2 NCX. */
function tableOfContents(
  entries: Readonly<Record<string, Uint8Array>>,
  pkg: PackageDocument,
): Map<string, string> {
  const titles = new Map<string, string>();
  const add = (href: string, from: string, title: string): void => {
    const target = archivePath(splitFragment(href).path, from);
    if (target !== undefined && title !== "" && !titles.has(target)) {
      titles.set(target, title);
    }
  };
  const navItem = [...pkg.manifest.values()].find((item) => item.properties.includes("nav"));
  const navBytes = navItem === undefined ? undefined : entries[navItem.href];
  if (navItem !== undefined && navBytes !== undefined) {
    const body = parseXhtml(navBytes).body;
    const nav =
      findElement(body, (node) => node.tag === "nav" && semanticTypes(node).includes("toc")) ??
      findElement(body, (node) => node.tag === "nav");
    if (nav !== undefined) {
      walkElements(nav, (node) => {
        const href = attr(node, "href");
        if (node.tag === "a" && href !== undefined) {
          add(href, navItem.href, collapse(textContent(node)));
        }
      });
      return titles;
    }
  }
  const ncx = pkg.ncxId === undefined ? undefined : pkg.manifest.get(pkg.ncxId);
  const ncxBytes = ncx === undefined ? undefined : entries[ncx.href];
  const tree = ncxBytes === undefined ? undefined : parseXml(ncxBytes);
  if (ncx !== undefined && tree !== undefined) {
    for (const point of xmlElements(tree, "navpoint")) {
      const label = xmlElements(point, "text")[0];
      const content = xmlElements(point, "content")[0];
      const src = content === undefined ? undefined : xmlAttribute(content, "src");
      if (label !== undefined && src !== undefined) {
        add(src, ncx.href, collapse(xmlText(label)));
      }
    }
  }
  return titles;
}

const XML_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);

/**
 * Replaces the HTML named character references that the XHTML document type defines, such as
 * `&nbsp;`, with numeric ones, because an XML parser that does not load the DTD rejects them.
 */
function numericEntities(text: string): string {
  return text.replace(/&([A-Za-z][A-Za-z0-9]*);/gu, (reference, name: string) => {
    if (XML_ENTITIES.has(name)) {
      return reference;
    }
    const value = characterEntities[name];
    return value === undefined
      ? reference
      : Array.from(value, (char) => `&#x${(char.codePointAt(0) ?? 0).toString(16)};`).join("");
  });
}

/** Parses an XHTML document as XML, and as HTML when it is not well-formed XML. */
function parseXhtml(bytes: Uint8Array): { body: HtmlElement; error?: string } {
  const text = numericEntities(decodeText(bytes).text);
  let root: HtmlElement;
  let error: string | undefined;
  try {
    root = fromXast(fromXml(text));
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
    root = fromHast(fromHtml(text));
  }
  const body = findElement(root, (node) => node.tag === "body") ?? root;
  return error === undefined ? { body } : { body, error };
}

interface CoverCandidate {
  readonly href: string;
  readonly mediaType?: string;
}

const COVER_STEMS = new Set(["cover", "cover-image", "cover_image"]);

function coverCandidates(pkg: PackageDocument): CoverCandidate[] {
  const out: CoverCandidate[] = [];
  const seen = new Set<string>();
  const add = (href: string, mediaType?: string): void => {
    const key = href.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(mediaType === undefined ? { href } : { href, mediaType });
    }
  };
  const byHref = new Map<string, string>();
  for (const item of pkg.manifest.values()) {
    byHref.set(item.href.toLowerCase(), item.mediaType);
  }

  // 1. EPUB 3 cover-image manifest property.
  for (const item of pkg.manifest.values()) {
    if (item.properties.includes("cover-image")) {
      add(item.href, item.mediaType);
    }
  }

  // 2. EPUB 2 <meta name="cover" content="..."/> (manifest ID or, occasionally, path).
  if (pkg.coverMeta !== undefined) {
    const direct = pkg.manifest.get(pkg.coverMeta);
    if (direct !== undefined) {
      add(direct.href, direct.mediaType);
    } else {
      const lowerMeta = pkg.coverMeta.toLowerCase();
      let matched = false;
      for (const [id, item] of pkg.manifest) {
        if (id.toLowerCase() === lowerMeta) {
          add(item.href, item.mediaType);
          matched = true;
          break;
        }
      }
      if (!matched) {
        const resolved = archivePath(splitFragment(pkg.coverMeta).path, pkg.path);
        if (resolved !== undefined) {
          add(resolved, byHref.get(resolved.toLowerCase()));
        }
      }
    }
  }

  // 3. EPUB 2 <guide><reference type="cover" href="..."/>.
  if (pkg.guideCoverHref !== undefined) {
    add(pkg.guideCoverHref, byHref.get(pkg.guideCoverHref.toLowerCase()));
  }

  // 4. Manifest fallback for an image explicitly named "cover" / "cover-image".
  for (const [id, item] of pkg.manifest) {
    if (!item.mediaType.startsWith("image/")) {
      continue;
    }
    const stem = path.posix.basename(item.href, path.posix.extname(item.href)).toLowerCase();
    if (COVER_STEMS.has(id.toLowerCase()) || COVER_STEMS.has(stem)) {
      add(item.href, item.mediaType);
    }
  }

  return out;
}

function isHtmlCandidate(candidate: CoverCandidate): boolean {
  return (
    candidate.mediaType === "application/xhtml+xml" ||
    candidate.mediaType === "text/html" ||
    /\.(?:x?html?)$/iu.test(candidate.href)
  );
}

function isSvgBytes(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 4096));
  return /<svg[\s>]/iu.test(head);
}

/** Collects local archive image paths referenced by an SVG document via `href` / `xlink:href`. */
function svgArchiveImageRefs(svgBytes: Uint8Array, svgPath: string): string[] {
  if (!isSvgBytes(svgBytes)) {
    return [];
  }
  const tree = parseXml(svgBytes);
  if (tree === undefined) {
    return [];
  }
  const refs: string[] = [];
  const visit = (node: XastRoot | XastElement): void => {
    if (node.type === "element") {
      for (const [name, value] of Object.entries(node.attributes)) {
        if (typeof value !== "string") continue;
        const lower = name.toLowerCase();
        if (lower !== "href" && !lower.endsWith(":href")) continue;
        const trimmed = value.trim();
        if (trimmed === "" || trimmed.startsWith("#") || schemeOf(trimmed) !== undefined) continue;
        const target = archivePath(splitFragment(trimmed).path, svgPath);
        if (target !== undefined) refs.push(target);
      }
    }
    for (const child of node.children) {
      if (child.type === "element") visit(child);
    }
  };
  visit(tree);
  return refs;
}

/**
 * Inlines local archive raster images referenced inside an SVG cover as `data:image/...;base64,...`
 * URIs before `AssetStore` sanitizes the SVG and strips external references.
 */
function resolveEpubSvgImages(
  svgBytes: Uint8Array,
  svgPath: string,
  entries: Readonly<Record<string, Uint8Array>>,
): Uint8Array {
  if (!isSvgBytes(svgBytes)) {
    return svgBytes;
  }
  const tree = parseXml(svgBytes);
  if (tree === undefined) {
    return svgBytes;
  }
  const visit = (node: XastRoot | XastElement): boolean => {
    let updated = false;
    if (node.type === "element") {
      for (const [name, value] of Object.entries(node.attributes)) {
        if (typeof value !== "string") continue;
        const lower = name.toLowerCase();
        if (lower !== "href" && !lower.endsWith(":href")) continue;
        const trimmed = value.trim();
        if (trimmed === "" || trimmed.startsWith("#") || schemeOf(trimmed) !== undefined) continue;
        const target = archivePath(splitFragment(trimmed).path, svgPath);
        const imageBytes = target === undefined ? undefined : findEntry(entries, target);
        const mediaType = imageBytes === undefined ? undefined : sniffRasterMediaType(imageBytes);
        if (imageBytes !== undefined && mediaType !== undefined) {
          node.attributes[name] =
            `data:${mediaType};base64,${Buffer.from(imageBytes).toString("base64")}`;
          updated = true;
        }
      }
    }
    for (const child of node.children) {
      if (child.type === "element" && visit(child)) {
        updated = true;
      }
    }
    return updated;
  };
  return visit(tree) ? new TextEncoder().encode(toXml(tree)) : svgBytes;
}

function storeCoverImage(
  raw: Uint8Array,
  href: string,
  entries: Readonly<Record<string, Uint8Array>>,
  assets: AssetStore,
): string | undefined {
  const prepared = resolveEpubSvgImages(raw, href, entries);
  const stored = assets.add(prepared);
  return stored.ok ? stored.value : undefined;
}

function extractEpubCover(
  entries: Readonly<Record<string, Uint8Array>>,
  pkg: PackageDocument,
  assets: AssetStore,
): string | undefined {
  for (const candidate of coverCandidates(pkg)) {
    const raw = findEntry(entries, candidate.href);
    if (raw === undefined) {
      continue;
    }
    if (isHtmlCandidate(candidate)) {
      const body = parseXhtml(raw).body;
      for (const src of imageSources(body)) {
        const scheme = schemeOf(src);
        if (scheme === "data") {
          const decoded = decodeDataUri(src);
          if (decoded.ok) {
            const name = storeCoverImage(decoded.value, candidate.href, entries, assets);
            if (name !== undefined) return name;
          }
          continue;
        }
        if (scheme !== undefined) {
          continue;
        }
        const target = archivePath(splitFragment(src).path, candidate.href);
        const targetBytes = target === undefined ? undefined : findEntry(entries, target);
        if (target !== undefined && targetBytes !== undefined) {
          const name = storeCoverImage(targetBytes, target, entries, assets);
          if (name !== undefined) return name;
        }
      }
      continue;
    }
    const name = storeCoverImage(raw, candidate.href, entries, assets);
    if (name !== undefined) {
      return name;
    }
  }
  return undefined;
}

function selectiveUnzip(
  bytes: Uint8Array,
  select: (name: string) => boolean,
): Record<string, Uint8Array> | undefined {
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter: (entry) => {
        total += entry.originalSize;
        if (total > MAX_UNCOMPRESSED_BYTES) {
          throw new RangeError("uncompressed size limit exceeded");
        }
        return !entry.name.endsWith("/") && select(entry.name);
      },
    });
  } catch {
    return undefined;
  }
}

/**
 * Extracts only the cover image from an EPUB archive without unpacking its chapters,
 * used to serve covers for legacy versions imported before `version.toml` recorded `cover`.
 */
export function extractEpubCoverFromBytes(bytes: Uint8Array): Asset | undefined {
  const metaEntries = selectiveUnzip(bytes, (name) => name.toLowerCase().startsWith("meta-inf/"));
  if (metaEntries === undefined || drmScheme(metaEntries) !== undefined) {
    return undefined;
  }
  const containerBytes = findEntry(metaEntries, "META-INF/container.xml");
  const container = containerBytes === undefined ? undefined : parseXml(containerBytes);
  const rootfile = container === undefined ? undefined : xmlElements(container, "rootfile")[0];
  const packagePath = rootfile === undefined ? undefined : xmlAttribute(rootfile, "full-path");
  if (packagePath === undefined) {
    return undefined;
  }
  const packageLower = packagePath.toLowerCase();
  const pkgEntries = selectiveUnzip(bytes, (name) => name.toLowerCase() === packageLower);
  if (pkgEntries === undefined) {
    return undefined;
  }
  const pkg = readPackage({ ...metaEntries, ...pkgEntries });
  if (!pkg.ok) {
    return undefined;
  }
  const candidates = coverCandidates(pkg.value);
  if (candidates.length === 0) {
    return undefined;
  }
  const wanted = new Set(candidates.map((candidate) => candidate.href.toLowerCase()));
  const loaded = selectiveUnzip(bytes, (name) => wanted.has(name.toLowerCase()));
  if (loaded === undefined) {
    return undefined;
  }
  const extra = new Set<string>();
  for (const candidate of candidates) {
    const raw = findEntry(loaded, candidate.href);
    if (raw === undefined) continue;
    if (isHtmlCandidate(candidate)) {
      const body = parseXhtml(raw).body;
      for (const src of imageSources(body)) {
        if (schemeOf(src) !== undefined) continue;
        const target = archivePath(splitFragment(src).path, candidate.href);
        if (target !== undefined && !wanted.has(target.toLowerCase())) {
          extra.add(target.toLowerCase());
        }
      }
    } else {
      for (const ref of svgArchiveImageRefs(raw, candidate.href)) {
        if (!wanted.has(ref.toLowerCase())) {
          extra.add(ref.toLowerCase());
        }
      }
    }
  }
  let allEntries: Record<string, Uint8Array> = loaded;
  if (extra.size > 0) {
    const extraEntries = selectiveUnzip(bytes, (name) => extra.has(name.toLowerCase()));
    if (extraEntries !== undefined) {
      allEntries = { ...loaded, ...extraEntries };
      // If an XHTML cover page pointed to an SVG that itself references a local raster image,
      // unpack that final image hop too.
      const nested = new Set<string>();
      for (const [entryPath, entryBytes] of Object.entries(extraEntries)) {
        for (const ref of svgArchiveImageRefs(entryBytes, entryPath)) {
          const lower = ref.toLowerCase();
          if (!wanted.has(lower) && !extra.has(lower)) {
            nested.add(lower);
          }
        }
      }
      if (nested.size > 0) {
        const nestedEntries = selectiveUnzip(bytes, (name) => nested.has(name.toLowerCase()));
        if (nestedEntries !== undefined) {
          allEntries = { ...allEntries, ...nestedEntries };
        }
      }
    }
  }
  const store = new AssetStore();
  const coverName = extractEpubCover(allEntries, pkg.value, store);
  if (coverName === undefined) {
    return undefined;
  }
  return store.list().find((asset) => asset.name === coverName);
}

export async function importEpub(
  file: string,
  environment: Environment,
): Promise<Result<ReaderOutput, ImportError>> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(file));
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === "ENOENT"
      ? { ok: false, error: { kind: "notFound", path: file } }
      : { ok: false, error: { kind: "unreadable", path: file, reason: code ?? String(error) } };
  }
  let entries: Record<string, Uint8Array>;
  let total = 0;
  try {
    entries = unzipSync(bytes, {
      filter: (entry) => {
        total += entry.originalSize;
        if (total > MAX_UNCOMPRESSED_BYTES) {
          throw new RangeError("uncompressed size limit exceeded");
        }
        return !entry.name.endsWith("/");
      },
    });
  } catch (error) {
    if (error instanceof RangeError) {
      return {
        ok: false,
        error: { kind: "tooLarge", location: file, limitBytes: MAX_UNCOMPRESSED_BYTES },
      };
    }
    return {
      ok: false,
      error: { kind: "malformedEpub", path: file, reason: "the file is not a ZIP archive" },
    };
  }
  const scheme = drmScheme(entries);
  if (scheme !== undefined) {
    return { ok: false, error: { kind: "drmProtected", path: file, scheme } };
  }
  const pkg = readPackage(entries);
  if (!pkg.ok) {
    return { ok: false, error: { kind: "malformedEpub", path: file, reason: pkg.error } };
  }
  const titles = tableOfContents(entries, pkg.value);
  const warnings: ImportWarning[] = [];
  const spinePaths: string[] = [];
  for (const idref of pkg.value.spine) {
    const item = pkg.value.manifest.get(idref);
    if (item === undefined) {
      continue;
    }
    if (item.mediaType === "application/xhtml+xml" || item.mediaType === "text/html") {
      if (!spinePaths.includes(item.href)) {
        spinePaths.push(item.href);
      }
    } else {
      warnings.push({ kind: "unsupportedContent", document: item.href, element: item.mediaType });
    }
  }
  if (spinePaths.length === 0) {
    return {
      ok: false,
      error: { kind: "malformedEpub", path: file, reason: "the reading order is empty" },
    };
  }
  const inSpine = new Set(spinePaths);

  const documents: HtmlDocument[] = [];
  for (const documentPath of spinePaths) {
    const content = entries[documentPath];
    if (content === undefined) {
      warnings.push({
        kind: "malformedXhtml",
        document: documentPath,
        reason: "missing from the archive",
      });
      continue;
    }
    const parsed = parseXhtml(content);
    if (parsed.error !== undefined) {
      warnings.push({ kind: "malformedXhtml", document: documentPath, reason: parsed.error });
    }
    const locate = (src: string): ImageLocation => {
      const scheme = schemeOf(src);
      if (scheme === "data") {
        const decoded = decodeDataUri(src);
        return { kind: "bytes", load: () => Promise.resolve(decoded) };
      }
      if (scheme === "http" || scheme === "https") {
        return { kind: "bytes", load: remoteImage(environment.fetch, src) };
      }
      const target = archivePath(src, documentPath);
      const image = target === undefined ? undefined : entries[target];
      return image === undefined
        ? { kind: "invalid", reason: "missing from the EPUB file" }
        : { kind: "bytes", load: () => Promise.resolve({ ok: true, value: image }) };
    };
    const outcomes = await loadImages(imageSources(parsed.body), locate, environment.assets);
    const resolveLink = (href: string): LinkResolution => {
      if (schemeOf(href) !== undefined) {
        return externalLink(href);
      }
      const { path: target, fragment } = splitFragment(href);
      const resolved = target === "" ? documentPath : archivePath(target, documentPath);
      if (resolved === undefined || !inSpine.has(resolved)) {
        return { kind: "unresolved" };
      }
      return {
        kind: "internal",
        document: resolved,
        ...(fragment === undefined ? {} : { fragment }),
      };
    };
    const title = titles.get(documentPath);
    documents.push({
      key: documentPath,
      ...(title === undefined ? {} : { title }),
      body: parsed.body,
      resolveLink,
      image: imageLookup(outcomes),
    });
  }
  const conversion = convertDocuments(documents, environment.ids);
  const cover = extractEpubCover(entries, pkg.value, environment.assets);
  return {
    ok: true,
    value: {
      kind: "epub",
      chapters: conversion.chapters,
      warnings: [...warnings, ...conversion.warnings],
      title: pkg.value.title ?? path.basename(file, path.extname(file)),
      authors: pkg.value.authors,
      ...(pkg.value.language === undefined ? {} : { language: pkg.value.language }),
      fiction: pkg.value.subjects.some(namesFiction),
      ...(cover === undefined ? {} : { cover }),
      originals: [{ path: path.basename(file), bytes }],
    },
  };
}
