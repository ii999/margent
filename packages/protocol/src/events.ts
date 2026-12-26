/**
 * Messages over the events connection at `EVENTS_PATH`.
 */

import { Type, type Static } from "typebox";
import { OperationMessage } from "./agent.js";
import { ConversationEvent } from "./conversation.js";
import { LayerMessage, SubscribeLayer, UnsubscribeLayer } from "./layer.js";
import { Id } from "./library.js";
import { ReaderMemoryEvent } from "./memory.js";
import { ReadingWindow, RuleMessage } from "./rules.js";
import { VoiceClientMessage, VoiceServerMessage } from "./voice.js";

export const EVENTS_PATH = "/events";

/** Messages the service sends. */
export const ServerMessage = Type.Union([
  Type.Object({ type: Type.Literal("hello"), service: Type.Literal("margent") }),
  Type.Object({ type: Type.Literal("pong"), id: Type.String() }),
  /** The list of sources, or the trust of one of them, changed. */
  Type.Object({ type: Type.Literal("libraryChanged") }),
  /**
   * A source was removed from the library, on this computer or on another one that shares the
   * library. Every window receives it, whether or not it subscribes to the source.
   */
  Type.Object({ type: Type.Literal("sourceRemoved"), sourceId: Id }),
  /**
   * A source has a new version, made when its origin changed. Its layer moved to the new version:
   * `reanchored` and `detached` count the patches attached and detached in it, and `rulesLeft` the
   * rules that stayed with the earlier version. Every window receives it.
   */
  Type.Object({
    type: Type.Literal("sourceUpdated"),
    sourceId: Id,
    versionId: Id,
    previousVersionId: Id,
    reanchored: Type.Integer({ minimum: 0 }),
    detached: Type.Integer({ minimum: 0 }),
    rulesLeft: Type.Integer({ minimum: 0 }),
  }),
  /** The settings changed. */
  Type.Object({ type: Type.Literal("settingsChanged") }),
  /** The providers with a credential, the agreed providers, or the chosen model changed. */
  Type.Object({ type: Type.Literal("agentChanged") }),
  ...LayerMessage.anyOf,
  ...OperationMessage.anyOf,
  /** Counts validated source batches. No draft or personal goal leaves the requesting operation. */
  Type.Object({
    type: Type.Literal("readingProgress"),
    sourceId: Id,
    versionId: Id,
    transactionId: Type.String(),
    completed: Type.Integer({ minimum: 0 }),
    total: Type.Integer({ minimum: 1 }),
  }),
  ...ConversationEvent.anyOf,
  /** The reader profile or the reading history changed. */
  ReaderMemoryEvent,
  ...RuleMessage.anyOf,
  VoiceServerMessage,
]);
export type ServerMessage = Static<typeof ServerMessage>;
/** Audio and live transcripts must never enter a source-wide broadcast or replay. */
export type SharedMessage = Exclude<ServerMessage, { type: "voice" }>;

/** Messages a client sends. */
export const ClientMessage = Type.Union([
  Type.Object({ type: Type.Literal("ping"), id: Type.String({ maxLength: 100 }) }),
  SubscribeLayer,
  UnsubscribeLayer,
  ReadingWindow,
  VoiceClientMessage,
]);
export type ClientMessage = Static<typeof ClientMessage>;
