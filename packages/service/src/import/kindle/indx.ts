/**
 * Generic INDX / IDXT / TAGX / CNCX binary table decoder for MOBI6 and KF8.
 *
 * Used to decode KF8 skeleton (`SKEL`), fragment (`FRAG`), and table-of-contents (`NCX`)
 * tables as well as MOBI6 `NCX` tables.
 */

import { decodeKindleString, encodingLabelFor, UNSET_INDEX } from "./headers.js";
import type { PalmDb } from "./pdb.js";

interface TagRule {
  readonly tag: number;
  readonly valueCount: number;
  readonly bitmask: number;
  readonly endOfControlByte: boolean;
}

export interface IndxEntry {
  readonly name: string;
  readonly tags: ReadonlyMap<number, readonly number[]>;
}

export interface IndxTable {
  readonly entries: readonly IndxEntry[];
  readonly cncx: ReadonlyMap<number, string>;
}

export interface NcxEntry {
  readonly pos: number;
  readonly length: number;
  readonly label: string;
  readonly depth: number;
  readonly parent?: number;
  readonly fid?: number;
  readonly off?: number;
}

export interface SkelEntry {
  readonly name: string;
  readonly chunkCount: number;
  readonly startPos: number;
  readonly length: number;
}

export interface FragEntry {
  readonly insertOffset: number;
  readonly selector: string;
  readonly fileNumber: number;
  readonly sequenceNumber: number;
  readonly startPos: number;
  readonly length: number;
}

function ascii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

/** Reads a forward big-endian variable-width integer (bit 7 marks the final byte). */
function readForwardVwi(
  bytes: Uint8Array,
  offset: number,
  limit: number,
): { value: number; next: number } | undefined {
  let value = 0;
  let cursor = offset;
  let count = 0;
  while (cursor < limit && count < 5) {
    const byte = bytes[cursor] ?? 0;
    cursor += 1;
    count += 1;
    value = value * 128 + (byte & 0x7f);
    if (value > 0x7fffffff) {
      return undefined;
    }
    if ((byte & 0x80) !== 0) {
      return { value, next: cursor };
    }
  }
  return undefined;
}

function trailingZeroBits(mask: number): number {
  let shift = 0;
  let value = mask;
  while (value !== 0 && (value & 1) === 0) {
    value >>>= 1;
    shift += 1;
  }
  return shift;
}

function parseCncxRecords(
  pdb: PalmDb,
  startRecord: number,
  count: number,
  encodingLabel: string,
): Map<number, string> {
  const strings = new Map<number, string>();
  for (let recordOffset = 0; recordOffset < count; recordOffset += 1) {
    const record = pdb.record(startRecord + recordOffset);
    if (record === undefined) {
      break;
    }
    const baseOffset = recordOffset * 0x10000;
    let cursor = 0;
    while (cursor < record.byteLength) {
      const entryOffset = baseOffset + cursor;
      const vwi = readForwardVwi(record, cursor, record.byteLength);
      if (vwi === undefined || vwi.next <= cursor) {
        break;
      }
      const length = vwi.value;
      const end = vwi.next + length;
      if (end > record.byteLength || end <= cursor) {
        break;
      }
      strings.set(entryOffset, decodeKindleString(record.subarray(vwi.next, end), encodingLabel));
      cursor = end;
    }
  }
  return strings;
}

function parseTagx(
  record: Uint8Array,
  tagxOffset: number,
): { controlByteCount: number; rules: TagRule[] } | undefined {
  if (tagxOffset === 0 || tagxOffset + 12 > record.byteLength) {
    return undefined;
  }
  if (ascii4(record, tagxOffset) !== "TAGX") {
    return undefined;
  }
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
  const length = view.getUint32(tagxOffset + 4, false);
  const controlByteCount = view.getUint32(tagxOffset + 8, false);
  const end = Math.min(record.byteLength, tagxOffset + length);
  const rules: TagRule[] = [];
  for (let cursor = tagxOffset + 12; cursor + 4 <= end; cursor += 4) {
    rules.push({
      tag: record[cursor] ?? 0,
      valueCount: record[cursor + 1] ?? 0,
      bitmask: record[cursor + 2] ?? 0,
      endOfControlByte: (record[cursor + 3] ?? 0) === 1,
    });
  }
  return { controlByteCount, rules };
}

function decodeEntryTags(
  record: Uint8Array,
  start: number,
  end: number,
  controlByteCount: number,
  rules: readonly TagRule[],
): Map<number, number[]> {
  const tags = new Map<number, number[]>();
  if (controlByteCount === 0 || start + controlByteCount > end) {
    return tags;
  }
  const controlBytes = record.subarray(start, start + controlByteCount);
  let cursor = start + controlByteCount;

  interface PendingTag {
    readonly tag: number;
    readonly valueCount: number;
    readonly count?: number;
    readonly byteLength?: number;
  }

  const pending: PendingTag[] = [];
  let controlIndex = 0;

  for (const rule of rules) {
    if (rule.endOfControlByte) {
      controlIndex += 1;
      continue;
    }
    if (controlIndex >= controlBytes.length) {
      break;
    }
    const control = controlBytes[controlIndex] ?? 0;
    const masked = control & rule.bitmask;
    if (masked === 0) {
      continue;
    }
    const shifted = masked >>> trailingZeroBits(rule.bitmask);
    const maxMask = rule.bitmask >>> trailingZeroBits(rule.bitmask);
    if (shifted === maxMask && maxMask > 1) {
      // Multi-bit mask saturated: next VWI gives the byte length of this tag's payload.
      const vwi = readForwardVwi(record, cursor, end);
      if (vwi === undefined) {
        break;
      }
      cursor = vwi.next;
      pending.push({ tag: rule.tag, valueCount: rule.valueCount, byteLength: vwi.value });
    } else if (maxMask === 1) {
      // Single-bit flag: presence means `valueCount` VWIs follow.
      pending.push({ tag: rule.tag, valueCount: rule.valueCount, count: 1 });
    } else {
      // Multi-bit counter: `shifted` repetitions of `valueCount` VWIs follow.
      pending.push({ tag: rule.tag, valueCount: rule.valueCount, count: shifted });
    }
  }

  for (const item of pending) {
    const values: number[] = [];
    if (item.byteLength !== undefined) {
      const tagEnd = Math.min(end, cursor + item.byteLength);
      while (cursor < tagEnd) {
        const vwi = readForwardVwi(record, cursor, tagEnd);
        if (vwi === undefined) {
          break;
        }
        values.push(vwi.value);
        cursor = vwi.next;
      }
      cursor = tagEnd;
    } else {
      const totalValues = (item.count ?? 0) * item.valueCount;
      for (let valueIndex = 0; valueIndex < totalValues; valueIndex += 1) {
        const vwi = readForwardVwi(record, cursor, end);
        if (vwi === undefined) {
          break;
        }
        values.push(vwi.value);
        cursor = vwi.next;
      }
    }
    if (values.length > 0) {
      const existing = tags.get(item.tag);
      if (existing === undefined) {
        tags.set(item.tag, values);
      } else {
        existing.push(...values);
      }
    }
  }
  return tags;
}

/**
 * Decodes an INDX table starting at `headerRecordIndex` (with its entry records and CNCX pool).
 *
 * Returns `undefined` when `headerRecordIndex` is unset or does not hold a valid INDX header.
 */
export function readIndxTable(
  pdb: PalmDb,
  headerRecordIndex: number,
  fallbackEncoding: string,
): IndxTable | undefined {
  if (headerRecordIndex === UNSET_INDEX) {
    return undefined;
  }
  const header = pdb.record(headerRecordIndex);
  if (header === undefined || header.byteLength < 192 || ascii4(header, 0) !== "INDX") {
    return undefined;
  }
  const hv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const entryRecordCount = hv.getUint32(24, false);
  const encodingCode = hv.getUint32(28, false);
  const encodingLabel =
    encodingCode === 0 || encodingCode === UNSET_INDEX
      ? fallbackEncoding
      : encodingLabelFor(encodingCode);
  const cncxCount = hv.getUint32(52, false);
  const tagxOffset = hv.getUint32(180, false);
  const tagx = parseTagx(header, tagxOffset);

  const cncx = parseCncxRecords(
    pdb,
    headerRecordIndex + 1 + entryRecordCount,
    cncxCount,
    encodingLabel,
  );

  const entries: IndxEntry[] = [];
  for (let index = 0; index < entryRecordCount; index += 1) {
    const record = pdb.record(headerRecordIndex + 1 + index);
    if (record === undefined || record.byteLength < 32 || ascii4(record, 0) !== "INDX") {
      break;
    }
    const rv = new DataView(record.buffer, record.byteOffset, record.byteLength);
    const idxtOffset = rv.getUint32(20, false);
    const count = rv.getUint32(24, false);
    if (idxtOffset + 4 + count * 2 > record.byteLength || ascii4(record, idxtOffset) !== "IDXT") {
      continue;
    }
    const offsets: number[] = [];
    for (let entryIndex = 0; entryIndex < count; entryIndex += 1) {
      offsets.push(rv.getUint16(idxtOffset + 4 + entryIndex * 2, false));
    }
    for (let entryIndex = 0; entryIndex < count; entryIndex += 1) {
      const start = offsets[entryIndex];
      if (start === undefined || start >= idxtOffset) {
        continue;
      }
      const nextOffset = offsets[entryIndex + 1];
      const end =
        nextOffset !== undefined && nextOffset > start && nextOffset <= idxtOffset
          ? nextOffset
          : idxtOffset;
      const nameLength = record[start] ?? 0;
      const nameEnd = start + 1 + nameLength;
      if (nameEnd > end) {
        continue;
      }
      const name = decodeKindleString(record.subarray(start + 1, nameEnd), encodingLabel);
      const tags =
        tagx === undefined
          ? new Map<number, number[]>()
          : decodeEntryTags(record, nameEnd, end, tagx.controlByteCount, tagx.rules);
      entries.push({ name, tags });
    }
  }
  return { entries, cncx };
}

/** Reads the NCX table of contents entries from an INDX table. */
export function readNcxEntries(
  pdb: PalmDb,
  ncxIndex: number,
  fallbackEncoding: string,
): readonly NcxEntry[] {
  const table = readIndxTable(pdb, ncxIndex, fallbackEncoding);
  if (table === undefined) {
    return [];
  }
  const out: NcxEntry[] = [];
  for (const entry of table.entries) {
    const pos = entry.tags.get(1)?.[0];
    if (pos === undefined) {
      continue;
    }
    const length = entry.tags.get(2)?.[0] ?? 0;
    const labelOffset = entry.tags.get(3)?.[0];
    const label = labelOffset === undefined ? "" : (table.cncx.get(labelOffset) ?? "").trim();
    const depth = entry.tags.get(4)?.[0] ?? 0;
    const parent = entry.tags.get(21)?.[0];
    const posFid = entry.tags.get(6);
    const fid = posFid?.[0];
    const off = posFid?.[1];
    out.push({
      pos,
      length,
      label,
      depth,
      ...(parent === undefined ? {} : { parent }),
      ...(fid === undefined ? {} : { fid }),
      ...(off === undefined ? {} : { off }),
    });
  }
  return out;
}

/** Reads KF8 skeleton (`SKEL`) entries. */
export function readSkelEntries(
  pdb: PalmDb,
  skelIndex: number,
  fallbackEncoding: string,
): readonly SkelEntry[] {
  const table = readIndxTable(pdb, skelIndex, fallbackEncoding);
  if (table === undefined) {
    return [];
  }
  const out: SkelEntry[] = [];
  for (const entry of table.entries) {
    const chunkCount = entry.tags.get(1)?.[0] ?? 0;
    const span = entry.tags.get(6);
    const startPos = span?.[0];
    const length = span?.[1];
    if (startPos === undefined || length === undefined) {
      continue;
    }
    out.push({ name: entry.name, chunkCount, startPos, length });
  }
  return out;
}

/** Reads KF8 fragment (`FRAG`) entries. */
export function readFragEntries(
  pdb: PalmDb,
  fragIndex: number,
  fallbackEncoding: string,
): readonly FragEntry[] {
  const table = readIndxTable(pdb, fragIndex, fallbackEncoding);
  if (table === undefined) {
    return [];
  }
  const out: FragEntry[] = [];
  for (const entry of table.entries) {
    const insertOffset = Number.parseInt(entry.name, 10);
    const selectorOffset = entry.tags.get(2)?.[0];
    const selector = selectorOffset === undefined ? "" : (table.cncx.get(selectorOffset) ?? "");
    const fileNumber = entry.tags.get(3)?.[0] ?? 0;
    const sequenceNumber = entry.tags.get(4)?.[0] ?? 0;
    const span = entry.tags.get(6);
    const startPos = span?.[0];
    const length = span?.[1];
    if (!Number.isFinite(insertOffset) || startPos === undefined || length === undefined) {
      continue;
    }
    out.push({ insertOffset, selector, fileNumber, sequenceNumber, startPos, length });
  }
  return out;
}
