// The text of the reader's material and the indexes the policy module compares addresses with.
//
// Text is compared in a normal form: NFKC, case-folded, and reduced to letters and digits, so that
// separators and punctuation that an encoding adds or removes do not hide shared text. Two indexes
// find text that an address shares with material. `ExactIndex` keeps every window of a fixed
// length and suits short, private material such as the reader's notes. `WinnowIndex` keeps a
// winnowed selection of window hashes and suits long documents: it finds every shared run of at
// least `k + w - 1` characters while storing about 2 / (w + 1) of the windows.

/**
 * The normal form of text for comparison: NFKC, default Unicode case folding, letters and digits.
 * Uppercase then lowercase expands ligatures and folds variant letters. Default folding preserves
 * dotless i, uses uppercase Cherokee, expands both forms of sharp S, and uses medial sigma.
 */
export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[^ı\u13a0-\u13ff\uab70-\uabbf]+/gu, (run) =>
      run.replaceAll("ẞ", "ß").toUpperCase().toLowerCase().replaceAll("ς", "σ"),
    )
    .replace(/[\u13a0-\u13ff\uab70-\uabbf]/gu, (letter) => letter.toUpperCase())
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"'`{}]+/giu;

/**
 * The address that a match of `URL_IN_TEXT` writes: without trailing sentence punctuation, and
 * without a closing parenthesis or bracket that closes the prose around it rather than one opened
 * in the address, as in "(see https://example.org/a_(b))".
 */
function writtenAddress(match: string): string {
  let address = match;
  for (;;) {
    const trimmed = address.replace(/[.,;:!?]+$/u, "");
    const last = trimmed.at(-1);
    const opening = last === ")" ? "(" : last === "]" ? "[" : undefined;
    if (opening !== undefined && trimmed.split(last ?? "").length > trimmed.split(opening).length) {
      address = trimmed.slice(0, -1);
    } else if (trimmed === address) {
      return address;
    } else {
      address = trimmed;
    }
  }
}

/** The `http` and `https` addresses written in text. */
export function addressesIn(text: string): string[] {
  return [...text.matchAll(URL_IN_TEXT)].map((match) => writtenAddress(match[0]));
}

/** Text without the `http` and `https` addresses written in it. */
export function withoutAddresses(text: string): string {
  return text.replace(URL_IN_TEXT, (match) => ` ${match.slice(writtenAddress(match).length)}`);
}

/**
 * The address in the form the WHATWG URL parser gives it, or undefined when it is not an absolute
 * `http` or `https` address.
 */
export function canonicalAddress(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return undefined;
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
}

/**
 * The 52-bit hash of the code points `start` to `start + k` of `points`. Two 32-bit multiplicative
 * hashes are combined, so that two different windows share a hash with a probability of about
 * 2^-52.
 */
function windowHash(points: Uint32Array, start: number, k: number): number {
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let index = start; index < start + k; index++) {
    const point = points[index] ?? 0;
    a = Math.imul(a ^ point, 0x01000193);
    b = Math.imul(b ^ point, 0x5bd1e995);
    b ^= b >>> 15;
  }
  return (a >>> 0) * 0x100000 + ((b >>> 0) >>> 12);
}

function codePoints(text: string): Uint32Array {
  return Uint32Array.from(text, (character) => character.codePointAt(0) ?? 0);
}

function windowHashes(points: Uint32Array, k: number): Float64Array {
  const count = Math.max(0, points.length - k + 1);
  const hashes = new Float64Array(count);
  for (let start = 0; start < count; start++) hashes[start] = windowHash(points, start, k);
  return hashes;
}

/**
 * The winnowed fingerprints of `hashes`: in every run of `w` consecutive hashes, the smallest, the
 * rightmost of equal ones. Text shorter than one run keeps its smallest hash.
 */
function winnow(hashes: Float64Array, w: number): number[] {
  if (hashes.length === 0) return [];
  if (hashes.length <= w) return [Math.min(...hashes)];
  const selected: number[] = [];
  let last = -1;
  for (let start = 0; start + w <= hashes.length; start++) {
    let best = start;
    for (let index = start + 1; index < start + w; index++) {
      if ((hashes[index] ?? 0) <= (hashes[best] ?? 0)) best = index;
    }
    if (best !== last) {
      selected.push(hashes[best] ?? 0);
      last = best;
    }
  }
  return selected;
}

function sortedUnique(values: Iterable<number>): Float64Array {
  const sorted = Float64Array.from(new Set(values)).sort();
  return sorted;
}

function contains(sorted: Float64Array, value: number): boolean {
  let low = 0;
  let high = sorted.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const found = sorted[middle] ?? 0;
    if (found === value) return true;
    if (found < value) low = middle + 1;
    else high = middle - 1;
  }
  return false;
}

/** An index of material that answers whether normalized text shares a run with it. */
export interface MaterialIndex {
  /** Whether `normalized`, in the normal form of `normalize`, shares a run with the material. */
  shares(normalized: string): boolean;
}

/** Finds every shared run of at least `k` characters by keeping every window of the material. */
export class ExactIndex implements MaterialIndex {
  readonly #hashes: Float64Array;
  readonly #k: number;

  constructor(texts: Iterable<string>, k: number) {
    this.#k = k;
    const all: number[] = [];
    for (const text of texts) {
      for (const hash of windowHashes(codePoints(normalize(text)), k)) all.push(hash);
    }
    this.#hashes = sortedUnique(all);
  }

  get size(): number {
    return this.#hashes.length;
  }

  shares(normalized: string): boolean {
    if (this.#hashes.length === 0) return false;
    return windowHashes(codePoints(normalized), this.#k).some((hash) =>
      contains(this.#hashes, hash),
    );
  }
}

/**
 * Finds every shared run of at least `k + w - 1` characters by winnowing. The fingerprints
 * identify candidates, and the normalized text confirms the length of the shared run.
 */
export class WinnowIndex implements MaterialIndex {
  readonly #fingerprints: Float64Array;
  readonly #k: number;
  readonly #w: number;
  readonly #material: string[] = [];

  constructor(texts: Iterable<string>, k: number, w: number) {
    this.#k = k;
    this.#w = w;
    const all: number[] = [];
    for (const text of texts) {
      const normalized = normalize(text);
      const points = codePoints(normalized);
      if (points.length < k + w - 1) continue;
      this.#material.push(normalized);
      for (const hash of winnow(windowHashes(points, k), w)) all.push(hash);
    }
    this.#fingerprints = sortedUnique(all);
  }

  get size(): number {
    return this.#fingerprints.length;
  }

  shares(normalized: string): boolean {
    if (this.#fingerprints.length === 0) return false;
    const points = codePoints(normalized);
    const threshold = this.#k + this.#w - 1;
    if (points.length < threshold) return false;
    if (
      !winnow(windowHashes(points, this.#k), this.#w).some((hash) =>
        contains(this.#fingerprints, hash),
      )
    )
      return false;
    for (let index = 0; index + threshold <= points.length; index++) {
      const run = String.fromCodePoint(...points.subarray(index, index + threshold));
      if (this.#material.some((text) => text.includes(run))) return true;
    }
    return false;
  }
}
