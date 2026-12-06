/**
 * PalmDB (PDB) container reader and format magic checks for Kindle e-books.
 *
 * Reads the 78-byte PalmDB header and its 8-byte record offset table purely in memory.
 * Non-MOBI Kindle formats such as KFX (including KFX DRM) and Topaz are identified early
 * so callers receive an actionable error instead of a generic parse failure.
 */

import type { Result } from "@margent/document";
import type { ImportError } from "../types.js";

const PDB_HEADER_SIZE = 78;
const RECORD_ENTRY_SIZE = 8;

const KFX_DRM_MAGIC = [0xea, 0x44, 0x52, 0x4d, 0x49, 0x4f, 0x4e, 0xee] as const;
const ION_BVM_MAGIC = [0xe0, 0x01, 0x00, 0xea] as const;

export interface PalmDb {
  readonly name: string;
  readonly type: string;
  readonly creator: string;
  readonly recordCount: number;
  /** Returns the raw bytes of record `index`, or `undefined` if out of range. */
  record(index: number): Uint8Array | undefined;
}

function hasPrefix(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.byteLength < signature.length) {
    return false;
  }
  return signature.every((value, index) => bytes[index] === value);
}

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let index = start; index < end; index += 1) {
    out += String.fromCharCode(bytes[index] ?? 0);
  }
  return out;
}

function decodePdbName(bytes: Uint8Array): string {
  let end = 0;
  while (end < 32 && end < bytes.byteLength && bytes[end] !== 0) {
    end += 1;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, end)).trim();
}

/**
 * Parses a PalmDB container from raw file bytes.
 *
 * Returns `drmProtected` for KFX DRM files and `malformedKindle` for unsupported containers
 * (KFX, Topaz, non-BOOKMOBI) or truncated/out-of-bounds record tables.
 */
export function parsePalmDb(bytes: Uint8Array, filePath: string): Result<PalmDb, ImportError> {
  if (hasPrefix(bytes, KFX_DRM_MAGIC)) {
    return {
      ok: false,
      error: { kind: "drmProtected", path: filePath, scheme: "Amazon KFX DRM" },
    };
  }
  const isPalmBookMobi =
    bytes.byteLength >= PDB_HEADER_SIZE &&
    asciiSlice(bytes, 60, 64) === "BOOK" &&
    asciiSlice(bytes, 64, 68) === "MOBI";
  if (!isPalmBookMobi && bytes.byteLength >= 4) {
    const lead = asciiSlice(bytes, 0, 4);
    if (lead === "CONT" || hasPrefix(bytes, ION_BVM_MAGIC)) {
      return {
        ok: false,
        error: { kind: "malformedKindle", path: filePath, reason: "KFX format is not supported" },
      };
    }
    if (lead === "TPZ0") {
      return {
        ok: false,
        error: { kind: "malformedKindle", path: filePath, reason: "Topaz format is not supported" },
      };
    }
  }
  if (bytes.byteLength < PDB_HEADER_SIZE) {
    return {
      ok: false,
      error: { kind: "malformedKindle", path: filePath, reason: "the file is truncated" },
    };
  }
  const type = asciiSlice(bytes, 60, 64);
  const creator = asciiSlice(bytes, 64, 68);
  if (type !== "BOOK" || creator !== "MOBI") {
    return {
      ok: false,
      error: {
        kind: "malformedKindle",
        path: filePath,
        reason: "the file is not a MOBI or AZW3 PalmDB container",
      },
    };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const recordCount = view.getUint16(76, false);
  if (recordCount === 0) {
    return {
      ok: false,
      error: { kind: "malformedKindle", path: filePath, reason: "the container has no records" },
    };
  }
  const tableEnd = PDB_HEADER_SIZE + recordCount * RECORD_ENTRY_SIZE;
  if (tableEnd > bytes.byteLength) {
    return {
      ok: false,
      error: {
        kind: "malformedKindle",
        path: filePath,
        reason: "the PalmDB record table is truncated",
      },
    };
  }
  const offsets = new Uint32Array(recordCount);
  let previous = tableEnd;
  for (let index = 0; index < recordCount; index += 1) {
    const offset = view.getUint32(PDB_HEADER_SIZE + index * RECORD_ENTRY_SIZE, false);
    if (offset < tableEnd || offset > bytes.byteLength || offset < previous) {
      return {
        ok: false,
        error: {
          kind: "malformedKindle",
          path: filePath,
          reason: `record ${String(index)} has an invalid offset`,
        },
      };
    }
    offsets[index] = offset;
    previous = offset;
  }
  const name = decodePdbName(bytes);
  return {
    ok: true,
    value: {
      name,
      type,
      creator,
      recordCount,
      record(index: number): Uint8Array | undefined {
        if (index < 0 || index >= recordCount) {
          return undefined;
        }
        const start = offsets[index];
        if (start === undefined) {
          return undefined;
        }
        const end =
          index + 1 < recordCount ? (offsets[index + 1] ?? bytes.byteLength) : bytes.byteLength;
        return bytes.subarray(start, end);
      },
    },
  };
}
