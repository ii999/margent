import type { NativeVoiceBridge } from "../../shell.js";
import captureURL from "./capture.ts?worker&url";

const RATE = 24000;

export type AudioRoute = "switching" | "processed" | "direct";
type MissingDevice = "noInput" | "noOutput";

function missingDevice(value: unknown): value is MissingDevice {
  return value === "noInput" || value === "noOutput";
}

export class AudioDeviceUnavailable extends Error {
  constructor(readonly device: MissingDevice) {
    super(device === "noInput" ? "Audio input unavailable" : "Audio output unavailable");
  }
}

interface AudioEvents {
  readonly input: (data: string) => void;
  readonly drained: () => void;
  readonly failed: (device?: MissingDevice) => void;
  readonly route: (route: AudioRoute) => void;
}

export interface VoiceAudio {
  start(): Promise<void>;
  mute(muted: boolean): void;
  play(data: string): void;
  cut(): Promise<number>;
  close(): void;
}

export function createVoiceAudio(id: string, events: AudioEvents): VoiceAudio {
  const native = window.webkit?.messageHandlers?.margentVoice;
  return native ? new AppleAudio(native, id, events) : new WebAudio(events);
}

/** The Apple reader uses its own engine, including on iOS where the reader has a private URL scheme. */
class AppleAudio implements VoiceAudio {
  readonly #bridge: NativeVoiceBridge;
  readonly #id: string;
  readonly #events: AudioEvents;
  #closed = false;
  #sequence = 0;
  constructor(bridge: NativeVoiceBridge, id: string, events: AudioEvents) {
    this.#id = id;
    this.#bridge = bridge;
    this.#events = events;
  }

  async start(): Promise<void> {
    window.margentVoiceInput = (id, kind, data) => {
      if (this.#closed || id !== this.#id) return;
      if (kind === "audio" && typeof data === "string") this.#events.input(data);
      if (kind === "played" && data === this.#sequence) this.#events.drained();
      if (kind === "route" && (data === "processed" || data === "switching" || data === "direct")) {
        this.#events.route(data);
      }
      if (kind === "failed") this.#events.failed(missingDevice(data) ? data : undefined);
    };
    const result = await this.#bridge.postMessage({ id: this.#id, command: "start" });
    if (result === "denied") throw new DOMException("Microphone access denied", "NotAllowedError");
    if (missingDevice(result)) throw new AudioDeviceUnavailable(result);
    if (result !== "ready") throw new Error("Audio device unavailable");
  }

  mute(muted: boolean) {
    void this.#bridge.postMessage({ id: this.#id, command: "mute", muted }).catch(() => {
      this.#events.failed();
    });
  }

  play(data: string) {
    void this.#bridge
      .postMessage({ id: this.#id, command: "play", data, sequence: ++this.#sequence })
      .catch(() => {
        this.#events.failed();
      });
  }

  async cut() {
    this.#sequence++;
    const time = await this.#bridge.postMessage({ id: this.#id, command: "cut" });
    if (typeof time !== "number") throw new Error("Could not stop audio playback");
    return Math.max(0, Math.floor(time));
  }

  close() {
    this.#closed = true;
    delete window.margentVoiceInput;
    void this.#bridge.postMessage({ id: this.#id, command: "stop" }).catch(() => {
      console.warn("Could not release the native voice session");
    });
  }
}

interface BufferedAudio {
  start: number;
  end: number;
}

/** Schedule against the audio clock. Device and network gaps do not count as played speech. */
class WebAudio implements VoiceAudio {
  readonly #events: AudioEvents;
  readonly #queue = new Map<AudioBufferSourceNode, BufferedAudio>();
  #context: AudioContext | undefined;
  #stream: MediaStream | undefined;
  #input: AudioWorkletNode | undefined;
  #closed = false;
  #played = 0;
  #until = 0;

  constructor(events: AudioEvents) {
    this.#events = events;
  }

  async start(): Promise<void> {
    if (
      !window.isSecureContext ||
      !("mediaDevices" in navigator) ||
      !("AudioWorkletNode" in window)
    )
      throw new DOMException("Microphone input requires a secure reader", "NotSupportedError");
    const context = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" });
    this.#context = context;
    const resume = context.resume();
    const capture = navigator.mediaDevices
      .getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      })
      .then((stream) => {
        if (this.#closed) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        this.#stream = stream;
        for (const track of stream.getAudioTracks())
          track.onended = () => {
            this.#events.failed();
          };
      });
    await Promise.all([resume, capture, context.audioWorklet.addModule(captureURL)]);
    if (this.#closed || !this.#stream) return;
    const input = new AudioWorkletNode(context, "margent-microphone", { numberOfOutputs: 0 });
    this.#input = input;
    input.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (!this.#closed) this.#events.input(btoa(String.fromCharCode(...new Uint8Array(data))));
    };
    input.onprocessorerror = () => {
      this.#events.failed();
    };
    context.createMediaStreamSource(this.#stream).connect(input);
  }

  mute(muted: boolean) {
    for (const track of this.#stream?.getAudioTracks() ?? []) track.enabled = !muted;
    this.#input?.port.postMessage(muted);
  }

  play(data: string) {
    const context = this.#context;
    if (!context || this.#closed) return;
    const raw = atob(data);
    const pcm = context.createBuffer(1, raw.length / 2, RATE);
    const channel = pcm.getChannelData(0);
    for (let i = 0; i < channel.length; i++) {
      const sample = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
      channel[i] = ((sample << 16) >> 16) / 32768;
    }
    const node = context.createBufferSource();
    node.buffer = pcm;
    node.connect(context.destination);
    const start = Math.max(context.currentTime, this.#until);
    this.#until = start + pcm.duration;
    this.#queue.set(node, { start, end: this.#until });
    node.onended = () => {
      node.disconnect();
      if (!this.#queue.delete(node)) return;
      this.#played += pcm.duration;
      if (this.#queue.size === 0) this.#events.drained();
    };
    node.start(start);
  }

  cut(): Promise<number> {
    let seconds = this.#played;
    const now = this.#context?.currentTime ?? 0;
    for (const [node, { start, end }] of this.#queue) {
      seconds += Math.max(0, Math.min(now, end) - start);
      node.stop();
      node.disconnect();
    }
    this.#queue.clear();
    this.#until = 0;
    this.#played = 0;
    return Promise.resolve(Math.floor(seconds * 1000));
  }

  close() {
    this.#closed = true;
    void this.cut();
    this.#input?.port.close();
    this.#input?.disconnect();
    for (const track of this.#stream?.getTracks() ?? []) track.stop();
    void this.#context?.close().catch(() => {
      console.warn("Could not close the audio device");
    });
  }
}
