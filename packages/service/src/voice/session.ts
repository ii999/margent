import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import type {
  VoiceCommand,
  VoiceContext,
  VoiceEvent,
  VoiceFailure,
  VoiceStart,
} from "@margent/protocol";
import type { CallUsage } from "../agent/runtime.js";
import { describeError } from "../diagnostics.js";
import {
  configureSession,
  parseCall,
  parseProviderEvent,
  providerFailure,
  routeSpeech,
  speakResult,
  voiceUsage,
  type ProviderEvent,
} from "./openai.js";

type Tool = NonNullable<ReturnType<typeof parseCall>>;
type AgentCall = Extract<Tool, { type: "agent" }>;
export interface VoiceQuestion {
  readonly text: string;
  readonly focus: AgentCall["focus"];
  readonly context: VoiceContext;
  readonly previous: string | undefined;
  readonly controller: AbortController;
}

export interface SessionPeer {
  deliver(event: VoiceEvent): void;
  ask(question: VoiceQuestion): Promise<{ conversationId: string; text: string }>;
  record(usage: CallUsage): void;
  input(bytes: Buffer): void;
  closed(confirmed: boolean): void;
  log(message: string): void;
}

interface Response {
  token: string;
  id?: string;
  stage: "route" | "speak";
}

interface Utterance {
  readonly itemId: string;
  readonly controller: AbortController;
  context?: VoiceContext;
  recognized?: string;
  partial: string;
  answer: string;
  response?: Response;
  tool?: Tool;
  executing: boolean;
  pageToken?: string;
}

/** One socket, one reader, at most one live turn. Route and speak responses have separate IDs. */
export class RealtimeSession {
  readonly #socket: WebSocket;
  readonly #peer: SessionPeer;
  #context: VoiceContext;
  #previous: string | undefined;
  #turn: Utterance | undefined;
  #playing: { id: string; index: number; samples: number } | undefined;
  #ready = false;
  #closed = false;
  #muted = false;
  #speaker: boolean;
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #heartbeat: ReturnType<typeof setInterval> | undefined;
  readonly #reported = new Set<string>();

  constructor(socket: WebSocket, start: VoiceStart, peer: SessionPeer) {
    this.#socket = socket;
    this.#peer = peer;
    this.#context = start.context;
    this.#speaker = start.speaker;
    this.#wait(18_000);
    socket.on("message", (raw, binary) => {
      if (this.#closed) return;
      try {
        if (binary) {
          this.close("provider");
          return;
        }
        const bytes = Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.isBuffer(raw)
            ? raw
            : Buffer.from(raw);
        const event = parseProviderEvent(bytes.toString("utf8"));
        if (event) this.#receive(event);
      } catch (error) {
        this.#peer.log(
          `a message of the voice provider could not be handled: ${describeError(error)}`,
        );
        this.close("provider");
      }
    });
    socket.on("unexpected-response", (_req, res) => {
      res.resume();
      this.close(
        res.statusCode === 401 || res.statusCode === 403
          ? "access"
          : res.statusCode === 429
            ? "quota"
            : "connection",
      );
    });
    socket.on("error", () => {
      this.close("connection");
    });
    socket.on("close", () => {
      this.close("connection");
    });
  }

  close(reason?: VoiceFailure): void {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#deadline);
    clearInterval(this.#heartbeat);
    this.#turn?.controller.abort();
    this.#turn = undefined;
    this.#playing = undefined;
    if (reason) this.#peer.deliver({ type: "error", reason });
    this.#peer.closed(!reason);
    this.#socket.terminate();
  }

  receive(command: Exclude<VoiceCommand, VoiceStart>): void {
    if (this.#closed) return;
    switch (command.type) {
      case "stop":
        this.close();
        return;
      case "context":
        this.#context = command.context;
        return;
      case "audio": {
        if (!this.#ready || this.#muted) return;
        const bytes = Buffer.from(command.data, "base64");
        if (!bytes.length || bytes.length % 2 || bytes.toString("base64") !== command.data) {
          this.close("audio");
          return;
        }
        this.#peer.input(bytes);
        this.#send({ type: "input_audio_buffer.append", audio: command.data });
        break;
      }
      case "speaker":
        this.#speaker = command.enabled;
        if (!command.enabled && this.#turn?.response?.stage === "speak") {
          this.#interrupt(false);
          this.#peer.deliver({ type: "done" });
        }
        break;
      case "mute":
        this.#muted = command.muted;
        if (command.muted && this.#ready) {
          this.#send({ type: "input_audio_buffer.clear" });
          if (this.#turn && !this.#turn.context) this.#interrupt(true);
        }
        break;
      case "cancelWork":
      case "interrupt":
        if (this.#turn && !this.#turn.context) this.#send({ type: "input_audio_buffer.clear" });
        this.#interrupt(true);
        break;
      case "played": {
        const playing = this.#playing;
        if (playing?.id !== command.itemId) return;
        this.#playing = undefined;
        const ms = Math.min(command.milliseconds, Math.floor(playing.samples / 24));
        this.#send({
          type: "conversation.item.truncate",
          item_id: playing.id,
          content_index: playing.index,
          audio_end_ms: ms,
        });
        break;
      }
      case "turned": {
        const turn = this.#turn;
        if (turn?.pageToken !== command.token || turn.tool?.type !== "turn") return;
        delete turn.pageToken;
        this.#returnResult(turn, {
          moved: command.moved,
          direction: turn.tool.direction === 1 ? "next" : "previous",
        });
        break;
      }
    }
  }

  #wait(ms: number): void {
    clearTimeout(this.#deadline);
    this.#deadline = setTimeout(() => {
      this.close("timeout");
    }, ms);
    this.#deadline.unref();
  }

  /** A half-open provider connection must not leave a reader recording indefinitely. */
  #watchProvider(): void {
    let waiting = false;
    this.#socket.on("pong", () => {
      waiting = false;
    });
    this.#heartbeat = setInterval(() => {
      if (waiting || this.#socket.readyState !== WebSocket.OPEN) {
        this.close("connection");
        return;
      }
      waiting = true;
      this.#socket.ping();
    }, 15_000);
    this.#heartbeat.unref();
  }

  #send(payload: object): void {
    if (this.#closed) return;
    if (this.#socket.readyState !== WebSocket.OPEN || this.#socket.bufferedAmount > 256_000) {
      this.close("connection");
      return;
    }
    this.#socket.send(JSON.stringify(payload), (error) => {
      if (error) this.close("connection");
    });
  }

  #interrupt(notify: boolean): void {
    clearTimeout(this.#deadline);
    const old = this.#turn;
    this.#turn = undefined;
    if (old) {
      old.controller.abort();
      if (old.response)
        this.#send({
          type: "response.cancel",
          ...(old.response.id && { response_id: old.response.id }),
        });
      if (old.tool) this.#toolOutput(old.tool.id, { cancelled: true });
    }
    if (notify) this.#peer.deliver({ type: "interrupted" });
  }

  #receive(event: ProviderEvent): void {
    switch (event.type) {
      case "session.created":
        this.#send(configureSession);
        return;
      case "session.updated":
        if (!this.#ready) {
          clearTimeout(this.#deadline);
          this.#ready = true;
          this.#watchProvider();
          this.#peer.deliver({ type: "ready" });
        }
        return;
      case "error":
        // A local interruption can cross a completed response on the wire.
        if (event.error.code === "response_cancel_not_active") return;
        this.close(providerFailure(event.error.code));
        return;
      case "input_audio_buffer.speech_started":
        if (!this.#ready || this.#muted || this.#turn?.itemId === event.item_id) return;
        this.#interrupt(false);
        this.#turn = {
          itemId: event.item_id,
          controller: new AbortController(),
          answer: "",
          partial: "",
          executing: false,
        };
        this.#peer.deliver({ type: "speech" });
        return;
      case "response.done": {
        const response = event.response;
        if (response.usage && !this.#reported.has(response.id)) {
          this.#reported.add(response.id);
          this.#peer.record(voiceUsage(response.usage, false));
        }
        break;
      }
      case "conversation.item.input_audio_transcription.completed":
        if (event.usage && !this.#reported.has(event.item_id)) {
          this.#reported.add(event.item_id);
          if ("input_tokens" in event.usage) this.#peer.record(voiceUsage(event.usage, true));
        }
        break;
    }
    const turn = this.#turn;
    if (!turn) return;
    if ("item_id" in event && !("response_id" in event) && turn.itemId !== event.item_id) return;
    if (
      "response_id" in event &&
      (turn.response?.id !== event.response_id || turn.response.stage !== "speak")
    )
      return;
    switch (event.type) {
      case "input_audio_buffer.committed": {
        if (turn.context) return;
        turn.context = this.#context;
        this.#peer.deliver({ type: "thinking" });
        this.#wait(30_000);
        const token = randomUUID();
        turn.response = { stage: "route", token };
        this.#send(routeSpeech(token, turn.context, !!this.#previous));
        break;
      }
      case "conversation.item.input_audio_transcription.delta":
        if (turn.recognized === undefined) {
          turn.partial += event.delta;
          if (turn.partial.length > 8000) {
            this.close("transcription");
            return;
          }
          this.#peer.deliver({ type: "transcript", text: turn.partial });
        }
        break;
      case "conversation.item.input_audio_transcription.failed":
        this.close("transcription");
        break;
      case "conversation.item.input_audio_transcription.completed": {
        if (turn.recognized !== undefined) return;
        const text = event.transcript.trim();
        if (!text) {
          this.#interrupt(false);
          this.#peer.deliver({ type: "missed" });
          return;
        }
        if (text.length > 8000) {
          this.close("transcription");
          return;
        }
        turn.recognized = text;
        this.#peer.deliver({ type: "transcript", text });
        this.#execute(turn);
        break;
      }
      case "response.created":
        if (turn.response && turn.response.token === event.response.metadata?.token)
          turn.response.id = event.response.id;
        break;
      case "response.done": {
        const expected = turn.response;
        const actual = event.response;
        if (
          !expected ||
          (expected.id ? actual.id !== expected.id : actual.metadata?.token !== expected.token)
        )
          return;
        delete turn.response;
        if (actual.status !== "completed") {
          this.close(providerFailure(actual.status_details?.error?.code));
          return;
        }
        if (expected.stage === "speak") {
          if (actual.output.some((item) => item.type === "function_call")) {
            this.close("tool");
            return;
          }
          this.#complete();
          return;
        }
        if (!turn.context) {
          this.close("tool");
          return;
        }
        const tool = parseCall(actual.output, turn.context, !!this.#previous);
        if (!tool) {
          this.close("tool");
          return;
        }
        turn.tool = tool;
        this.#execute(turn);
        break;
      }
      case "response.output_audio.delta": {
        const data = Buffer.from(event.delta, "base64");
        if (data.length % 2 || !data.length || data.toString("base64") !== event.delta) {
          this.close("audio");
          return;
        }
        if (this.#playing?.id !== event.item_id)
          this.#playing = { id: event.item_id, index: event.content_index, samples: 0 };
        this.#playing.samples += data.length / 2;
        this.#wait(30_000);
        this.#peer.deliver({ type: "audio", itemId: event.item_id, data: event.delta });
        break;
      }
      case "response.output_audio_transcript.delta":
      case "response.output_audio_transcript.done":
        turn.answer = "delta" in event ? turn.answer + event.delta : event.transcript;
        this.#peer.deliver({ type: "answer", text: turn.answer });
        break;
    }
  }

  #execute(turn: Utterance): void {
    if (!turn.recognized || !turn.tool || !turn.context || turn.executing) return;
    turn.executing = true;
    if (turn.tool.type === "turn") {
      turn.pageToken = randomUUID();
      this.#wait(12_000);
      this.#peer.deliver({ type: "turn", token: turn.pageToken, direction: turn.tool.direction });
      return;
    }
    const focus = turn.tool.focus;
    this.#peer.deliver({ type: "agent", focus });
    this.#wait(180_000);
    void this.#peer
      .ask({
        text: turn.recognized,
        context: turn.context,
        focus,
        previous: this.#previous,
        controller: turn.controller,
      })
      .then((result) => {
        if (turn !== this.#turn) return;
        this.#previous = result.conversationId;
        this.#peer.deliver({ type: "result", ...result });
        this.#returnResult(
          turn,
          this.#speaker ? { answer: result.text } : { delivered_in_reader: true },
        );
      })
      .catch((error: unknown) => {
        if (turn !== this.#turn) return;
        this.#peer.log(`a spoken question was not answered: ${describeError(error)}`);
        this.close("agent");
      });
  }

  #complete(): void {
    clearTimeout(this.#deadline);
    this.#turn = undefined;
    this.#peer.deliver({ type: "done" });
  }

  #toolOutput(id: string, result: object): void {
    this.#send({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: id, output: JSON.stringify(result) },
    });
  }
  #returnResult(turn: Utterance, result: object): void {
    if (!turn.tool || turn !== this.#turn) return;
    this.#toolOutput(turn.tool.id, result);
    delete turn.tool;
    if (!this.#speaker) {
      this.#complete();
      return;
    }
    this.#wait(30_000);
    const token = randomUUID();
    turn.response = { stage: "speak", token };
    this.#send(speakResult(token));
  }
}
