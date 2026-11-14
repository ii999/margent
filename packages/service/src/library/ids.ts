import { randomInt } from "node:crypto";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * A new ID for a source, a source version, or a writer: ten random lowercase letters and digits,
 * about 52 bits. Block IDs begin with their version's ID, so a short ID keeps the block tree small.
 */
export function newId(): string {
  return Array.from({ length: 10 }, () => ALPHABET.charAt(randomInt(ALPHABET.length))).join("");
}

export const ID_PATTERN = /^[a-z0-9]{10}$/u;
