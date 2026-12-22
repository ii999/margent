// A 3:2 streaming converter for the 16 kHz Gemini Live Interactions input.
// A windowed low-pass filter suppresses frequencies that would alias above 8 kHz.
// Both fractional positions share the same delay and carry history across native tap boundaries.
const TAPS = 48;
function kernel(fraction: number) {
  const coefficients = new Float64Array(TAPS);
  const cutoff = 7350 / 24000;
  for (let i = 0; i < TAPS; i++) {
    const x = i - (TAPS / 2 - 1) - fraction;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const phase = (2 * Math.PI * i) / (TAPS - 1);
    coefficients[i] = sinc * (0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase));
  }
  const sum = coefficients.reduce((a, b) => a + b, 0);
  return coefficients.map((value) => value / sum);
}
const whole = kernel(0),
  half = kernel(0.5);

export class Microphone16k {
  readonly #history = new Int16Array(TAPS);
  #next = 0;
  #phase = 0;
  reset() {
    this.#history.fill(0);
    this.#next = 0;
    this.#phase = 0;
  }
  convert(pcm: Buffer): Buffer {
    const out = Buffer.allocUnsafe(Math.ceil(pcm.length / 3) * 2);
    let offset = 0;
    for (let i = 0; i < pcm.length; i += 2) {
      this.#history[this.#next] = pcm.readInt16LE(i);
      this.#next = (this.#next + 1) % TAPS;
      this.#phase = (this.#phase + 1) % 3;
      if (this.#phase === 1) continue;
      const coefficients = this.#phase === 2 ? half : whole;
      let sample = 0;
      let index = this.#next;
      for (const weight of coefficients) {
        index = index === 0 ? TAPS - 1 : index - 1;
        sample += weight * (this.#history[index] ?? 0);
      }
      offset = out.writeInt16LE(Math.min(32767, Math.max(-32768, Math.round(sample))), offset);
    }
    return out.subarray(0, offset);
  }
}
