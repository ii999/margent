/** Keep at most a short burst scheduled on the audio device. Preserve speech across
 * network bursts and skip silent lead-in when a duplex stream runs ahead of playback.
 */
export class LivePlayback {
  readonly #write: (pcm: string, level: number) => void;
  readonly #failed: () => void;
  readonly #queue: { pcm: string; level: number }[] = [];
  #until = 0;
  #timer = 0;
  #pending = 0;
  #quietMs = 0;

  constructor(write: (pcm: string, level: number) => void, failed: () => void) {
    this.#write = write;
    this.#failed = failed;
  }

  push(data: string) {
    const bytes = atob(data);
    if (!bytes.length || bytes.length % 2) {
      this.#failed();
      return;
    }
    for (let i = 0; i < bytes.length; i += 1920) {
      const pcm = bytes.slice(i, i + 1920);
      const level = energy(pcm);
      const lead = this.#pending + Math.max(0, this.#until - performance.now());
      // A duplex stream may never stop sending silence or low-level dither.
      // Preserve short pauses but let the hardware drain after speech ends.
      if (level < 0.001) {
        if (lead === 0 || lead > 180 || this.#quietMs >= 120) continue;
        this.#quietMs += pcm.length / 48;
      } else this.#quietMs = 0;
      if (lead > 15_000) {
        this.#failed();
        return;
      }
      this.#queue.push({ pcm, level });
      this.#pending += pcm.length / 48;
    }
    if (!this.#timer) this.#pump();
  }

  #pump() {
    this.#timer = 0;
    const now = performance.now();
    while (this.#queue.length && this.#until - now < 180) {
      const next = this.#queue.shift();
      if (!next) return;
      this.#pending -= next.pcm.length / 48;
      this.#until = Math.max(now, this.#until) + next.pcm.length / 48;
      try {
        this.#write(btoa(next.pcm), next.level);
      } catch {
        this.#failed();
        return;
      }
    }
    if (this.#queue.length)
      this.#timer = window.setTimeout(
        () => {
          this.#pump();
        },
        Math.max(5, this.#until - now - 125),
      );
    else this.#pending = 0;
  }

  get pending() {
    return this.#queue.length > 0;
  }

  clear() {
    window.clearTimeout(this.#timer);
    this.#timer = 0;
    this.#queue.length = 0;
    this.#pending = 0;
    this.#quietMs = 0;
    this.#until = 0;
  }
}

export function energy(bytes: string) {
  let sum = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const sample = ((bytes.charCodeAt(i) | (bytes.charCodeAt(i + 1) << 8)) << 16) >> 16;
    sum += sample * sample;
  }
  return bytes.length ? Math.min(1, Math.sqrt((2 * sum) / bytes.length) / 5000) : 0;
}
