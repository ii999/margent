import { WebSocket } from "ws";
import type {
  VoiceCommand,
  VoiceContext,
  VoiceEvent,
  VoiceFailure,
  VoiceStart,
} from "@margent/protocol";
import { addressesIn } from "../gate/material.js";
import type { CallUsage } from "../agent/runtime.js";
import type { SessionPeer } from "./session.js";
import {
  audioBytes,
  voiceError,
  type LiveAdapter,
  type LiveModel,
  type LivePeer,
  type Speaker,
} from "./live-adapter.js";
import { ReadingWork, type Invocation, type LiveAction } from "./live-work.js";
import { GptLive } from "./gpt-live.js";
import { GeminiLive } from "./gemini-live.js";
import { GeminiDuplex } from "./gemini-duplex.js";

export function connectLive(key: string, model: LiveModel): WebSocket {
  const options = {
    handshakeTimeout: 12_000,
    perMessageDeflate: false,
    maxPayload: 4 * 1024 * 1024,
  };
  switch (model) {
    case "gpt-live-1.2":
      return new WebSocket("wss://api.openai.com/v1/live/sessions", {
        ...options,
        headers: { Authorization: `Bearer ${key}` },
      });
    case "gemini-live-1":
      return new WebSocket(
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" +
          encodeURIComponent(key),
        options,
      );
    case "gemini-live-duplex-1":
      return new WebSocket("wss://generativelanguage.googleapis.com/v1beta/interactions/live", {
        ...options,
        headers: { "x-goog-api-key": key },
      });
  }
}

/** The reader owns the microphone. Only a provider's planned transport rotation can resume it. */
export class LiveSession implements LivePeer {
  readonly #peer: SessionPeer;
  readonly #work: ReadingWork;
  readonly #adapter: LiveAdapter;
  readonly #connect: () => WebSocket;
  #socket: WebSocket;
  #state: "starting" | "open" | "resuming" | "closing" | "closed" = "starting";
  #timer: ReturnType<typeof setTimeout> | undefined;
  #heartbeat: ReturnType<typeof setInterval> | undefined;
  #finish: (() => void) | undefined;
  readonly closed = new Promise<void>((resolve) => {
    this.#finish = resolve;
  });
  readonly #seen = new Set<string>();
  readonly #requests = new Set<string>();
  #lastRotation = -Infinity;
  #pending: (() => void)[] = [];
  #buffer: Buffer[] = [];
  #bufferSize = 0;
  #muted = false;
  #speaker: boolean;
  #quiet = false;
  #recentSpeech = "";
  #context: VoiceContext;

  constructor(model: LiveModel, connect: () => WebSocket, start: VoiceStart, peer: SessionPeer) {
    this.#peer = peer;
    this.#connect = connect;
    this.#speaker = start.speaker;
    this.#context = start.context;
    this.#work = new ReadingWork(peer, (call, outcome) => {
      // Recheck the speaker at handover, before disclosing any written answer.
      const speaker = this.#speaker;
      this.#whenReady(() => {
        this.#adapter.result(
          call,
          (!speaker || !this.#speaker) && "answer" in outcome
            ? { delivered_in_reader: true }
            : outcome,
        );
      });
    });
    switch (model) {
      case "gpt-live-1.2":
        this.#adapter = new GptLive(this, start.readerLanguage);
        break;
      case "gemini-live-1":
        this.#adapter = new GeminiLive(this, start.readerLanguage);
        break;
      case "gemini-live-duplex-1":
        this.#adapter = new GeminiDuplex(this, start.readerLanguage);
        break;
    }
    this.#socket = this.#open();
  }

  get open() {
    return this.#state === "open";
  }
  get context() {
    return this.#context;
  }
  get speakingEnabled() {
    return this.#speaker;
  }
  get busy() {
    return this.#work.active;
  }
  get muted() {
    return this.#muted;
  }

  #open() {
    const socket = this.#connect();
    this.#timer = setTimeout(() => {
      this.failure("timeout");
    }, 18_000);
    socket.once("open", () => {
      if (socket === this.#socket) this.#write(this.#adapter.start());
    });
    socket.on("message", (raw) => {
      if (this.#socket !== socket || this.#state === "closed") return;
      try {
        const bytes = Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.isBuffer(raw)
            ? raw
            : Buffer.from(raw);
        const event: unknown = JSON.parse(bytes.toString("utf8"));
        this.#adapter.receive(event);
      } catch {
        this.failure("provider");
      }
    });
    socket.once("unexpected-response", (_req, res) => {
      res.resume();
      if (socket === this.#socket) this.failure(voiceError(res.statusCode));
    });
    socket.on("error", () => {
      if (socket === this.#socket) this.failure("connection");
    });
    socket.once("close", (code) => {
      if (socket === this.#socket && this.#state !== "closed")
        this.failure(code === 1008 ? "provider" : "connection");
    });
    return socket;
  }

  reconnect() {
    if (this.#state !== "open") return;
    const now = performance.now();
    if (now - this.#lastRotation < 30_000) {
      this.failure("connection");
      return;
    }
    this.#lastRotation = now;
    clearInterval(this.#heartbeat);
    this.#state = "resuming";
    this.deliver({ type: "resuming" });
    this.#socket.close(1000);
    try {
      this.#socket = this.#open();
    } catch {
      this.failure("connection");
    }
  }

  ready() {
    if (this.#state !== "starting" && this.#state !== "resuming") return;
    clearTimeout(this.#timer);
    this.#state = "open";
    let awaiting = false;
    this.#socket.on("pong", () => {
      awaiting = false;
    });
    this.#heartbeat = setInterval(() => {
      if (awaiting || this.#socket.readyState !== WebSocket.OPEN) {
        this.failure("connection");
        return;
      }
      awaiting = true;
      this.#socket.ping();
    }, 15_000);
    this.#heartbeat.unref();
    this.deliver({ type: "ready" });
    for (const send of this.#pending.splice(0)) {
      if (!this.open) return;
      send();
    }
    if (!this.#muted) for (const chunk of this.#buffer) this.#adapter.input(chunk);
    this.#buffer = [];
    this.#bufferSize = 0;
  }

  receive(command: Exclude<VoiceCommand, VoiceStart>) {
    if (this.#state === "closing" || this.#state === "closed") return;
    switch (command.type) {
      case "stop":
        this.close();
        return;
      case "audio": {
        if (this.#muted || this.#state === "starting") return;
        let bytes: Buffer;
        try {
          bytes = audioBytes(command.data);
        } catch {
          this.failure("audio");
          return;
        }
        this.#peer.input(bytes);
        if (this.#state === "resuming") {
          // Bound the handover buffer to two seconds of the reader's 24 kHz PCM.
          this.#buffer.push(bytes);
          this.#bufferSize += bytes.length;
          if (this.#bufferSize > 96_000) this.failure("connection");
        } else this.#adapter.input(bytes);
        return;
      }
      case "context": {
        const old = this.#context;
        this.#context = command.context;
        if (old.pages !== command.context.pages || !!old.anchor !== !!command.context.anchor)
          this.#adapter.contextChanged?.();
        return;
      }
      case "mute":
        this.#muted = command.muted;
        this.#buffer = [];
        this.#bufferSize = 0;
        this.#adapter.mute(command.muted);
        return;
      case "speaker":
        this.#speaker = command.enabled;
        return;
      case "cancelWork":
        this.#adapter.cancelPending?.();
        this.#work.cancel(true);
        return;
      case "interrupt":
        this.#quiet = true;
        this.#adapter.interrupt?.();
        this.deliver({ type: "cut" });
        return;
      case "turned":
        this.#work.turned(command.token, command.moved);
        return;
      case "played":
        return;
    }
  }

  #whenReady(send: () => void) {
    if (this.#state === "resuming") this.#pending.push(send);
    else if (this.#state === "open") send();
  }

  send(event: object) {
    this.#whenReady(() => {
      this.#write(event);
    });
  }

  #write(event: object) {
    const socket = this.#socket;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256_000) {
      this.failure("connection");
      return;
    }
    socket.send(JSON.stringify(event), (error) => {
      if (error && socket === this.#socket) this.failure("connection");
    });
  }

  deliver(event: VoiceEvent) {
    if (this.#state === "open" || this.#state === "resuming") this.#peer.deliver(event);
  }
  record(usage: CallUsage) {
    this.#peer.record(usage);
  }

  audio(base64: string) {
    if (!this.#speaker || this.#quiet || this.#state !== "open") return;
    try {
      audioBytes(base64);
    } catch {
      this.failure("audio");
      return;
    }
    this.deliver({ type: "audio", itemId: "live", data: base64 });
  }

  caption(speaker: Speaker, fragment: string, interim = false, newSegment = false) {
    if (this.#state !== "open" || (!fragment && !interim)) return;
    if (speaker === "reader") {
      if (fragment.trim()) this.#quiet = false;
      // A tool call can arrive before the final transcript of the speech that caused it.
      if (!this.#muted && fragment.trim()) this.#requests.clear();
      if (!interim)
        this.#recentSpeech = ((newSegment ? "" : this.#recentSpeech) + fragment).slice(-8000);
    }
    if (speaker === "voice" && this.#quiet) return;
    this.deliver({
      type: "caption",
      speaker,
      text: fragment,
      ...(interim && { interim: true }),
      ...(newSegment && { start: true }),
    });
  }

  invoke(call: Invocation, action: LiveAction) {
    if (this.#state !== "open" || this.#seen.has(call.id)) return;
    this.#seen.add(call.id);
    this.#quiet = false;
    if (action.kind === "ask") {
      // A provider can retry the same delegation with a fresh tool ID. Only new
      // reader speech permits repeating a request, including after a failed tool.
      const key = action.text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/\s+/gu, " ")
        .trim()
        .replace(/[.!?。！？]+$/u, "");
      if (this.#requests.has(key) || this.#requests.size >= 7) {
        this.failure("repeated");
        return;
      }
      this.#requests.add(key);
      // The gate trusts addresses in reader messages. A voice model's
      // function arguments alone must never grant an address that trust.
      const addresses = addressesIn(action.text);
      if (addresses.length) {
        const spoken = new Set(addressesIn(this.#recentSpeech));
        if (addresses.some((url) => !spoken.has(url))) {
          this.#adapter.result(call, { error: "unverified_link" });
          this.deliver({ type: "notice", reason: "unverifiedLink" });
          return;
        }
      }
      this.#recentSpeech = "";
    }
    this.#work.invoke(call, action, this.#context);
  }

  failure(reason: VoiceFailure) {
    if (this.#state === "closed") return;
    if (this.#state === "closing") {
      this.#peer.log("The voice provider disconnected before reporting final usage");
    } else this.#peer.deliver({ type: "error", reason });
    this.#release(false);
  }

  ended(confirmed: boolean) {
    if (this.#state !== "closing") {
      this.failure("connection");
      return;
    }
    this.#release(confirmed);
  }

  close() {
    if (this.#state === "closing" || this.#state === "closed") return;
    const open = this.#state === "open";
    const end = open ? this.#adapter.finalEvent?.() : undefined;
    this.#state = "closing";
    this.#work.cancel(false);
    clearTimeout(this.#timer);
    clearInterval(this.#heartbeat);
    if (end && this.#socket.readyState === WebSocket.OPEN) {
      this.#timer = setTimeout(() => {
        this.failure("timeout");
      }, 5_000);
      this.#write(end);
    } else this.#release(open && !end && this.#socket.readyState === WebSocket.OPEN);
  }

  #release(confirmed: boolean) {
    if (this.#state === "closed") return;
    this.#state = "closed";
    this.#work.cancel(false);
    clearInterval(this.#heartbeat);
    clearTimeout(this.#timer);
    this.#buffer = [];
    this.#pending = [];
    this.#adapter.dispose?.();
    this.#peer.closed(confirmed);
    this.#socket.terminate();
    this.#finish?.();
  }
}
