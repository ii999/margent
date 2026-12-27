import { randomUUID } from "node:crypto";
import { voiceProvider, type VoiceModel } from "@margent/protocol";
import type { CallUsage } from "../agent/runtime.js";
import type { UsageRecord } from "../library/storage.js";

export type VoiceCharge = CallUsage & Pick<UsageRecord, "voice">;

export function durationCost(model: VoiceModel, seconds: number) {
  switch (model) {
    case "gpt-live-1.2":
      return (seconds * 0.05) / 60;
    case "gemini-live-duplex-1":
      return (seconds * 0.09) / 60;
    default:
      return 0;
  }
}

/** Keep one running total for each Live call. Realtime transcriptions and responses
 * are independent charges and retain their individual model names. */
export class VoiceUsage {
  readonly #id = randomUUID();
  readonly #model: VoiceModel;
  readonly #write: (usage: VoiceCharge) => void;
  #reported: CallUsage;
  #hasReport = false;
  #inputBytes = 0;
  #reading = 0;
  #lastWrite = -Infinity;

  constructor(model: VoiceModel, write: (usage: VoiceCharge) => void) {
    this.#model = model;
    this.#write = write;
    this.#reported = {
      model,
      provider: voiceProvider(model),
      cost: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    };
  }

  reading(cost: number) {
    this.#reading += cost;
  }

  input(bytes: number) {
    if (this.#model === "gemini-live-1") this.#inputBytes += bytes;
  }

  record(usage: CallUsage) {
    this.#hasReport = true;
    this.#inputBytes = 0;
    if (this.#model === "gpt-live-1.2" || this.#model === "gemini-live-duplex-1") {
      this.#reported = usage;
      return;
    }
    if (this.#model === "gpt-realtime-2.1") this.#write(usage);
    const total = this.#reported;
    this.#reported = {
      ...total,
      input: total.input + usage.input,
      output: total.output + usage.output,
      cacheRead: total.cacheRead + usage.cacheRead,
      cacheWrite: total.cacheWrite + usage.cacheWrite,
      cost: total.cost + usage.cost,
    };
  }

  #estimate(seconds: number) {
    // Gemini Live reports per turn. Until the next report, count the raw 24 kHz
    // mono PCM input at the published audio input rate. History and output can cost more.
    const input = (this.#inputBytes / 48_000 / 60) * 0.005;
    return Math.max(this.#reported.cost + input, durationCost(this.#model, seconds));
  }

  total(seconds: number) {
    return this.#reading + this.#estimate(seconds);
  }

  checkpoint(seconds: number, final?: boolean) {
    if (this.#model === "gpt-realtime-2.1") return;
    if (final === undefined && seconds - this.#lastWrite < 15) return;
    this.#lastWrite = seconds;
    const confirmed = final === true && this.#hasReport && this.#inputBytes === 0;
    this.#write({
      ...this.#reported,
      cost: confirmed ? this.#reported.cost : this.#estimate(seconds),
      voice: { id: this.#id, incomplete: !confirmed },
    });
  }
}
