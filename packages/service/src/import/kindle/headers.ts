/**
 * PalmDOC, MOBI, and EXTH header parsing, DRM detection, locale mapping, and dual-format
 * BOUNDARY resolution.
 */

import type { Result } from "@margent/document";
import type { ImportError } from "../types.js";
import type { PalmDb } from "./pdb.js";

export const UNSET_INDEX = 0xffffffff;

export interface ExthMetadata {
  readonly title?: string;
  readonly authors: readonly string[];
  readonly subjects: readonly string[];
  readonly language?: string;
  readonly kf8Boundary?: number;
  readonly coverOffset?: number;
  readonly thumbOffset?: number;
}

export interface MobiHeader {
  /** Record index of this header (`0` for primary, `boundary + 1` for secondary KF8). */
  readonly headerRecordIndex: number;
  readonly compression: number;
  readonly textLength: number;
  readonly textRecordCount: number;
  readonly recordSize: number;
  readonly encryptionType: number;
  readonly headerLength: number;
  readonly mobiType: number;
  readonly textEncoding: number;
  readonly encodingLabel: string;
  readonly fileVersion: number;
  readonly firstNonBookIndex: number;
  readonly fullName?: string;
  readonly localeCode: number;
  readonly language?: string;
  readonly firstImageIndex: number;
  readonly huffOffset: number;
  readonly huffCount: number;
  readonly extraDataFlags: number;
  readonly ncxIndex: number;
  readonly fragIndex: number;
  readonly skelIndex: number;
  readonly fdstIndex: number;
  readonly fdstCount: number;
  readonly exth: ExthMetadata;
}

export interface KindleHeaders {
  /** The primary header at Record 0. */
  readonly primary: MobiHeader;
  /** The secondary KF8 header after `BOUNDARY`, when present in a dual-format file. */
  readonly kf8?: MobiHeader;
  /** The active header selected for content extraction (`kf8 ?? primary`). */
  readonly active: MobiHeader;
  /** True when the active stream is KF8 (`active.fileVersion >= 8`). */
  readonly isKf8: boolean;
  /** True when the container carries both MOBI6 and KF8 streams. */
  readonly isDualFormat: boolean;
  /** Base record index for 1-based image/resource references (`recindex` / `kindle:embed`). */
  readonly resourceBaseIndex: number;
  /** Resolved book title (EXTH 503 -> MOBI full name -> PalmDB name). */
  readonly title?: string;
  readonly authors: readonly string[];
  readonly subjects: readonly string[];
  readonly language?: string;
  /** 0-based cover image offset from `resourceBaseIndex` (EXTH 201). */
  readonly coverOffset?: number;
  /** 0-based thumbnail image offset from `resourceBaseIndex` (EXTH 202). */
  readonly thumbOffset?: number;
}

const PRIMARY_LANGUAGES: Readonly<Record<number, string>> = {
  0x01: "ar",
  0x02: "bg",
  0x03: "ca",
  0x04: "zh",
  0x05: "cs",
  0x06: "da",
  0x07: "de",
  0x08: "el",
  0x09: "en",
  0x0a: "es",
  0x0b: "fi",
  0x0c: "fr",
  0x0d: "he",
  0x0e: "hu",
  0x0f: "is",
  0x10: "it",
  0x11: "ja",
  0x12: "ko",
  0x13: "nl",
  0x14: "no",
  0x15: "pl",
  0x16: "pt",
  0x18: "ro",
  0x19: "ru",
  0x1a: "hr",
  0x1b: "sk",
  0x1c: "sq",
  0x1d: "sv",
  0x1e: "th",
  0x1f: "tr",
  0x20: "ur",
  0x21: "id",
  0x22: "uk",
  0x23: "be",
  0x24: "sl",
  0x25: "et",
  0x26: "lv",
  0x27: "lt",
  0x29: "fa",
  0x2a: "vi",
  0x2b: "hy",
  0x2d: "eu",
  0x2f: "mk",
  0x36: "af",
  0x37: "ka",
  0x39: "hi",
  0x3e: "ms",
  0x49: "ta",
  0x4a: "te",
  0x4b: "kn",
  0x4c: "ml",
  0x4e: "mr",
};

const LOCALE_REGIONS: Readonly<Record<number, string>> = {
  0x0404: "zh-TW",
  0x0804: "zh-CN",
  0x0c04: "zh-HK",
  0x1004: "zh-SG",
  0x0409: "en-US",
  0x0809: "en-GB",
  0x0c09: "en-AU",
  0x1009: "en-CA",
  0x040c: "fr-FR",
  0x0c0c: "fr-CA",
  0x0407: "de-DE",
  0x0807: "de-CH",
  0x0c07: "de-AT",
  0x0416: "pt-BR",
  0x0816: "pt-PT",
  0x040a: "es-ES",
  0x080a: "es-MX",
};

/** Maps a MOBI numeric locale code to a BCP 47 language tag, if recognized. */
export function localeToBcp47(localeCode: number): string | undefined {
  if (localeCode === 0) {
    return undefined;
  }
  const low16 = localeCode & 0xffff;
  const exact = LOCALE_REGIONS[low16];
  if (exact !== undefined) {
    return exact;
  }
  const primary = localeCode & 0xff;
  return PRIMARY_LANGUAGES[primary];
}

export function encodingLabelFor(codePage: number): string {
  switch (codePage) {
    case 65001:
      return "utf-8";
    case 1252:
      return "windows-1252";
    case 932:
      return "shift_jis";
    case 936:
      return "gbk";
    case 950:
      return "big5";
    case 949:
      return "euc-kr";
    default:
      return "utf-8";
  }
}

export function decodeKindleString(bytes: Uint8Array, encodingLabel: string): string {
  try {
    return new TextDecoder(encodingLabel).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let index = 0; index < length; index += 1) {
    out += String.fromCharCode(bytes[offset + index] ?? 0);
  }
  return out;
}

function drmSchemeForEncryption(encryptionType: number): string | undefined {
  if (encryptionType === 0) {
    return undefined;
  }
  if (encryptionType === 1) {
    return "Mobipocket DRM";
  }
  if (encryptionType === 2) {
    return "Amazon Kindle DRM";
  }
  return `Kindle DRM (type ${String(encryptionType)})`;
}

function parseExth(record: Uint8Array, offset: number, encodingLabel: string): ExthMetadata {
  const empty: ExthMetadata = { authors: [], subjects: [] };
  if (offset + 12 > record.byteLength || asciiAt(record, offset, 4) !== "EXTH") {
    return empty;
  }
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
  const exthLength = view.getUint32(offset + 4, false);
  const recordCount = view.getUint32(offset + 8, false);
  const end = Math.min(record.byteLength, offset + exthLength);
  let cursor = offset + 12;

  let title: string | undefined;
  const authors: string[] = [];
  const subjects: string[] = [];
  let language: string | undefined;
  let kf8Boundary: number | undefined;
  let coverOffset: number | undefined;
  let thumbOffset: number | undefined;

  for (let index = 0; index < recordCount && cursor + 8 <= end; index += 1) {
    const type = view.getUint32(cursor, false);
    const length = view.getUint32(cursor + 4, false);
    if (length < 8 || cursor + length > end) {
      break;
    }
    const payload = record.subarray(cursor + 8, cursor + length);
    cursor += length;

    switch (type) {
      case 100: {
        const author = decodeKindleString(payload, encodingLabel).trim();
        if (author !== "" && !authors.includes(author)) {
          authors.push(author);
        }
        break;
      }
      case 105: {
        const subject = decodeKindleString(payload, encodingLabel).trim();
        if (subject !== "") {
          subjects.push(subject);
        }
        break;
      }
      case 121: {
        if (payload.byteLength >= 4) {
          const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
          const value = pv.getUint32(0, false);
          if (value !== UNSET_INDEX) {
            kf8Boundary = value;
          }
        }
        break;
      }
      case 201: {
        if (payload.byteLength >= 4) {
          const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
          const value = pv.getUint32(0, false);
          if (value !== UNSET_INDEX) {
            coverOffset = value;
          }
        }
        break;
      }
      case 202: {
        if (payload.byteLength >= 4) {
          const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
          const value = pv.getUint32(0, false);
          if (value !== UNSET_INDEX) {
            thumbOffset = value;
          }
        }
        break;
      }
      case 503: {
        const updated = decodeKindleString(payload, encodingLabel).trim();
        if (updated !== "") {
          title = updated;
        }
        break;
      }
      case 524: {
        const lang = decodeKindleString(payload, encodingLabel).trim();
        if (lang !== "") {
          language = lang;
        }
        break;
      }
      default:
        break;
    }
  }

  return {
    ...(title === undefined ? {} : { title }),
    authors,
    subjects,
    ...(language === undefined ? {} : { language }),
    ...(kf8Boundary === undefined ? {} : { kf8Boundary }),
    ...(coverOffset === undefined ? {} : { coverOffset }),
    ...(thumbOffset === undefined ? {} : { thumbOffset }),
  };
}

function parseSingleHeader(
  record: Uint8Array,
  headerRecordIndex: number,
  filePath: string,
): Result<MobiHeader, ImportError> {
  if (record.byteLength < 16) {
    return {
      ok: false,
      error: { kind: "malformedKindle", path: filePath, reason: "PalmDOC header is truncated" },
    };
  }
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
  const compression = view.getUint16(0, false);
  const textLength = view.getUint32(4, false);
  const textRecordCount = view.getUint16(8, false);
  const recordSize = view.getUint16(10, false);
  const encryptionType = view.getUint16(12, false);

  const scheme = drmSchemeForEncryption(encryptionType);
  if (scheme !== undefined) {
    return {
      ok: false,
      error: { kind: "drmProtected", path: filePath, scheme },
    };
  }

  if (record.byteLength < 132 || asciiAt(record, 16, 4) !== "MOBI") {
    return {
      ok: false,
      error: { kind: "malformedKindle", path: filePath, reason: "MOBI header is missing" },
    };
  }
  const headerLength = view.getUint32(20, false);
  const mobiEnd = 16 + headerLength;
  if (headerLength < 116 || mobiEnd > record.byteLength) {
    return {
      ok: false,
      error: { kind: "malformedKindle", path: filePath, reason: "MOBI header length is invalid" },
    };
  }

  const mobiType = view.getUint32(24, false);
  const textEncoding = view.getUint32(28, false);
  const encodingLabel = encodingLabelFor(textEncoding);
  const fileVersion = view.getUint32(36, false);
  const firstNonBookIndex = view.getUint32(80, false);
  const fullNameOffset = view.getUint32(84, false);
  const fullNameLength = view.getUint32(88, false);
  const localeCode = view.getUint32(92, false);
  const firstImageIndex = view.getUint32(108, false);
  const huffOffset = view.getUint32(112, false);
  const huffCount = view.getUint32(116, false);
  const exthFlags = view.getUint32(128, false);

  let fullName: string | undefined;
  if (fullNameLength > 0 && fullNameOffset + fullNameLength <= record.byteLength) {
    const decoded = decodeKindleString(
      record.subarray(fullNameOffset, fullNameOffset + fullNameLength),
      encodingLabel,
    ).trim();
    if (decoded !== "") {
      fullName = decoded;
    }
  }

  const resolveStreamIndex = (index: number): number =>
    index === UNSET_INDEX ? UNSET_INDEX : headerRecordIndex + index;

  const extraDataFlags = mobiEnd >= 244 ? view.getUint16(242, false) : 0;
  const rawNcxIndex = mobiEnd >= 248 ? view.getUint32(244, false) : UNSET_INDEX;
  const rawFragIndex =
    fileVersion >= 8 && mobiEnd >= 252 ? view.getUint32(248, false) : UNSET_INDEX;
  const rawSkelIndex =
    fileVersion >= 8 && mobiEnd >= 256 ? view.getUint32(252, false) : UNSET_INDEX;
  const rawFdstIndex =
    fileVersion >= 8 && mobiEnd >= 196 ? view.getUint32(192, false) : UNSET_INDEX;
  const fdstCount = fileVersion >= 8 && mobiEnd >= 200 ? view.getUint32(196, false) : 0;

  const ncxIndex = resolveStreamIndex(rawNcxIndex);
  const fragIndex = resolveStreamIndex(rawFragIndex);
  const skelIndex = resolveStreamIndex(rawSkelIndex);
  const fdstIndex = resolveStreamIndex(rawFdstIndex);
  const resolvedHuffOffset =
    huffCount > 0 && huffOffset !== 0 && huffOffset !== UNSET_INDEX
      ? headerRecordIndex + huffOffset
      : huffOffset;

  const exth =
    (exthFlags & 0x40) !== 0
      ? parseExth(record, mobiEnd, encodingLabel)
      : { authors: [], subjects: [] };
  const language = exth.language ?? localeToBcp47(localeCode);

  return {
    ok: true,
    value: {
      headerRecordIndex,
      compression,
      textLength,
      textRecordCount,
      recordSize,
      encryptionType,
      headerLength,
      mobiType,
      textEncoding,
      encodingLabel,
      fileVersion,
      firstNonBookIndex,
      ...(fullName === undefined ? {} : { fullName }),
      localeCode,
      ...(language === undefined ? {} : { language }),
      firstImageIndex,
      huffOffset: resolvedHuffOffset,
      huffCount,
      extraDataFlags,
      ncxIndex,
      fragIndex,
      skelIndex,
      fdstIndex,
      fdstCount,
      exth,
    },
  };
}

/**
 * Parses Record 0 and, for dual-format files, the secondary KF8 header following `BOUNDARY`.
 *
 * Refuses the file with `drmProtected` if either header declares encryption.
 */
export function parseKindleHeaders(
  pdb: PalmDb,
  filePath: string,
): Result<KindleHeaders, ImportError> {
  const record0 = pdb.record(0);
  if (record0 === undefined) {
    return {
      ok: false,
      error: { kind: "malformedKindle", path: filePath, reason: "missing header record" },
    };
  }
  const primaryResult = parseSingleHeader(record0, 0, filePath);
  if (!primaryResult.ok) {
    return primaryResult;
  }
  const primary = primaryResult.value;

  let kf8: MobiHeader | undefined;
  const kf8HeaderIndex = primary.exth.kf8Boundary;
  if (primary.fileVersion < 8 && kf8HeaderIndex !== undefined && kf8HeaderIndex >= 1) {
    // In dual-format (combo) files, EXTH 121 names the secondary KF8 header record, and the
    // `BOUNDARY` sentinel record immediately precedes it at `kf8HeaderIndex - 1`.
    const boundaryRecord = pdb.record(kf8HeaderIndex - 1);
    const kf8Record = pdb.record(kf8HeaderIndex);
    if (
      boundaryRecord !== undefined &&
      boundaryRecord.byteLength >= 8 &&
      asciiAt(boundaryRecord, 0, 8) === "BOUNDARY" &&
      kf8Record !== undefined
    ) {
      const secondary = parseSingleHeader(kf8Record, kf8HeaderIndex, filePath);
      if (!secondary.ok) {
        return secondary;
      }
      if (secondary.value.fileVersion >= 8) {
        kf8 = secondary.value;
      }
    }
  }

  const active = kf8 ?? primary;
  const isKf8 = active.fileVersion >= 8;
  const isDualFormat = kf8 !== undefined;

  // Dual-format files share image records from the primary MOBI6 resource block before BOUNDARY;
  // standalone KF8 and KF8-only resource tables use `active.headerRecordIndex + firstImageIndex`.
  const resourceBaseIndex =
    isDualFormat && primary.firstImageIndex !== UNSET_INDEX
      ? primary.firstImageIndex
      : active.firstImageIndex === UNSET_INDEX
        ? UNSET_INDEX
        : active.headerRecordIndex + active.firstImageIndex;

  const title =
    active.exth.title ??
    primary.exth.title ??
    active.fullName ??
    primary.fullName ??
    (pdb.name === "" ? undefined : pdb.name);
  const authors = active.exth.authors.length > 0 ? active.exth.authors : primary.exth.authors;
  const subjects = active.exth.subjects.length > 0 ? active.exth.subjects : primary.exth.subjects;
  const language = active.language ?? primary.language;
  const coverOffset = active.exth.coverOffset ?? primary.exth.coverOffset;
  const thumbOffset = active.exth.thumbOffset ?? primary.exth.thumbOffset;

  return {
    ok: true,
    value: {
      primary,
      ...(kf8 === undefined ? {} : { kf8 }),
      active,
      isKf8,
      isDualFormat,
      resourceBaseIndex,
      ...(title === undefined ? {} : { title }),
      authors,
      subjects,
      ...(language === undefined ? {} : { language }),
      ...(coverOffset === undefined ? {} : { coverOffset }),
      ...(thumbOffset === undefined ? {} : { thumbOffset }),
    },
  };
}
