// Measurement of reading with the product: the events the web core reports, the report of the four
// quantities that stage 1 exists to measure, the export of that report, and the usage summary.
// None of these carries text of a document, a title, or a model answer.

import { Type, type Static, type TSchema } from "typebox";
import { Id, SessionId } from "./library.js";

function object<Properties extends Record<string, TSchema>>(properties: Properties) {
  return Type.Object(properties, { additionalProperties: false });
}

const PatchId = Type.String({ minLength: 1, maxLength: 200 });
/** A time in milliseconds since the Unix epoch. */
const Time = Type.Integer({ minimum: 0 });

/** The operation of a patch, which names its kind. */
export const PatchOperation = Type.Union([
  Type.Literal("rewrite"),
  Type.Literal("highlight"),
  Type.Literal("marginNote"),
  Type.Literal("insertBlocks"),
  Type.Literal("exercise"),
  Type.Literal("trace"),
  Type.Literal("overview"),
  Type.Literal("argument"),
  Type.Literal("detail"),
  Type.Literal("guide"),
  Type.Literal("reorder"),
  Type.Literal("layout"),
  Type.Literal("popover"),
  Type.Literal("gloss"),
  Type.Literal("conversation"),
]);
export type PatchOperation = Static<typeof PatchOperation>;

export const ListingState = Type.Union([
  Type.Literal("pending"),
  Type.Literal("verified"),
  Type.Literal("failed"),
  Type.Literal("unverified"),
]);
export type ListingState = Static<typeof ListingState>;

const SessionEvent = {
  /**
   * The event's own ID, a version-4 UUID like `sessionId`, which stays the same when a window
   * sends the event again, so the report counts it once.
   */
  id: SessionId,
  sessionId: SessionId,
  sourceId: Id,
  /** When the window observed the event. */
  at: Time,
};

/**
 * What the reader started, which the service records when it accepts the request that names the
 * reading session (`readingSession`): an operation on a selection, a question in a conversation,
 * or a rule, created or switched from paused to active.
 */
export const StartedKind = Type.Union([
  Type.Literal("operation"),
  Type.Literal("conversation"),
  Type.Literal("rule"),
]);
export type StartedKind = Static<typeof StartedKind>;

/** An event that a window observes and reports, in a batch, to `reportMeasurements`. */
export const MeasurementEvent = Type.Union([
  /** The window opened a source. */
  object({ kind: Type.Literal("sessionOpened"), ...SessionEvent }),
  /** The window still shows the source; reported every minute. */
  object({ kind: Type.Literal("sessionActive"), ...SessionEvent }),
  /** The window left the source or the application quits. */
  object({ kind: Type.Literal("sessionClosed"), ...SessionEvent }),
  /** A patch entered the view for the first time in the session. */
  object({
    kind: Type.Literal("patchDisplayed"),
    ...SessionEvent,
    patchId: PatchId,
    operation: PatchOperation,
    author: Type.Union([Type.Literal("agent"), Type.Literal("reader")]),
    /**
     * For a rewritten code listing, its verification state when it was displayed. A listing is
     * reported again whenever it is shown in another state than the one reported last.
     */
    listing: Type.Optional(ListingState),
  }),
  /** The reader peeked at or compared a rewritten block. */
  object({
    kind: Type.Literal("patchInspected"),
    ...SessionEvent,
    patchId: PatchId,
    how: Type.Union([Type.Literal("peek"), Type.Literal("compare")]),
  }),
  /** The reader opened a margin note, gloss, popover, or conversation, or followed or inspected a patch. */
  object({
    kind: Type.Literal("patchOpened"),
    ...SessionEvent,
    patchId: PatchId,
    how: Type.Union([Type.Literal("open"), Type.Literal("follow"), Type.Literal("inspect")]),
  }),
]);
export type MeasurementEvent = Static<typeof MeasurementEvent>;

/** The most events one request may carry. */
export const MEASUREMENT_BATCH_LIMIT = 500;

export const MeasurementsRequest = object({
  events: Type.Array(MeasurementEvent, { minItems: 1, maxItems: MEASUREMENT_BATCH_LIMIT }),
});
export type MeasurementsRequest = Static<typeof MeasurementsRequest>;

/** A period of time: from `from` inclusive to `to` exclusive; `null` leaves that side open. */
export const Period = object({
  from: Type.Union([Time, Type.Null()]),
  to: Type.Union([Time, Type.Null()]),
});
export type Period = Static<typeof Period>;

/** A share stated as a count of a total, with the bound that confirms the assumption. */
export const Share = object({
  count: Type.Integer({ minimum: 0 }),
  of: Type.Integer({ minimum: 0 }),
  /** The share at which the assumption counts as confirmed, between 0 and 1. */
  threshold: Type.Number({ minimum: 0, maximum: 1 }),
  /** Whether the share has to reach the threshold or stay at or below it. */
  bound: Type.Union([Type.Literal("atLeast"), Type.Literal("atMost")]),
});
export type Share = Static<typeof Share>;

/**
 * The thresholds of docs/directions.md, "Assumptions to validate". A question in a conversation is
 * an operation the reader starts, as docs/interaction-patterns.md ("Budget mode") counts it.
 */
export const THRESHOLDS = {
  /** Sessions of ten minutes or longer in which the reader started an operation, conversation, or rule. */
  sessionsWithStart: { threshold: 0.5, bound: "atLeast" },
  /** Agent patches neither reverted nor switched off. */
  patchesKept: { threshold: 0.8, bound: "atLeast" },
  /** Persisted patches displayed again in a later session. */
  displayedAgain: { threshold: 0.3, bound: "atLeast" },
  /** Margin notes, glosses, popovers, and conversations among them that the reader opened. */
  opened: { threshold: 0.2, bound: "atLeast" },
  /** Displayed rewritten blocks that the reader peeked at or compared. */
  inspected: { threshold: 0.15, bound: "atMost" },
  /** Blocks whose rule result was ready when they entered the view. */
  ready: { threshold: 0.95, bound: "atLeast" },
} as const satisfies Record<string, Pick<Share, "threshold" | "bound">>;

/** The length of a session that counts towards willingness: ten minutes. */
export const LONG_SESSION_MS = 10 * 60 * 1000;

export const MeasurementReport = object({
  period: Period,
  sessions: object({
    count: Type.Integer({ minimum: 0 }),
    /** Sessions of ten minutes or longer. */
    long: Type.Integer({ minimum: 0 }),
    /** The median length in milliseconds, `null` without sessions. */
    medianLength: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
  }),
  /** Operations, conversations, and rules the reader started in the period. */
  started: object({
    operations: Type.Integer({ minimum: 0 }),
    conversations: Type.Integer({ minimum: 0 }),
    rules: Type.Integer({ minimum: 0 }),
  }),
  willingness: object({ sessionsWithStart: Share, patchesKept: Share }),
  reuse: object({ displayedAgain: Share, opened: Share }),
  accuracy: object({
    inspected: Share,
    /** Rewritten listings displayed in the period, by their latest displayed verification state. */
    listings: object({
      pending: Type.Integer({ minimum: 0 }),
      verified: Type.Integer({ minimum: 0 }),
      failed: Type.Integer({ minimum: 0 }),
      unverified: Type.Integer({ minimum: 0 }),
    }),
  }),
  pace: object({ ready: Share }),
});
export type MeasurementReport = Static<typeof MeasurementReport>;

/** The version of the export format, which is read outside the application. */
export const EXPORT_FORMAT = "margent-measurements/1";

/**
 * The report as a file that can be combined with the files of other readers. It holds no ID of a
 * source, patch, or session and no text.
 */
export const MeasurementExport = object({
  format: Type.Literal(EXPORT_FORMAT),
  exportedAt: Time,
  /** The version of the application, or `development` when the service runs without it. */
  application: Type.String({ minLength: 1, maxLength: 50 }),
  /** A random ID of this installation that serves measurement only. */
  installation: Type.String({ minLength: 1, maxLength: 100 }),
  report: MeasurementReport,
  /** One row per reading session that begins in the period. */
  sessions: Type.Array(
    object({
      length: Type.Number({ minimum: 0 }),
      operations: Type.Integer({ minimum: 0 }),
      conversations: Type.Integer({ minimum: 0 }),
      rules: Type.Integer({ minimum: 0 }),
    }),
  ),
});
export type MeasurementExport = Static<typeof MeasurementExport>;

const UsageTotals = {
  calls: Type.Integer({ minimum: 0 }),
  input: Type.Integer({ minimum: 0 }),
  output: Type.Integer({ minimum: 0 }),
  cacheRead: Type.Integer({ minimum: 0 }),
  cacheWrite: Type.Integer({ minimum: 0 }),
  /** Reasoning tokens included in `output`, present when providers reported a non-zero count. */
  reasoning: Type.Optional(Type.Integer({ minimum: 0 })),
  /** In US dollars, from the model catalog's prices. */
  cost: Type.Number({ minimum: 0 }),
};

export const UsageSummary = object({
  period: Period,
  incompleteVoice: Type.Optional(Type.Literal(true)),
  total: object(UsageTotals),
  /** By operation, such as an action, `conversation`, `rule`, `review`, or `scan`, largest cost first. */
  byOperation: Type.Array(object({ operation: Type.String({ maxLength: 100 }), ...UsageTotals })),
  /** By source, largest cost first; `title` is `null` for a source that is no longer in the library. */
  bySource: Type.Array(
    object({ sourceId: Id, title: Type.Union([Type.String(), Type.Null()]), ...UsageTotals }),
  ),
});
export type UsageSummary = Static<typeof UsageSummary>;
