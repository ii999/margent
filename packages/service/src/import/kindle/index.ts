/**
 * Import of DRM-free AZW3 (KF8), MOBI, and AZW files.
 *
 * Reads the PalmDB container in memory, checks for DRM (including both headers of dual-format
 * files and KFX DRM), decompresses and assembles chapters into the shared HTML tree, loads
 * embedded images into `AssetStore`, and converts the result with `convertDocuments`.
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Result } from "@margent/document";
import type { AssetStore } from "../assets.js";
import { convertDocuments } from "../html/convert.js";
import type { IdAllocator } from "../ids.js";
import { namesFiction, type ReaderOutput } from "../reader.js";
import type { ImportError, InputKind } from "../types.js";
import { MAX_UNCOMPRESSED_BYTES } from "./compression.js";
import { parseKindleHeaders } from "./headers.js";
import { extractKf8Documents } from "./kf8.js";
import { extractMobi6Documents } from "./mobi6.js";
import { parsePalmDb } from "./pdb.js";

export const KINDLE_EXTENSIONS = [".azw3", ".mobi", ".azw"] as const;

interface Environment {
  readonly ids: IdAllocator;
  readonly assets: AssetStore;
  readonly fetch: typeof globalThis.fetch;
}

function classifyKind(extension: string, isKf8: boolean, isDualFormat: boolean): InputKind {
  if (extension === ".azw3") {
    return "azw3";
  }
  if (extension === ".mobi") {
    return "mobi";
  }
  // `.azw` carries either KF8-only (azw3) or MOBI6 / dual-format (mobi).
  return isKf8 && !isDualFormat ? "azw3" : "mobi";
}

export async function importKindle(
  file: string,
  environment: Environment,
): Promise<Result<ReaderOutput, ImportError>> {
  try {
    const info = await stat(file);
    if (info.size > MAX_UNCOMPRESSED_BYTES) {
      return {
        ok: false,
        error: { kind: "tooLarge", location: file, limitBytes: MAX_UNCOMPRESSED_BYTES },
      };
    }
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === "ENOENT"
      ? { ok: false, error: { kind: "notFound", path: file } }
      : { ok: false, error: { kind: "unreadable", path: file, reason: code ?? String(error) } };
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(file));
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ERR_FS_FILE_TOO_LARGE" || error instanceof RangeError) {
      return {
        ok: false,
        error: { kind: "tooLarge", location: file, limitBytes: MAX_UNCOMPRESSED_BYTES },
      };
    }
    return code === "ENOENT"
      ? { ok: false, error: { kind: "notFound", path: file } }
      : { ok: false, error: { kind: "unreadable", path: file, reason: code ?? String(error) } };
  }
  if (bytes.byteLength > MAX_UNCOMPRESSED_BYTES) {
    return {
      ok: false,
      error: { kind: "tooLarge", location: file, limitBytes: MAX_UNCOMPRESSED_BYTES },
    };
  }

  const pdb = parsePalmDb(bytes, file);
  if (!pdb.ok) {
    return pdb;
  }
  const headers = parseKindleHeaders(pdb.value, file);
  if (!headers.ok) {
    return headers;
  }

  const extracted = headers.value.isKf8
    ? await extractKf8Documents(pdb.value, headers.value, environment)
    : await extractMobi6Documents(pdb.value, headers.value, environment);
  if (!extracted.ok) {
    return extracted.error.kind === "tooLarge"
      ? {
          ok: false,
          error: { kind: "tooLarge", location: file, limitBytes: extracted.error.limitBytes },
        }
      : {
          ok: false,
          error: { kind: "malformedKindle", path: file, reason: extracted.error.reason },
        };
  }

  const conversion = convertDocuments(extracted.value, environment.ids);
  if (conversion.chapters.length === 0) {
    return {
      ok: false,
      error: {
        kind: "malformedKindle",
        path: file,
        reason: "the book contains no readable content",
      },
    };
  }

  const extension = path.extname(file).toLowerCase();
  const kind = classifyKind(extension, headers.value.isKf8, headers.value.isDualFormat);

  return {
    ok: true,
    value: {
      kind,
      chapters: conversion.chapters,
      warnings: conversion.warnings,
      title: headers.value.title ?? path.basename(file, path.extname(file)),
      authors: headers.value.authors,
      ...(headers.value.language === undefined ? {} : { language: headers.value.language }),
      fiction: headers.value.subjects.some(namesFiction),
      originals: [{ path: path.basename(file), bytes }],
    },
  };
}
