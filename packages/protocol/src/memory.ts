// Reader memory: the reader profile and the reading history, their records, and the term matcher
// that the service and the web core share for concept lineage and for the markers on explained
// terms.

import { Type, type Static, type TSchema } from "typebox";
import { Action } from "./agent.js";
import { BlockSchema } from "./layer.js";
import { ConversationId, Id } from "./library.js";

function object<Properties extends Record<string, TSchema>>(properties: Properties) {
  return Type.Object(properties, { additionalProperties: false });
}

/** The ID of a profile entry or a history record: a lowercase version-4 UUID. */
export const MemoryId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});

/** The most entries a profile holds. */
export const PROFILE_LIMIT = 200;
/** The longest term that the history records as explained. */
export const TERM_LIMIT = 100;

export const ProfileCategory = Type.Union([
  Type.Literal("knowledge"),
  Type.Literal("style"),
  Type.Literal("environment"),
]);
export type ProfileCategory = Static<typeof ProfileCategory>;

const ProfileText = Type.String({ minLength: 1, maxLength: 500 });
const BlockId = Type.String({ minLength: 1, maxLength: 200 });
const Term = Type.String({ minLength: 1, maxLength: TERM_LIMIT });

export const ProfileEntry = object({
  id: MemoryId,
  category: ProfileCategory,
  text: ProfileText,
  /** `stated` when the reader wrote it, `inferred` when the agent recorded it. */
  origin: Type.Union([Type.Literal("stated"), Type.Literal("inferred")]),
  /** For an inferred entry, the conversation it came from. */
  from: Type.Optional(object({ sourceId: Id, conversationId: ConversationId })),
  /** The model call that recorded an inferred entry held untrusted material in its context. */
  untrustedContext: Type.Optional(Type.Literal(true)),
  createdAt: Type.Number(),
  updatedAt: Type.Number(),
});
export type ProfileEntry = Static<typeof ProfileEntry>;

/** The entries by category, then oldest first. */
export const ProfileResponse = object({ entries: Type.Array(ProfileEntry) });
export type ProfileResponse = Static<typeof ProfileResponse>;

/** Adds an entry, or replaces the category and text of one, which makes it `stated`. */
export const ProfileEntryRequest = object({ category: ProfileCategory, text: ProfileText });
export type ProfileEntryRequest = Static<typeof ProfileEntryRequest>;

export const ProfileEntryResponse = object({ entry: ProfileEntry });
export type ProfileEntryResponse = Static<typeof ProfileEntryResponse>;

/** An explanation of a term that the history holds. */
export const ExplainedSummary = object({
  id: MemoryId,
  term: Term,
  sourceId: Id,
  sourceTitle: Type.String(),
  versionId: Id,
  blockId: BlockId,
  createdAt: Type.Number(),
  /** The result as delivered, with outside links and images reduced to their text. */
  body: Type.Array(BlockSchema),
});
export type ExplainedSummary = Static<typeof ExplainedSummary>;

export const HistoryResponse = object({
  /** The explained terms, newest first. */
  explained: Type.Array(ExplainedSummary),
  /** The number of passages where the reader paused or asked. */
  passages: Type.Integer({ minimum: 0 }),
});
export type HistoryResponse = Static<typeof HistoryResponse>;

/**
 * A term explained in any source, with its three newest explanations and every other explanation
 * of it in the requested source version, newest first.
 */
export const ExplainedTerm = object({ term: Term, explanations: Type.Array(ExplainedSummary) });
export type ExplainedTerm = Static<typeof ExplainedTerm>;

export const ExplainedTermsResponse = object({
  terms: Type.Array(ExplainedTerm),
  /** First visit of each kind per block in the requested version. No conversation content. */
  visits: Type.Optional(
    Type.Array(
      object({
        blockId: BlockId,
        kind: Type.Union([Type.Literal("paused"), Type.Literal("asked")]),
        time: Type.Number(),
      }),
    ),
  ),
});
export type ExplainedTermsResponse = Static<typeof ExplainedTermsResponse>;

/**
 * The reader stayed at a block of the version. The client chooses `id` once for the pause and
 * sends it again with every retry, so the service records one pause however often it arrives.
 */
export const PauseRequest = object({ id: MemoryId, versionId: Id, blockId: BlockId });
export type PauseRequest = Static<typeof PauseRequest>;

export const GlossOutcome = Type.Union([Type.Literal("opened"), Type.Literal("passed")]);
export type GlossOutcome = Static<typeof GlossOutcome>;

/**
 * Reports that the reader opened the gloss patch `patchId`, or passed it: its block left the view
 * after it was in view for at least two seconds without the gloss being opened. The client chooses
 * `id` once for a report and keeps it across retries, as for a pause.
 */
export const GlossReport = object({
  id: MemoryId,
  versionId: Id,
  patchId: Type.String({ minLength: 1, maxLength: 200 }),
  outcome: GlossOutcome,
});
export type GlossReport = Static<typeof GlossReport>;

/** How many times the reader may pass a term's gloss, since last opening it, before glosses of the term stop. */
export const GLOSS_PASS_LIMIT = 3;

export const MemoryRejection = Type.Union([
  object({ error: Type.Literal("profileFull") }),
  object({ error: Type.Literal("blockNotFound") }),
  /** A gloss report names a patch that is not a gloss in the version. */
  object({ error: Type.Literal("glossNotFound") }),
]);
export type MemoryRejection = Static<typeof MemoryRejection>;

/**
 * The place of a record in the library's total order: its hybrid clock time and counter and the
 * writer that stamped it.
 */
export const RecordStamp = object({
  time: Type.Integer({ minimum: 0 }),
  counter: Type.Integer({ minimum: 0 }),
  writer: Id,
});
export type RecordStamp = Static<typeof RecordStamp>;

/** The payload of one record in a writer's profile log, before clock and writer metadata. */
export const ProfileRecord = Type.Union([
  object({
    kind: Type.Literal("entry"),
    entry: ProfileEntry,
    /**
     * The earlier record that gave the entry its category and text, when this record keeps them:
     * saving an inferred entry unchanged makes it stated without a new revision. Without it, the
     * record itself is the revision.
     */
    revision: Type.Optional(RecordStamp),
  }),
  object({ kind: Type.Literal("entryRemoved"), id: MemoryId }),
]);
export type ProfileRecord = Static<typeof ProfileRecord>;

const passage = { id: MemoryId, sourceId: Id, versionId: Id, blockId: BlockId };

/** The payload of one record in a writer's history log, before clock and writer metadata. */
export const HistoryRecord = Type.Union([
  object({
    kind: Type.Literal("explained"),
    ...passage,
    term: Term,
    action: Action,
    text: Type.String(),
    body: Type.Array(BlockSchema),
    /** The model call that produced the explanation held untrusted material in its context. */
    untrustedContext: Type.Optional(Type.Literal(true)),
    /**
     * The revisions of profile entries the explanation can restate: for every entry in the prompt
     * of the call that produced it, and every entry that an earlier explanation in that prompt
     * names, the entry's ID and the stamp of the record that gave it its category and text. A
     * record without it counts as made with every entry stamped before it.
     */
    profile: Type.Optional(Type.Array(object({ id: MemoryId, revision: RecordStamp }))),
    /**
     * The earliest stamp of the earlier explanations without `profile` whose bodies the prompt of
     * the call held. The explanation counts as made with every entry stamped before it too.
     */
    anyChangeAfter: Type.Optional(RecordStamp),
  }),
  object({
    kind: Type.Literal("asked"),
    ...passage,
    via: Type.Union([Action, Type.Literal("conversation")]),
  }),
  object({ kind: Type.Literal("paused"), ...passage }),
  /** The reader opened a gloss of a standing rewrite rule, or passed it without opening it. */
  object({ kind: Type.Literal("gloss"), ...passage, term: Term, outcome: GlossOutcome }),
  /** Removes one record of any writer. */
  object({ kind: Type.Literal("removed"), id: MemoryId }),
  /** Removes every history record of every writer that precedes it. */
  object({ kind: Type.Literal("cleared") }),
]);
export type HistoryRecord = Static<typeof HistoryRecord>;

export const ReaderMemoryEvent = object({
  type: Type.Literal("readerMemoryChanged"),
  part: Type.Union([Type.Literal("profile"), Type.Literal("history")]),
});
export type ReaderMemoryEvent = Static<typeof ReaderMemoryEvent>;

/**
 * The key by which terms are compared: NFKC, lowercase with final sigma folded to sigma, without
 * surrounding whitespace, and with inner whitespace collapsed to one space.
 */
export function termKey(term: string): string {
  return foldSigma(term.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase());
}

/**
 * Lowercasing a whole word turns a closing capital sigma into final sigma, while lowercasing it
 * alone gives sigma; folding final sigma to sigma, as case folding does, makes both the same.
 */
function foldSigma(text: string): string {
  return text.replaceAll("\u03c2", "\u03c3");
}

/** Scripts written without spaces between words, which are matched on word segments. */
const SEGMENTED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A span of UTF-16 code units, from `start` to before `end`. */
export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * The searchable form of text: compatibility-decomposed and lowercased, so that it identifies the
 * same terms as `termKey`, built grapheme by grapheme with the offset in the original text where
 * each code unit's grapheme begins and ends.
 */
export interface TermText {
  readonly text: string;
  readonly searchable: string;
  readonly starts: readonly number[] | undefined;
  readonly ends: readonly number[] | undefined;
  readonly segmentBoundaries: () => ReadonlySet<number>;
}

function searchableForm(text: string): string {
  return foldSigma(text.normalize("NFKD").toLowerCase().normalize("NFKD"));
}

/** Prepares `text` once for matching any number of terms with `termOccurrences`. */
export function termText(text: string): TermText {
  let boundaries: ReadonlySet<number> | undefined;
  const segmentBoundaries = (searchable: string) => () => {
    if (boundaries === undefined) {
      const found = new Set<number>([searchable.length]);
      for (const { index } of new Intl.Segmenter(undefined, { granularity: "word" }).segment(
        searchable,
      )) {
        found.add(index);
      }
      boundaries = found;
    }
    return boundaries;
  };
  // Printable ASCII is its own decomposition, and lowercasing keeps its offsets.
  if (/^[\x20-\x7e\s]*$/u.test(text)) {
    const searchable = text.toLowerCase();
    return {
      text,
      searchable,
      starts: undefined,
      ends: undefined,
      segmentBoundaries: segmentBoundaries(searchable),
    };
  }
  let searchable = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (const { segment, index } of new Intl.Segmenter(undefined, {
    granularity: "grapheme",
  }).segment(text)) {
    const form = searchableForm(segment);
    starts.push(...Array<number>(form.length).fill(index));
    ends.push(...Array<number>(form.length).fill(index + segment.length));
    searchable += form;
  }
  return { text, searchable, starts, ends, segmentBoundaries: segmentBoundaries(searchable) };
}

/**
 * The occurrences of `term` in `text`, compared in the same compatibility form and case as
 * `termKey`, so that precomposed and decomposed letters, full-width and ASCII forms, and
 * compatibility and conjoining Hangul find each other, and final sigma matches sigma: as a whole
 * word, or, for a term whose searchable form is in a script written without spaces, as a run that begins and ends at word segment boundaries. Whitespace
 * inside the term matches any run of whitespace. The spans are offsets in the original text and
 * cover whole graphemes. Pass a prepared `TermText` to match many terms against one text.
 */
export function termOccurrences(text: string | TermText, term: string): TextSpan[] {
  const prepared = typeof text === "string" ? termText(text) : text;
  const trimmed = searchableForm(term).trim();
  if (trimmed === "") return [];
  const body = trimmed
    .split(/\s+/u)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("\\s+");
  const { searchable, starts, ends } = prepared;
  const spans: TextSpan[] = [];
  const add = (start: number, end: number) => {
    if (starts === undefined || ends === undefined) {
      spans.push({ start, end });
      return;
    }
    const from = starts[start];
    const to = ends[end - 1];
    // A match that begins or ends inside the searchable form of one grapheme is not a whole one.
    if (from === undefined || to === undefined) return;
    if (start > 0 && starts[start - 1] === from) return;
    if (end < searchable.length && ends[end] === to) return;
    spans.push({ start: from, end: to });
  };
  // The searchable form decides the script: a compatibility character such as ㍿ decomposes into
  // the Han characters it stands for.
  if (SEGMENTED_SCRIPT.test(trimmed)) {
    const boundaries = prepared.segmentBoundaries();
    for (const match of searchable.matchAll(new RegExp(body, "gu"))) {
      const end = match.index + match[0].length;
      if (boundaries.has(match.index) && boundaries.has(end)) add(match.index, end);
    }
    return spans;
  }
  const word = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${body}(?![\\p{L}\\p{N}\\p{M}])`, "gu");
  for (const match of searchable.matchAll(word)) add(match.index, match.index + match[0].length);
  return spans;
}
