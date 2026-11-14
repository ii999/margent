/**
 * Tolerant matching of quoted text.
 *
 * Language models reproduce whitespace, quotation marks, and dashes inexactly when they quote, so
 * text and quotation are compared in a normalized form: every run of whitespace becomes one space,
 * invisible formatting characters are dropped, the straight and typographic forms of single and of
 * double quotation marks become one form each, and hyphens, dashes, and the minus sign become a
 * hyphen-minus. Each normalized character records the range of original text it came from, so a
 * match maps back to exact offsets in the original.
 */

/** A range of UTF-16 code unit offsets into a text, `start` inclusive and `end` exclusive. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** A quotation with optional text immediately before and after it, after the W3C TextQuoteSelector. */
export interface QuoteSelector {
  readonly quote: string;
  readonly prefix?: string;
  readonly suffix?: string;
}

/** The number of characters of context that a created anchor quotes on each side at first. */
export const CONTEXT_LENGTH = 32;

/** Soft hyphen, zero-width space, zero-width non-joiner and joiner, word joiner, byte order mark. */
const IGNORABLE = new Set([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
const SINGLE_QUOTES = new Set(["'", "‘", "’", "‚", "‛", "ʼ"]);
const DOUBLE_QUOTES = new Set(['"', "“", "”", "„", "‟"]);
const DASHES = new Set(["-", "‐", "‑", "‒", "–", "—", "―", "−", "﹘", "﹣", "－"]);
const WHITESPACE = /\s/u;

interface NormalizedText {
  readonly text: string;
  /** For each normalized character, the original offset where it starts. */
  readonly starts: readonly number[];
  /** For each normalized character, the original offset where it ends. */
  readonly ends: readonly number[];
}

function isIgnorable(code: number): boolean {
  return IGNORABLE.has(code);
}

function isWhitespace(char: string): boolean {
  return WHITESPACE.test(char);
}

function normalizeChar(char: string): string {
  if (SINGLE_QUOTES.has(char)) return "'";
  if (DOUBLE_QUOTES.has(char)) return '"';
  if (DASHES.has(char)) return "-";
  return char;
}

function normalize(original: string): NormalizedText {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let inSpace = false;
  for (let i = 0; i < original.length; i++) {
    const char = original.charAt(i);
    if (isIgnorable(original.charCodeAt(i))) {
      if (inSpace) ends[ends.length - 1] = i + 1;
      continue;
    }
    if (isWhitespace(char)) {
      if (inSpace) {
        ends[ends.length - 1] = i + 1;
      } else {
        text += " ";
        starts.push(i);
        ends.push(i + 1);
        inSpace = true;
      }
      continue;
    }
    inSpace = false;
    text += normalizeChar(char);
    starts.push(i);
    ends.push(i + 1);
  }
  return { text, starts, ends };
}

function normalizedString(value: string | undefined): string {
  return value === undefined ? "" : normalize(value).text;
}

/** Whether a quotation is empty once whitespace and invisible characters are left out. */
export function normalizedQuoteIsEmpty(quote: string): boolean {
  return normalize(quote).text.trim() === "";
}

/** An occurrence of a quotation, and whether the selector's prefix and suffix agree with it. */
export interface Occurrence {
  readonly range: TextRange;
  readonly contextMatches: boolean;
}

/**
 * Every occurrence of the selector's quotation in `text`, overlapping occurrences included, in
 * text order. Returns `undefined` when the quotation is empty after normalization.
 *
 * Whitespace at either end of the quotation is ignored, so a range never starts or ends with
 * whitespace. The prefix agrees when the text before the occurrence ends with it, and the suffix
 * when the text after the occurrence starts with it, in both cases ignoring whitespace between
 * the context and the quotation.
 */
export function findOccurrences(
  text: string,
  selector: QuoteSelector,
): readonly Occurrence[] | undefined {
  const quote = normalize(selector.quote).text.trim();
  if (quote === "") return undefined;
  const prefix = normalizedString(selector.prefix).trimEnd();
  const suffix = normalizedString(selector.suffix).trimStart();
  const normalized = normalize(text);
  const occurrences: Occurrence[] = [];
  let from = normalized.text.indexOf(quote);
  while (from !== -1) {
    const to = from + quote.length;
    const before = normalized.text.slice(0, from).trimEnd();
    const after = normalized.text.slice(to).trimStart();
    occurrences.push({
      range: { start: normalized.starts[from] ?? 0, end: normalized.ends[to - 1] ?? 0 },
      contextMatches: before.endsWith(prefix) && after.startsWith(suffix),
    });
    from = normalized.text.indexOf(quote, from + 1);
  }
  return occurrences;
}

export type QuoteMatch =
  | { readonly kind: "found"; readonly range: TextRange }
  | { readonly kind: "emptyQuote" }
  | { readonly kind: "notFound" }
  | { readonly kind: "ambiguous"; readonly candidates: readonly TextRange[] };

/**
 * Resolves a selector within one text. A quotation that occurs once resolves to that occurrence
 * whatever its context. A quotation that occurs several times resolves when exactly one
 * occurrence agrees with the prefix and suffix; otherwise it is ambiguous, and the candidates are
 * the occurrences that agree with the context or, when none does, all occurrences.
 */
export function matchQuote(text: string, selector: QuoteSelector): QuoteMatch {
  const occurrences = findOccurrences(text, selector);
  if (occurrences === undefined) return { kind: "emptyQuote" };
  const decision = decide(occurrences, (occurrence) => occurrence.range);
  switch (decision.kind) {
    case "found":
      return { kind: "found", range: decision.range };
    case "notFound":
      return decision;
    case "ambiguous":
      return {
        kind: "ambiguous",
        candidates: decision.candidates.map((occurrence) => occurrence.range),
      };
  }
}

/** Applies the resolution rule of `matchQuote` to occurrences of any shape. */
export function decide<T>(
  occurrences: readonly (T & { readonly contextMatches: boolean })[],
  rangeOf: (occurrence: T) => TextRange,
):
  | { readonly kind: "found"; readonly range: TextRange; readonly occurrence: T }
  | { readonly kind: "notFound" }
  | { readonly kind: "ambiguous"; readonly candidates: readonly T[] } {
  const [first] = occurrences;
  if (first === undefined) return { kind: "notFound" };
  if (occurrences.length === 1) return { kind: "found", range: rangeOf(first), occurrence: first };
  const agreeing = occurrences.filter((occurrence) => occurrence.contextMatches);
  const [only] = agreeing;
  if (only !== undefined && agreeing.length === 1) {
    return { kind: "found", range: rangeOf(only), occurrence: only };
  }
  return { kind: "ambiguous", candidates: agreeing.length > 0 ? agreeing : occurrences };
}

function isTrimmable(text: string, index: number): boolean {
  return isIgnorable(text.charCodeAt(index)) || isWhitespace(text.charAt(index));
}

/** Shrinks a range so that it neither starts nor ends with whitespace or an invisible character. */
export function trimRange(text: string, range: TextRange): TextRange {
  let { start, end } = range;
  while (start < end && isTrimmable(text, start)) start++;
  while (end > start && isTrimmable(text, end - 1)) end--;
  return { start, end };
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Moves an offset off the second half of a surrogate pair, toward `direction`. */
function codePointBoundary(text: string, offset: number, direction: -1 | 1): number {
  if (offset > 0 && offset < text.length && isLowSurrogate(text.charCodeAt(offset))) {
    return offset + direction;
  }
  return offset;
}

/** The text on each side of a range, at most `length` code units long. */
export function contextAround(
  text: string,
  range: TextRange,
  length: number,
): { readonly prefix: string; readonly suffix: string } {
  const from = codePointBoundary(text, Math.max(0, range.start - length), -1);
  const to = codePointBoundary(text, Math.min(text.length, range.end + length), 1);
  return { prefix: text.slice(from, range.start), suffix: text.slice(range.end, to) };
}

/**
 * A selector that quotes `range` exactly and resolves to it within `text`. The range must neither
 * start nor end with whitespace or an invisible character (see `trimRange`) and must not be
 * empty. The context starts at `CONTEXT_LENGTH` characters on each side and doubles until the
 * selector is unique; the whole text on both sides is always unique.
 */
export function selectorFor(text: string, range: TextRange): QuoteSelector {
  const quote = text.slice(range.start, range.end);
  let length = CONTEXT_LENGTH;
  for (;;) {
    const context = contextAround(text, range, length);
    const selector: QuoteSelector = {
      quote,
      ...(context.prefix === "" ? {} : { prefix: context.prefix }),
      ...(context.suffix === "" ? {} : { suffix: context.suffix }),
    };
    const match = matchQuote(text, selector);
    const reachesEnds = range.start - length <= 0 && range.end + length >= text.length;
    if (
      (match.kind === "found" &&
        match.range.start === range.start &&
        match.range.end === range.end) ||
      reachesEnds
    ) {
      return selector;
    }
    length *= 2;
  }
}
