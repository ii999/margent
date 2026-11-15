/**
 * Messages over the events connection at `EVENTS_PATH`.
 */

import { Type, type Static } from "typebox";
import { LayerMessage, SubscribeLayer, UnsubscribeLayer } from "./layer.js";

export const EVENTS_PATH = "/events";

/** Messages the service sends. */
export const ServerMessage = Type.Union([
  Type.Object({ type: Type.Literal("hello"), service: Type.Literal("interleaf") }),
  Type.Object({ type: Type.Literal("pong"), id: Type.String() }),
  /** The list of sources, or the trust of one of them, changed. */
  Type.Object({ type: Type.Literal("libraryChanged") }),
  /** The settings changed. */
  Type.Object({ type: Type.Literal("settingsChanged") }),
  ...LayerMessage.anyOf,
]);
export type ServerMessage = Static<typeof ServerMessage>;

/** Messages a client sends. */
export const ClientMessage = Type.Union([
  Type.Object({ type: Type.Literal("ping"), id: Type.String({ maxLength: 100 }) }),
  SubscribeLayer,
  UnsubscribeLayer,
]);
export type ClientMessage = Static<typeof ClientMessage>;
