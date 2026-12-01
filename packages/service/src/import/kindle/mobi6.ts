/**
 * MOBI6 chapter splitting, byte-offset anchor injection, HTML tree normalization,
 * image resolution, and shared Kindle HTML helpers.
 */

import type { Result } from "@margent/document";
import { fromHtml } from "hast-util-from-html";
import type { Element as XastElement, Root as XastRoot } from "xast";
import { fromXml } from "xast-util-from-xml";
import { toXml } from "xast-util-to-xml";
import {
  decodeDataUri,
  imageLookup,
  loadImages,
  type AssetStore,
  type ImageLocation,
} from "../assets.js";
import { imageSources, type HtmlDocument, type LinkResolution } from "../html/convert.js";
import {
  attr,
  element,
  findElement,
  fromHast,
  textContent,
  type HtmlElement,
  type HtmlNode,
} from "../html/tree.js";
import { remoteImage } from "../network.js";
import { externalLink, schemeOf } from "../reader.js";
import { decompressTextRecords, type DecompressError } from "./compression.js";
import { decodeKindleString, UNSET_INDEX, type KindleHeaders } from "./headers.js";
import { readNcxEntries } from "./indx.js";
import type { PalmDb } from "./pdb.js";

export interface KindleEnvironment {
  readonly assets: AssetStore;
  readonly fetch: typeof globalThis.fetch;
}

export interface ByteAnchor {
  readonly offset: number;
  readonly id: string;
}

const VOID_OR_HEAD_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "head",
  "hr",
  "html",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "script",
  "source",
  "style",
  "title",
  "track",
  "wbr",
]);

const HEAD_STRUCTURAL_TAGS = new Set(["html", "head", "meta", "link", "style", "script", "title"]);

const NON_IMAGE_SENTINELS = new Set([
  "FLIS",
  "FCIS",
  "FDST",
  "DATP",
  "SRCS",
  "CMET",
  "AUDI",
  "VIDE",
  "EXTH",
  "FONT",
  "RESC",
  "CRES",
  "CONT",
  "INDX",
  "BOUN",
]);

/** Checks whether a PalmDB resource record looks like a Kindle metadata/sentinel record. */
export function isSentinelRecord(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 4) {
    if (bytes[0] === 0xe9 && bytes[1] === 0x8e && bytes[2] === 0x0d && bytes[3] === 0x0a) {
      return true;
    }
  }
  if (bytes.byteLength >= 4) {
    const magic = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
    if (NON_IMAGE_SENTINELS.has(magic)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves a safe byte position in `raw` for inserting `<span id="..."></span>` without splitting
 * a UTF-8 codepoint or an HTML tag. When `offset` lands on or inside a normal opening element tag,
 * the insertion snaps immediately after `>` so the synthetic anchor lives inside that element
 * (preserving block and footnote detection in `convertDocuments`).
 */
function snapAnchorOffset(raw: Uint8Array, rawOffset: number): number {
  let pos = Math.max(0, Math.min(raw.byteLength, rawOffset));
  while (pos > 0 && pos < raw.byteLength && ((raw[pos] ?? 0) & 0xc0) === 0x80) {
    pos -= 1;
  }

  let tagStart = -1;
  if (pos < raw.byteLength && raw[pos] === 0x3c) {
    tagStart = pos;
  } else {
    const scanStart = Math.max(0, pos - 4096);
    for (let cursor = pos - 1; cursor >= scanStart; cursor -= 1) {
      const byte = raw[cursor] ?? 0;
      if (byte === 0x3e) {
        break;
      }
      if (byte === 0x3c) {
        tagStart = cursor;
        break;
      }
    }
  }
  if (tagStart === -1) {
    return pos;
  }

  // Locate the closing `>` of this tag.
  const scanEnd = Math.min(raw.byteLength, tagStart + 4096);
  let tagEnd = -1;
  for (let cursor = tagStart + 1; cursor < scanEnd; cursor += 1) {
    if (raw[cursor] === 0x3e) {
      tagEnd = cursor;
      break;
    }
  }
  if (tagEnd === -1) {
    return tagStart;
  }

  // Read tag name (ASCII).
  let nameStart = tagStart + 1;
  while (nameStart < tagEnd && (raw[nameStart] === 0x20 || raw[nameStart] === 0x09)) {
    nameStart += 1;
  }
  const first = raw[nameStart] ?? 0;
  // Closing tag `</...>`, comment `<!--`, doctype `<!`, or PI `<?`.
  if (first === 0x2f || first === 0x21 || first === 0x3f) {
    return pos === tagStart ? tagStart : tagEnd + 1;
  }

  let nameEnd = nameStart;
  while (nameEnd < tagEnd) {
    const byte = raw[nameEnd] ?? 0;
    const isNameChar =
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x3a ||
      byte === 0x2d;
    if (!isNameChar) {
      break;
    }
    nameEnd += 1;
  }
  let tagName = "";
  for (let cursor = nameStart; cursor < nameEnd; cursor += 1) {
    tagName += String.fromCharCode(raw[cursor] ?? 0);
  }
  tagName = tagName.toLowerCase();

  const selfClosing = raw[tagEnd - 1] === 0x2f;
  if (HEAD_STRUCTURAL_TAGS.has(tagName)) {
    return tagEnd + 1;
  }
  if (selfClosing || VOID_OR_HEAD_TAGS.has(tagName)) {
    return tagStart;
  }
  // Normal opening element tag (`<p>`, `<div>`, `<h1>`, `<a>`, etc.): place anchor inside.
  return tagEnd + 1;
}

/** Injects synthetic `<span id="..."></span>` markers into a raw HTML byte slice. */
export function injectByteAnchors(raw: Uint8Array, anchors: readonly ByteAnchor[]): Uint8Array {
  if (anchors.length === 0) {
    return raw;
  }
  const encoder = new TextEncoder();
  const grouped = new Map<number, string[]>();
  const seenIds = new Set<string>();
  for (const anchor of anchors) {
    if (seenIds.has(anchor.id)) {
      continue;
    }
    seenIds.add(anchor.id);
    const snapped = snapAnchorOffset(raw, anchor.offset);
    const list = grouped.get(snapped);
    if (list === undefined) {
      grouped.set(snapped, [anchor.id]);
    } else {
      list.push(anchor.id);
    }
  }
  const positions = [...grouped.keys()].sort((a, b) => a - b);
  const parts: Uint8Array[] = [];
  let cursor = 0;
  for (const pos of positions) {
    if (pos > cursor) {
      parts.push(raw.subarray(cursor, pos));
    }
    const ids = grouped.get(pos) ?? [];
    const markup = ids.map((id) => `<span id="${id}"></span>`).join("");
    parts.push(encoder.encode(markup));
    cursor = pos;
  }
  if (cursor < raw.byteLength) {
    parts.push(raw.subarray(cursor));
  }
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let write = 0;
  for (const part of parts) {
    out.set(part, write);
    write += part.byteLength;
  }
  return out;
}

/** Parses an HTML string leniently with HTML5 rules and returns its `<body>` (or root). */
export function parseHtmlBody(html: string): HtmlElement {
  const root = fromHast(fromHtml(html));
  return findElement(root, (node) => node.tag === "body") ?? root;
}

/** Transforms every element in an `HtmlElement` tree immutably. */
export function mapHtmlTree(
  node: HtmlElement,
  transform: (node: HtmlElement) => HtmlElement | undefined,
): HtmlElement {
  const children: HtmlNode[] = [];
  for (const child of node.children) {
    if (child.type === "text") {
      children.push(child);
    } else {
      const mapped = transform(mapHtmlTree(child, transform));
      if (mapped !== undefined) {
        children.push(mapped);
      }
    }
  }
  const rebuilt = element(node.tag, { ...node.attrs }, children);
  return transform(rebuilt) ?? rebuilt;
}

function sniffRasterMediaType(bytes: Uint8Array): string | undefined {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    (bytes[11] === 0x66 || bytes[11] === 0x73)
  ) {
    return "image/avif";
  }
  return undefined;
}

/**
 * Resolves `kindle:embed:` and `kindle:flow:` raster image references inside an SVG flow into
 * validated `data:image/...;base64,...` URIs before `AssetStore`'s SVG sanitizer strips unknown
 * schemes.
 */
function resolveSvgFlowResources(
  svgBytes: Uint8Array,
  pdb: PalmDb,
  resourceBaseIndex: number,
  flows: readonly Uint8Array[],
): Uint8Array {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(svgBytes.subarray(0, 4096));
  if (!/<svg[\s>]/iu.test(head)) {
    return svgBytes;
  }
  let tree: XastRoot;
  try {
    tree = fromXml(new TextDecoder("utf-8").decode(svgBytes));
  } catch {
    return svgBytes;
  }
  const resolveRef = (ref: string): string | undefined => {
    const mapped = parseKindleResourceRef(ref);
    if (mapped === undefined) {
      return undefined;
    }
    let bytes: Uint8Array | undefined;
    if (mapped.startsWith("margent-res:")) {
      const index = Number.parseInt(mapped.slice("margent-res:".length), 10);
      if (Number.isFinite(index) && index >= 1 && resourceBaseIndex !== UNSET_INDEX) {
        const record = pdb.record(resourceBaseIndex + index - 1);
        if (record !== undefined && !isSentinelRecord(record)) {
          bytes = record;
        }
      }
    } else if (mapped.startsWith("margent-flow:")) {
      const index = Number.parseInt(mapped.slice("margent-flow:".length), 10);
      if (Number.isFinite(index) && index >= 1) {
        bytes = flows[index];
      }
    }
    if (bytes === undefined) {
      return undefined;
    }
    const mediaType = sniffRasterMediaType(bytes);
    if (mediaType === undefined) {
      return undefined;
    }
    return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
  };

  const visit = (node: XastRoot | XastElement): boolean => {
    let updated = false;
    if (node.type === "element") {
      for (const [name, value] of Object.entries(node.attributes)) {
        if (typeof value !== "string") {
          continue;
        }
        const lower = name.toLowerCase();
        if (lower === "href" || lower.endsWith(":href")) {
          const dataUri = resolveRef(value);
          if (dataUri !== undefined) {
            node.attributes[name] = dataUri;
            updated = true;
          }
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

/** Locates an image referenced by a Kindle `margent-res:`, `margent-flow:`, `data:`, or remote URI. */
export function createKindleImageLocator(
  pdb: PalmDb,
  resourceBaseIndex: number,
  flows: readonly Uint8Array[],
  fetchImpl: typeof globalThis.fetch,
): (src: string) => ImageLocation {
  return (src: string): ImageLocation => {
    if (src.startsWith("margent-res:")) {
      const index = Number.parseInt(src.slice("margent-res:".length), 10);
      if (!Number.isFinite(index) || index < 1 || resourceBaseIndex === UNSET_INDEX) {
        return { kind: "invalid", reason: "invalid Kindle image record index" };
      }
      const record = pdb.record(resourceBaseIndex + index - 1);
      if (record === undefined || isSentinelRecord(record)) {
        return { kind: "invalid", reason: "missing from the Kindle file" };
      }
      return { kind: "bytes", load: () => Promise.resolve({ ok: true, value: record }) };
    }
    if (src.startsWith("margent-flow:")) {
      const index = Number.parseInt(src.slice("margent-flow:".length), 10);
      const flow = Number.isFinite(index) && index >= 1 ? flows[index] : undefined;
      if (flow === undefined) {
        return { kind: "invalid", reason: "missing flow resource in the Kindle file" };
      }
      const resolved = resolveSvgFlowResources(flow, pdb, resourceBaseIndex, flows);
      return { kind: "bytes", load: () => Promise.resolve({ ok: true, value: resolved }) };
    }
    const scheme = schemeOf(src);
    if (scheme === "data") {
      const decoded = decodeDataUri(src);
      return { kind: "bytes", load: () => Promise.resolve(decoded) };
    }
    if (scheme === "http" || scheme === "https") {
      return { kind: "bytes", load: remoteImage(fetchImpl, src) };
    }
    return { kind: "invalid", reason: "unsupported image reference in Kindle file" };
  };
}

interface ByteRange {
  readonly start: number;
  readonly end: number;
  readonly bodyStart: number;
  readonly bodyEnd: number;
}

/**
 * Finds `<mbp:pagebreak ...>` markers directly in raw bytes.
 *
 * All tag characters are ASCII (`< 0x80`), so byte offsets remain exact for UTF-8 and Windows-1252.
 */
function findPageBreaks(raw: Uint8Array): { start: number; end: number }[] {
  // Decode as latin1 (1 byte = 1 code unit) so regex match indices are exact byte offsets.
  let latin1 = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < raw.byteLength; offset += chunkSize) {
    const slice = raw.subarray(offset, Math.min(raw.byteLength, offset + chunkSize));
    latin1 += String.fromCharCode(...slice);
  }
  const breaks: { start: number; end: number }[] = [];
  const pattern = /<mbp:pagebreak\b[^>]*>(?:\s*<\/mbp:pagebreak\s*>)?/giu;
  for (const match of latin1.matchAll(pattern)) {
    breaks.push({ start: match.index, end: match.index + match[0].length });
  }
  return breaks;
}

function isEffectivelyEmptyMarkup(raw: Uint8Array, start: number, end: number): boolean {
  let latin1 = "";
  const chunkSize = 0x8000;
  for (let offset = start; offset < end; offset += chunkSize) {
    const slice = raw.subarray(offset, Math.min(end, offset + chunkSize));
    latin1 += String.fromCharCode(...slice);
  }
  const withoutTags = latin1
    .replace(/<(?:\/?[a-z0-9:_-]+(?:\s[^>]*)?|!--[\s\S]*?--)>/giu, "")
    .trim();
  if (withoutTags !== "") {
    return false;
  }
  return !/<(?:img|svg|image)\b/iu.test(latin1);
}

function splitMobi6Chapters(raw: Uint8Array, ncxPositions: readonly number[]): ByteRange[] {
  const breaks = findPageBreaks(raw);
  if (breaks.length > 0) {
    const ranges: ByteRange[] = [];
    let cursor = 0;
    for (const br of breaks) {
      ranges.push({ start: cursor, end: br.end, bodyStart: cursor, bodyEnd: br.start });
      cursor = br.end;
    }
    if (cursor < raw.byteLength) {
      if (ranges.length > 0 && isEffectivelyEmptyMarkup(raw, cursor, raw.byteLength)) {
        const last = ranges[ranges.length - 1];
        if (last !== undefined) {
          ranges[ranges.length - 1] = { ...last, end: raw.byteLength };
        }
      } else {
        ranges.push({
          start: cursor,
          end: raw.byteLength,
          bodyStart: cursor,
          bodyEnd: raw.byteLength,
        });
      }
    }
    return ranges;
  }

  const splitPoints = [...new Set(ncxPositions)]
    .filter((pos) => pos > 0 && pos < raw.byteLength)
    .sort((a, b) => a - b);
  if (splitPoints.length > 0) {
    const ranges: ByteRange[] = [];
    let cursor = 0;
    for (const point of splitPoints) {
      ranges.push({ start: cursor, end: point, bodyStart: cursor, bodyEnd: point });
      cursor = point;
    }
    ranges.push({
      start: cursor,
      end: raw.byteLength,
      bodyStart: cursor,
      bodyEnd: raw.byteLength,
    });
    return ranges;
  }

  return [{ start: 0, end: raw.byteLength, bodyStart: 0, bodyEnd: raw.byteLength }];
}

function collectFileposTargets(raw: Uint8Array): Set<number> {
  let latin1 = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < raw.byteLength; offset += chunkSize) {
    const slice = raw.subarray(offset, Math.min(raw.byteLength, offset + chunkSize));
    latin1 += String.fromCharCode(...slice);
  }
  const targets = new Set<number>();
  const pattern = /\bfilepos\s*=\s*(?:"0*(\d+)"|'0*(\d+)'|0*(\d+))/giu;
  for (const match of latin1.matchAll(pattern)) {
    const digits = match[1] ?? match[2] ?? match[3];
    if (digits !== undefined) {
      const value = Number.parseInt(digits, 10);
      if (Number.isFinite(value) && value >= 0 && value <= raw.byteLength) {
        targets.add(value);
      }
    }
  }
  return targets;
}

const KINDLE_EMBED_PATTERN = /^kindle:embed:([0-9a-zA-Z]+)(?:\?.*)?$/iu;
const KINDLE_FLOW_PATTERN = /^kindle:flow:([0-9a-zA-Z]+)(?:\?.*)?$/iu;

/** Rewrites `kindle:embed:` and `kindle:flow:` image URIs into internal locator strings. */
export function parseKindleResourceRef(ref: string): string | undefined {
  const embed = KINDLE_EMBED_PATTERN.exec(ref.trim());
  if (embed?.[1] !== undefined) {
    const index = Number.parseInt(embed[1], 32);
    if (Number.isFinite(index) && index >= 1) {
      return `margent-res:${String(index)}`;
    }
  }
  const flow = KINDLE_FLOW_PATTERN.exec(ref.trim());
  if (flow?.[1] !== undefined) {
    const index = Number.parseInt(flow[1], 32);
    if (Number.isFinite(index) && index >= 1) {
      return `margent-flow:${String(index)}`;
    }
  }
  return undefined;
}

/** Returns `img` attributes with `src` set to a Kindle locator and leftover EPUB `srcset` removed. */
export function withKindleImageSrc(
  attrs: Readonly<Record<string, string>>,
  src: string,
): Record<string, string> {
  const next: Record<string, string> = { ...attrs, src };
  delete next["srcset"];
  delete next["data-srcset"];
  delete next["data-src"];
  delete next["data-original"];
  delete next["data-lazy-src"];
  return next;
}

const RETURN_LINK_TEXT =
  /^(?:\(?\s*(?:return|back|up)\s*\)?|↩|↑|\[\s*(?:return|back|\^)\s*\]|\^\s*)$/iu;
const LEGACY_NOTE_LABEL = /^(?:footnote|note)\s+(\d+|[ivxlcdm]+)\s*:?$/iu;
const MOBI_POS_ID_PREFIX = "margent-pos-";
const MOBI_POS_HREF_PREFIX = "margent-pos:#margent-pos-";
const NOTE_BOUNDARY_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "hr"]);

interface LegacyNoteInfo {
  readonly label: string;
}

function normalizeMobi6Node(node: HtmlElement): HtmlElement | undefined {
  if (node.tag === "pagebreak") {
    return undefined;
  }
  if (node.tag === "a") {
    const filepos = attr(node, "filepos");
    const existingHref = attr(node, "href");
    if (filepos !== undefined && (existingHref === undefined || existingHref.trim() === "")) {
      const parsed = Number.parseInt(filepos, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        const nextAttrs: Record<string, string> = {
          ...node.attrs,
          href: `${MOBI_POS_HREF_PREFIX}${String(parsed)}`,
        };
        delete nextAttrs["filepos"];
        return element(node.tag, nextAttrs, node.children);
      }
    }
  }
  if (node.tag === "img") {
    const existingSrc = attr(node, "src");
    if (existingSrc !== undefined) {
      const mapped = parseKindleResourceRef(existingSrc);
      if (mapped !== undefined) {
        return element(node.tag, withKindleImageSrc(node.attrs, mapped), node.children);
      }
    }
    const recindex = attr(node, "recindex") ?? attr(node, "mediarecindex");
    if (recindex !== undefined && (existingSrc === undefined || existingSrc.trim() === "")) {
      const parsed = Number.parseInt(recindex, 10);
      if (Number.isFinite(parsed) && parsed >= 1) {
        return element(
          node.tag,
          withKindleImageSrc(node.attrs, `margent-res:${String(parsed)}`),
          node.children,
        );
      }
    }
  }
  if (node.tag === "image") {
    const href = attr(node, "href") ?? attr(node, "xlink:href");
    if (href !== undefined) {
      const mapped = parseKindleResourceRef(href);
      if (mapped !== undefined) {
        return element(node.tag, { ...node.attrs, href: mapped }, node.children);
      }
    }
  }
  return node;
}

function parseLegacyFootnoteLabel(node: HtmlElement): LegacyNoteInfo | undefined {
  let returnLink: HtmlElement | undefined;
  let returnLinkCount = 0;
  const findReturn = (current: HtmlElement): void => {
    if (current.tag === "a") {
      const href = attr(current, "href");
      if (
        href?.startsWith(MOBI_POS_HREF_PREFIX) === true &&
        RETURN_LINK_TEXT.test(textContent(current).trim())
      ) {
        returnLink = current;
        returnLinkCount += 1;
      }
    }
    for (const child of current.children) {
      if (child.type === "element") {
        findReturn(child);
      }
    }
  };
  findReturn(node);
  if (returnLink === undefined || returnLinkCount !== 1) {
    return undefined;
  }
  const textWithoutReturn = (current: HtmlNode): string => {
    if (current.type === "text") {
      return current.value;
    }
    if (current === returnLink) {
      return "";
    }
    return current.children.map(textWithoutReturn).join("");
  };
  const labelText = textWithoutReturn(node).replace(/\s+/gu, " ").trim();
  const match = LEGACY_NOTE_LABEL.exec(labelText);
  const label = match?.[1]?.toLowerCase();
  return label === undefined ? undefined : { label };
}

function collectMobiPosOffsets(node: HtmlElement): number[] {
  const offsets: number[] = [];
  const visit = (current: HtmlElement): void => {
    const id = attr(current, "id");
    if (id?.startsWith(MOBI_POS_ID_PREFIX) === true) {
      const parsed = Number.parseInt(id.slice(MOBI_POS_ID_PREFIX.length), 10);
      if (Number.isFinite(parsed) && !offsets.includes(parsed)) {
        offsets.push(parsed);
      }
    }
    for (const child of current.children) {
      if (child.type === "element") {
        visit(child);
      }
    }
  };
  visit(node);
  return offsets;
}

function stripHoistedPosSpans(node: HtmlElement, hoisted: ReadonlySet<string>): HtmlElement {
  return mapHtmlTree(node, (current) => {
    const id = attr(current, "id");
    if (
      current.tag === "span" &&
      current.children.length === 0 &&
      id !== undefined &&
      hoisted.has(id)
    ) {
      return undefined;
    }
    return current;
  });
}

function groupLegacyFootnotesInBody(
  body: HtmlElement,
  verifiedNotes: Map<number, LegacyNoteInfo>,
): HtmlElement {
  const children = body.children;
  const nextChildren: HtmlNode[] = [];
  let index = 0;
  while (index < children.length) {
    const current = children[index];
    if (current?.type !== "element") {
      if (current !== undefined) {
        nextChildren.push(current);
      }
      index += 1;
      continue;
    }
    const labelInfo = parseLegacyFootnoteLabel(current);
    if (labelInfo === undefined) {
      nextChildren.push(current);
      index += 1;
      continue;
    }
    const bodyBlocks: HtmlElement[] = [];
    let scan = index + 1;
    while (scan < children.length) {
      const sibling = children[scan];
      if (sibling === undefined) {
        break;
      }
      if (sibling.type === "text") {
        if (sibling.value.trim() !== "") {
          break;
        }
        scan += 1;
        continue;
      }
      if (NOTE_BOUNDARY_TAGS.has(sibling.tag) || parseLegacyFootnoteLabel(sibling) !== undefined) {
        break;
      }
      bodyBlocks.push(sibling);
      scan += 1;
    }
    const targetOffsets = [
      ...collectMobiPosOffsets(current),
      ...(bodyBlocks[0] === undefined ? [] : collectMobiPosOffsets(bodyBlocks[0])),
    ];
    const uniqueOffsets = [...new Set(targetOffsets)];
    if (bodyBlocks.length === 0 || uniqueOffsets.length === 0) {
      nextChildren.push(current);
      index += 1;
      continue;
    }
    const hoistedIds = new Set(
      uniqueOffsets.map((offset) => `${MOBI_POS_ID_PREFIX}${String(offset)}`),
    );
    const cleanedBlocks = bodyBlocks.map((block) => stripHoistedPosSpans(block, hoistedIds));
    const anchorSpans = [...hoistedIds].map((id) => element("span", { id }, []));
    for (const offset of uniqueOffsets) {
      verifiedNotes.set(offset, labelInfo);
    }
    nextChildren.push(
      element("aside", { class: "footnote", "epub:type": "footnote" }, [
        ...anchorSpans,
        ...cleanedBlocks,
      ]),
    );
    index = scan;
  }
  return element(body.tag, { ...body.attrs }, nextChildren);
}

function markLegacyFootnoteRefs(
  node: HtmlElement,
  verifiedNotes: ReadonlyMap<number, LegacyNoteInfo>,
): HtmlElement {
  if (node.tag === "aside" && attr(node, "epub:type") === "footnote") {
    return node;
  }
  const children: HtmlNode[] = node.children.map((child) =>
    child.type === "element" ? markLegacyFootnoteRefs(child, verifiedNotes) : child,
  );
  if (node.tag === "a") {
    const href = attr(node, "href");
    if (href?.startsWith(MOBI_POS_HREF_PREFIX) === true) {
      const target = Number.parseInt(href.slice(MOBI_POS_HREF_PREFIX.length), 10);
      const note = Number.isFinite(target) ? verifiedNotes.get(target) : undefined;
      if (note !== undefined) {
        const cleaned = textContent(node)
          .trim()
          .replace(/^[[(]\s*|\s*[\])]$/gu, "")
          .toLowerCase();
        if (cleaned === note.label) {
          return element(node.tag, { ...node.attrs, "data-footnote-ref": "" }, children);
        }
      }
    }
  }
  return element(node.tag, { ...node.attrs }, children);
}

/** Extracts normalized `HtmlDocument[]` from a MOBI6 stream (or KF8 fallback without SKEL). */
export async function extractMobi6Documents(
  pdb: PalmDb,
  headers: KindleHeaders,
  environment: KindleEnvironment,
  overrideRawBytes?: Uint8Array,
  flows: readonly Uint8Array[] = [],
): Promise<Result<HtmlDocument[], DecompressError>> {
  let raw: Uint8Array;
  if (overrideRawBytes !== undefined) {
    raw = overrideRawBytes;
  } else {
    const decompressed = decompressTextRecords({
      pdb,
      firstTextRecord: headers.active.headerRecordIndex + 1,
      textRecordCount: headers.active.textRecordCount,
      compression: headers.active.compression,
      extraDataFlags: headers.active.extraDataFlags,
      huffOffset: headers.active.huffOffset,
      huffCount: headers.active.huffCount,
    });
    if (!decompressed.ok) {
      return decompressed;
    }
    raw = decompressed.value;
  }

  const ncx = readNcxEntries(pdb, headers.active.ncxIndex, headers.active.encodingLabel);
  const topLevelPositions = ncx.filter((entry) => entry.depth === 0).map((entry) => entry.pos);
  const ranges = splitMobi6Chapters(raw, topLevelPositions);

  const chapterKeys = ranges.map((_, index) => `chapter-${String(index + 1)}`);
  const ownerOfOffset = (offset: number): number => {
    for (let index = 0; index < ranges.length; index += 1) {
      const range = ranges[index];
      if (range !== undefined && offset >= range.start && offset < range.end) {
        return index;
      }
    }
    return Math.max(0, ranges.length - 1);
  };

  const fileposTargets = collectFileposTargets(raw);
  const anchorsByChapter = new Map<number, ByteAnchor[]>();
  const targetChapterByOffset = new Map<number, string>();
  for (const offset of fileposTargets) {
    const chapterIndex = ownerOfOffset(offset);
    const range = ranges[chapterIndex];
    const key = chapterKeys[chapterIndex];
    if (range === undefined || key === undefined) {
      continue;
    }
    targetChapterByOffset.set(offset, key);
    const localOffset = Math.max(
      0,
      Math.min(range.bodyEnd - range.bodyStart, offset - range.bodyStart),
    );
    const list = anchorsByChapter.get(chapterIndex) ?? [];
    list.push({ offset: localOffset, id: `margent-pos-${String(offset)}` });
    anchorsByChapter.set(chapterIndex, list);
  }

  // First non-empty NCX label per chapter (preferring lower depth).
  const titles = new Map<number, { depth: number; label: string }>();
  for (const entry of ncx) {
    if (entry.label === "") {
      continue;
    }
    const chapterIndex = ownerOfOffset(entry.pos);
    const current = titles.get(chapterIndex);
    if (current === undefined || entry.depth < current.depth) {
      titles.set(chapterIndex, { depth: entry.depth, label: entry.label });
    }
  }

  const verifiedNotes = new Map<number, LegacyNoteInfo>();
  const parsedChapters: { readonly key: string; readonly title?: string; body: HtmlElement }[] = [];
  for (let index = 0; index < ranges.length; index += 1) {
    const range = ranges[index];
    const key = chapterKeys[index];
    if (range === undefined || key === undefined) continue;
    const slice = raw.subarray(range.bodyStart, range.bodyEnd);
    const withAnchors = injectByteAnchors(slice, anchorsByChapter.get(index) ?? []);
    const html = decodeKindleString(withAnchors, headers.active.encodingLabel);
    const normalized = mapHtmlTree(parseHtmlBody(html), normalizeMobi6Node);
    const grouped = groupLegacyFootnotesInBody(normalized, verifiedNotes);
    const title = titles.get(index)?.label;
    parsedChapters.push({
      key,
      ...(title === undefined ? {} : { title }),
      body: grouped,
    });
  }

  const locate = createKindleImageLocator(pdb, headers.resourceBaseIndex, flows, environment.fetch);
  const documents: HtmlDocument[] = [];
  for (const chapter of parsedChapters) {
    const body =
      verifiedNotes.size > 0 ? markLegacyFootnoteRefs(chapter.body, verifiedNotes) : chapter.body;
    const outcomes = await loadImages(imageSources(body), locate, environment.assets);

    const resolveLink = (href: string): LinkResolution => {
      if (href.startsWith(MOBI_POS_HREF_PREFIX)) {
        const offset = Number.parseInt(href.slice(MOBI_POS_HREF_PREFIX.length), 10);
        const targetKey = targetChapterByOffset.get(offset);
        if (targetKey === undefined) {
          return { kind: "unresolved" };
        }
        return {
          kind: "internal",
          document: targetKey,
          fragment: `${MOBI_POS_ID_PREFIX}${String(offset)}`,
        };
      }
      if (href.startsWith("#")) {
        const fragment = href.slice(1);
        return fragment === ""
          ? { kind: "unresolved" }
          : { kind: "internal", document: chapter.key, fragment };
      }
      if (schemeOf(href) !== undefined) {
        return externalLink(href);
      }
      return { kind: "unresolved" };
    };

    documents.push({
      key: chapter.key,
      ...(chapter.title === undefined ? {} : { title: chapter.title }),
      body,
      resolveLink,
      image: imageLookup(outcomes),
    });
  }

  return { ok: true, value: documents };
}
