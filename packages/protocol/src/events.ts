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

export const EVENTS_PATH = "/events";

/** Messages the service sends. */
export const ServerMessage = Type.Union([
  Type.Object({ type: Type.Literal("hello"), service: Type.Literal("interleaf") }),
  Type.Object({ type: Type.Literal("pong"), id: Type.String() }),
  /** The list of sources, or the trust of one of them, changed. */
  Type.Object({ type: Type.Literal("libraryChanged") }),
  /**
   * A source was removed from the library, on this computer or on another one that shares the
   * library. Every window receives it, whether or not it subscribes to the source.
   */
  Type.Object({ type: Type.Literal("sourceRemoved"), sourceId: Id }),
  /** The settings changed. */
  Type.Object({ type: Type.Literal("settingsChanged") }),
  /** The providers with a credential, the agreed providers, or the chosen model changed. */
  Type.Object({ type: Type.Literal("agentChanged") }),
  ...LayerMessage.anyOf,
  ...OperationMessage.anyOf,
  ...ConversationEvent.anyOf,
  /** The reader profile or the reading history changed. */
  ReaderMemoryEvent,
  ...RuleMessage.anyOf,
]);
export type ServerMessage = Static<typeof ServerMessage>;

/** Messages a client sends. */
export const ClientMessage = Type.Union([
  Type.Object({ type: Type.Literal("ping"), id: Type.String({ maxLength: 100 }) }),
  SubscribeLayer,
  UnsubscribeLayer,
  ReadingWindow,
]);
export type ClientMessage = Static<typeof ClientMessage>;
