import { Type } from "typebox";
import { Compile } from "typebox/compile";
import { liveInstructions, voiceError, type LivePeer, type LiveAdapter } from "./live-adapter.js";
import { geminiTools, readAction } from "./gemini-tools.js";
import type { Invocation, ToolOutcome } from "./live-work.js";

const caption = Type.Object({ text: Type.Optional(Type.String()) });
const count = Type.Integer({ minimum: 0 });
const breakdown = Type.Array(
  Type.Object({ modality: Type.String(), tokenCount: Type.Optional(count) }),
);
const validate = Compile(
  Type.Object({
    error: Type.Optional(
      Type.Object({ code: Type.Optional(Type.Number()), status: Type.Optional(Type.String()) }),
    ),
    setupComplete: Type.Optional(Type.Object({})),
    serverContent: Type.Optional(
      Type.Object({
        interrupted: Type.Optional(Type.Boolean()),
        inputTranscription: Type.Optional(caption),
        interimInputTranscription: Type.Optional(caption),
        outputTranscription: Type.Optional(caption),
        modelTurn: Type.Optional(
          Type.Object({
            parts: Type.Array(
              Type.Object({
                inlineData: Type.Optional(
                  Type.Object({ data: Type.String(), mimeType: Type.String() }),
                ),
              }),
            ),
          }),
        ),
      }),
    ),
    toolCall: Type.Optional(
      Type.Object({
        functionCalls: Type.Array(
          Type.Object({
            id: Type.String({ minLength: 1, maxLength: 256 }),
            name: Type.String(),
            args: Type.Optional(Type.Unknown()),
          }),
        ),
      }),
    ),
    goAway: Type.Optional(Type.Object({})),
    sessionResumptionUpdate: Type.Optional(
      Type.Object({
        resumable: Type.Optional(Type.Boolean()),
        newHandle: Type.Optional(Type.String()),
      }),
    ),
    usageMetadata: Type.Optional(
      Type.Object({
        promptTokenCount: Type.Optional(count),
        responseTokenCount: Type.Optional(count),
        cachedContentTokenCount: Type.Optional(count),
        promptTokensDetails: Type.Optional(breakdown),
        responseTokensDetails: Type.Optional(breakdown),
        cacheTokensDetails: Type.Optional(breakdown),
        thoughtsTokenCount: Type.Optional(count),
      }),
    ),
  }),
);

function audioTokens(values: readonly { modality: string; tokenCount?: number }[] | undefined) {
  return values?.find((part) => part.modality === "AUDIO")?.tokenCount ?? 0;
}

/** BidiGenerateContent owns activity detection and automatic speaker interruption.
 * Non-blocking functions keep it listening during a long reading task.
 */
export class GeminiLive implements LiveAdapter {
  readonly #peer: LivePeer;
  readonly #language: string;
  #resume: string | undefined;
  #silence: ReturnType<typeof setInterval> | undefined;
  constructor(peer: LivePeer, language: string) {
    this.#peer = peer;
    this.#language = language;
  }
  #tools() {
    return [
      {
        functionDeclarations: geminiTools(this.#peer.context, false).map(
          ({ name, description, parameters }) => ({
            name,
            description,
            parametersJsonSchema: parameters,
            behavior: "NON_BLOCKING",
          }),
        ),
      },
    ];
  }
  start() {
    return {
      setup: {
        model: "models/gemini-live-1",
        generationConfig: {
          responseModalities: ["AUDIO"],
          thinkingConfig: { thinkingLevel: "MINIMAL" },
        },
        systemInstruction: { parts: [{ text: liveInstructions(this.#language) }] },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        sessionResumption: this.#resume ? { handle: this.#resume } : {},
        contextWindowCompression: { slidingWindow: {} },
        tools: this.#tools(),
      },
    };
  }
  receive(event: unknown) {
    if (!validate.Check(event)) {
      this.#peer.failure("provider");
      return;
    }
    if (event.error) {
      this.#peer.failure(voiceError(event.error.status ?? event.error.code));
      return;
    }
    if (event.setupComplete) this.#peer.ready();
    const resume = event.sessionResumptionUpdate;
    if (resume?.resumable && resume.newHandle) this.#resume = resume.newHandle;
    const content = event.serverContent;
    if (content?.interrupted) this.#peer.deliver({ type: "cut" });
    const spoken = content?.inputTranscription?.text;
    if (spoken) this.#peer.caption("reader", spoken);
    else if (content?.interimInputTranscription?.text !== undefined)
      this.#peer.caption("reader", content.interimInputTranscription.text, true);
    if (content?.outputTranscription?.text)
      this.#peer.caption("voice", content.outputTranscription.text);
    for (const { inlineData } of content?.modelTurn?.parts ?? []) {
      if (inlineData?.mimeType.startsWith("audio/pcm") && !content?.interrupted)
        this.#peer.audio(inlineData.data);
    }
    for (const { id, name, args } of event.toolCall?.functionCalls ?? []) {
      const action = readAction(name, args ?? {});
      if (!action) this.result({ id, name }, { error: "unavailable" });
      else this.#peer.invoke({ id, name }, action);
    }
    const usage = event.usageMetadata;
    if (usage) {
      const cacheRead = usage.cachedContentTokenCount ?? 0;
      const input = Math.max(0, (usage.promptTokenCount ?? 0) - cacheRead);
      const output = (usage.responseTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
      const audioIn = Math.min(
        input,
        Math.max(0, audioTokens(usage.promptTokensDetails) - audioTokens(usage.cacheTokensDetails)),
      );
      const audioOut = Math.min(output, audioTokens(usage.responseTokensDetails));
      const cachedAudio = Math.min(cacheRead, audioTokens(usage.cacheTokensDetails));
      const cost =
        ((input - audioIn) * 0.75 +
          audioIn * 3 +
          (output - audioOut) * 4.5 +
          audioOut * 12 +
          cachedAudio * 0.15 +
          (cacheRead - cachedAudio) * 0.0375) /
        1_000_000;
      this.#peer.record({
        provider: "google",
        model: "gemini-live-1",
        input,
        output,
        cacheRead,
        cacheWrite: 0,
        cost,
      });
    }
    if (event.goAway) {
      if (this.#resume) this.#peer.reconnect();
      else this.#peer.failure("connection");
    }
  }
  contextChanged() {
    this.#peer.send({ contextUpdate: { tools: { tools: this.#tools() } } });
  }
  input(bytes: Buffer) {
    this.#peer.send({
      realtimeInput: {
        audio: { mimeType: "audio/pcm;rate=24000", data: bytes.toString("base64") },
      },
    });
  }
  mute(muted: boolean) {
    clearInterval(this.#silence);
    if (muted) {
      this.#peer.send({ realtimeInput: { audioStreamEnd: true } });
      // WebSocket pings alone do not count as client activity on BidiGenerateContent.
      const silent = Buffer.alloc(4800);
      this.#silence = setInterval(() => {
        if (this.#peer.open) this.input(silent);
      }, 60_000);
      this.#silence.unref();
    }
  }
  result(call: Invocation, outcome: ToolOutcome) {
    const quiet =
      !this.#peer.speakingEnabled || ("error" in outcome && outcome.error === "cancelled");
    this.#peer.send({
      toolResponse: {
        functionResponses: [
          {
            id: call.id,
            name: call.name,
            response: outcome,
            scheduling: quiet ? "SILENT" : "WHEN_IDLE",
          },
        ],
      },
    });
  }
  dispose() {
    clearInterval(this.#silence);
  }
}
