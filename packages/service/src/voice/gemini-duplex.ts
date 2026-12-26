import { Type, type Static } from "typebox";
import { Compile } from "typebox/compile";
import {
  liveInstructions,
  voiceError,
  type LivePeer,
  type LiveAdapter,
  type Speaker,
} from "./live-adapter.js";
import { geminiTools, readAction, STATUS_TOOL } from "./gemini-tools.js";
import { Microphone16k } from "./pcm.js";
import { durationCost } from "./usage.js";
import type { Invocation, ToolOutcome } from "./live-work.js";

const id = Type.String({ minLength: 1, maxLength: 256 });
const count = Type.Optional(Type.Integer({ minimum: 0 }));
const usage = Type.Object({
  total_audio_seconds: count,
  total_cached_tokens: count,
  total_input_tokens: count,
  total_output_tokens: count,
  total_thought_tokens: count,
});
type Usage = Static<typeof usage>;
const bill = { usage: Type.Optional(usage) };
const events = Type.Union([
  Type.Object({ event_type: Type.Literal("interaction.created"), interaction_id: id }),
  Type.Object({ event_type: Type.Literal("interaction.connected") }),
  Type.Object({ event_type: Type.Literal("interaction.requires_reconnection") }),
  Type.Object({
    event_type: Type.Literal("interaction.status_update"),
    status: Type.String(),
    ...bill,
  }),
  Type.Object({ event_type: Type.Literal("interaction.completed"), ...bill }),
  Type.Object({ event_type: Type.Literal("interaction.cancelled"), ...bill }),
  Type.Object({ event_type: Type.Literal("output.audio.append"), data: Type.String() }),
  Type.Object({
    event_type: Type.Literal("output.transcript.start"),
    transcript_id: id,
    source: Type.Union([Type.Literal("user"), Type.Literal("model")]),
  }),
  Type.Object({
    event_type: Type.Literal("output.transcript.delta"),
    transcript_id: id,
    text: Type.String(),
    transcription_type: Type.Optional(Type.String()),
  }),
  Type.Object({ event_type: Type.Literal("output.transcript.stop"), transcript_id: id }),
  Type.Object({
    event_type: Type.Literal("function_call"),
    call_id: id,
    name: id,
    arguments: Type.Optional(Type.Unknown()),
  }),
  Type.Object({
    event_type: Type.Literal("error"),
    error: Type.Optional(
      Type.Object({ code: Type.Optional(Type.Union([Type.String(), Type.Number()])) }),
    ),
  }),
]);
const check = Compile(events);
const handled = new Set<string>(events.anyOf.map((s) => s.properties.event_type.const));
const statusArgs = Compile(Type.Object({ task_id: id }, { additionalProperties: false }));
const silence = Buffer.alloc(3200).toString("base64");
interface Task {
  request?: Invocation;
  timer?: ReturnType<typeof setTimeout>;
  outcome?: ToolOutcome;
}

/** Duplex runs on a continuous timeline. A muted microphone supplies digital silence, never device data. */
export class GeminiDuplex implements LiveAdapter {
  readonly #peer: LivePeer;
  readonly #language: string;
  readonly #converter = new Microphone16k();
  readonly #captions = new Map<string, { speaker: Speaker; fresh: boolean; interim: boolean }>();
  readonly #tasks = new Map<string, Task>();
  readonly #acknowledged = new Set<string>();
  #pulse: ReturnType<typeof setInterval> | undefined;
  #last = 0;
  #interaction: string | undefined;

  constructor(peer: LivePeer, language: string) {
    this.#peer = peer;
    this.#language = language;
  }
  #tools() {
    return geminiTools(this.#peer.context, true).map((tool) => ({ type: "function", ...tool }));
  }
  start() {
    if (this.#interaction) return { event_type: "interaction.connect", id: this.#interaction };
    return {
      event_type: "interaction.create",
      model: "gemini-live-duplex-1",
      store: false,
      system_instruction:
        liveInstructions(this.#language) +
        "\nAvoid interrupting the reader or filling pauses. If a tool is pending, call check_reading_task with its task_id to get the answer. Never repeat an operation while waiting.",
      generation_config: {
        thinking_level: "low",
        audio_config: { input_stream: "audio/pcm;rate=16000" },
      },
      tools: this.#tools(),
    };
  }
  contextChanged() {
    this.#peer.send({ event_type: "interaction.update", tools: this.#tools() });
  }
  #ready() {
    clearInterval(this.#pulse);
    this.#last = performance.now();
    this.#peer.ready();
    this.#pulse = setInterval(() => {
      if (!this.#peer.open) return;
      const now = performance.now();
      if (this.#peer.muted || now - this.#last >= 100) {
        this.#peer.send({ event_type: "input.audio.append", data: silence });
        this.#last = now;
      }
    }, 100);
    this.#pulse.unref();
  }
  receive(event: unknown) {
    if (!check.Check(event)) {
      if (
        event &&
        typeof event === "object" &&
        "event_type" in event &&
        typeof event.event_type === "string" &&
        !handled.has(event.event_type)
      )
        return;
      this.#peer.failure("provider");
      return;
    }
    if ("usage" in event) this.#record(event.usage);
    switch (event.event_type) {
      case "interaction.created":
        this.#interaction = event.interaction_id;
        this.#ready();
        break;
      case "interaction.connected":
        this.#ready();
        break;
      case "interaction.requires_reconnection":
        // An interaction accepts one transport at a time. Detach without completing the task.
        this.#peer.send({ event_type: "interaction.disconnect" });
        this.#peer.reconnect();
        break;
      case "interaction.status_update":
        if (event.status === "failed") this.#peer.failure("provider");
        break;
      case "interaction.completed":
      case "interaction.cancelled":
        this.#peer.ended(event.usage?.total_audio_seconds !== undefined);
        break;
      case "output.audio.append":
        this.#peer.audio(event.data);
        break;
      case "output.transcript.start":
        this.#captions.set(event.transcript_id, {
          speaker: event.source === "user" ? "reader" : "voice",
          fresh: true,
          interim: false,
        });
        break;
      case "output.transcript.delta": {
        const line = this.#captions.get(event.transcript_id);
        if (!line) return;
        line.interim = event.transcription_type === "interim";
        this.#peer.caption(line.speaker, event.text, line.interim, line.fresh);
        if (event.text) line.fresh = false;
        break;
      }
      case "output.transcript.stop": {
        const line = this.#captions.get(event.transcript_id);
        if (line?.interim) this.#peer.caption(line.speaker, "", true);
        this.#captions.delete(event.transcript_id);
        break;
      }
      case "function_call": {
        const call = { id: event.call_id, name: event.name };
        if (this.#acknowledged.has(call.id)) return;
        this.#acknowledged.add(call.id);
        const args = event.arguments ?? {};
        if (call.name === STATUS_TOOL) {
          if (statusArgs.Check(args) && this.#tasks.has(args.task_id))
            this.#waitForResult(args.task_id, call);
          else this.#reply(call, { error: "unavailable" });
          return;
        }
        const action = readAction(call.name, args);
        if (!action) {
          this.#reply(call, { error: "unavailable" });
          return;
        }
        if (action.kind === "ask") this.#waitForResult(call.id, call);
        this.#peer.invoke(call, action);
        break;
      }
      case "error":
        this.#peer.failure(voiceError(event.error?.code));
        break;
    }
  }
  input(bytes: Buffer) {
    const chunk = this.#converter.convert(bytes);
    if (!chunk.length) return;
    this.#last = performance.now();
    this.#peer.send({ event_type: "input.audio.append", data: chunk.toString("base64") });
  }
  mute() {
    this.#converter.reset();
  }
  #reply(call: Invocation, result: ToolOutcome | { pending: true; task_id: string }) {
    this.#peer.send({
      event_type: "function_result",
      name: call.name,
      call_id: call.id,
      is_error: "error" in result,
      result:
        "answer" in result && !this.#peer.speakingEnabled ? { delivered_in_reader: true } : result,
    });
  }

  // Duplex can invent a completion if a function is silent for 15–20 s. Each status check
  // waits on the same work, never submits the reader's request a second time.
  #waitForResult(taskId: string, call: Invocation) {
    const task = this.#tasks.get(taskId) ?? {};
    if (task.request) {
      this.#reply(call, { error: "busy" });
      return;
    }
    if (task.outcome) {
      clearTimeout(task.timer);
      this.#tasks.delete(taskId);
      this.#reply(call, task.outcome);
      return;
    }
    this.#tasks.set(taskId, task);
    task.request = call;
    task.timer = setTimeout(() => {
      delete task.request;
      this.#reply(call, { pending: true, task_id: taskId });
    }, 10_000);
  }
  result(call: Invocation, outcome: ToolOutcome) {
    const task = this.#tasks.get(call.id);
    if (!task) {
      this.#reply(call, outcome);
      return;
    }
    clearTimeout(task.timer);
    if (task.request) {
      this.#tasks.delete(call.id);
      this.#reply(task.request, outcome);
    } else {
      task.outcome = outcome;
      task.timer = setTimeout(() => {
        this.#tasks.delete(call.id);
      }, 60_000);
      task.timer.unref();
    }
  }
  finalEvent() {
    return { event_type: "interaction.complete" };
  }
  dispose() {
    clearInterval(this.#pulse);
    for (const task of this.#tasks.values()) clearTimeout(task.timer);
    this.#tasks.clear();
    this.#captions.clear();
    this.#converter.reset();
  }
  #record(usage: Usage) {
    const cacheRead = usage.total_cached_tokens ?? 0;
    const input = Math.max(0, (usage.total_input_tokens ?? 0) - cacheRead);
    const output = (usage.total_output_tokens ?? 0) + (usage.total_thought_tokens ?? 0);
    const cost =
      durationCost("gemini-live-duplex-1", usage.total_audio_seconds ?? 0) +
      (input * 1.5 + output * 7.5 + cacheRead * 0.075) / 1_000_000;
    this.#peer.record({
      provider: "google",
      model: "gemini-live-duplex-1",
      input,
      output,
      cacheRead,
      cacheWrite: 0,
      cost,
    });
  }
}
