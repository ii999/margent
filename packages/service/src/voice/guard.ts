import { randomUUID } from "node:crypto";
import type { VoiceCommand, VoiceEvent, VoiceFailure, VoiceModel } from "@margent/protocol";
import type { CallUsage } from "../agent/runtime.js";
import { VoiceUsage, type VoiceCharge } from "./usage.js";

const readerTimeout = 15_000;
const idleTimeout = 120_000;
const reminderSeconds = 15 * 60;

/** The desktop owns the deadlines. A provider pong, a connected socket or microphone
 * noise alone cannot renew the reader's permission to keep a call open. */
export class VoiceGuard {
  readonly #deliver: (event: VoiceEvent) => void;
  readonly #end: (reason: VoiceFailure) => void;
  readonly #usage: VoiceUsage;
  readonly #startup: ReturnType<typeof setTimeout>;
  #timer: ReturnType<typeof setInterval> | undefined;
  #started: number | undefined;
  #stopped: number | undefined;
  #lastReader = 0;
  #lastInput = 0;
  #lastActivity = 0;
  #challenge: string | undefined;
  #muted = false;
  #loudSamples = 0;
  #waitingSince: number | undefined;
  #nextTime = reminderSeconds;
  #nextDollar = 1;

  constructor(
    model: VoiceModel,
    deliver: (event: VoiceEvent) => void,
    end: (reason: VoiceFailure) => void,
    write: (charge: VoiceCharge) => void,
  ) {
    this.#deliver = deliver;
    this.#end = end;
    this.#usage = new VoiceUsage(model, write);
    // The reader can time out while the document lookup is still pending.
    this.#startup = setTimeout(() => {
      this.#end("timeout");
    }, 20_000);
    this.#startup.unref();
  }

  observe(event: VoiceEvent) {
    const now = performance.now();
    if (event.type === "ready" && this.#started === undefined) {
      clearTimeout(this.#startup);
      this.#started = this.#lastActivity = this.#lastInput = this.#lastReader = now;
      this.#usage.checkpoint(0);
      this.#timer = setInterval(() => {
        this.#tick();
      }, 1000);
      this.#timer.unref();
    }
    if (
      !this.#muted &&
      (event.type === "speech" ||
        event.type === "transcript" ||
        (event.type === "caption" && event.speaker === "reader" && event.text.trim()))
    ) {
      this.#lastActivity = now;
      this.#loudSamples = 0;
      this.#waitingSince = undefined;
    }
  }

  input(bytes: Buffer) {
    this.#lastInput = performance.now();
    this.#usage.input(bytes.length);
    if (this.#waitingSince !== undefined) return;
    // Only expect recognition after sustained audible input. Silence is governed by idle time.
    let energy = 0;
    const samples = bytes.length / 2;
    for (let i = 0; i < bytes.length; i += 2) energy += bytes.readInt16LE(i) ** 2;
    if (energy > 600 ** 2 * samples) this.#loudSamples += samples;
    else this.#loudSamples = Math.max(0, this.#loudSamples - samples);
    if (this.#loudSamples >= 24_000) this.#waitingSince = this.#lastInput;
  }

  command(event: VoiceCommand) {
    const now = performance.now();
    switch (event.type) {
      case "heartbeat":
        if (event.token === this.#challenge) {
          if (now - this.#lastReader >= readerTimeout) {
            this.#end("connection");
            return;
          }
          this.#lastReader = now;
          this.#challenge = undefined;
        }
        break;
      case "mute":
        this.#muted = event.muted;
        this.#lastInput = this.#lastActivity = now;
        this.#waitingSince = undefined;
        this.#loudSamples = 0;
        break;
      case "interrupt":
      case "cancelWork":
      case "speaker":
        this.#lastActivity = now;
        break;
    }
  }

  record(usage: CallUsage) {
    this.#usage.record(usage);
    this.#remind();
  }

  reading(cost: number) {
    this.#usage.reading(cost);
    this.#remind();
  }

  #seconds() {
    return this.#started === undefined
      ? 0
      : ((this.#stopped ?? performance.now()) - this.#started) / 1000;
  }

  #estimate() {
    const seconds = this.#seconds();
    return { seconds: Math.floor(seconds), cost: this.#usage.total(seconds) };
  }

  #remind() {
    if (this.#started === undefined || this.#stopped !== undefined) return;
    const { seconds, cost } = this.#estimate();
    if (seconds < this.#nextTime && cost < this.#nextDollar) return;
    // A late report can cross several milestones. Announce its total once, even
    // when the provider later revises an estimate downward.
    if (seconds >= this.#nextTime)
      this.#nextTime = (Math.floor(seconds / reminderSeconds) + 1) * reminderSeconds;
    if (cost >= this.#nextDollar) this.#nextDollar = Math.floor(cost) + 1;
    this.#deliver({ type: "reminder", seconds, cost });
  }

  #failure(now: number): VoiceFailure | undefined {
    if (now - this.#lastReader >= readerTimeout) return "connection";
    if (!this.#muted && now - this.#lastInput >= readerTimeout) return "audio";
    if (this.#waitingSince !== undefined && now - this.#waitingSince >= 30_000) return "timeout";
    if (now - this.#lastActivity >= idleTimeout) return "idle";
  }

  #tick() {
    const now = performance.now();
    const reason = this.#failure(now);
    if (reason) {
      this.#end(reason);
      return;
    }
    this.#remind();
    const seconds = this.#seconds();
    this.#usage.checkpoint(seconds);
    if (now - this.#lastReader >= 5000 && !this.#challenge) {
      this.#challenge = randomUUID();
      this.#deliver({ type: "heartbeat", token: this.#challenge, ...this.#estimate() });
    }
  }

  stop() {
    this.#stopped ??= performance.now();
    clearTimeout(this.#startup);
    clearInterval(this.#timer);
  }

  finish(confirmed: boolean) {
    this.stop();
    if (this.#started !== undefined) this.#usage.checkpoint(this.#seconds(), confirmed);
  }
}
