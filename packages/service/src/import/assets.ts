/**
 * Local copies of the images a source refers to.
 *
 * Every image is stored under a name derived from its content, so an image that a source uses
 * several times is stored once. Only recognized image formats are accepted, which keeps an
 * arbitrary file that a document names as an image out of the library, and SVG images are
 * stripped of scripts, embedded HTML, and references to other resources.
 */

import { createHash } from "node:crypto";
import type { Result } from "@margent/document";
import type { ImageOutcome } from "./html/convert.js";
import type { Element as XastElement, Root as XastRoot, RootContent } from "xast";
import { fromXml } from "xast-util-from-xml";
import { toXml } from "xast-util-to-xml";
import type { Asset } from "./types.js";

interface ImageFormat {
  readonly mediaType: string;
  readonly extension: string;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

function ascii(text: string): number[] {
  const codes: number[] = [];
  for (let index = 0; index < text.length; index++) {
    codes.push(text.charCodeAt(index));
  }
  return codes;
}

function isSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 4096));
  return /<svg[\s>]/u.test(head);
}

function sniff(bytes: Uint8Array): ImageFormat | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mediaType: "image/png", extension: "png" };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { mediaType: "image/jpeg", extension: "jpg" };
  }
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) {
    return { mediaType: "image/gif", extension: "gif" };
  }
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) {
    return { mediaType: "image/webp", extension: "webp" };
  }
  if (
    startsWith(bytes, ascii("ftyp"), 4) &&
    (startsWith(bytes, ascii("avif"), 8) || startsWith(bytes, ascii("avis"), 8))
  ) {
    return { mediaType: "image/avif", extension: "avif" };
  }
  if (isSvg(bytes)) {
    return { mediaType: "image/svg+xml", extension: "svg" };
  }
  return undefined;
}

/** Returns the MIME type of a recognized raster image (PNG, JPEG, GIF, WebP, or AVIF). */
export function sniffRasterMediaType(bytes: Uint8Array): string | undefined {
  const format = sniff(bytes);
  return format !== undefined && format.mediaType !== "image/svg+xml"
    ? format.mediaType
    : undefined;
}

const SVG_REMOVED_ELEMENTS = new Set(["script", "foreignobject", "iframe"]);

function isReferenceAttribute(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === "href" || lower.endsWith(":href") || lower === "src";
}

/**
 * Whether a `use` element refers only to an element of the same image. One that refers to another
 * file, or to embedded data, would show content this sanitizer has not seen.
 */
function usesOwnElement(node: XastElement): boolean {
  return Object.entries(node.attributes).every(
    ([name, value]) =>
      !isReferenceAttribute(name) || (typeof value === "string" && value.trim().startsWith("#")),
  );
}

function isLocalReference(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("#") || /^data:image\//iu.test(trimmed);
}

/** A CSS escape: up to six hexadecimal digits and an optional space, or one other character. */
const CSS_ESCAPE = /\\(?:([0-9a-f]{1,6})\s?|([^\n0-9a-f]))/giu;

/** The argument of a `url(` function that starts at `lastIndex`: quoted, or unquoted up to `)`. */
const CSS_URL_ARGUMENT = /\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s"'()\\]*))\s*\)/uy;

function escapedCodePoint(hex: string): number {
  const code = Number.parseInt(hex, 16);
  return code === 0 || code > 0x10ffff ? 0xfffd : code;
}

/**
 * Whether a style sheet or a style or presentation attribute can load anything other than a
 * fragment of the same image or embedded image data. Escapes are decoded first, because
 * `\\75 rl(` is `url(` to a browser. An `url(` whose argument cannot be read, `@import`, and the
 * `image-set()` and `src()` functions count as loading a resource.
 */
function loadsExternalResource(css: string): boolean {
  const text = css
    .replace(CSS_ESCAPE, (_, hex: string | undefined, character: string | undefined) =>
      hex === undefined ? (character ?? "") : String.fromCodePoint(escapedCodePoint(hex)),
    )
    .toLowerCase();
  if (/@import|image-set\s*\(|(?<![\w-])src\s*\(/u.test(text)) {
    return true;
  }
  for (let start = text.indexOf("url("); start !== -1; start = text.indexOf("url(", start + 1)) {
    CSS_URL_ARGUMENT.lastIndex = start + "url(".length;
    const match = CSS_URL_ARGUMENT.exec(text);
    if (match === null || !isLocalReference(match[1] ?? match[2] ?? match[3] ?? "")) {
      return true;
    }
  }
  return false;
}

function sanitizeSvgNode(node: XastElement): XastElement {
  const attributes: Record<string, string> = {};
  for (const [name, value] of Object.entries(node.attributes)) {
    if (typeof value !== "string") {
      continue;
    }
    const lower = name.toLowerCase();
    if (lower.startsWith("on")) {
      continue;
    }
    if (isReferenceAttribute(name) && !isLocalReference(value)) {
      continue;
    }
    // Presentation attributes such as `fill` and `filter` and the `style` attribute can load
    // a resource through `url(...)` as well.
    if (loadsExternalResource(value)) {
      continue;
    }
    attributes[name] = value;
  }
  const children: RootContent[] = [];
  for (const child of node.children) {
    if (child.type === "element") {
      const local = child.name.slice(child.name.indexOf(":") + 1).toLowerCase();
      if (SVG_REMOVED_ELEMENTS.has(local) || (local === "use" && !usesOwnElement(child))) {
        continue;
      }
      if (local === "style") {
        const text = child.children.map((part) => ("value" in part ? part.value : "")).join("");
        if (loadsExternalResource(text)) {
          continue;
        }
      }
      children.push(sanitizeSvgNode(child));
    } else if (child.type === "text" || child.type === "cdata") {
      children.push(child);
    }
  }
  return { ...node, attributes, children: children as XastElement["children"] };
}

function sanitizeSvg(bytes: Uint8Array): Result<Uint8Array, string> {
  let tree: XastRoot;
  try {
    tree = fromXml(new TextDecoder("utf-8").decode(bytes));
  } catch (error) {
    return {
      ok: false,
      error: `invalid SVG: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const children = tree.children.flatMap((child): XastRoot["children"] =>
    child.type === "element"
      ? [sanitizeSvgNode(child)]
      : child.type === "instruction"
        ? [child]
        : [],
  );
  return { ok: true, value: new TextEncoder().encode(toXml({ ...tree, children })) };
}

/** The SHA-256 prefix in the name of an asset, computed from its stored bytes. */
export function assetDigest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

export class AssetStore {
  private readonly assets = new Map<string, Asset>();

  /** Stores an image and returns its asset name, or why the bytes are not a usable image. */
  add(bytes: Uint8Array): Result<string, string> {
    const format = sniff(bytes);
    if (format === undefined) {
      return { ok: false, error: "not an image in a supported format" };
    }
    let content = bytes;
    if (format.mediaType === "image/svg+xml") {
      const sanitized = sanitizeSvg(bytes);
      if (!sanitized.ok) {
        return sanitized;
      }
      content = sanitized.value;
    }
    const name = `${assetDigest(content)}.${format.extension}`;
    if (!this.assets.has(name)) {
      this.assets.set(name, { name, mediaType: format.mediaType, bytes: content });
    }
    return { ok: true, value: name };
  }

  list(): readonly Asset[] {
    return [...this.assets.values()].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  }
}

/** The bytes of an image, or why they could not be loaded. */
export type LoadedImage =
  | { readonly ok: true; readonly value: Uint8Array }
  | {
      readonly ok: false;
      readonly error: string;
      /** The address was refused because it leads to the reader's computer or local network. */
      readonly localNetwork?: true;
    };

/** Where the bytes of an image source come from. */
export type ImageLocation =
  | { readonly kind: "bytes"; readonly load: () => Promise<LoadedImage> }
  | { readonly kind: "invalid"; readonly reason: string };

/** Decodes a `data:` URI, or returns why it cannot be decoded. */
export function decodeDataUri(uri: string): Result<Uint8Array, string> {
  const match = /^data:([^,]*),(.*)$/isu.exec(uri);
  if (match === null) {
    return { ok: false, error: "malformed data URI" };
  }
  const meta = match[1] ?? "";
  const data = match[2] ?? "";
  try {
    if (/;base64$/iu.test(meta)) {
      return { ok: true, value: new Uint8Array(Buffer.from(data, "base64")) };
    }
    return { ok: true, value: new TextEncoder().encode(decodeURIComponent(data)) };
  } catch {
    return { ok: false, error: "malformed data URI" };
  }
}

const IMAGE_CONCURRENCY = 6;

/**
 * Loads and stores every image source, at most six at a time, and returns the outcome for each.
 * The same source is loaded once.
 */
export async function loadImages(
  sources: readonly string[],
  locate: (src: string) => ImageLocation,
  store: AssetStore,
): Promise<ReadonlyMap<string, ImageOutcome>> {
  const unique = [...new Set(sources)];
  const outcomes = new Map<string, ImageOutcome>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < unique.length) {
      const src = unique[next];
      next += 1;
      if (src === undefined) {
        continue;
      }
      const location = locate(src);
      if (location.kind === "invalid") {
        outcomes.set(src, { ok: false, reason: location.reason });
        continue;
      }
      const loaded = await location.load();
      if (!loaded.ok) {
        outcomes.set(src, {
          ok: false,
          reason: loaded.error,
          ...(loaded.localNetwork === true ? { localNetwork: true } : {}),
        });
        continue;
      }
      const stored = store.add(loaded.value);
      outcomes.set(
        src,
        stored.ok ? { ok: true, asset: stored.value } : { ok: false, reason: stored.error },
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, unique.length) }, worker));
  return outcomes;
}

/** The outcome lookup that a converted document uses, for sources loaded with `loadImages`. */
export function imageLookup(
  outcomes: ReadonlyMap<string, ImageOutcome>,
): (src: string) => ImageOutcome {
  return (src) => outcomes.get(src) ?? { ok: false, reason: "not loaded" };
}
