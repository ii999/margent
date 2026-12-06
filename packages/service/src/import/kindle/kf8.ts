/**
 * KF8 (AZW3) flow extraction, SKEL + FRAG section assembly, `kindle:pos` internal links,
 * `kindle:embed` / `kindle:flow` image normalization, and NCX chapter titles.
 */

import type { Result } from "@margent/document";
import { imageLookup, loadImages } from "../assets.js";
import { imageSources, type HtmlDocument, type LinkResolution } from "../html/convert.js";
import { attr, element, type HtmlElement } from "../html/tree.js";
import { externalLink, schemeOf } from "../reader.js";
import { decompressTextRecords, type DecompressError } from "./compression.js";
import { decodeKindleString, UNSET_INDEX, type KindleHeaders } from "./headers.js";
import { readFragEntries, readNcxEntries, readSkelEntries, type FragEntry } from "./indx.js";
import {
  createKindleImageLocator,
  extractMobi6Documents,
  injectByteAnchors,
  mapHtmlTree,
  parseHtmlBody,
  parseKindleResourceRef,
  withKindleImageSrc,
  type ByteAnchor,
  type KindleEnvironment,
} from "./mobi6.js";
import type { PalmDb } from "./pdb.js";

function ascii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

/** Splits the decompressed KF8 stream according to the `FDST` flow table, if present. */
function parseFdstFlows(pdb: PalmDb, fdstIndex: number, rawText: Uint8Array): Uint8Array[] {
  if (fdstIndex === UNSET_INDEX) {
    return [rawText];
  }
  const record = pdb.record(fdstIndex);
  if (record === undefined || record.byteLength < 12 || ascii4(record, 0) !== "FDST") {
    return [rawText];
  }
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
  const tableOffset = view.getUint32(4, false);
  const count = view.getUint32(8, false);
  if (count === 0 || tableOffset + count * 8 > record.byteLength) {
    return [rawText];
  }
  const flows: Uint8Array[] = [];
  for (let index = 0; index < count; index += 1) {
    const start = view.getUint32(tableOffset + index * 8, false);
    const end = view.getUint32(tableOffset + index * 8 + 4, false);
    if (start <= end && end <= rawText.byteLength) {
      flows.push(rawText.subarray(start, end));
    } else {
      flows.push(new Uint8Array());
    }
  }
  return flows.length > 0 ? flows : [rawText];
}

interface FragPlacement {
  readonly sectionIndex: number;
  startByte: number;
  readonly length: number;
}

interface AssembledSection {
  readonly key: string;
  readonly virtualStart: number;
  readonly virtualEnd: number;
  readonly bytes: Uint8Array;
}

function spliceBytes(target: Uint8Array, insertAt: number, insertion: Uint8Array): Uint8Array {
  const out = new Uint8Array(target.byteLength + insertion.byteLength);
  out.set(target.subarray(0, insertAt), 0);
  out.set(insertion, insertAt);
  out.set(target.subarray(insertAt), insertAt + insertion.byteLength);
  return out;
}

const KINDLE_POS_PATTERN = /^kindle:pos:fid:([0-9a-zA-Z]+):off:([0-9a-zA-Z]+)$/iu;

function collectKindlePosTargets(
  sections: readonly AssembledSection[],
): { fid: number; off: number }[] {
  const seen = new Set<string>();
  const out: { fid: number; off: number }[] = [];
  const pattern = /kindle:pos:fid:([0-9a-zA-Z]+):off:([0-9a-zA-Z]+)/giu;
  for (const section of sections) {
    let latin1 = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < section.bytes.byteLength; offset += chunkSize) {
      const slice = section.bytes.subarray(
        offset,
        Math.min(section.bytes.byteLength, offset + chunkSize),
      );
      latin1 += String.fromCharCode(...slice);
    }
    for (const match of latin1.matchAll(pattern)) {
      const fidRaw = match[1];
      const offRaw = match[2];
      if (fidRaw === undefined || offRaw === undefined) {
        continue;
      }
      const fid = Number.parseInt(fidRaw, 32);
      const off = Number.parseInt(offRaw, 32);
      if (!Number.isFinite(fid) || !Number.isFinite(off) || fid < 0 || off < 0) {
        continue;
      }
      const id = `${String(fid)}:${String(off)}`;
      if (!seen.has(id)) {
        seen.add(id);
        out.push({ fid, off });
      }
    }
  }
  return out;
}

function normalizeKf8Node(node: HtmlElement): HtmlElement | undefined {
  if (node.tag === "pagebreak") {
    return undefined;
  }
  if (node.tag === "a") {
    const href = attr(node, "href");
    if (href !== undefined) {
      const posMatch = KINDLE_POS_PATTERN.exec(href.trim());
      if (posMatch?.[1] !== undefined && posMatch[2] !== undefined) {
        const fid = Number.parseInt(posMatch[1], 32);
        const off = Number.parseInt(posMatch[2], 32);
        if (Number.isFinite(fid) && Number.isFinite(off) && fid >= 0 && off >= 0) {
          return element(
            node.tag,
            { ...node.attrs, href: `margent-kpos:#margent-kpos-${String(fid)}-${String(off)}` },
            node.children,
          );
        }
      }
    }
  }
  if (node.tag === "img") {
    const src = attr(node, "src");
    if (src !== undefined) {
      const mapped = parseKindleResourceRef(src);
      if (mapped !== undefined) {
        return element(node.tag, withKindleImageSrc(node.attrs, mapped), node.children);
      }
    }
    const recindex = attr(node, "recindex") ?? attr(node, "mediarecindex");
    if (recindex !== undefined && (src === undefined || src.trim() === "")) {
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
        const nextAttrs = { ...node.attrs, href: mapped };
        return element(node.tag, nextAttrs, node.children);
      }
    }
  }
  return node;
}

/** Extracts normalized `HtmlDocument[]` from a KF8 (AZW3 or dual-format KF8) stream. */
export async function extractKf8Documents(
  pdb: PalmDb,
  headers: KindleHeaders,
  environment: KindleEnvironment,
): Promise<Result<HtmlDocument[], DecompressError>> {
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

  const flows = parseFdstFlows(pdb, headers.active.fdstIndex, decompressed.value);
  const flow0 = flows[0] ?? decompressed.value;

  const skels = readSkelEntries(pdb, headers.active.skelIndex, headers.active.encodingLabel);
  const frags = readFragEntries(pdb, headers.active.fragIndex, headers.active.encodingLabel);
  if (skels.length === 0) {
    // Simple KF8 file without SKEL/FRAG tables: fall back to Flow 0 HTML splitting.
    return extractMobi6Documents(pdb, headers, environment, flow0, flows);
  }

  // Group fragments by `fileNumber`, preserving each fragment's global `fid` (0-based index).
  const fragsBySection = new Map<number, { fid: number; frag: FragEntry }[]>();
  for (let fid = 0; fid < frags.length; fid += 1) {
    const frag = frags[fid];
    if (frag === undefined) continue;
    const list = fragsBySection.get(frag.fileNumber) ?? [];
    list.push({ fid, frag });
    fragsBySection.set(frag.fileNumber, list);
  }

  const fragPlacements = new Map<number, FragPlacement>();
  const sections: AssembledSection[] = [];

  for (let sectionIndex = 0; sectionIndex < skels.length; sectionIndex += 1) {
    const skel = skels[sectionIndex];
    if (skel === undefined) continue;
    const skelEnd = Math.min(flow0.byteLength, skel.startPos + skel.length);
    const skelStart = Math.min(skel.startPos, skelEnd);
    let bytes = flow0.subarray(skelStart, skelEnd);

    const sectionFrags = [...(fragsBySection.get(sectionIndex) ?? [])].sort(
      (a, b) => a.frag.sequenceNumber - b.frag.sequenceNumber || a.fid - b.fid,
    );
    const placementsInSection: FragPlacement[] = [];
    const fragBase = skel.startPos + skel.length;

    for (const { fid, frag } of sectionFrags) {
      const fragStart = fragBase + frag.startPos;
      const fragEnd = Math.min(flow0.byteLength, fragStart + frag.length);
      if (fragStart > flow0.byteLength || fragEnd < fragStart) {
        continue;
      }
      const fragSlice = flow0.subarray(fragStart, fragEnd);
      const insertAt = Math.max(0, Math.min(bytes.byteLength, frag.insertOffset - skel.startPos));
      bytes = spliceBytes(bytes, insertAt, fragSlice);

      for (const existing of placementsInSection) {
        if (existing.startByte >= insertAt) {
          existing.startByte += fragSlice.byteLength;
        }
      }
      const placement: FragPlacement = {
        sectionIndex,
        startByte: insertAt,
        length: fragSlice.byteLength,
      };
      placementsInSection.push(placement);
      fragPlacements.set(fid, placement);
    }

    const nextSkel = skels[sectionIndex + 1];
    const virtualEnd = nextSkel === undefined ? flow0.byteLength : nextSkel.startPos;
    sections.push({
      key: `section-${String(sectionIndex + 1)}`,
      virtualStart: skel.startPos,
      virtualEnd,
      bytes,
    });
  }

  // Schedule synthetic byte-offset anchors for all `kindle:pos:fid:...:off:...` references.
  const posTargets = collectKindlePosTargets(sections);
  const anchorsBySection = new Map<number, ByteAnchor[]>();
  for (const { fid, off } of posTargets) {
    const placement = fragPlacements.get(fid);
    if (placement === undefined) {
      continue;
    }
    const targetSection = sections[placement.sectionIndex];
    if (targetSection === undefined) {
      continue;
    }
    const targetOffset = Math.min(targetSection.bytes.byteLength, placement.startByte + off);
    const list = anchorsBySection.get(placement.sectionIndex) ?? [];
    list.push({ offset: targetOffset, id: `margent-kpos-${String(fid)}-${String(off)}` });
    anchorsBySection.set(placement.sectionIndex, list);
  }

  // Map NCX labels to section indices.
  const ncx = readNcxEntries(pdb, headers.active.ncxIndex, headers.active.encodingLabel);
  const titles = new Map<number, string>();
  const sectionForPos = (pos: number): number | undefined => {
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index];
      if (section !== undefined && pos >= section.virtualStart && pos < section.virtualEnd) {
        return index;
      }
    }
    return undefined;
  };
  for (const entry of ncx) {
    if (entry.label === "") {
      continue;
    }
    const targetSection =
      (entry.fid === undefined ? undefined : fragPlacements.get(entry.fid)?.sectionIndex) ??
      sectionForPos(entry.pos);
    if (targetSection !== undefined && !titles.has(targetSection)) {
      titles.set(targetSection, entry.label);
    }
  }

  const locate = createKindleImageLocator(pdb, headers.resourceBaseIndex, flows, environment.fetch);
  const documents: HtmlDocument[] = [];

  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const section = sections[sectionIndex];
    if (section === undefined) continue;
    const withAnchors = injectByteAnchors(section.bytes, anchorsBySection.get(sectionIndex) ?? []);
    const html = decodeKindleString(withAnchors, headers.active.encodingLabel);
    const body = mapHtmlTree(parseHtmlBody(html), normalizeKf8Node);
    const outcomes = await loadImages(imageSources(body), locate, environment.assets);

    const resolveLink = (href: string): LinkResolution => {
      if (href.startsWith("margent-kpos:#margent-kpos-")) {
        const parts = href.slice("margent-kpos:#margent-kpos-".length).split("-");
        const fid = Number.parseInt(parts[0] ?? "", 10);
        const off = Number.parseInt(parts[1] ?? "", 10);
        const placement = Number.isFinite(fid) ? fragPlacements.get(fid) : undefined;
        const targetSection =
          placement === undefined ? undefined : sections[placement.sectionIndex];
        if (targetSection === undefined || !Number.isFinite(off)) {
          return { kind: "unresolved" };
        }
        return {
          kind: "internal",
          document: targetSection.key,
          fragment: `margent-kpos-${String(fid)}-${String(off)}`,
        };
      }
      if (href.startsWith("#")) {
        const fragment = href.slice(1);
        return fragment === ""
          ? { kind: "unresolved" }
          : { kind: "internal", document: section.key, fragment };
      }
      if (schemeOf(href) !== undefined) {
        return externalLink(href);
      }
      return { kind: "unresolved" };
    };

    const title = titles.get(sectionIndex);
    documents.push({
      key: section.key,
      ...(title === undefined ? {} : { title }),
      body,
      resolveLink,
      image: imageLookup(outcomes),
    });
  }

  return { ok: true, value: documents };
}
