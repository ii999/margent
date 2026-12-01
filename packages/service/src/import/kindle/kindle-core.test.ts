/**
 * Unit tests for the low-level Kindle binary modules: PalmDB parsing, DRM/KFX/Topaz checks,
 * PalmDOC LZ77 and Huff/CDIC decompression, trailing extra-data stripping, EXTH metadata,
 * dual-format BOUNDARY resolution, and INDX/TAGX/CNCX tables.
 */

import { describe, expect, test } from "vitest";
import {
  decompressPalmDoc,
  decompressTextRecords,
  HuffCdicDecoder,
  stripTrailingData,
} from "./compression.js";
import { localeToBcp47, parseKindleHeaders } from "./headers.js";
import { readFragEntries, readIndxTable, readNcxEntries, readSkelEntries } from "./indx.js";
import { parsePalmDb } from "./pdb.js";
import {
  buildDualFormatFixture,
  buildKf8Fixture,
  buildMobi6Fixture,
  buildPalmDb,
  buildSimpleHuffCdic,
  compressPalmDoc,
  encodeBackwardVwi,
  encodeSimpleHuff,
} from "../testing/kindle-fixture.js";

describe("PalmDB container and format magic checks", () => {
  test("refuses KFX DRM magic with drmProtected", () => {
    const bytes = Uint8Array.from([0xea, 0x44, 0x52, 0x4d, 0x49, 0x4f, 0x4e, 0xee, 0, 0]);
    const parsed = parsePalmDb(bytes, "/tmp/book.azw3");
    expect(parsed).toEqual({
      ok: false,
      error: { kind: "drmProtected", path: "/tmp/book.azw3", scheme: "Amazon KFX DRM" },
    });
  });

  test("refuses unencrypted KFX and Topaz containers explicitly", () => {
    const kfx = new TextEncoder().encode("CONT\x00\x00\x00\x00");
    expect(parsePalmDb(kfx, "/tmp/book.azw3")).toEqual({
      ok: false,
      error: {
        kind: "malformedKindle",
        path: "/tmp/book.azw3",
        reason: "KFX format is not supported",
      },
    });
    const ion = Uint8Array.from([0xe0, 0x01, 0x00, 0xea, 0x00]);
    expect(parsePalmDb(ion, "/tmp/book.azw")).toEqual({
      ok: false,
      error: {
        kind: "malformedKindle",
        path: "/tmp/book.azw",
        reason: "KFX format is not supported",
      },
    });
    const topaz = new TextEncoder().encode("TPZ0\x00\x00\x00\x00");
    expect(parsePalmDb(topaz, "/tmp/book.azw")).toEqual({
      ok: false,
      error: {
        kind: "malformedKindle",
        path: "/tmp/book.azw",
        reason: "Topaz format is not supported",
      },
    });
  });

  test("does not mistake a PalmDB BOOKMOBI name starting with CONT for KFX", () => {
    const validBook = buildMobi6Fixture({
      pdbName: "CONTROL SYSTEMS",
      html: "<html><body><p>Control theory.</p></body></html>",
    });
    const parsed = parsePalmDb(validBook, "/tmp/control.mobi");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.name).toBe("CONTROL SYSTEMS");
    }
  });

  test("rejects truncated files, non-BOOKMOBI types, and out-of-order record offsets", () => {
    expect(parsePalmDb(new Uint8Array(10), "/tmp/short.mobi").ok).toBe(false);

    const wrongType = buildPalmDb([new Uint8Array([1, 2])], { type: "TEXt", creator: "REAd" });
    expect(parsePalmDb(wrongType, "/tmp/doc.mobi").ok).toBe(false);

    const valid = buildPalmDb([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]);
    const corrupted = new Uint8Array(valid);
    const view = new DataView(corrupted.buffer);
    // Point record 1 before record 0.
    view.setUint32(78 + 8, view.getUint32(78, false) - 1, false);
    expect(parsePalmDb(corrupted, "/tmp/bad-offsets.mobi").ok).toBe(false);
  });
});

describe("Headers, EXTH metadata, DRM detection, and dual-format BOUNDARY", () => {
  test("detects primary DRM encryption types 1 and 2", () => {
    const mobipocketDrm = buildMobi6Fixture({ html: "<p>Secret</p>", encryptionType: 1 });
    const pdb1 = parsePalmDb(mobipocketDrm, "/tmp/drm1.mobi");
    expect(pdb1.ok).toBe(true);
    if (pdb1.ok) {
      expect(parseKindleHeaders(pdb1.value, "/tmp/drm1.mobi")).toEqual({
        ok: false,
        error: { kind: "drmProtected", path: "/tmp/drm1.mobi", scheme: "Mobipocket DRM" },
      });
    }

    const kindleDrm = buildKf8Fixture({
      sections: [{ skeleton: "<html><body><p>Secret</p></body></html>" }],
      encryptionType: 2,
    });
    const pdb2 = parsePalmDb(kindleDrm, "/tmp/drm2.azw3");
    expect(pdb2.ok).toBe(true);
    if (pdb2.ok) {
      expect(parseKindleHeaders(pdb2.value, "/tmp/drm2.azw3")).toEqual({
        ok: false,
        error: { kind: "drmProtected", path: "/tmp/drm2.azw3", scheme: "Amazon Kindle DRM" },
      });
    }
  });

  test("refuses dual-format files when the secondary KF8 header is DRM-protected", () => {
    const bytes = buildDualFormatFixture({
      mobi6: { html: "<p>Open MOBI6</p>", encryptionType: 0 },
      kf8: {
        sections: [{ skeleton: "<html><body><p>Locked KF8</p></body></html>" }],
        encryptionType: 2,
      },
    });
    const pdb = parsePalmDb(bytes, "/tmp/combo-drm.mobi");
    expect(pdb.ok).toBe(true);
    if (pdb.ok) {
      expect(parseKindleHeaders(pdb.value, "/tmp/combo-drm.mobi")).toEqual({
        ok: false,
        error: { kind: "drmProtected", path: "/tmp/combo-drm.mobi", scheme: "Amazon Kindle DRM" },
      });
    }
  });

  test("reads EXTH metadata and prefers KF8 in dual-format containers", () => {
    const bytes = buildDualFormatFixture({
      mobi6: {
        fullName: "Legacy Title",
        html: "<p>Old stream</p>",
        localeCode: 0x0804,
        exth: {
          title: "Primary EXTH Title",
          authors: ["Adam Smith"],
          subjects: ["Economics"],
        },
      },
      kf8: {
        fullName: "KF8 Title",
        sections: [{ skeleton: "<html><body><p>New stream</p></body></html>" }],
        exth: {
          title: "The Wealth of Nations",
          authors: ["Adam Smith", "Edwin Cannan"],
          subjects: ["Political Economy", "Classic Fiction"],
          language: "en-GB",
        },
      },
    });
    const pdb = parsePalmDb(bytes, "/tmp/combo.mobi");
    expect(pdb.ok).toBe(true);
    if (!pdb.ok) return;
    const headers = parseKindleHeaders(pdb.value, "/tmp/combo.mobi");
    expect(headers.ok).toBe(true);
    if (!headers.ok) return;
    expect(headers.value.isDualFormat).toBe(true);
    expect(headers.value.isKf8).toBe(true);
    expect(headers.value.active.headerRecordIndex).toBe(headers.value.primary.exth.kf8Boundary);
    expect(headers.value.active.headerRecordIndex).toBeGreaterThan(1);
    expect(headers.value.active.skelIndex).toBeGreaterThan(headers.value.active.headerRecordIndex);
    expect(headers.value.active.fdstIndex).toBeGreaterThan(headers.value.active.headerRecordIndex);
    expect(headers.value.title).toBe("The Wealth of Nations");
    expect(headers.value.authors).toEqual(["Adam Smith", "Edwin Cannan"]);
    expect(headers.value.subjects).toEqual(["Political Economy", "Classic Fiction"]);
    expect(headers.value.language).toBe("en-GB");
    expect(localeToBcp47(0x0804)).toBe("zh-CN");
    expect(localeToBcp47(0x0409)).toBe("en-US");
  });
});

describe("Decompression, trailing extra data, and safety caps", () => {
  test("round-trips PalmDOC LZ77 including back-references, space pairs, and UTF-8 runs", () => {
    const text = "The quick brown fox jumps over the quick brown fox — 国富论 亚当·斯密! ".repeat(
      20,
    );
    const raw = new TextEncoder().encode(text);
    const compressed = compressPalmDoc(raw);
    expect(compressed.byteLength).toBeLessThan(raw.byteLength);
    const decoded = decompressPalmDoc(compressed, 1024 * 1024);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(new TextDecoder().decode(decoded.value)).toBe(text);
    }
  });

  test("enforces decompression size cap on PalmDOC bomb", () => {
    const raw = new Uint8Array(4096).fill(0x41);
    const compressed = compressPalmDoc(raw);
    const decoded = decompressPalmDoc(compressed, 512);
    expect(decoded).toEqual({ ok: false, error: { kind: "tooLarge", limitBytes: 512 } });
  });

  test("strips bit 1..15 trailing entries in order before bit 0 multibyte overlap", () => {
    const payload = new TextEncoder().encode("Hello UTF-8");
    // Layout: payload + bit0(overlap=2 bytes: [0xe6, 0x01]) + bit2(3 bytes: [0xbb, 0xcc, 0x83]) + bit1(1 byte: [0x81])
    const bit0 = Uint8Array.from([0xe6, 0x01]);
    const bit2 = Uint8Array.from([0xbb, 0xcc, ...encodeBackwardVwi(3)]);
    const bit1 = encodeBackwardVwi(1);
    const record = new Uint8Array(payload.length + bit0.length + bit2.length + bit1.length);
    let cursor = 0;
    for (const part of [payload, bit0, bit2, bit1]) {
      record.set(part, cursor);
      cursor += part.length;
    }
    const stripped = stripTrailingData(record, 0b111);
    expect(stripped.ok).toBe(true);
    if (stripped.ok) {
      expect(new TextDecoder().decode(stripped.value)).toBe("Hello UTF-8");
    }
  });

  test("decompresses Huff/CDIC streams including nested non-leaf dictionary entries", () => {
    // Index 0: leaf "He", Index 1: leaf "llo", Index 2: non-leaf -> [0, 1] ("Hello")
    const { huff, cdic } = buildSimpleHuffCdic([
      { bytes: new TextEncoder().encode("He"), isLeaf: true },
      { bytes: new TextEncoder().encode("llo"), isLeaf: true },
      { bytes: encodeSimpleHuff([0, 1]), isLeaf: false },
      { bytes: new TextEncoder().encode(" world!"), isLeaf: true },
    ]);
    const pdb = parsePalmDb(buildPalmDb([new Uint8Array(), huff, cdic]), "/tmp/huff.mobi");
    expect(pdb.ok).toBe(true);
    if (!pdb.ok) return;
    const decoder = HuffCdicDecoder.create(pdb.value, 1, 2);
    expect(decoder.ok).toBe(true);
    if (!decoder.ok) return;
    const result = decoder.value.decompress(encodeSimpleHuff([2, 3]), 1024);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(new TextDecoder().decode(result.value)).toBe("Hello world!");
    }
  });

  test("rejects cyclic Huff/CDIC dictionary entries via recursion depth guard", () => {
    // Index 0 expands to index 0 (cycle).
    const { huff, cdic } = buildSimpleHuffCdic([{ bytes: encodeSimpleHuff([0]), isLeaf: false }]);
    const pdb = parsePalmDb(buildPalmDb([new Uint8Array(), huff, cdic]), "/tmp/cycle.mobi");
    expect(pdb.ok).toBe(true);
    if (!pdb.ok) return;
    const decoder = HuffCdicDecoder.create(pdb.value, 1, 2);
    expect(decoder.ok).toBe(true);
    if (!decoder.ok) return;
    const result = decoder.value.decompress(encodeSimpleHuff([0]), 1024);
    expect(result).toEqual({
      ok: false,
      error: { kind: "malformed", reason: "Huff/CDIC dictionary recursion depth exceeded" },
    });
  });

  test("decompresses full MOBI6 Huff/CDIC fixture end-to-end via decompressTextRecords", () => {
    const html = "<html><body><h1>Chapter 1</h1><p>Huff/CDIC text!</p></body></html>";
    const bytes = buildMobi6Fixture({ html, compression: 17480 });
    const pdb = parsePalmDb(bytes, "/tmp/huff-book.mobi");
    expect(pdb.ok).toBe(true);
    if (!pdb.ok) return;
    const headers = parseKindleHeaders(pdb.value, "/tmp/huff-book.mobi");
    expect(headers.ok).toBe(true);
    if (!headers.ok) return;
    const text = decompressTextRecords({
      pdb: pdb.value,
      firstTextRecord: headers.value.active.headerRecordIndex + 1,
      textRecordCount: headers.value.active.textRecordCount,
      compression: headers.value.active.compression,
      extraDataFlags: headers.value.active.extraDataFlags,
      huffOffset: headers.value.active.huffOffset,
      huffCount: headers.value.active.huffCount,
    });
    expect(text.ok).toBe(true);
    if (text.ok) {
      expect(new TextDecoder().decode(text.value)).toBe(html);
    }
  });
});

describe("INDX / TAGX / CNCX tables", () => {
  test("decodes SKEL, FRAG, and NCX entries from a KF8 container", () => {
    const bytes = buildKf8Fixture({
      sections: [
        {
          skeleton: "<html><body></body></html>",
          fragments: [{ insertOffset: 12, content: "<h1>Opening</h1><p>First.</p>" }],
          tocTitle: "Chapter I: Opening",
        },
        {
          skeleton: "<html><body></body></html>",
          fragments: [{ insertOffset: 12, content: "<h1>Second</h1><p>Next.</p>" }],
          tocTitle: "Chapter II: Second",
        },
      ],
    });
    const pdb = parsePalmDb(bytes, "/tmp/kf8.azw3");
    expect(pdb.ok).toBe(true);
    if (!pdb.ok) return;
    const headers = parseKindleHeaders(pdb.value, "/tmp/kf8.azw3");
    expect(headers.ok).toBe(true);
    if (!headers.ok) return;

    const skels = readSkelEntries(pdb.value, headers.value.active.skelIndex, "utf-8");
    const frags = readFragEntries(pdb.value, headers.value.active.fragIndex, "utf-8");
    const ncx = readNcxEntries(pdb.value, headers.value.active.ncxIndex, "utf-8");

    expect(skels).toHaveLength(2);
    expect(skels[0]?.chunkCount).toBe(1);
    expect(frags).toHaveLength(2);
    expect(frags[0]?.fileNumber).toBe(0);
    expect(frags[1]?.fileNumber).toBe(1);
    expect(ncx.map((item) => item.label)).toEqual(["Chapter I: Opening", "Chapter II: Second"]);
    expect(ncx[0]?.fid).toBe(0);
    expect(ncx[1]?.fid).toBe(1);
  });

  test("handles overflowing 5-byte VWIs in CNCX without hanging or negative lengths", () => {
    // Build a minimal INDX header + 1 empty entry record + 1 CNCX record containing an
    // overflowing 5-byte VWI (`0x7f 0x7f 0x7f 0x7f 0xff`).
    const header = new Uint8Array(200);
    const hv = new DataView(header.buffer);
    header.set(new TextEncoder().encode("INDX"), 0);
    hv.setUint32(4, 192, false);
    hv.setUint32(16, 2, false);
    hv.setUint32(20, 192, false);
    hv.setUint32(24, 1, false);
    hv.setUint32(28, 65001, false);
    hv.setUint32(52, 1, false);
    const entryRec = new Uint8Array(200);
    const ev = new DataView(entryRec.buffer);
    entryRec.set(new TextEncoder().encode("INDX"), 0);
    ev.setUint32(20, 192, false);
    ev.setUint32(24, 0, false);
    entryRec.set(new TextEncoder().encode("IDXT"), 192);
    const malformedCncx = Uint8Array.from([0x7f, 0x7f, 0x7f, 0x7f, 0xff, 0x41, 0x42]);
    const pdb = parsePalmDb(
      buildPalmDb([new Uint8Array(), header, entryRec, malformedCncx]),
      "/tmp/cncx.mobi",
    );
    expect(pdb.ok).toBe(true);
    if (!pdb.ok) return;
    expect(readIndxTable(pdb.value, 1, "utf-8")?.cncx.size).toBe(0);
    expect(readNcxEntries(pdb.value, 1, "utf-8")).toEqual([]);
  });
});
