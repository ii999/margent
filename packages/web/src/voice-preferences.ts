import { VOICE_MODELS, voiceProvider, type AgentStatus, type VoiceModel } from "@margent/protocol";

export interface VoicePreferences {
  readonly voiceModel?: VoiceModel;
  readonly voiceSpeaker?: boolean;
  readonly voiceAuthorized?: boolean;
}

export const voiceModelNames: Record<VoiceModel, string> = {
  "gpt-live-1.2": "GPT-Live 1.2",
  "gemini-live-1": "Gemini Live 1",
  "gemini-live-duplex-1": "Gemini Live Duplex 1",
  "gpt-realtime-2.1": "GPT-Realtime 2.1",
};
export const voiceModelDescriptions = {
  "gpt-live-1.2": "voice.gptLive",
  "gemini-live-1": "voice.geminiLive",
  "gemini-live-duplex-1": "voice.geminiDuplex",
  "gpt-realtime-2.1": "voice.realtime",
} as const;

// Keep a saved choice with its provider even when the picker no longer offers that model.
function readerModel(model: VoiceModel): VoiceModel {
  switch (model) {
    case "gpt-live-1.2":
    case "gpt-realtime-2.1":
      return "gpt-live-1.2";
    case "gemini-live-1":
    case "gemini-live-duplex-1":
      return "gemini-live-1";
  }
}

export const voiceModelOptions = VOICE_MODELS.filter((id) => readerModel(id) === id).map(
  (value) => ({ value, label: voiceModelNames[value] }),
);

// Ignore an unknown model and its grant together. Automatic selection is for first use only.
export function voicePreferences(value: unknown): VoicePreferences {
  if (!value || typeof value !== "object") return {};
  const model = "voiceModel" in value && VOICE_MODELS.find((id) => id === value.voiceModel);
  return {
    ...(model && { voiceModel: model }),
    ...("voiceSpeaker" in value &&
      typeof value.voiceSpeaker === "boolean" && { voiceSpeaker: value.voiceSpeaker }),
    ...(model &&
      "voiceAuthorized" in value &&
      value.voiceAuthorized === true && { voiceAuthorized: true }),
  };
}

export function voiceChoice(preferences: VoicePreferences, status: AgentStatus | undefined) {
  const available = (id: string) =>
    status?.providers.some((p) => p.id === id && p.agreed && p.hasCredential);
  const model = readerModel(
    preferences.voiceModel ??
      (!available("openai") && available("google") ? "gemini-live-1" : "gpt-live-1.2"),
  );
  const provider = voiceProvider(model);
  return {
    model,
    provider,
    providerName: provider === "openai" ? "OpenAI" : "Google",
    speaker: preferences.voiceSpeaker ?? true,
    authorized: preferences.voiceAuthorized === true,
    hasCredential: available(provider),
  };
}
