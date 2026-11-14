/** Decoding of text files and the conversion of plain text into paragraphs. */

import type { Block } from "@interleaf/document";
import type { IdAllocator } from "./ids.js";

export interface DecodedText {
  readonly text: string;
  /** The encoding the text was decoded with, as a WHATWG encoding label. */
  readonly encoding: string;
}

function decoderFor(
  label: string,
): { decode: (bytes: Uint8Array) => string; encoding: string } | undefined {
  try {
    const decoder = new TextDecoder(label);
    return { decode: (bytes) => decoder.decode(bytes), encoding: decoder.encoding };
  } catch {
    return undefined;
  }
}

/**
 * Decodes text. A byte order mark decides first, then an encoding the input declares, then
 * UTF-8 if the bytes are valid UTF-8, and otherwise Windows-1252, which decodes every byte and
 * is what older text files without a declaration usually are.
 */
export function decodeText(bytes: Uint8Array, declared?: string): DecodedText {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  }
  if (declared !== undefined) {
    const decoder = decoderFor(declared.trim().toLowerCase());
    if (decoder !== undefined) {
      return { text: decoder.decode(bytes), encoding: decoder.encoding };
    }
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

/**
 * Divides plain text into paragraphs at blank lines. The lines of a paragraph are joined with a
 * space, because plain-text files wrap their lines at a fixed width. Regions that Project
 * Gutenberg marks as not to be rewrapped become block quotes or keep their line breaks.
 */
export function plainTextBlocks(text: string, ids: IdAllocator): Block[] {
  return textBlocks(text.replace(/\r\n?/gu, "\n").split("\n"), ids);
}

// Project Gutenberg marks text that must not be rewrapped. Lines between /# and #/ are a
// quotation, which becomes a block quote; lines between /* and */ keep their line breaks, as
// verse, letters, and tables need. A marker counts only when its closing line exists, and text
// after an opening marker on the same line is kept as the first line of the region.
const OPENING_MARKER = /^[ \t]*\/([#*])(.*)$/u;

function textBlocks(lines: readonly string[], ids: IdAllocator): Block[] {
  const blocks: Block[] = [];
  let prose: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const opening = OPENING_MARKER.exec(line);
    const kind = opening?.[1];
    const closing = kind === "#" ? "#/" : "*/";
    const end =
      kind === undefined
        ? -1
        : lines.findIndex((candidate, at) => at > index && candidate.trim() === closing);
    if (end === -1) {
      prose.push(line);
      continue;
    }
    blocks.push(...proseBlocks(prose, ids));
    prose = [];
    const region = [opening?.[2] ?? "", ...lines.slice(index + 1, end)];
    if (kind === "#") {
      const quoted = textBlocks(region, ids);
      if (quoted.length > 0) {
        blocks.push({ type: "blockQuote", id: ids.allocate(), blocks: quoted });
      }
    } else {
      blocks.push(...preformattedBlocks(region, ids));
    }
    index = end;
  }
  blocks.push(...proseBlocks(prose, ids));
  return blocks;
}

/** Paragraphs at blank lines, with the lines of each joined by a space. */
function proseBlocks(lines: readonly string[], ids: IdAllocator): Block[] {
  return stanzas(lines).map((stanza) => ({
    type: "paragraph",
    id: ids.allocate(),
    content: [{ type: "text", text: stanza.join(" ") }],
  }));
}

/** Paragraphs at blank lines, with a line break between the lines of each. */
function preformattedBlocks(lines: readonly string[], ids: IdAllocator): Block[] {
  return stanzas(lines).map((stanza) => ({
    type: "paragraph",
    id: ids.allocate(),
    content: stanza.flatMap((line, at) => [
      ...(at === 0 ? [] : [{ type: "lineBreak" as const }]),
      { type: "text" as const, text: line },
    ]),
  }));
}

/** Groups of trimmed, non-empty lines separated by blank lines. */
function stanzas(lines: readonly string[]): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") {
      if (group.length > 0) groups.push(group);
      group = [];
    } else {
      group.push(trimmed);
    }
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/**
 * The title and author that a Project Gutenberg text declares in its header, which is the common
 * case of a plain-text book.
 */
export function plainTextMetadata(text: string): { title?: string; author?: string } {
  const head = text.slice(0, 8000);
  const title = /^Title:[ \t]*(.+)$/mu.exec(head)?.[1]?.trim();
  const author = /^Author:[ \t]*(.+)$/mu.exec(head)?.[1]?.trim();
  return {
    ...(title === undefined || title === "" ? {} : { title }),
    ...(author === undefined || author === "" ? {} : { author }),
  };
}
