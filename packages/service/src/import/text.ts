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
 * space, because plain-text files wrap their lines at a fixed width.
 */
export function plainTextBlocks(text: string, ids: IdAllocator): Block[] {
  const blocks: Block[] = [];
  for (const part of text.replace(/\r\n?/gu, "\n").split(/\n[ \t\f\v]*\n/u)) {
    const paragraph = part
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .join(" ");
    if (paragraph !== "") {
      blocks.push({
        type: "paragraph",
        id: ids.allocate(),
        content: [{ type: "text", text: paragraph }],
      });
    }
  }
  return blocks;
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
