import type { Chapter, SourceVersion } from "@margent/document";
import type { DocumentResponse } from "@margent/protocol";
import { isSourceRemoved } from "../api.js";
import { OfflineError } from "../mobile-cache.js";
import { readingLibrary } from "../reading-library.js";

/** One version's chapter requests. Reading, previews, and prefetches share requests and a small cache. */
export class ChapterWindow {
  readonly #bodies = new Map<string, Chapter>();
  readonly #requests = new Map<string, Promise<Chapter>>();
  #target: string | undefined;
  #center: string | undefined;
  #order: readonly string[] | undefined;

  arrange(order: readonly string[]): void {
    if (
      this.#order?.length === order.length &&
      order.every((id, index) => id === this.#order?.[index])
    )
      return;
    this.#order = order;
    if (this.#center) {
      this.#publish();
      this.prefetch(this.#center);
    }
  }
  #last: readonly Chapter[] = [];
  #active = true;

  constructor(
    readonly outline: DocumentResponse,
    private readonly earlier: boolean,
    private readonly publish: (source: SourceVersion) => void,
    private readonly failed: (chapterId: string, error: unknown) => void,
    private readonly received: (chapterId: string) => void,
  ) {}

  close(): void {
    this.#active = false;
  }

  /** Read-only previews can consult a chapter without moving the document window. */
  read(id: string): Promise<Chapter> {
    const cached = this.#bodies.get(id);
    if (cached !== undefined) {
      this.#bodies.delete(id);
      this.#bodies.set(id, cached);
      return Promise.resolve(cached);
    }
    const pending = this.#requests.get(id);
    if (pending !== undefined) return pending;
    const request = readingLibrary
      .chapter(this.outline, id, this.earlier)
      .then((chapter) => {
        this.#bodies.set(id, chapter);
        if (this.#active) this.received(id);
        if (this.#bodies.size > 8) {
          const kept = new Set([id, this.#target, ...this.#neighbors(this.#center)]);
          const oldest = [...this.#bodies.keys()].find((key) => !kept.has(key));
          if (oldest !== undefined) this.#bodies.delete(oldest);
        }
        return chapter;
      })
      .finally(() => this.#requests.delete(id));
    this.#requests.set(id, request);
    return request;
  }

  async focus(id: string): Promise<void> {
    this.#target = id;
    try {
      await this.read(id);
    } catch (error) {
      if (isSourceRemoved(error) || (this.#active && this.#target === id)) this.failed(id, error);
      return;
    }
    if (!this.#active || this.#target !== id) return;
    this.#center = id;
    this.#publish();
  }

  prefetch(id: string): void {
    for (const neighbor of this.#neighbors(id)) {
      if (neighbor === id || this.#bodies.has(neighbor)) continue;
      void this.read(neighbor).then(
        () => {
          if (this.#active && this.#center === id) this.#publish();
        },
        (error: unknown) => {
          if (
            isSourceRemoved(error) ||
            (this.#active && this.#target === id && !(error instanceof OfflineError))
          )
            this.failed(neighbor, error);
        },
      );
    }
  }

  #neighbors(id: string | undefined): string[] {
    const order = this.#order ?? this.outline.chapters.map((chapter) => chapter.id);
    const index = id === undefined ? -1 : order.indexOf(id);
    if (index < 0) return [];
    return order.slice(Math.max(0, index - 1), index + 2);
  }

  #publish(): void {
    const chapters = this.#neighbors(this.#center).flatMap((id) => this.#bodies.get(id) ?? []);
    if (
      chapters.length === this.#last.length &&
      chapters.every((entry, i) => entry === this.#last[i])
    )
      return;
    this.#last = chapters;
    this.publish({ id: this.outline.versionId, chapters });
  }
}
