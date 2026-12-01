import { createHash, randomInt } from "node:crypto";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * A new ID for a source, a source version, or a writer: ten random lowercase letters and digits,
 * about 52 bits. Block IDs begin with their version's ID, so a short ID keeps the block tree small.
 */
export function newId(): string {
  return Array.from({ length: 10 }, () => ALPHABET.charAt(randomInt(ALPHABET.length))).join("");
}

export const ID_PATTERN = /^[a-z0-9]{10}$/u;

/**
 * The opaque key under which measurement records name a patch: 24 hexadecimal digits of a hash of
 * the source and the patch ID. Patch IDs are chosen by clients and can hold any text; the key holds
 * none of it, and the same patch has the same key in every record.
 */
export function measurementKey(sourceId: string, patchId: string): string {
  return createHash("sha256").update(`${sourceId}\0${patchId}`).digest("hex").slice(0, 24);
}

export const MEASUREMENT_KEY_PATTERN = /^[0-9a-f]{24}$/u;
