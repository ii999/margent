/**
 * Decompression and trailing extra-data stripping for MOBI and KF8 text records.
 *
 * Supports uncompressed (type 1), PalmDOC LZ77 (type 2), and Huff/CDIC (type 17480) streams
 * with explicit decompressed byte caps and dictionary recursion depth guards.
 */

import type { Result } from "@margent/document";
import type { PalmDb } from "./pdb.js";

/** Total uncompressed size ceiling across the book, matching EPUB. */
export const MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;

/** Maximum decompressed text stream size in bytes (256 MiB). */
export const MAX_TEXT_BYTES = 256 * 1024 * 1024;

/** Maximum recursive expansion depth in a Huff/CDIC dictionary. */
const MAX_HUFF_DEPTH = 64;

export type DecompressError =
  | { readonly kind: "tooLarge"; readonly limitBytes: number }
  | { readonly kind: "malformed"; readonly reason: string };

/**
 * Reads a MOBI backward variable-width integer from the end of `data.subarray(0, end)`.
 *
 * Bit 7 marks the start (most-significant 7 bits) of the integer within the final 4 bytes.
 */
function trailingEntrySize(data: Uint8Array, end: number): number | undefined {
  if (end === 0) {
    return undefined;
  }
  const start = Math.max(0, end - 4);
  let value = 0;
  let sawStart = false;
  for (let index = start; index < end; index += 1) {
    const byte = data[index] ?? 0;
    if ((byte & 0x80) !== 0) {
      value = 0;
      sawStart = true;
    }
    value = (value << 7) | (byte & 0x7f);
  }
  if (!sawStart || value === 0 || value > end) {
    return undefined;
  }
  return value;
}

/**
 * Strips trailing extra-data entries declared by MOBI `extraDataFlags`.
 *
 * Bits 1..15 are stripped from least-significant bit upward (each carrying a backward VWI
 * byte count), followed last by bit 0 (multibyte UTF-8 overlap, whose length is `(last & 3) + 1`).
 */
export function stripTrailingData(
  record: Uint8Array,
  extraDataFlags: number,
): Result<Uint8Array, string> {
  if (extraDataFlags === 0) {
    return { ok: true, value: record };
  }
  let end = record.byteLength;
  let flags = extraDataFlags >>> 1;
  while (flags !== 0) {
    if ((flags & 1) !== 0) {
      const size = trailingEntrySize(record, end);
      if (size === undefined) {
        return { ok: false, error: "invalid trailing data entry in text record" };
      }
      end -= size;
    }
    flags >>>= 1;
  }
  if ((extraDataFlags & 1) !== 0) {
    if (end === 0) {
      return { ok: false, error: "missing multibyte trailing entry in text record" };
    }
    const overlap = ((record[end - 1] ?? 0) & 0x03) + 1;
    if (overlap > end) {
      return { ok: false, error: "invalid multibyte trailing entry in text record" };
    }
    end -= overlap;
  }
  return { ok: true, value: record.subarray(0, end) };
}

/** Decompresses one PalmDOC LZ77 record, enforcing `maxOutputBytes`. */
export function decompressPalmDoc(
  input: Uint8Array,
  maxOutputBytes: number,
): Result<Uint8Array, DecompressError> {
  const out: number[] = [];
  let index = 0;
  while (index < input.byteLength) {
    const byte = input[index] ?? 0;
    index += 1;
    if (byte === 0 || (byte >= 0x09 && byte <= 0x7f)) {
      if (out.length + 1 > maxOutputBytes) {
        return { ok: false, error: { kind: "tooLarge", limitBytes: maxOutputBytes } };
      }
      out.push(byte);
    } else if (byte >= 0x01 && byte <= 0x08) {
      if (index + byte > input.byteLength) {
        return {
          ok: false,
          error: { kind: "malformed", reason: "truncated literal run in PalmDOC stream" },
        };
      }
      if (out.length + byte > maxOutputBytes) {
        return { ok: false, error: { kind: "tooLarge", limitBytes: maxOutputBytes } };
      }
      for (let count = 0; count < byte; count += 1) {
        out.push(input[index] ?? 0);
        index += 1;
      }
    } else if (byte >= 0xc0) {
      if (out.length + 2 > maxOutputBytes) {
        return { ok: false, error: { kind: "tooLarge", limitBytes: maxOutputBytes } };
      }
      out.push(0x20, byte ^ 0x80);
    } else {
      // 0x80..0xbf: 2-byte distance/length back-reference.
      if (index >= input.byteLength) {
        return {
          ok: false,
          error: { kind: "malformed", reason: "truncated back-reference in PalmDOC stream" },
        };
      }
      const next = input[index] ?? 0;
      index += 1;
      const pair = ((byte << 8) | next) & 0x3fff;
      const distance = pair >>> 3;
      const length = (pair & 0x07) + 3;
      if (distance === 0 || distance > out.length) {
        return {
          ok: false,
          error: { kind: "malformed", reason: "out-of-range back-reference in PalmDOC stream" },
        };
      }
      if (out.length + length > maxOutputBytes) {
        return { ok: false, error: { kind: "tooLarge", limitBytes: maxOutputBytes } };
      }
      for (let count = 0; count < length; count += 1) {
        out.push(out[out.length - distance] ?? 0);
      }
    }
  }
  return { ok: true, value: Uint8Array.from(out) };
}

interface HuffCacheEntry {
  readonly codeLength: number;
  readonly term: boolean;
  readonly maxCode: bigint;
}

interface DictionaryEntry {
  slice: Uint8Array;
  isLeaf: boolean;
}

function ascii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

export class HuffCdicDecoder {
  readonly #dict1: readonly HuffCacheEntry[];
  readonly #minCode: readonly bigint[];
  readonly #maxCode: readonly bigint[];
  readonly #dictionary: DictionaryEntry[];

  private constructor(
    dict1: readonly HuffCacheEntry[],
    minCode: readonly bigint[],
    maxCode: readonly bigint[],
    dictionary: DictionaryEntry[],
  ) {
    this.#dict1 = dict1;
    this.#minCode = minCode;
    this.#maxCode = maxCode;
    this.#dictionary = dictionary;
  }

  static create(
    pdb: PalmDb,
    huffOffset: number,
    huffCount: number,
  ): Result<HuffCdicDecoder, string> {
    if (huffCount < 2) {
      return { ok: false, error: "missing HUFF or CDIC records" };
    }
    const huff = pdb.record(huffOffset);
    if (huff === undefined || huff.byteLength < 24 || ascii4(huff, 0) !== "HUFF") {
      return { ok: false, error: "invalid HUFF header record" };
    }
    const hv = new DataView(huff.buffer, huff.byteOffset, huff.byteLength);
    const cacheOffset = hv.getUint32(8, false);
    const baseOffset = hv.getUint32(12, false);
    if (cacheOffset + 256 * 4 > huff.byteLength || baseOffset + 64 * 4 > huff.byteLength) {
      return { ok: false, error: "truncated HUFF lookup tables" };
    }
    const dict1: HuffCacheEntry[] = [];
    for (let index = 0; index < 256; index += 1) {
      const value = hv.getUint32(cacheOffset + index * 4, false);
      const codeLength = value & 0x1f;
      const term = (value & 0x80) !== 0;
      const rawMax = BigInt(value >>> 8);
      if (codeLength === 0 || codeLength > 32) {
        return { ok: false, error: "invalid Huffman code length in HUFF table" };
      }
      const maxCode = ((rawMax + 1n) << BigInt(32 - codeLength)) - 1n;
      dict1.push({ codeLength, term, maxCode });
    }
    const minCode: bigint[] = [0n];
    const maxCode: bigint[] = [0n];
    for (let codeLength = 1; codeLength <= 32; codeLength += 1) {
      const rawMin = BigInt(hv.getUint32(baseOffset + (codeLength - 1) * 8, false));
      const rawMax = BigInt(hv.getUint32(baseOffset + (codeLength - 1) * 8 + 4, false));
      const shift = BigInt(32 - codeLength);
      minCode.push(rawMin << shift);
      maxCode.push(((rawMax + 1n) << shift) - 1n);
    }

    const dictionary: DictionaryEntry[] = [];
    let expectedPhrases: number | undefined;
    for (let index = 1; index < huffCount; index += 1) {
      const cdic = pdb.record(huffOffset + index);
      if (cdic === undefined || cdic.byteLength < 16 || ascii4(cdic, 0) !== "CDIC") {
        return { ok: false, error: `invalid CDIC record ${String(index)}` };
      }
      const cv = new DataView(cdic.buffer, cdic.byteOffset, cdic.byteLength);
      const headerLength = cv.getUint32(4, false);
      const totalPhrases = cv.getUint32(8, false);
      const codeBits = cv.getUint32(12, false);
      if (headerLength < 16 || headerLength > cdic.byteLength || codeBits > 24) {
        return { ok: false, error: `corrupt CDIC header in record ${String(index)}` };
      }
      expectedPhrases ??= totalPhrases;
      const remaining = Math.max(0, expectedPhrases - dictionary.length);
      const chunkCount = Math.min(1 << codeBits, remaining);
      if (headerLength + chunkCount * 2 > cdic.byteLength) {
        return { ok: false, error: `truncated CDIC offset table in record ${String(index)}` };
      }
      for (let entryIndex = 0; entryIndex < chunkCount; entryIndex += 1) {
        const entryOffset = headerLength + cv.getUint16(headerLength + entryIndex * 2, false);
        if (entryOffset + 2 > cdic.byteLength) {
          return { ok: false, error: `out-of-range CDIC entry in record ${String(index)}` };
        }
        const blen = cv.getUint16(entryOffset, false);
        const sliceLen = blen & 0x7fff;
        const isLeaf = (blen & 0x8000) !== 0;
        if (entryOffset + 2 + sliceLen > cdic.byteLength) {
          return { ok: false, error: `truncated CDIC phrase in record ${String(index)}` };
        }
        dictionary.push({
          slice: cdic.subarray(entryOffset + 2, entryOffset + 2 + sliceLen),
          isLeaf,
        });
      }
    }
    return { ok: true, value: new HuffCdicDecoder(dict1, minCode, maxCode, dictionary) };
  }

  decompress(input: Uint8Array, maxOutputBytes: number): Result<Uint8Array, DecompressError> {
    const chunks: Uint8Array[] = [];
    const budget = { remaining: maxOutputBytes };
    const result = this.#unpack(input, 0, chunks, budget);
    if (!result.ok) {
      return result;
    }
    const total = maxOutputBytes - budget.remaining;
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, value: output };
  }

  #unpack(
    input: Uint8Array,
    depth: number,
    out: Uint8Array[],
    budget: { remaining: number },
  ): Result<void, DecompressError> {
    if (depth > MAX_HUFF_DEPTH) {
      return {
        ok: false,
        error: { kind: "malformed", reason: "Huff/CDIC dictionary recursion depth exceeded" },
      };
    }
    let bitsLeft = input.byteLength * 8;
    const padded = new Uint8Array(input.byteLength + 8);
    padded.set(input);
    const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
    let pos = 0;
    let window = view.getBigUint64(0, false);
    let shift = 32;

    while (bitsLeft > 0) {
      if (shift <= 0) {
        pos += 4;
        window = view.getBigUint64(pos, false);
        shift += 32;
      }
      const code = (window >> BigInt(shift)) & 0xffffffffn;
      const cached = this.#dict1[Number(code >> 24n)];
      if (cached === undefined) {
        return {
          ok: false,
          error: { kind: "malformed", reason: "invalid Huffman lookup index" },
        };
      }
      let codeLength = cached.codeLength;
      let maxCode = cached.maxCode;
      if (!cached.term) {
        while (codeLength < 32 && code < (this.#minCode[codeLength] ?? 0n)) {
          codeLength += 1;
        }
        maxCode = this.#maxCode[codeLength] ?? 0n;
      }
      shift -= codeLength;
      bitsLeft -= codeLength;
      if (bitsLeft < 0) {
        break;
      }
      const dictIndex = Number((maxCode - code) >> BigInt(32 - codeLength));
      const entry = this.#dictionary[dictIndex];
      if (entry === undefined) {
        return {
          ok: false,
          error: { kind: "malformed", reason: `out-of-range CDIC index ${String(dictIndex)}` },
        };
      }
      if (!entry.isLeaf) {
        const expandedChunks: Uint8Array[] = [];
        const subBudget = { remaining: budget.remaining };
        const sub = this.#unpack(entry.slice, depth + 1, expandedChunks, subBudget);
        if (!sub.ok) {
          return sub;
        }
        const subTotal = budget.remaining - subBudget.remaining;
        const merged = new Uint8Array(subTotal);
        let writeOffset = 0;
        for (const chunk of expandedChunks) {
          merged.set(chunk, writeOffset);
          writeOffset += chunk.byteLength;
        }
        entry.slice = merged;
        entry.isLeaf = true;
      }
      if (entry.slice.byteLength > budget.remaining) {
        return { ok: false, error: { kind: "tooLarge", limitBytes: MAX_TEXT_BYTES } };
      }
      budget.remaining -= entry.slice.byteLength;
      out.push(entry.slice);
    }
    return { ok: true, value: undefined };
  }
}

export interface TextStreamParams {
  readonly pdb: PalmDb;
  readonly firstTextRecord: number;
  readonly textRecordCount: number;
  readonly compression: number;
  readonly extraDataFlags: number;
  readonly huffOffset: number;
  readonly huffCount: number;
  readonly maxTextBytes?: number;
}

/** Decompresses all text records of a MOBI6 or KF8 stream into one contiguous byte buffer. */
export function decompressTextRecords(
  params: TextStreamParams,
): Result<Uint8Array, DecompressError> {
  const limit = params.maxTextBytes ?? MAX_TEXT_BYTES;
  let huffDecoder: HuffCdicDecoder | undefined;
  if (params.compression === 17480) {
    const created = HuffCdicDecoder.create(params.pdb, params.huffOffset, params.huffCount);
    if (!created.ok) {
      return { ok: false, error: { kind: "malformed", reason: created.error } };
    }
    huffDecoder = created.value;
  } else if (params.compression !== 1 && params.compression !== 2) {
    return {
      ok: false,
      error: {
        kind: "malformed",
        reason: `unsupported compression type ${String(params.compression)}`,
      },
    };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let offset = 0; offset < params.textRecordCount; offset += 1) {
    const recordIndex = params.firstTextRecord + offset;
    const raw = params.pdb.record(recordIndex);
    if (raw === undefined) {
      return {
        ok: false,
        error: { kind: "malformed", reason: `missing text record ${String(recordIndex)}` },
      };
    }
    const stripped = stripTrailingData(raw, params.extraDataFlags);
    if (!stripped.ok) {
      return { ok: false, error: { kind: "malformed", reason: stripped.error } };
    }
    const remaining = limit - total;
    let decoded: Result<Uint8Array, DecompressError>;
    if (params.compression === 1) {
      if (stripped.value.byteLength > remaining) {
        return { ok: false, error: { kind: "tooLarge", limitBytes: limit } };
      }
      decoded = { ok: true, value: stripped.value };
    } else if (params.compression === 2) {
      decoded = decompressPalmDoc(stripped.value, remaining);
    } else if (huffDecoder !== undefined) {
      decoded = huffDecoder.decompress(stripped.value, remaining);
    } else {
      return {
        ok: false,
        error: { kind: "malformed", reason: "missing Huff/CDIC decoder" },
      };
    }
    if (!decoded.ok) {
      return decoded.error.kind === "tooLarge"
        ? { ok: false, error: { kind: "tooLarge", limitBytes: limit } }
        : decoded;
    }
    total += decoded.value.byteLength;
    chunks.push(decoded.value);
  }

  const output = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    output.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return { ok: true, value: output };
}
