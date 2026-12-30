import { Type, type Static, type TSchema } from "typebox";
import { SourcePosition } from "./document.js";
import { AnchorSchema } from "./layer.js";
import { ConversationId, Id, SessionId } from "./library.js";
import { LanguageTag } from "./rules.js";

const object = <Fields extends Record<string, TSchema>>(fields: Fields) =>
  Type.Object(fields, { additionalProperties: false });

/** Only the reader supplies document coordinates. Provider calls cannot choose a source or a client. */
export const VoiceContext = object({
  position: Type.Optional(SourcePosition),
  anchor: Type.Optional(AnchorSchema),
  pages: Type.Boolean(),
});
export type VoiceContext = Static<typeof VoiceContext>;

const direction = Type.Union([Type.Literal(-1), Type.Literal(1)]);
const route = { type: Type.Literal("voice"), sourceId: Id, sessionId: SessionId };
export const VoiceModelId = Type.Union([
  Type.Literal("gpt-live-1.2"),
  Type.Literal("gemini-live-1"),
  Type.Literal("gemini-live-duplex-1"),
  Type.Literal("gpt-realtime-2.1"),
]);
export type VoiceModel = Static<typeof VoiceModelId>;
export const VOICE_MODELS = VoiceModelId.anyOf.map((item) => item.const);
export function voiceProvider(model: VoiceModel) {
  return model === "gemini-live-1" || model === "gemini-live-duplex-1" ? "google" : "openai";
}
const VoiceStart = object({
  type: Type.Literal("start"),
  versionId: Id,
  readerLanguage: LanguageTag,
  readingSession: Type.Optional(SessionId),
  model: VoiceModelId,
  consent: Type.Union([Type.Literal("openai"), Type.Literal("google")]),
  speaker: Type.Boolean(),
  context: VoiceContext,
});
export type VoiceStart = Static<typeof VoiceStart>;

/** A short chunk of little-endian, mono 24 kHz PCM16. The peer checks sample alignment. */
const audio = Type.String({ minLength: 4, maxLength: 32768, pattern: "^[A-Za-z0-9+/]+={0,2}$" });
const itemId = Type.String({ minLength: 1, maxLength: 256 });
export const VoiceClientMessage = object({
  ...route,
  event: Type.Union([
    VoiceStart,
    object({ type: Type.Literal("heartbeat"), token: SessionId }),
    object({ type: Type.Literal("context"), context: VoiceContext }),
    object({ type: Type.Literal("audio"), data: audio }),
    object({ type: Type.Literal("mute"), muted: Type.Boolean() }),
    object({ type: Type.Literal("speaker"), enabled: Type.Boolean() }),
    object({ type: Type.Literal("interrupt") }),
    object({ type: Type.Literal("cancelWork") }),
    object({ type: Type.Literal("played"), itemId, milliseconds: Type.Integer({ minimum: 0 }) }),
    object({ type: Type.Literal("turned"), token: SessionId, moved: Type.Boolean() }),
    object({ type: Type.Literal("stop") }),
  ]),
});
export type VoiceClientMessage = Static<typeof VoiceClientMessage>;

const failure = Type.Union([
  Type.Literal("configuration"),
  Type.Literal("access"),
  Type.Literal("quota"),
  Type.Literal("connection"),
  Type.Literal("timeout"),
  Type.Literal("idle"),
  Type.Literal("repeated"),
  Type.Literal("metering"),
  Type.Literal("provider"),
  Type.Literal("document"),
  Type.Literal("audio"),
  Type.Literal("transcription"),
  Type.Literal("agent"),
  Type.Literal("tool"),
]);
export type VoiceFailure = Static<typeof failure>;

const activity = Type.Union([
  Type.Literal("read"),
  Type.Literal("search"),
  Type.Literal("locate"),
  Type.Literal("highlight"),
  Type.Literal("note"),
  Type.Literal("edit"),
  Type.Literal("code"),
  Type.Literal("memory"),
]);
export type VoiceActivity = Static<typeof activity>;

const meter = { seconds: Type.Integer({ minimum: 0 }), cost: Type.Number({ minimum: 0 }) };
export const VoiceServerMessage = object({
  ...route,
  event: Type.Union([
    object({ type: Type.Literal("ready") }),
    object({
      type: Type.Literal("heartbeat"),
      token: SessionId,
      ...meter,
    }),
    object({ type: Type.Literal("reminder"), ...meter }),
    object({ type: Type.Literal("speech") }),
    // The two speakers and the reading task can all make progress independently.
    object({
      type: Type.Literal("caption"),
      interim: Type.Optional(Type.Boolean()),
      start: Type.Optional(Type.Boolean()),
      speaker: Type.Union([Type.Literal("reader"), Type.Literal("voice")]),
      text: Type.String(),
    }),
    object({
      type: Type.Literal("work"),
      active: Type.Boolean(),
      queued: Type.Integer({ minimum: 0 }),
    }),
    object({ type: Type.Literal("cut") }),
    object({ type: Type.Literal("resuming") }),
    object({
      type: Type.Literal("notice"),
      reason: Type.Union([
        Type.Literal("taskFailed"),
        Type.Literal("unverifiedLink"),
        Type.Literal("cancelled"),
        Type.Literal("missed"),
        Type.Literal("busy"),
      ]),
    }),
    object({ type: Type.Literal("missed") }),
    object({ type: Type.Literal("thinking") }),
    object({ type: Type.Literal("transcript"), text: Type.String() }),
    object({
      type: Type.Literal("agent"),
      focus: Type.Union([
        Type.Literal("document"),
        Type.Literal("selection"),
        Type.Literal("follow_up"),
      ]),
    }),
    object({ type: Type.Literal("activity"), activity }),
    object({ type: Type.Literal("result"), conversationId: ConversationId, text: Type.String() }),
    object({ type: Type.Literal("turn"), token: SessionId, direction }),
    object({ type: Type.Literal("audio"), itemId, data: Type.String() }),
    object({ type: Type.Literal("answer"), text: Type.String() }),
    object({ type: Type.Literal("done") }),
    object({ type: Type.Literal("interrupted") }),
    object({ type: Type.Literal("error"), reason: failure }),
  ]),
});
export type VoiceServerMessage = Static<typeof VoiceServerMessage>;
export type VoiceCommand = VoiceClientMessage["event"];
export type VoiceEvent = VoiceServerMessage["event"];
