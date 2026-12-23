// This module runs on the audio rendering thread. It never posts a partial frame after mute.
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class Microphone extends AudioWorkletProcessor {
  #frame = new DataView(new ArrayBuffer(1920));
  #offset = 0;
  #muted = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<boolean>) => {
      this.#offset = 0;
      this.#muted = data;
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (!channel || this.#muted) return true;
    for (const sample of channel) {
      this.#frame.setInt16(
        this.#offset,
        Math.max(-32768, Math.min(32767, Math.round(sample * 32768))),
        true,
      );
      this.#offset += 2;
      if (this.#offset === this.#frame.byteLength) {
        const bytes = this.#frame.buffer;
        this.port.postMessage(bytes, [bytes]);
        this.#frame = new DataView(new ArrayBuffer(1920));
        this.#offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("margent-microphone", Microphone);
