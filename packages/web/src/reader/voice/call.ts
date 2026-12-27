import { voiceProvider, type VoiceModel } from "@margent/protocol";
import { LivePlayback, energy } from "./playback.js";
import type {
  VoiceActivity,
  VoiceCommand,
  VoiceContext,
  VoiceEvent,
  VoiceFailure,
} from "@margent/protocol";
import type { Connection } from "../../connection.js";
import {
  AudioDeviceUnavailable,
  createVoiceAudio,
  type AudioRoute,
  type VoiceAudio,
} from "./audio.js";

export type Phase =
  | "permission"
  | "connecting"
  | "resuming"
  | "listening"
  | "hearing"
  | "thinking"
  | "agent"
  | "turning"
  | "speaking";
export type Failure =
  | VoiceFailure
  | "denied"
  | "unavailable"
  | "noInput"
  | "noOutput"
  | "background"
  | "deviceStart"
  | "deviceTimeout";
export interface VoiceState {
  phase: Phase;
  model: VoiceModel;
  task: boolean;
  muted: boolean;
  speaker: boolean;
  route?: AudioRoute;
  activity?: VoiceActivity | undefined;
  error?: Failure;
  usage?: { seconds: number; cost: number };
  reminder?: Extract<VoiceEvent, { type: "reminder" }>;
  notice?:
    | Extract<VoiceEvent, { type: "notice" }>["reason"]
    | "pageMoved"
    | "boundary"
    | "saved"
    | undefined;
}

export interface VoiceReader {
  connection: Connection;
  sourceId: string;
  versionId: string;
  readerLanguage: string;
  readingSession?: string;
  context(): VoiceContext;
  turn(direction: 1 | -1, signal: AbortSignal): Promise<boolean>;
}

/** Local audio never survives a reconnect. Starting again always takes an explicit user gesture. */
export class VoiceCall {
  readonly #reader: VoiceReader;
  readonly #audio: VoiceAudio;
  readonly #live: LivePlayback | undefined;
  #rest = 0;
  #noticeTimer = 0;
  #lastContext = 0;
  #contextKey = "";
  readonly #id = crypto.randomUUID();
  readonly #release = new AbortController();
  readonly #change: (state: VoiceState) => void;
  readonly #meter: (level: number) => void;
  #state: VoiceState;
  #turn = new AbortController();
  #ready = false;
  #started = false;
  #interrupted = false;
  #waitingForAudio = false;
  #generating = false;
  #item: string | undefined;
  #timeout = 0;

  constructor(
    reader: VoiceReader,
    model: VoiceModel,
    speaker: boolean,
    change: (state: VoiceState) => void,
    meter: (level: number) => void,
  ) {
    this.#reader = reader;
    this.#state = {
      phase: "permission",
      model,
      task: false,
      muted: false,
      speaker,
    };
    this.#change = change;
    this.#meter = meter;
    if (model !== "gpt-realtime-2.1") {
      this.#live = new LivePlayback(
        (pcm, level) => {
          window.clearTimeout(this.#rest);
          this.#item = "live";
          this.#audio.play(pcm);
          this.#meter(level);
          if (level && this.#state.phase !== "speaking") this.#set({ phase: "speaking" });
        },
        () => {
          this.#fail("audio");
        },
      );
    }
    this.#audio = createVoiceAudio(this.#id, {
      input: (data) => {
        if (!this.#ready || this.#state.muted || this.#release.signal.aborted) return;
        if (this.#live && performance.now() - this.#lastContext >= 600) this.syncContext();
        if (this.#state.phase !== "speaking") this.#meter(energy(atob(data)));
        this.#send({ type: "audio", data });
      },
      failed: (device) => {
        this.#fail(device ?? "audio");
      },
      route: (route) => {
        if (route === "switching") this.#meter(0);
        this.#set({ route });
      },
      drained: () => {
        if (this.#live) {
          if (this.#live.pending) return;
          window.clearTimeout(this.#rest);
          this.#rest = window.setTimeout(() => {
            if (this.#state.phase === "speaking") this.#idle();
          }, 150);
          return;
        }
        this.#waitingForAudio = false;
        if (!this.#generating && this.#item) this.#idle();
      },
    });
  }

  start(onMicrophoneReady: () => void): void {
    const { connection, sourceId, versionId, readerLanguage, readingSession } = this.#reader;
    this.#change(this.#state);
    if (connection.state !== "connected") {
      this.#fail("connection");
      return;
    }
    const { signal } = this.#release;
    const unlisten = connection.onMessage((message) => {
      if (
        message.type === "voice" &&
        message.sessionId === this.#id &&
        message.sourceId === sourceId
      )
        this.#event(message.event);
      if (
        (message.type === "sourceRemoved" || message.type === "sourceUpdated") &&
        message.sourceId === sourceId
      )
        this.#fail("document");
    });
    const unwatch = connection.onState((state) => {
      if (state !== "connected") this.#fail("connection");
    });
    signal.addEventListener(
      "abort",
      () => {
        unlisten();
        unwatch();
      },
      { once: true },
    );
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) this.#fail("background");
      },
      { signal },
    );
    window.addEventListener(
      "pagehide",
      () => {
        this.#fail("background");
      },
      { signal },
    );
    // A browser can leave getUserMedia pending even after it reports permission as granted.
    this.#timeout = window.setTimeout(() => {
      this.#fail("deviceTimeout");
    }, 45_000);
    void this.#audio
      .start()
      .then(() => {
        if (signal.aborted) return;
        window.clearTimeout(this.#timeout);
        onMicrophoneReady();
        this.#set({ phase: "connecting" });
        this.#started = true;
        this.#timeout = window.setTimeout(() => {
          this.#fail("timeout");
        }, 20_000);
        this.#send({
          type: "start",
          model: this.#state.model,
          consent: voiceProvider(this.#state.model),
          speaker: this.#state.speaker,
          versionId,
          readerLanguage,
          ...(readingSession && { readingSession }),
          context: this.#reader.context(),
        });
      })
      .catch((error: unknown) => {
        if (error instanceof AudioDeviceUnavailable) {
          this.#fail(error.device);
          return;
        }
        const name = error instanceof DOMException ? error.name : undefined;
        this.#fail(
          name === "NotAllowedError"
            ? "denied"
            : name === "NotSupportedError" || name === "NotFoundError"
              ? "unavailable"
              : "deviceStart",
        );
      });
  }

  close() {
    if (this.#release.signal.aborted) return;
    this.#release.abort();
    this.#turn.abort();
    window.clearTimeout(this.#timeout);
    window.clearTimeout(this.#rest);
    window.clearTimeout(this.#noticeTimer);
    this.#live?.clear();
    this.#audio.close();
    this.#meter(0);
    if (this.#started)
      this.#reader.connection.send({
        type: "voice",
        sessionId: this.#id,
        sourceId: this.#reader.sourceId,
        event: { type: "stop" },
      });
  }

  syncContext() {
    if (!this.#ready) return;
    this.#lastContext = performance.now();
    const context = this.#reader.context();
    const key = JSON.stringify(context);
    if (key === this.#contextKey) return;
    this.#contextKey = key;
    this.#send({ type: "context", context });
  }

  toggleMic() {
    if (!this.#ready || this.#release.signal.aborted) return;
    const muted = !this.#state.muted;
    this.#set({ muted });
    this.#audio.mute(muted);
    this.#meter(0);
    this.#send({ type: "mute", muted });
  }

  setSpeaker(speaker: boolean) {
    if (this.#release.signal.aborted || this.#state.speaker === speaker) return;
    this.#set({ speaker });
    if (this.#started) this.#send({ type: "speaker", enabled: this.#state.speaker });
    if (!this.#state.speaker) {
      this.#cut(true);
      if (!this.#generating && this.#state.phase === "speaking") this.#idle();
    }
  }

  interrupt() {
    if (this.#interrupted || !this.#ready) return;
    if (this.#live) {
      this.#idle();
      this.#send({ type: "interrupt" });
      return;
    }
    this.#interrupted = true;
    this.#turn.abort();
    this.#cut(true);
    this.#send({ type: "interrupt" });
    this.#set({ phase: "listening" });
  }

  cancelWork() {
    if (!this.#state.task) return;
    this.#turn.abort();
    this.#turn = new AbortController();
    this.#send({ type: "cancelWork" });
  }

  #watchService() {
    window.clearTimeout(this.#timeout);
    this.#timeout = window.setTimeout(() => {
      this.#fail("connection");
    }, 20_000);
  }

  #fail(error: Failure) {
    if (this.#release.signal.aborted) return;
    this.close();
    this.#change({ ...this.#state, error });
  }

  #set(changes: Partial<VoiceState>) {
    if (this.#release.signal.aborted) return;
    this.#state = { ...this.#state, ...changes };
    this.#change(this.#state);
  }

  #send(event: VoiceCommand) {
    if (this.#release.signal.aborted) return;
    const { connection, sourceId } = this.#reader;
    if (!connection.send({ type: "voice", sessionId: this.#id, sourceId, event }))
      this.#fail("connection");
  }

  #cut(truncate: boolean) {
    this.#live?.clear();
    window.clearTimeout(this.#rest);
    const itemId = this.#item;
    this.#item = undefined;
    this.#waitingForAudio = false;
    this.#meter(0);
    if (!itemId) return;
    void this.#audio
      .cut()
      .then((milliseconds) => {
        if (truncate && !this.#live) this.#send({ type: "played", itemId, milliseconds });
      })
      .catch(() => {
        this.#fail("audio");
      });
  }

  #idle() {
    this.#cut(false);
    this.#set({ phase: "listening" });
  }

  #notice(notice: NonNullable<VoiceState["notice"]>) {
    window.clearTimeout(this.#noticeTimer);
    this.#set({ notice });
    const brief = notice === "saved" || notice === "cancelled" || notice === "pageMoved";
    this.#noticeTimer = window.setTimeout(
      () => {
        this.#set({ notice: undefined });
      },
      brief ? 1600 : 6000,
    );
  }

  #event(event: VoiceEvent) {
    if (this.#release.signal.aborted) return;
    if (event.type === "error") {
      this.#fail(event.reason);
      return;
    }
    if (event.type === "ready") {
      this.#watchService();
      this.#ready = true;
      this.#set({ phase: "listening" });
      return;
    }
    if (event.type === "heartbeat") {
      this.#watchService();
      this.#send({ type: "heartbeat", token: event.token });
      this.#set({ usage: { seconds: event.seconds, cost: event.cost } });
      return;
    }
    if (event.type === "reminder") {
      this.#set({ reminder: event, usage: event });
      return;
    }
    if (event.type === "resuming") {
      this.#set({ phase: "resuming" });
      return;
    }
    if (event.type === "interrupted" || event.type === "speech") {
      this.#interrupted = false;
      this.#turn.abort();
      this.#turn = new AbortController();
      this.#cut(true);
      this.#generating = event.type === "speech";
      if (event.type === "speech") {
        this.#send({ type: "context", context: this.#reader.context() });
        this.#set({ phase: "hearing", activity: undefined, notice: undefined });
      } else this.#idle();
      return;
    }
    if (this.#interrupted) return;
    switch (event.type) {
      case "caption":
        // A speech fragment can refresh the reading position. Keep its text out of the view.
        if (event.speaker === "reader" && !this.#state.muted && event.text) {
          if (performance.now() - this.#lastContext > 120) this.syncContext();
          if (this.#state.notice) this.#set({ notice: undefined });
        }
        break;
      case "work":
        this.#set({ task: event.active });
        break;
      case "cut":
        this.#idle();
        break;
      case "notice":
        this.#notice(event.reason);
        break;
      case "missed":
        this.#generating = false;
        this.#set({ phase: "listening" });
        this.#notice("missed");
        break;
      case "thinking":
        this.#set({ phase: "thinking" });
        break;
      case "agent":
        this.#set({
          ...(this.#live ? { task: true } : { phase: "agent" }),
          activity: undefined,
          notice: undefined,
        });
        break;
      case "activity":
        this.#set({ activity: event.activity });
        break;
      case "result":
        if (!this.#live) this.#set({ phase: "thinking" });
        if (!this.#state.speaker) this.#notice("saved");
        break;
      case "turn": {
        if (!this.#live) this.#set({ phase: "turning" });
        const signal = this.#turn.signal;
        void this.#reader
          .turn(event.direction, signal)
          .then((moved) => {
            if (!signal.aborted) {
              this.#notice(moved ? "pageMoved" : "boundary");
              this.#send({ type: "turned", token: event.token, moved });
              if (this.#live) this.syncContext();
            }
          })
          .catch(() => {
            if (!signal.aborted) this.#fail("tool");
          });
        break;
      }
      case "audio":
        if (this.#state.speaker) {
          try {
            if (this.#live && event.itemId === "live") {
              this.#live.push(event.data);
              return;
            }
            this.#item = event.itemId;
            this.#waitingForAudio = true;
            if (this.#state.phase !== "speaking") this.#set({ phase: "speaking" });
            this.#audio.play(event.data);
            this.#meter(energy(atob(event.data)));
          } catch {
            this.#fail("audio");
          }
        }
        break;
      case "transcript":
      case "answer":
        break;
      case "done":
        this.#generating = false;
        if (!this.#waitingForAudio) this.#idle();
        break;
    }
  }
}
