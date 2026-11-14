/**
 * Import of a web page by its address.
 *
 * The page is fetched, reduced to its main content with Mozilla's Readability, which is the
 * reader mode of Firefox, and converted like any other HTML document. The images of the main
 * content are fetched at import, so that displaying the page later sends no request to the site.
 */

import type { Result } from "@interleaf/document";
import { Readability } from "@mozilla/readability";
import { fromHtml } from "hast-util-from-html";
import { parseHTML } from "linkedom";
import {
  imageLookup,
  loadImages,
  decodeDataUri,
  type AssetStore,
  type ImageLocation,
} from "./assets.js";
import {
  convertDocuments,
  imageSources,
  type HtmlDocument,
  type LinkResolution,
} from "./html/convert.js";
import { fromHast } from "./html/tree.js";
import type { IdAllocator } from "./ids.js";
import { fetchBytes, PAGE_LIMITS, remoteImage } from "./network.js";
import type { ReaderOutput } from "./reader.js";
import { decodeText } from "./text.js";
import type { ImportError } from "./types.js";

interface Environment {
  readonly ids: IdAllocator;
  readonly assets: AssetStore;
  readonly fetch: typeof globalThis.fetch;
}

export interface WebReaderOutput extends ReaderOutput {
  readonly finalUrl: string;
}

function charsetOf(contentType: string, bytes: Uint8Array): string | undefined {
  const header = /charset\s*=\s*"?([\w.:-]+)/iu.exec(contentType)?.[1];
  if (header !== undefined) {
    return header;
  }
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  return (
    /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/iu.exec(head)?.[1] ??
    /<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/iu.exec(head)?.[1]
  );
}

function withoutFragment(url: URL): string {
  const copy = new URL(url);
  copy.hash = "";
  return copy.href;
}

/** The part of the DOM that linkedom returns which this reader uses. */
interface PageElement {
  getAttribute(name: string): string | null;
  readonly textContent: string | null;
}

interface PageDocument {
  querySelector(selectors: string): PageElement | null;
  readonly documentElement: PageElement;
}

function nonEmpty(text: string | null | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

interface ReadableArticle {
  readonly title?: string | null;
  readonly content?: string | null;
  readonly byline?: string | null;
  readonly lang?: string | null;
}

export async function importWebPage(
  address: string,
  environment: Environment,
): Promise<Result<WebReaderOutput, ImportError>> {
  let requested: URL;
  try {
    requested = new URL(address);
  } catch {
    return { ok: false, error: { kind: "invalidAddress", url: address } };
  }
  if (requested.protocol !== "http:" && requested.protocol !== "https:") {
    return { ok: false, error: { kind: "invalidAddress", url: address } };
  }
  const fetched = await fetchBytes(environment.fetch, requested.href, PAGE_LIMITS);
  if (!fetched.ok) {
    return fetched.error.kind === "tooLarge"
      ? {
          ok: false,
          error: {
            kind: "tooLarge",
            location: requested.href,
            limitBytes: fetched.error.limitBytes,
          },
        }
      : {
          ok: false,
          error: { kind: "fetchFailed", url: requested.href, reason: fetched.error.reason },
        };
  }
  const { bytes, contentType, finalUrl } = fetched.value;
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "" && mediaType !== "text/html" && mediaType !== "application/xhtml+xml") {
    return {
      ok: false,
      error: { kind: "notWebPage", url: requested.href, contentType: mediaType },
    };
  }
  const html = decodeText(bytes, charsetOf(contentType, bytes)).text;
  const { document } = parseHTML(html) as unknown as { document: PageDocument };
  const page = new URL(finalUrl);
  const baseHref = document.querySelector("base[href]")?.getAttribute("href");
  let base = page;
  if (baseHref !== null && baseHref !== undefined) {
    try {
      base = new URL(baseHref, page);
    } catch {
      base = page;
    }
  }
  const declaredLanguage = document.documentElement.getAttribute("lang") ?? undefined;
  const pageTitle = document.querySelector("title")?.textContent?.trim();
  const article = new Readability(document, {
    keepClasses: true,
  }).parse() as ReadableArticle | null;
  if (article === null || typeof article.content !== "string" || article.content.trim() === "") {
    return { ok: false, error: { kind: "noMainContent", url: requested.href } };
  }
  const body = fromHast(fromHtml(article.content, { fragment: true }));
  const key = withoutFragment(page);

  const resolveLink = (href: string): LinkResolution => {
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      return { kind: "unresolved" };
    }
    if (url.protocol === "mailto:") {
      return { kind: "external", href: url.href };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { kind: "unresolved" };
    }
    if (url.hash !== "" && withoutFragment(url) === key) {
      let fragment = url.hash.slice(1);
      try {
        fragment = decodeURIComponent(fragment);
      } catch {
        // Matched as written.
      }
      return { kind: "internal", document: key, fragment };
    }
    return { kind: "external", href: url.href };
  };
  const locate = (src: string): ImageLocation => {
    if (src.trim().toLowerCase().startsWith("data:")) {
      const decoded = decodeDataUri(src.trim());
      return { kind: "bytes", load: () => Promise.resolve(decoded) };
    }
    let url: URL;
    try {
      url = new URL(src, base);
    } catch {
      return { kind: "invalid", reason: "invalid address" };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { kind: "invalid", reason: `unsupported scheme ${url.protocol}` };
    }
    return { kind: "bytes", load: remoteImage(environment.fetch, url.href) };
  };
  const outcomes = await loadImages(imageSources(body), locate, environment.assets);
  const document_: HtmlDocument = { key, body, resolveLink, image: imageLookup(outcomes) };
  const conversion = convertDocuments([document_], environment.ids);
  const title = nonEmpty(article.title) ?? nonEmpty(pageTitle) ?? page.hostname;
  const byline = nonEmpty(article.byline);
  const language = nonEmpty(article.lang) ?? nonEmpty(declaredLanguage);
  return {
    ok: true,
    value: {
      kind: "webPage",
      chapters: conversion.chapters.map((chapter) => ({ ...chapter, title })),
      warnings: conversion.warnings,
      title,
      authors: byline === undefined || byline === "" ? [] : [byline],
      ...(language === undefined || language === "" ? {} : { language }),
      originals: [{ path: "page.html", bytes }],
      finalUrl: page.href,
    },
  };
}
