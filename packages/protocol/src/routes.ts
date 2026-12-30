/**
 * The HTTP endpoints of the service interface.
 *
 * Each route names its method, its path with `:name` parameters, the schema of its parameters and
 * request body, and the type of its response. The service validates parameters and body against
 * the schemas before a handler runs; a request that fails validation receives status 400.
 */

import { Type, type Static, type TSchema } from "typebox";
import {
  AgentStatus,
  OperationRejection,
  OperationRequest,
  OperationResponse,
  SetModelRequest,
  SourceFictionRequest,
} from "./agent.js";
import {
  AllowConversationItemRequest,
  AllowConversationItemResponse,
  ConversationMessageId,
  ConversationRejection,
  ConversationResponse,
  ListConversationsResponse,
  SendConversationMessageRequest,
  SendConversationMessageResponse,
  StartConversationRequest,
  StartConversationResponse,
} from "./conversation.js";
import { ChapterResponse, DocumentResponse, LocateResponse, PositionRequest } from "./document.js";
import {
  MeasurementExport,
  MeasurementReport,
  MeasurementsRequest,
  Period,
  UsageSummary,
} from "./measurement.js";
import {
  CreateRuleRequest,
  RuleId,
  RuleRejection,
  RuleResponse,
  RulesResponse,
  UpdateRuleRequest,
} from "./rules.js";
import {
  ExplainedTermsResponse,
  GlossReport,
  HistoryResponse,
  MemoryId,
  MemoryRejection,
  PauseRequest,
  ProfileEntryRequest,
  ProfileEntryResponse,
  ProfileResponse,
} from "./memory.js";
import {
  ConversationId,
  Id,
  ImportRequest,
  ImportResponse,
  LibraryResponse,
  SourceResponse,
  SourceTrustRequest,
  UpdateSourceResponse,
  VersionsResponse,
} from "./library.js";
import {
  SubmitTransactionRequest,
  SubmitTransactionResponse,
  TransactionRejection,
  VersionLayerResponse,
} from "./layer.js";
import {
  AllowPatchItemRequest,
  AllowPopoverItemRequest,
  AllowPopoverItemResponse,
  AllowRejection,
  ScanRejection,
} from "./gate.js";
import { BudgetSettings, GateSettings, OwnWritingRequest, Settings } from "./settings.js";
import { LensInput, type ReadingLens } from "./lenses.js";
import { ReadingRequest } from "./reading-task.js";
import { ReadingSearchRequest, ReadingSearchResponse } from "./search.js";

type RouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface Route<
  Method extends RouteMethod,
  Params extends TSchema,
  Body extends TSchema,
  Response,
> {
  readonly method: Method;
  readonly path: string;
  readonly params: Params;
  readonly body: Body;
  /** Only carries the response type. */
  readonly response?: Response;
}

function route<Method extends RouteMethod, Params extends TSchema, Body extends TSchema, Response>(
  method: Method,
  path: string,
  params: Params,
  body: Body,
): Route<Method, Params, Body, Response> {
  return { method, path, params, body };
}

const NoParams = Type.Object({});
const NoBody = Type.Null();
const SourceParams = Type.Object({ sourceId: Id });
const ChapterParams = Type.Object({ sourceId: Id, chapterId: Type.String({ minLength: 1 }) });
const BlockParams = Type.Object({ sourceId: Id, blockId: Type.String({ minLength: 1 }) });
const OperationParams = Type.Object({ operationId: Type.String({ minLength: 1, maxLength: 100 }) });
const PinRequest = Type.Object({ transactionId: Type.String({ minLength: 1, maxLength: 200 }) });
const ReadingTaskParams = Type.Object({
  sourceId: Id,
  transactionId: Type.String({ minLength: 1, maxLength: 200 }),
});
const PatchParams = Type.Object({
  sourceId: Id,
  patchId: Type.String({ minLength: 1, maxLength: 200 }),
});
const ConversationParams = Type.Object({ conversationId: ConversationId });
const SourceConversationParams = Type.Object({ sourceId: Id, conversationId: ConversationId });
const ConversationMessageParams = Type.Object({
  sourceId: Id,
  conversationId: ConversationId,
  messageId: ConversationMessageId,
});
const VersionParams = Type.Object({ sourceId: Id, versionId: Id });
const VersionChapterParams = Type.Object({
  sourceId: Id,
  versionId: Id,
  chapterId: Type.String({ minLength: 1 }),
});
const ProfileEntryParams = Type.Object({ entryId: MemoryId });
const HistoryRecordParams = Type.Object({ recordId: MemoryId });
const LensParams = Type.Object({ lensId: Id });
const RuleParams = Type.Object({ sourceId: Id, ruleId: RuleId });
const RULES_PATH = "/api/sources/:sourceId/rules";
const RULE_PATH = `${RULES_PATH}/:ruleId`;
const CONVERSATIONS_PATH = "/api/sources/:sourceId/conversations";
const CONVERSATION_PATH = `${CONVERSATIONS_PATH}/:conversationId`;

export const routes = {
  listLenses: route<"GET", typeof NoParams, typeof NoBody, { lenses: ReadingLens[] }>(
    "GET",
    "/api/lenses",
    NoParams,
    NoBody,
  ),
  saveLens: route<"POST", typeof NoParams, typeof LensInput, ReadingLens>(
    "POST",
    "/api/lenses",
    NoParams,
    LensInput,
  ),
  deleteLens: route<"DELETE", typeof LensParams, typeof NoBody, null>(
    "DELETE",
    "/api/lenses/:lensId",
    LensParams,
    NoBody,
  ),
  /**
   * Starts a reading task and answers with status 202 without waiting for the model. The result
   * follows as `readingEnded`. An `OperationRejection` answers a task that cannot start.
   */
  readingTask: route<"POST", typeof SourceParams, typeof ReadingRequest, null>(
    "POST",
    "/api/sources/:sourceId/reading",
    SourceParams,
    ReadingRequest,
  ),
  /**
   * Cancels a running reading task. A change that is already being saved still lands. Answered
   * with status 404 when no such task runs.
   */
  cancelReadingTask: route<"POST", typeof ReadingTaskParams, typeof NoBody, null>(
    "POST",
    "/api/sources/:sourceId/reading/:transactionId/cancel",
    ReadingTaskParams,
    NoBody,
  ),
  searchReading: route<"POST", typeof NoParams, typeof ReadingSearchRequest, ReadingSearchResponse>(
    "POST",
    "/api/library/search",
    NoParams,
    ReadingSearchRequest,
  ),
  library: route<"GET", typeof NoParams, typeof NoBody, LibraryResponse>(
    "GET",
    "/api/library",
    NoParams,
    NoBody,
  ),
  importSource: route<"POST", typeof NoParams, typeof ImportRequest, ImportResponse>(
    "POST",
    "/api/library/import",
    NoParams,
    ImportRequest,
  ),
  setSourceTrust: route<"PUT", typeof SourceParams, typeof SourceTrustRequest, SourceResponse>(
    "PUT",
    "/api/sources/:sourceId/trust",
    SourceParams,
    SourceTrustRequest,
  ),
  setSourceFiction: route<"PUT", typeof SourceParams, typeof SourceFictionRequest, SourceResponse>(
    "PUT",
    "/api/sources/:sourceId/fiction",
    SourceParams,
    SourceFictionRequest,
  ),
  document: route<"GET", typeof SourceParams, typeof NoBody, DocumentResponse>(
    "GET",
    "/api/sources/:sourceId",
    SourceParams,
    NoBody,
  ),
  /**
   * Removes a source from the library and erases its content, its records, its conversations, and
   * its reading positions. Other computers that share the library remove it when they next read
   * the library. Answered with null, with status 404 when the library has no such source, or with
   * status 410 when the source was already removed.
   */
  removeSource: route<"DELETE", typeof SourceParams, typeof NoBody, null>(
    "DELETE",
    "/api/sources/:sourceId",
    SourceParams,
    NoBody,
  ),
  chapter: route<"GET", typeof ChapterParams, typeof NoBody, ChapterResponse>(
    "GET",
    "/api/sources/:sourceId/chapters/:chapterId",
    ChapterParams,
    NoBody,
  ),
  /**
   * Reads the source's origin again and makes a new version when its content changed, moving the
   * layer and the rules to it. Answered with status 404 when the library has no such source.
   */
  updateSource: route<"POST", typeof SourceParams, typeof NoBody, UpdateSourceResponse>(
    "POST",
    "/api/sources/:sourceId/update",
    SourceParams,
    NoBody,
  ),
  versions: route<"GET", typeof SourceParams, typeof NoBody, VersionsResponse>(
    "GET",
    "/api/sources/:sourceId/versions",
    SourceParams,
    NoBody,
  ),
  /** The outline of one version, the latest or an earlier one, without a reading position. */
  versionDocument: route<"GET", typeof VersionParams, typeof NoBody, DocumentResponse>(
    "GET",
    "/api/sources/:sourceId/versions/:versionId",
    VersionParams,
    NoBody,
  ),
  versionChapter: route<"GET", typeof VersionChapterParams, typeof NoBody, ChapterResponse>(
    "GET",
    "/api/sources/:sourceId/versions/:versionId/chapters/:chapterId",
    VersionChapterParams,
    NoBody,
  ),
  /** The patch layer of a version as it is stored, for reading an earlier version. */
  versionLayer: route<"GET", typeof VersionParams, typeof NoBody, VersionLayerResponse>(
    "GET",
    "/api/sources/:sourceId/versions/:versionId/layer",
    VersionParams,
    NoBody,
  ),
  /** Finds a block in any version of the source. */
  locate: route<"GET", typeof BlockParams, typeof NoBody, LocateResponse>(
    "GET",
    "/api/sources/:sourceId/blocks/:blockId",
    BlockParams,
    NoBody,
  ),
  setPosition: route<"PUT", typeof SourceParams, typeof PositionRequest, null>(
    "PUT",
    "/api/sources/:sourceId/position",
    SourceParams,
    PositionRequest,
  ),
  /**
   * Applies a transaction to the layer of a source version. An accepted transaction is answered
   * with its number and sent to every subscribed client; a rejected one with status 409 and a
   * `TransactionRejection`.
   */
  submitTransaction: route<
    "POST",
    typeof SourceParams,
    typeof SubmitTransactionRequest,
    SubmitTransactionResponse
  >("POST", "/api/sources/:sourceId/transactions", SourceParams, SubmitTransactionRequest),
  /**
   * Starts an operation on a selection. It is answered with the operation's ID once the operation
   * has started, or with status 409 or 422 and an `OperationRejection` before any model call.
   */
  startOperation: route<"POST", typeof SourceParams, typeof OperationRequest, OperationResponse>(
    "POST",
    "/api/sources/:sourceId/operations",
    SourceParams,
    OperationRequest,
  ),
  /** Cancels an operation before its patch starts persisting. Later cancellation returns 404. */
  cancelOperation: route<"POST", typeof OperationParams, typeof NoBody, null>(
    "POST",
    "/api/operations/:operationId/cancel",
    OperationParams,
    NoBody,
  ),
  /**
   * Keeps the popover of an ended operation as a pinned popover patch, committed under
   * `transactionId`. Answered like a submitted transaction.
   */
  pinPopover: route<"POST", typeof OperationParams, typeof PinRequest, SubmitTransactionResponse>(
    "POST",
    "/api/operations/:operationId/pin",
    OperationParams,
    PinRequest,
  ),
  /** Discards the popover of an ended operation. */
  dismissPopover: route<"POST", typeof OperationParams, typeof NoBody, null>(
    "POST",
    "/api/operations/:operationId/dismiss",
    OperationParams,
    NoBody,
  ),
  /**
   * Allows a blocked link or image in an agent patch, answered like a submitted transaction, or
   * with status 404, 409, or 502 and an `AllowRejection`.
   */
  allowPatchItem: route<
    "POST",
    typeof PatchParams,
    typeof AllowPatchItemRequest,
    SubmitTransactionResponse
  >("POST", "/api/sources/:sourceId/patches/:patchId/allow", PatchParams, AllowPatchItemRequest),
  /** Allows a blocked link or image in a kept popover, answered with the popover's new body. */
  allowPopoverItem: route<
    "POST",
    typeof OperationParams,
    typeof AllowPopoverItemRequest,
    AllowPopoverItemResponse
  >("POST", "/api/operations/:operationId/allow", OperationParams, AllowPopoverItemRequest),
  listConversations: route<"GET", typeof SourceParams, typeof NoBody, ListConversationsResponse>(
    "GET",
    CONVERSATIONS_PATH,
    SourceParams,
    NoBody,
  ),
  startConversation: route<
    "POST",
    typeof SourceParams,
    typeof StartConversationRequest,
    StartConversationResponse
  >("POST", CONVERSATIONS_PATH, SourceParams, StartConversationRequest),
  getConversation: route<
    "GET",
    typeof SourceConversationParams,
    typeof NoBody,
    ConversationResponse
  >("GET", CONVERSATION_PATH, SourceConversationParams, NoBody),
  sendConversationMessage: route<
    "POST",
    typeof SourceConversationParams,
    typeof SendConversationMessageRequest,
    SendConversationMessageResponse
  >(
    "POST",
    `${CONVERSATION_PATH}/messages`,
    SourceConversationParams,
    SendConversationMessageRequest,
  ),
  cancelConversation: route<"POST", typeof ConversationParams, typeof NoBody, null>(
    "POST",
    "/api/conversations/:conversationId/cancel",
    ConversationParams,
    NoBody,
  ),
  deleteConversation: route<"DELETE", typeof SourceConversationParams, typeof NoBody, null>(
    "DELETE",
    CONVERSATION_PATH,
    SourceConversationParams,
    NoBody,
  ),
  allowConversationItem: route<
    "POST",
    typeof ConversationMessageParams,
    typeof AllowConversationItemRequest,
    AllowConversationItemResponse
  >(
    "POST",
    `${CONVERSATION_PATH}/messages/:messageId/allow`,
    ConversationMessageParams,
    AllowConversationItemRequest,
  ),
  /**
   * Scans the latest version of an untrusted source for passages that address an AI agent. The
   * reader starts it, so the budget mode does not limit it. Answered with status 202 once the scan
   * has started, or 404 or 409 and a `ScanRejection`.
   */
  scanSource: route<"POST", typeof SourceParams, typeof NoBody, null>(
    "POST",
    "/api/sources/:sourceId/scan",
    SourceParams,
    NoBody,
  ),
  readerProfile: route<"GET", typeof NoParams, typeof NoBody, ProfileResponse>(
    "GET",
    "/api/reader/profile",
    NoParams,
    NoBody,
  ),
  /**
   * Adds a stated entry, answered with it, or with the existing entry whose text has the same
   * normal form; 409 `profileFull` when the profile holds `PROFILE_LIMIT` entries.
   */
  addProfileEntry: route<"POST", typeof NoParams, typeof ProfileEntryRequest, ProfileEntryResponse>(
    "POST",
    "/api/reader/profile",
    NoParams,
    ProfileEntryRequest,
  ),
  /** Replaces an entry's category and text, which makes it `stated`. */
  updateProfileEntry: route<
    "PUT",
    typeof ProfileEntryParams,
    typeof ProfileEntryRequest,
    ProfileEntryResponse
  >("PUT", "/api/reader/profile/:entryId", ProfileEntryParams, ProfileEntryRequest),
  deleteProfileEntry: route<"DELETE", typeof ProfileEntryParams, typeof NoBody, null>(
    "DELETE",
    "/api/reader/profile/:entryId",
    ProfileEntryParams,
    NoBody,
  ),
  readingHistory: route<"GET", typeof NoParams, typeof NoBody, HistoryResponse>(
    "GET",
    "/api/reader/history",
    NoParams,
    NoBody,
  ),
  deleteHistoryRecord: route<"DELETE", typeof HistoryRecordParams, typeof NoBody, null>(
    "DELETE",
    "/api/reader/history/:recordId",
    HistoryRecordParams,
    NoBody,
  ),
  /** Removes every record of the reading history. */
  clearHistory: route<"DELETE", typeof NoParams, typeof NoBody, null>(
    "DELETE",
    "/api/reader/history",
    NoParams,
    NoBody,
  ),
  /** The terms explained in any source, for the markers in a version of this source. */
  explainedTerms: route<"GET", typeof VersionParams, typeof NoBody, ExplainedTermsResponse>(
    "GET",
    "/api/sources/:sourceId/versions/:versionId/explained",
    VersionParams,
    NoBody,
  ),
  /** Records that the reader stayed at a block; 422 `blockNotFound` for a block not in the version. */
  reportPause: route<"POST", typeof SourceParams, typeof PauseRequest, null>(
    "POST",
    "/api/sources/:sourceId/history/pauses",
    SourceParams,
    PauseRequest,
  ),
  /** Records that the reader opened or passed a gloss; answers 204. */
  reportGloss: route<"POST", typeof SourceParams, typeof GlossReport, null>(
    "POST",
    "/api/sources/:sourceId/history/glosses",
    SourceParams,
    GlossReport,
  ),
  listRules: route<"GET", typeof SourceParams, typeof NoBody, RulesResponse>(
    "GET",
    RULES_PATH,
    SourceParams,
    NoBody,
  ),
  /** Answers 201 with the new rule. */
  createRule: route<"POST", typeof SourceParams, typeof CreateRuleRequest, RuleResponse>(
    "POST",
    RULES_PATH,
    SourceParams,
    CreateRuleRequest,
  ),
  updateRule: route<"PATCH", typeof RuleParams, typeof UpdateRuleRequest, RuleResponse>(
    "PATCH",
    RULE_PATH,
    RuleParams,
    UpdateRuleRequest,
  ),
  /**
   * Deletes a rule and reverts all of its patches in one transaction, which it answers; 204 when
   * the rule had no patch.
   */
  deleteRule: route<"DELETE", typeof RuleParams, typeof NoBody, SubmitTransactionResponse>(
    "DELETE",
    RULE_PATH,
    RuleParams,
    NoBody,
  ),
  /** Applies the rule's failed results again; answers 204. */
  retryRule: route<"POST", typeof RuleParams, typeof NoBody, null>(
    "POST",
    `${RULE_PATH}/retry`,
    RuleParams,
    NoBody,
  ),
  agent: route<"GET", typeof NoParams, typeof NoBody, AgentStatus>(
    "GET",
    "/api/agent",
    NoParams,
    NoBody,
  ),
  setModel: route<"PUT", typeof NoParams, typeof SetModelRequest, AgentStatus>(
    "PUT",
    "/api/settings/model",
    NoParams,
    SetModelRequest,
  ),
  settings: route<"GET", typeof NoParams, typeof NoBody, Settings>(
    "GET",
    "/api/settings",
    NoParams,
    NoBody,
  ),
  setOwnWriting: route<"PUT", typeof NoParams, typeof OwnWritingRequest, Settings>(
    "PUT",
    "/api/settings/own-writing",
    NoParams,
    OwnWritingRequest,
  ),
  setBudget: route<"PUT", typeof NoParams, typeof BudgetSettings, Settings>(
    "PUT",
    "/api/settings/budget",
    NoParams,
    BudgetSettings,
  ),
  setGate: route<"PUT", typeof NoParams, typeof GateSettings, Settings>(
    "PUT",
    "/api/settings/gate",
    NoParams,
    GateSettings,
  ),
  /** Records a batch of measurement events that a window observed; answers 204. */
  reportMeasurements: route<"POST", typeof NoParams, typeof MeasurementsRequest, null>(
    "POST",
    "/api/measurements",
    NoParams,
    MeasurementsRequest,
  ),
  /** The measurement report of a period. */
  measurementReport: route<"POST", typeof NoParams, typeof Period, MeasurementReport>(
    "POST",
    "/api/measurements/report",
    NoParams,
    Period,
  ),
  /** The measurement report of a period as the file that the reader exports. */
  measurementExport: route<"POST", typeof NoParams, typeof Period, MeasurementExport>(
    "POST",
    "/api/measurements/export",
    NoParams,
    Period,
  ),
  /** The usage of model calls in a period, by operation and by source. */
  usageSummary: route<"POST", typeof NoParams, typeof Period, UsageSummary>(
    "POST",
    "/api/usage",
    NoParams,
    Period,
  ),
} as const;

export type Routes = typeof routes;
export type RouteName = keyof Routes;

/**
 * What a paired phone may do with a route: use it, use it for a web address only, or nothing.
 * The desktop decides what counts as trusted and which checks run, and only it reads files by path.
 */
export type MobileAccess = "allowed" | "webAddress" | "desktopOnly";

/** Every route states its access here, so that a new one cannot be open to phones by omission. */
export const mobileAccess: Readonly<Record<RouteName, MobileAccess>> = {
  listLenses: "allowed",
  saveLens: "allowed",
  deleteLens: "allowed",
  readingTask: "allowed",
  cancelReadingTask: "allowed",
  searchReading: "allowed",
  library: "allowed",
  importSource: "webAddress",
  setSourceTrust: "desktopOnly",
  setSourceFiction: "allowed",
  document: "allowed",
  removeSource: "allowed",
  chapter: "allowed",
  updateSource: "allowed",
  versions: "allowed",
  versionDocument: "allowed",
  versionChapter: "allowed",
  versionLayer: "allowed",
  locate: "allowed",
  setPosition: "allowed",
  submitTransaction: "allowed",
  startOperation: "allowed",
  cancelOperation: "allowed",
  pinPopover: "allowed",
  dismissPopover: "allowed",
  allowPatchItem: "allowed",
  allowPopoverItem: "allowed",
  listConversations: "allowed",
  startConversation: "allowed",
  getConversation: "allowed",
  sendConversationMessage: "allowed",
  cancelConversation: "allowed",
  deleteConversation: "allowed",
  allowConversationItem: "allowed",
  scanSource: "allowed",
  readerProfile: "allowed",
  addProfileEntry: "allowed",
  updateProfileEntry: "allowed",
  deleteProfileEntry: "allowed",
  readingHistory: "allowed",
  deleteHistoryRecord: "allowed",
  clearHistory: "allowed",
  explainedTerms: "allowed",
  reportPause: "allowed",
  reportGloss: "allowed",
  listRules: "allowed",
  createRule: "allowed",
  updateRule: "allowed",
  deleteRule: "allowed",
  retryRule: "allowed",
  agent: "allowed",
  setModel: "allowed",
  settings: "allowed",
  setOwnWriting: "desktopOnly",
  setBudget: "allowed",
  setGate: "desktopOnly",
  reportMeasurements: "allowed",
  measurementReport: "allowed",
  measurementExport: "allowed",
  usageSummary: "allowed",
};

export type RouteParams<Name extends RouteName> = Static<Routes[Name]["params"]>;
export type RouteBody<Name extends RouteName> = Static<Routes[Name]["body"]>;
export type RouteResponse<Name extends RouteName> = NonNullable<Routes[Name]["response"]> | null;

/** The address of an asset of a source version. Asset names are content hashes. */
export const ASSET_PATH = "/api/sources/:sourceId/versions/:versionId/assets/:name";

export function assetPath(sourceId: string, versionId: string, name: string): string {
  return `/api/sources/${sourceId}/versions/${versionId}/assets/${name}`;
}

/** Replaces the `:name` parameters of a route path. */
export function pathOf(path: string, params: Readonly<Record<string, string>>): string {
  return path.replace(/:([a-zA-Z]+)/gu, (_, name: string) => {
    const value = params[name];
    if (value === undefined) {
      throw new Error(`The path ${path} needs the parameter ${name}.`);
    }
    return encodeURIComponent(value);
  });
}

/**
 * The body of a response with status 4xx or 5xx. A request that names a source removed from the
 * library is answered with status 410 and `sourceRemoved`, which differs from `notFound`, the
 * answer for a source that is not available now, such as one whose folder is still synchronizing.
 */
export const ErrorResponse = Type.Union([
  Type.Object({
    error: Type.Union([
      Type.Literal("badRequest"),
      Type.Literal("forbidden"),
      Type.Literal("notFound"),
      Type.Literal("sourceRemoved"),
      Type.Literal("positionUnresolved"),
      Type.Literal("internal"),
    ]),
  }),
  ...TransactionRejection.anyOf,
  ...OperationRejection.anyOf,
  ...ConversationRejection.anyOf,
  ...AllowRejection.anyOf,
  ...ScanRejection.anyOf,
  ...MemoryRejection.anyOf,
  ...RuleRejection.anyOf,
]);
export type ErrorResponse = Static<typeof ErrorResponse>;
