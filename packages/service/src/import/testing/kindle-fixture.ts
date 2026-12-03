/**
 * Synthetic PalmDB / MOBI6 / KF8 / dual-format binary fixture builder for tests.
 *
 * Builds valid, deterministic Kindle containers in memory without external tools so unit
 * and integration tests can exercise PalmDOC LZ77, Huff/CDIC, trailing extra-data entries,
 * EXTH metadata, INDX/TAGX/CNCX tables, FDST/SKEL/FRAG assembly, images, links, DRM flags,
 * and malformed inputs.
 */

import { UNSET_INDEX } from "../kindle/headers.js";

export interface ExthSpec {
  readonly title?: string;
  readonly authors?: readonly string[];
  readonly subjects?: readonly string[];
  readonly language?: string;
  readonly kf8Boundary?: number;
  readonly coverOffset?: number;
  readonly thumbOffset?: number;
}

export interface NcxItemSpec {
  readonly pos: number;
  readonly length: number;
  readonly label: string;
  readonly depth?: number;
  readonly parent?: number;
  readonly fid?: number;
  readonly off?: number;
}

export interface SkelItemSpec {
  readonly name: string;
  readonly chunkCount: number;
  readonly startPos: number;
  readonly length: number;
}

export interface FragItemSpec {
  readonly insertOffset: number;
  readonly selector?: string;
  readonly fileNumber: number;
  readonly sequenceNumber: number;
  readonly startPos: number;
  readonly length: number;
}

export interface Mobi6FixtureOptions {
  readonly pdbName?: string;
  readonly fullName?: string;
  readonly html: string;
  readonly encoding?: 65001 | 1252;
  readonly localeCode?: number;
  readonly compression?: 1 | 2 | 17480;
  readonly encryptionType?: number;
  readonly extraDataFlags?: number;
  readonly exth?: ExthSpec;
  readonly ncx?: readonly NcxItemSpec[];
  readonly images?: readonly Uint8Array[];
  readonly recordSize?: number;
}

export interface Kf8SectionSpec {
  readonly skeleton: string;
  readonly fragments?: readonly {
    readonly insertOffset: number;
    readonly content: string;
    readonly selector?: string;
  }[];
  readonly tocTitle?: string;
}

export interface Kf8FixtureOptions {
  readonly pdbName?: string;
  readonly fullName?: string;
  readonly sections: readonly Kf8SectionSpec[];
  readonly extraFlows?: readonly Uint8Array[];
  readonly encoding?: 65001 | 1252;
  readonly localeCode?: number;
  readonly compression?: 1 | 2;
  readonly encryptionType?: number;
  readonly extraDataFlags?: number;
  readonly exth?: ExthSpec;
  readonly images?: readonly Uint8Array[];
  readonly recordSize?: number;
}

export interface DualFormatFixtureOptions {
  readonly pdbName?: string;
  readonly mobi6: Mobi6FixtureOptions;
  readonly kf8: Kf8FixtureOptions;
}

function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    out[index] = text.charCodeAt(index) & 0xff;
  }
  return out;
}

function encodeString(text: string, encoding: 65001 | 1252): Uint8Array {
  if (encoding === 65001) {
    return new TextEncoder().encode(text);
  }
  const out = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    out[index] = text.charCodeAt(index) & 0xff;
  }
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** Encodes a forward big-endian VWI (bit 7 set on final byte). */
export function encodeForwardVwi(value: number): Uint8Array {
  const bytes: number[] = [];
  let remaining = value >>> 0;
  bytes.push((remaining & 0x7f) | 0x80);
  remaining >>>= 7;
  while (remaining > 0) {
    bytes.push(remaining & 0x7f);
    remaining >>>= 7;
  }
  bytes.reverse();
  return Uint8Array.from(bytes);
}

/** Encodes a backward big-endian VWI (bit 7 set on first byte). */
export function encodeBackwardVwi(value: number): Uint8Array {
  const bytes: number[] = [];
  let remaining = value >>> 0;
  bytes.push(remaining & 0x7f);
  remaining >>>= 7;
  while (remaining > 0) {
    bytes.push(remaining & 0x7f);
    remaining >>>= 7;
  }
  bytes.reverse();
  bytes[0] = (bytes[0] ?? 0) | 0x80;
  return Uint8Array.from(bytes);
}

/** Compresses bytes with PalmDOC LZ77 (matching standard back-reference and space-pair coding). */
export function compressPalmDoc(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let index = 0;
  while (index < input.byteLength) {
    // Try greedy back-reference of length 3..10 within distance 1..2047.
    let bestLen = 0;
    let bestDist = 0;
    const maxDist = Math.min(2047, index);
    const maxLen = Math.min(10, input.byteLength - index);
    if (maxLen >= 3) {
      for (let dist = 1; dist <= maxDist; dist += 1) {
        let len = 0;
        while (len < maxLen && input[index - dist + len] === input[index + len]) {
          len += 1;
        }
        if (len >= 3 && len > bestLen) {
          bestLen = len;
          bestDist = dist;
          if (len === maxLen) {
            break;
          }
        }
      }
    }
    if (bestLen >= 3) {
      const pair = 0x8000 | (bestDist << 3) | (bestLen - 3);
      out.push((pair >>> 8) & 0xff, pair & 0xff);
      index += bestLen;
      continue;
    }
    const byte = input[index] ?? 0;
    if (
      byte === 0x20 &&
      index + 1 < input.byteLength &&
      (input[index + 1] ?? 0) >= 0x40 &&
      (input[index + 1] ?? 0) <= 0x7f
    ) {
      out.push((input[index + 1] ?? 0) ^ 0x80);
      index += 2;
      continue;
    }
    if (byte === 0 || (byte >= 0x09 && byte <= 0x7f)) {
      out.push(byte);
      index += 1;
      continue;
    }
    // Literal run of 1..8 non-ASCII / control bytes.
    const runStart = index;
    while (
      index < input.byteLength &&
      index - runStart < 8 &&
      ((input[index] ?? 0) >= 0x80 || ((input[index] ?? 0) >= 0x01 && (input[index] ?? 0) <= 0x08))
    ) {
      index += 1;
    }
    const count = index - runStart;
    out.push(count);
    for (let cursor = runStart; cursor < index; cursor += 1) {
      out.push(input[cursor] ?? 0);
    }
  }
  return Uint8Array.from(out);
}

/**
 * Builds a minimal valid HUFF + CDIC pair using fixed 8-bit codes (`dict1` direct leaves and
 * optional nested CDIC phrases for testing recursive dictionary expansion).
 */
export function buildSimpleHuffCdic(
  phrases: readonly { readonly bytes: Uint8Array; readonly isLeaf: boolean }[],
): { readonly huff: Uint8Array; readonly cdic: Uint8Array } {
  // Use 8-bit codes for indices 0..phrases.length-1 with maxCode = 255 -> code = 255 - index.
  const huff = new Uint8Array(24 + 256 * 4 + 64 * 4);
  const hv = new DataView(huff.buffer);
  huff.set(asciiBytes("HUFF"), 0);
  hv.setUint32(4, 24, false);
  hv.setUint32(8, 24, false); // cacheOffset
  hv.setUint32(12, 24 + 256 * 4, false); // baseOffset
  for (let code = 0; code < 256; code += 1) {
    // codelen = 8, term = 1 (0x80), maxcode = 255 -> r = 255 - code
    const entry = (255 << 8) | 0x80 | 8;
    hv.setUint32(24 + code * 4, entry >>> 0, false);
  }
  // Fill base table for codelen 8: mincode = 0, maxcode = 255
  const baseOffset = 24 + 256 * 4;
  hv.setUint32(baseOffset + (8 - 1) * 8, 0, false);
  hv.setUint32(baseOffset + (8 - 1) * 8 + 4, 255, false);

  // Build single CDIC record.
  const headerLen = 16;
  const codeBits = 8;
  const offsetTableSize = phrases.length * 2;
  const phraseChunks: Uint8Array[] = [];
  const entryOffsets: number[] = [];
  let cursor = offsetTableSize;
  for (const phrase of phrases) {
    entryOffsets.push(cursor);
    const blen = phrase.bytes.byteLength | (phrase.isLeaf ? 0x8000 : 0);
    const chunk = new Uint8Array(2 + phrase.bytes.byteLength);
    const cv = new DataView(chunk.buffer);
    cv.setUint16(0, blen, false);
    chunk.set(phrase.bytes, 2);
    phraseChunks.push(chunk);
    cursor += chunk.byteLength;
  }
  const cdic = new Uint8Array(headerLen + cursor);
  const cv = new DataView(cdic.buffer);
  cdic.set(asciiBytes("CDIC"), 0);
  cv.setUint32(4, headerLen, false);
  cv.setUint32(8, phrases.length, false);
  cv.setUint32(12, codeBits, false);
  for (let index = 0; index < entryOffsets.length; index += 1) {
    cv.setUint16(headerLen + index * 2, entryOffsets[index] ?? 0, false);
  }
  let writePos = headerLen + offsetTableSize;
  for (const chunk of phraseChunks) {
    cdic.set(chunk, writePos);
    writePos += chunk.byteLength;
  }
  return { huff, cdic };
}

/** Encodes dictionary indices for `buildSimpleHuffCdic` (each index `r` maps to byte `255 - r`). */
export function encodeSimpleHuff(indices: readonly number[]): Uint8Array {
  return Uint8Array.from(indices.map((index) => (255 - index) & 0xff));
}

export function buildPalmDb(
  records: readonly Uint8Array[],
  options?: { readonly name?: string; readonly type?: string; readonly creator?: string },
): Uint8Array {
  const name = options?.name ?? "TestBook";
  const type = options?.type ?? "BOOK";
  const creator = options?.creator ?? "MOBI";
  const headerSize = 78 + records.length * 8;
  let dataSize = 0;
  for (const record of records) {
    dataSize += record.byteLength;
  }
  const out = new Uint8Array(headerSize + dataSize);
  const view = new DataView(out.buffer);
  const nameBytes = new TextEncoder().encode(name).subarray(0, 31);
  out.set(nameBytes, 0);
  out.set(asciiBytes(type).subarray(0, 4), 60);
  out.set(asciiBytes(creator).subarray(0, 4), 64);
  view.setUint16(76, records.length, false);

  let cursor = headerSize;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? new Uint8Array();
    view.setUint32(78 + index * 8, cursor, false);
    view.setUint32(78 + index * 8 + 4, index, false);
    out.set(record, cursor);
    cursor += record.byteLength;
  }
  return out;
}

function buildExth(exth: ExthSpec | undefined, encoding: 65001 | 1252): Uint8Array | undefined {
  if (exth === undefined) {
    return undefined;
  }
  const records: { type: number; payload: Uint8Array }[] = [];
  if (exth.authors !== undefined) {
    for (const author of exth.authors) {
      records.push({ type: 100, payload: encodeString(author, encoding) });
    }
  }
  if (exth.subjects !== undefined) {
    for (const subject of exth.subjects) {
      records.push({ type: 105, payload: encodeString(subject, encoding) });
    }
  }
  if (exth.kf8Boundary !== undefined) {
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, exth.kf8Boundary, false);
    records.push({ type: 121, payload: buf });
  }
  if (exth.coverOffset !== undefined) {
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, exth.coverOffset, false);
    records.push({ type: 201, payload: buf });
  }
  if (exth.thumbOffset !== undefined) {
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, exth.thumbOffset, false);
    records.push({ type: 202, payload: buf });
  }
  if (exth.title !== undefined) {
    records.push({ type: 503, payload: encodeString(exth.title, encoding) });
  }
  if (exth.language !== undefined) {
    records.push({ type: 524, payload: encodeString(exth.language, encoding) });
  }
  if (records.length === 0) {
    return undefined;
  }
  let bodyLen = 12;
  for (const record of records) {
    bodyLen += 8 + record.payload.byteLength;
  }
  const paddedLen = (bodyLen + 3) & ~3;
  const out = new Uint8Array(paddedLen);
  const view = new DataView(out.buffer);
  out.set(asciiBytes("EXTH"), 0);
  view.setUint32(4, paddedLen, false);
  view.setUint32(8, records.length, false);
  let cursor = 12;
  for (const record of records) {
    view.setUint32(cursor, record.type, false);
    view.setUint32(cursor + 4, 8 + record.payload.byteLength, false);
    out.set(record.payload, cursor + 8);
    cursor += 8 + record.payload.byteLength;
  }
  return out;
}

interface MobiHeaderRecordParams {
  readonly compression: number;
  readonly textLength: number;
  readonly textRecordCount: number;
  readonly recordSize: number;
  readonly encryptionType: number;
  readonly fileVersion: number;
  readonly encoding: 65001 | 1252;
  readonly localeCode: number;
  readonly fullName: string;
  readonly firstImageIndex: number;
  readonly huffOffset?: number;
  readonly huffCount?: number;
  readonly extraDataFlags: number;
  readonly ncxIndex: number;
  readonly fragIndex?: number;
  readonly skelIndex?: number;
  readonly fdstIndex?: number;
  readonly fdstCount?: number;
  readonly exth?: ExthSpec;
}

function buildMobiHeaderRecord(params: MobiHeaderRecordParams): Uint8Array {
  const mobiHeaderLen = 248; // 16 + 248 = 264 bytes before EXTH
  const exthBytes = buildExth(params.exth, params.encoding);
  const fullNameBytes = encodeString(params.fullName, params.encoding);
  const fullNameOffset = 16 + mobiHeaderLen + (exthBytes?.byteLength ?? 0);
  const totalLen = fullNameOffset + fullNameBytes.byteLength + 2;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);

  // PalmDOC header (16 bytes)
  view.setUint16(0, params.compression, false);
  view.setUint32(4, params.textLength, false);
  view.setUint16(8, params.textRecordCount, false);
  view.setUint16(10, params.recordSize, false);
  view.setUint16(12, params.encryptionType, false);

  // MOBI header (starts at 16)
  out.set(asciiBytes("MOBI"), 16);
  view.setUint32(20, mobiHeaderLen, false);
  view.setUint32(24, 2, false); // mobiType = book
  view.setUint32(28, params.encoding, false);
  view.setUint32(36, params.fileVersion, false);
  view.setUint32(80, params.textRecordCount + 1, false);
  view.setUint32(84, fullNameOffset, false);
  view.setUint32(88, fullNameBytes.byteLength, false);
  view.setUint32(92, params.localeCode, false);
  view.setUint32(108, params.firstImageIndex, false);
  view.setUint32(112, params.huffOffset ?? 0, false);
  view.setUint32(116, params.huffCount ?? 0, false);
  view.setUint32(128, exthBytes === undefined ? 0 : 0x50, false);
  if (params.fileVersion >= 8) {
    view.setUint32(192, params.fdstIndex ?? UNSET_INDEX, false);
    view.setUint32(196, params.fdstCount ?? 0, false);
  }
  view.setUint16(242, params.extraDataFlags, false);
  view.setUint32(244, params.ncxIndex, false);
  if (params.fileVersion >= 8) {
    view.setUint32(248, params.fragIndex ?? UNSET_INDEX, false);
    view.setUint32(252, params.skelIndex ?? UNSET_INDEX, false);
  }

  if (exthBytes !== undefined) {
    out.set(exthBytes, 16 + mobiHeaderLen);
  }
  out.set(fullNameBytes, fullNameOffset);
  return out;
}

function buildIndxRecords(
  entries: readonly {
    readonly name: string;
    readonly control: number;
    readonly values: readonly number[];
  }[],
  tagxRules: readonly [number, number, number, number][],
  cncxStrings: readonly Uint8Array[] | undefined,
  encoding: 65001 | 1252,
): Uint8Array[] {
  // Header INDX record: 192-byte header + TAGX + IDXT
  const tagxLen = 12 + tagxRules.length * 4;
  const headerLen = 192;
  const idxtOffset = headerLen + tagxLen;
  const header = new Uint8Array(idxtOffset + 8);
  const hv = new DataView(header.buffer);
  header.set(asciiBytes("INDX"), 0);
  hv.setUint32(4, headerLen, false);
  hv.setUint32(16, 2, false); // indexType = header
  hv.setUint32(20, idxtOffset, false);
  hv.setUint32(24, 1, false); // 1 entry record
  hv.setUint32(28, encoding, false);
  hv.setUint32(36, entries.length, false);
  hv.setUint32(52, cncxStrings !== undefined && cncxStrings.length > 0 ? 1 : 0, false);
  hv.setUint32(180, headerLen, false); // tagxOffset

  header.set(asciiBytes("TAGX"), headerLen);
  hv.setUint32(headerLen + 4, tagxLen, false);
  hv.setUint32(headerLen + 8, 1, false); // 1 control byte
  for (let index = 0; index < tagxRules.length; index += 1) {
    const rule = tagxRules[index];
    if (rule === undefined) continue;
    const off = headerLen + 12 + index * 4;
    header[off] = rule[0];
    header[off + 1] = rule[1];
    header[off + 2] = rule[2];
    header[off + 3] = rule[3];
  }
  header.set(asciiBytes("IDXT"), idxtOffset);

  // Entry INDX record
  const encodedEntries: Uint8Array[] = [];
  for (const entry of entries) {
    const nameBytes = encodeString(entry.name, encoding);
    const valueBytes = entry.values.map(encodeForwardVwi);
    encodedEntries.push(
      concatBytes([
        Uint8Array.from([nameBytes.byteLength]),
        nameBytes,
        Uint8Array.from([entry.control]),
        ...valueBytes,
      ]),
    );
  }
  const entryHeaderLen = 192;
  let bodyLen = 0;
  const offsets: number[] = [];
  for (const encoded of encodedEntries) {
    offsets.push(entryHeaderLen + bodyLen);
    bodyLen += encoded.byteLength;
  }
  const entryIdxtOffset = entryHeaderLen + bodyLen;
  const entryRecord = new Uint8Array(entryIdxtOffset + 4 + offsets.length * 2);
  const ev = new DataView(entryRecord.buffer);
  entryRecord.set(asciiBytes("INDX"), 0);
  ev.setUint32(4, entryHeaderLen, false);
  ev.setUint32(16, 0, false); // indexType = entry
  ev.setUint32(20, entryIdxtOffset, false);
  ev.setUint32(24, offsets.length, false);
  let cursor = entryHeaderLen;
  for (const encoded of encodedEntries) {
    entryRecord.set(encoded, cursor);
    cursor += encoded.byteLength;
  }
  entryRecord.set(asciiBytes("IDXT"), entryIdxtOffset);
  for (let index = 0; index < offsets.length; index += 1) {
    ev.setUint16(entryIdxtOffset + 4 + index * 2, offsets[index] ?? 0, false);
  }

  const out: Uint8Array[] = [header, entryRecord];
  if (cncxStrings !== undefined && cncxStrings.length > 0) {
    out.push(concatBytes(cncxStrings));
  }
  return out;
}

function buildNcxRecords(items: readonly NcxItemSpec[], encoding: 65001 | 1252): Uint8Array[] {
  const cncxParts: Uint8Array[] = [];
  const labelOffsets: number[] = [];
  let cncxCursor = 0;
  for (const item of items) {
    labelOffsets.push(cncxCursor);
    const bytes = encodeString(item.label, encoding);
    const chunk = concatBytes([encodeForwardVwi(bytes.byteLength), bytes]);
    cncxParts.push(chunk);
    cncxCursor += chunk.byteLength;
  }
  const rules: [number, number, number, number][] = [
    [1, 1, 1, 0],
    [2, 1, 2, 0],
    [3, 1, 4, 0],
    [4, 1, 8, 0],
    [21, 1, 16, 0],
    [6, 2, 32, 0],
    [0, 0, 0, 1],
  ];
  const entries = items.map((item, index) => {
    let control = 1 | 2 | 4 | 8;
    const values = [item.pos, item.length, labelOffsets[index] ?? 0, item.depth ?? 0];
    if (item.parent !== undefined) {
      control |= 16;
      values.push(item.parent);
    }
    if (item.fid !== undefined) {
      control |= 32;
      values.push(item.fid, item.off ?? 0);
    }
    return { name: String(index).padStart(4, "0"), control, values };
  });
  return buildIndxRecords(entries, rules, cncxParts, encoding);
}

function buildSkelRecords(items: readonly SkelItemSpec[], encoding: 65001 | 1252): Uint8Array[] {
  const rules: [number, number, number, number][] = [
    [1, 1, 1, 0],
    [6, 2, 2, 0],
    [0, 0, 0, 1],
  ];
  const entries = items.map((item) => ({
    name: item.name,
    control: 1 | 2,
    values: [item.chunkCount, item.startPos, item.length],
  }));
  return buildIndxRecords(entries, rules, undefined, encoding);
}

function buildFragRecords(items: readonly FragItemSpec[], encoding: 65001 | 1252): Uint8Array[] {
  const cncxParts: Uint8Array[] = [];
  const selectorOffsets: number[] = [];
  let cncxCursor = 0;
  for (const item of items) {
    selectorOffsets.push(cncxCursor);
    const bytes = encodeString(item.selector ?? "", encoding);
    const chunk = concatBytes([encodeForwardVwi(bytes.byteLength), bytes]);
    cncxParts.push(chunk);
    cncxCursor += chunk.byteLength;
  }
  const rules: [number, number, number, number][] = [
    [2, 1, 1, 0],
    [3, 1, 2, 0],
    [4, 1, 4, 0],
    [6, 2, 8, 0],
    [0, 0, 0, 1],
  ];
  const entries = items.map((item) => ({
    name: String(item.insertOffset).padStart(10, "0"),
    control: 1 | 2 | 4 | 8,
    values: [
      selectorOffsets[items.indexOf(item)] ?? 0,
      item.fileNumber,
      item.sequenceNumber,
      item.startPos,
      item.length,
    ],
  }));
  return buildIndxRecords(entries, rules, cncxParts, encoding);
}

function buildFdstRecord(flows: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(12 + flows.length * 8);
  const view = new DataView(out.buffer);
  out.set(asciiBytes("FDST"), 0);
  view.setUint32(4, 12, false);
  view.setUint32(8, flows.length, false);
  let cursor = 0;
  for (let index = 0; index < flows.length; index += 1) {
    const length = flows[index]?.byteLength ?? 0;
    view.setUint32(12 + index * 8, cursor, false);
    view.setUint32(12 + index * 8 + 4, cursor + length, false);
    cursor += length;
  }
  return out;
}

function splitAndCompressText(
  rawText: Uint8Array,
  compression: 1 | 2,
  recordSize: number,
  extraDataFlags: number,
): Uint8Array[] {
  const records: Uint8Array[] = [];
  for (let start = 0; start < rawText.byteLength || records.length === 0; start += recordSize) {
    const slice = rawText.subarray(start, Math.min(rawText.byteLength, start + recordSize));
    const compressed = compression === 2 ? compressPalmDoc(slice) : slice;
    const trailing: Uint8Array[] = [];
    if ((extraDataFlags & 1) !== 0) {
      // 0 overlap bytes + 1 size byte = 0x00
      trailing.push(Uint8Array.from([0x00]));
    }
    let flags = extraDataFlags >>> 1;
    const upperEntries: Uint8Array[] = [];
    while (flags !== 0) {
      if ((flags & 1) !== 0) {
        // 2-byte dummy trailing entry: [0xaa, 0x82] (backward VWI = 2)
        upperEntries.push(Uint8Array.from([0xaa, 0x82]));
      }
      flags >>>= 1;
    }
    // Strip order is bit 1 outermost, bit 2 next, ..., bit 0 innermost.
    upperEntries.reverse();
    records.push(concatBytes([compressed, ...trailing, ...upperEntries]));
  }
  return records;
}

/** Builds a standalone MOBI6 fixture file. */
export function buildMobi6Fixture(options: Mobi6FixtureOptions): Uint8Array {
  const encoding = options.encoding ?? 65001;
  const compression = options.compression ?? 2;
  const recordSize = options.recordSize ?? 4096;
  const extraDataFlags = options.extraDataFlags ?? 0;
  const rawText = encodeString(options.html, encoding);

  let textRecords: Uint8Array[];
  let huffRecords: Uint8Array[] = [];
  if (compression === 17480) {
    // Build a simple byte-per-entry Huff/CDIC dictionary from rawText.
    const phrases: { bytes: Uint8Array; isLeaf: boolean }[] = [];
    const byteToIndex = new Map<number, number>();
    const indices: number[] = [];
    for (const byte of rawText) {
      let phraseIndex = byteToIndex.get(byte);
      if (phraseIndex === undefined) {
        phraseIndex = phrases.length;
        byteToIndex.set(byte, phraseIndex);
        phrases.push({ bytes: Uint8Array.from([byte]), isLeaf: true });
      }
      indices.push(phraseIndex);
    }
    const { huff, cdic } = buildSimpleHuffCdic(phrases);
    huffRecords = [huff, cdic];
    textRecords = [encodeSimpleHuff(indices)];
  } else {
    textRecords = splitAndCompressText(rawText, compression, recordSize, extraDataFlags);
  }

  const records: Uint8Array[] = [new Uint8Array(), ...textRecords];
  let huffOffset = 0;
  let huffCount = 0;
  if (huffRecords.length > 0) {
    huffOffset = records.length;
    huffCount = huffRecords.length;
    records.push(...huffRecords);
  }
  let ncxIndex = UNSET_INDEX;
  if (options.ncx !== undefined && options.ncx.length > 0) {
    ncxIndex = records.length;
    records.push(...buildNcxRecords(options.ncx, encoding));
  }
  let firstImageIndex = UNSET_INDEX;
  if (options.images !== undefined && options.images.length > 0) {
    firstImageIndex = records.length;
    records.push(...options.images);
  }
  records.push(Uint8Array.from([0xe9, 0x8e, 0x0d, 0x0a]));

  records[0] = buildMobiHeaderRecord({
    compression,
    textLength: rawText.byteLength,
    textRecordCount: textRecords.length,
    recordSize,
    encryptionType: options.encryptionType ?? 0,
    fileVersion: 6,
    encoding,
    localeCode: options.localeCode ?? 0x0409,
    fullName: options.fullName ?? options.pdbName ?? "Mobi6 Book",
    firstImageIndex,
    huffOffset,
    huffCount,
    extraDataFlags,
    ncxIndex,
    ...(options.exth === undefined ? {} : { exth: options.exth }),
  });

  return buildPalmDb(records, { name: options.pdbName ?? "Mobi6Book" });
}

function assembleKf8Records(
  options: Kf8FixtureOptions,
  baseRecordOffset: number,
  sharedFirstImageIndex?: number,
): Uint8Array[] {
  const encoding = options.encoding ?? 65001;
  const compression = options.compression ?? 2;
  const recordSize = options.recordSize ?? 4096;
  const extraDataFlags = options.extraDataFlags ?? 0;

  const flow0Parts: Uint8Array[] = [];
  const skelItems: SkelItemSpec[] = [];
  const fragItems: FragItemSpec[] = [];
  const ncxItems: NcxItemSpec[] = [];
  let cursor = 0;

  for (let sectionIndex = 0; sectionIndex < options.sections.length; sectionIndex += 1) {
    const section = options.sections[sectionIndex];
    if (section === undefined) continue;
    const skelBytes = encodeString(section.skeleton, encoding);
    const skelStart = cursor;
    flow0Parts.push(skelBytes);
    cursor += skelBytes.byteLength;

    const fragments = section.fragments ?? [];
    const firstFragId = fragItems.length;
    skelItems.push({
      name: `SKEL${String(sectionIndex).padStart(10, "0")}`,
      chunkCount: fragments.length,
      startPos: skelStart,
      length: skelBytes.byteLength,
    });

    const fragBase = cursor;
    let insertedBytes = 0;
    for (let seq = 0; seq < fragments.length; seq += 1) {
      const fragment = fragments[seq];
      if (fragment === undefined) continue;
      const fragBytes = encodeString(fragment.content, encoding);
      const fragRelativeStart = cursor - fragBase;
      flow0Parts.push(fragBytes);
      cursor += fragBytes.byteLength;
      fragItems.push({
        insertOffset: skelStart + fragment.insertOffset + insertedBytes,
        selector: fragment.selector ?? "",
        fileNumber: sectionIndex,
        sequenceNumber: seq,
        startPos: fragRelativeStart,
        length: fragBytes.byteLength,
      });
      insertedBytes += fragBytes.byteLength;
    }

    if (section.tocTitle !== undefined) {
      ncxItems.push({
        pos: skelStart,
        length: skelBytes.byteLength,
        label: section.tocTitle,
        depth: 0,
        ...(fragments.length > 0 ? { fid: firstFragId, off: 0 } : {}),
      });
    }
  }

  const flow0 = concatBytes(flow0Parts);
  const allFlows = [flow0, ...(options.extraFlows ?? [])];
  const combinedRaw = concatBytes(allFlows);
  const textRecords = splitAndCompressText(combinedRaw, compression, recordSize, extraDataFlags);

  const records: Uint8Array[] = [new Uint8Array(), ...textRecords];
  let fragIndex = UNSET_INDEX;
  if (fragItems.length > 0) {
    fragIndex = baseRecordOffset + records.length;
    records.push(...buildFragRecords(fragItems, encoding));
  }
  const skelIndex = baseRecordOffset + records.length;
  records.push(...buildSkelRecords(skelItems, encoding));

  let ncxIndex = UNSET_INDEX;
  if (ncxItems.length > 0) {
    ncxIndex = baseRecordOffset + records.length;
    records.push(...buildNcxRecords(ncxItems, encoding));
  }

  let firstImageIndex = sharedFirstImageIndex ?? UNSET_INDEX;
  if (options.images !== undefined && options.images.length > 0) {
    firstImageIndex = baseRecordOffset + records.length;
    records.push(...options.images);
  }

  const fdstIndex = baseRecordOffset + records.length;
  records.push(buildFdstRecord(allFlows));

  records[0] = buildMobiHeaderRecord({
    compression,
    textLength: combinedRaw.byteLength,
    textRecordCount: textRecords.length,
    recordSize,
    encryptionType: options.encryptionType ?? 0,
    fileVersion: 8,
    encoding,
    localeCode: options.localeCode ?? 0x0409,
    fullName: options.fullName ?? options.pdbName ?? "KF8 Book",
    firstImageIndex,
    extraDataFlags,
    ncxIndex,
    fragIndex,
    skelIndex,
    fdstIndex,
    fdstCount: allFlows.length,
    ...(options.exth === undefined ? {} : { exth: options.exth }),
  });

  return records;
}

/** Builds a standalone KF8 (AZW3) fixture file. */
export function buildKf8Fixture(options: Kf8FixtureOptions): Uint8Array {
  const records = assembleKf8Records(options, 0);
  records.push(Uint8Array.from([0xe9, 0x8e, 0x0d, 0x0a]));
  return buildPalmDb(records, { name: options.pdbName ?? "KF8Book" });
}

/** Builds a dual-format (combo) MOBI6 + BOUNDARY + KF8 fixture file. */
export function buildDualFormatFixture(options: DualFormatFixtureOptions): Uint8Array {
  const m6 = options.mobi6;
  const encoding = m6.encoding ?? 65001;
  const compression = m6.compression === 1 ? 1 : 2;
  const recordSize = m6.recordSize ?? 4096;
  const extraDataFlags = m6.extraDataFlags ?? 0;
  const rawText = encodeString(m6.html, encoding);
  const m6TextRecords = splitAndCompressText(rawText, compression, recordSize, extraDataFlags);

  const records: Uint8Array[] = [new Uint8Array(), ...m6TextRecords];
  let m6NcxIndex = UNSET_INDEX;
  if (m6.ncx !== undefined && m6.ncx.length > 0) {
    m6NcxIndex = records.length;
    records.push(...buildNcxRecords(m6.ncx, encoding));
  }
  let sharedImageIndex = UNSET_INDEX;
  if (m6.images !== undefined && m6.images.length > 0) {
    sharedImageIndex = records.length;
    records.push(...m6.images);
  }

  records.push(asciiBytes("BOUNDARY"));
  const kf8HeaderIndex = records.length;

  // In Calibre/KindleGen dual-format files, EXTH 121 names the secondary KF8 header record
  // (immediately following BOUNDARY), KF8 stream pointers are relative to that header (base 0),
  // and embedded image records live in the shared primary resource block.
  const kf8Records = assembleKf8Records(options.kf8, 0, UNSET_INDEX);
  records.push(...kf8Records);
  records.push(Uint8Array.from([0xe9, 0x8e, 0x0d, 0x0a]));

  records[0] = buildMobiHeaderRecord({
    compression,
    textLength: rawText.byteLength,
    textRecordCount: m6TextRecords.length,
    recordSize,
    encryptionType: m6.encryptionType ?? 0,
    fileVersion: 6,
    encoding,
    localeCode: m6.localeCode ?? 0x0409,
    fullName: m6.fullName ?? options.pdbName ?? "Combo Book",
    firstImageIndex: sharedImageIndex,
    extraDataFlags,
    ncxIndex: m6NcxIndex,
    exth: {
      ...m6.exth,
      kf8Boundary: kf8HeaderIndex,
    },
  });

  return buildPalmDb(records, { name: options.pdbName ?? "ComboBook" });
}
