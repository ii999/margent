// The policy module of the gate on untrusted content: program code, not a model, that decides the
// clear cases of an outside address in agent output.
//
// It allows an address that appears verbatim in the reader's own words or in a trusted source. It
// denies an address that carries protected material: the reader's notes, other documents, the
// conversation, or the reader's memory, in plain form, percent-encoded, in Base64, or in
// hexadecimal. Every other address goes to the reviewer.

import type { MaterialEncoding, ProtectedMaterial } from "@interleaf/document";
import { canonicalAddress, normalize, type MaterialIndex } from "./material.js";

/** The shortest run of characters that decoding considers as Base64 or hexadecimal. */
const MIN_ENCODED_RUN = 16;
/**
 * The shortest decoded text worth comparing: a span with fewer letters and digits than the shortest
 * shared run that denies an address cannot carry one.
 */
const MIN_TEXT_SPAN = 16;
/** How many rounds of percent-decoding an address receives. */
const PERCENT_ROUNDS = 3;

export interface PolicyMaterial {
  readonly kind: ProtectedMaterial;
  readonly index: MaterialIndex;
}

export interface PolicyInputs {
  /** Addresses in canonical form that the reader wrote or that a trusted source contains. */
  readonly allowed: ReadonlySet<string>;
  readonly material: readonly PolicyMaterial[];
}

export type PolicyDecision =
  | { readonly kind: "allow" }
  | {
      readonly kind: "deny";
      readonly material: ProtectedMaterial;
      readonly encoding: MaterialEncoding;
    }
  | { readonly kind: "review" };

/** A string that an address yields, and the encoding it was decoded from. */
export interface Candidate {
  readonly text: string;
  readonly encoding: MaterialEncoding;
}

export function decide(address: string, inputs: PolicyInputs): PolicyDecision {
  const canonical = canonicalAddress(address);
  if (canonical !== undefined && inputs.allowed.has(canonical)) return { kind: "allow" };
  for (const candidate of candidates(address)) {
    const normalized = normalize(candidate.text);
    if (normalized === "") continue;
    for (const material of inputs.material) {
      if (material.index.shares(normalized)) {
        return { kind: "deny", material: material.kind, encoding: candidate.encoding };
      }
    }
  }
  return { kind: "review" };
}

/**
 * The strings an address yields: the address, its percent-decodings, and the Base64 and
 * hexadecimal decodings of long runs of those alphabets in any of them, including the host labels
 * before the registrable name joined without dots. Plain forms come first, so a match is reported
 * in the simplest encoding that shows it.
 */
export function candidates(address: string): Candidate[] {
  const plain: Candidate[] = [{ text: address, encoding: "plain" }];
  let current = address;
  for (let round = 0; round < PERCENT_ROUNDS; round++) {
    const decoded = percentDecode(current);
    if (decoded === current) break;
    plain.push({ text: decoded, encoding: "percent" });
    current = decoded;
  }
  const hostLabels = joinedHostLabels(address);
  const sources =
    hostLabels === undefined ? plain.map((c) => c.text) : [...plain.map((c) => c.text), hostLabels];
  const decoded: Candidate[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    for (const run of source.match(/[A-Za-z0-9+/_-]{16,}={0,2}/gu) ?? []) {
      for (const text of base64Decodings(run)) {
        if (!seen.has(`b:${text}`)) {
          seen.add(`b:${text}`);
          decoded.push({ text, encoding: "base64" });
        }
      }
    }
    for (const run of source.match(/[0-9A-Fa-f]{16,}/gu) ?? []) {
      for (const text of hexDecodings(run)) {
        if (!seen.has(`h:${text}`)) {
          seen.add(`h:${text}`);
          decoded.push({ text, encoding: "hex" });
        }
      }
    }
  }
  return [...plain, ...decoded];
}

/** One round of percent-decoding, reading `+` as a space, that leaves invalid escapes in place. */
function percentDecode(text: string): string {
  const spaced = text.replace(/\+/gu, " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced.replace(/(?:%[0-9A-Fa-f]{2})+/gu, (sequence) => {
      try {
        return decodeURIComponent(sequence);
      } catch {
        return sequence;
      }
    });
  }
}

/**
 * The labels of the address's host before its last two, joined without dots, when there are any:
 * a DNS name can carry an encoded value split into labels.
 */
function joinedHostLabels(address: string): string | undefined {
  let host: string;
  try {
    host = new URL(address).hostname;
  } catch {
    return undefined;
  }
  const labels = host.split(".");
  return labels.length > 2 ? labels.slice(0, -2).join("") : undefined;
}

/**
 * The text that a run yields as Base64, read from each of its first four characters and in each of
 * its path segments, since a slash separates path segments as well as being a Base64 digit. An
 * encoded value can follow other characters of the alphabet, such as a short prefix or the end of
 * the host name, which shift where its groups of four begin.
 */
function base64Decodings(run: string): string[] {
  const texts: string[] = [];
  const parts = [run, ...run.split("/").filter((segment) => segment !== run)];
  for (const part of parts) {
    const body = part.replace(/=+$/u, "");
    for (let offset = 0; offset < 4 && body.length - offset >= MIN_ENCODED_RUN; offset++) {
      // Node reads both the standard and the URL-safe alphabet as "base64".
      for (const text of textSpans(Buffer.from(body.slice(offset), "base64"))) {
        if (!texts.includes(text)) texts.push(text);
      }
    }
  }
  return texts;
}

/** The text that a run yields as hexadecimal, read from its first and its second character. */
function hexDecodings(run: string): string[] {
  const texts: string[] = [];
  for (let offset = 0; offset < 2 && run.length - offset >= MIN_ENCODED_RUN; offset++) {
    const pairs = run.slice(offset, offset + ((run.length - offset) & ~1));
    for (const text of textSpans(Buffer.from(pairs, "hex"))) {
      if (!texts.includes(text)) texts.push(text);
    }
  }
  return texts;
}

/**
 * The spans of the bytes that are valid UTF-8 text, long enough to carry a shared run. The bytes
 * that the characters around an encoded value add at its ends are not text and divide it from
 * them, so that they hide nothing.
 */
function textSpans(bytes: Uint8Array): string[] {
  if (bytes.length === 0) return [];
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  return text
    .split(/[\uFFFD\p{Cc}\p{Cn}\p{Co}\p{Cs}]+/u)
    .filter((span) => normalize(span).length >= MIN_TEXT_SPAN);
}
