import type { Chapter, SourceVersion } from "@margent/document";
import type { DocumentResponse } from "@margent/protocol";
import { isSourceRemoved } from "../api.js";
import { OfflineError } from "../mobile-cache.js";
import { readingLibrary } from "../reading-library.js";

/** Additional source bodies supply moved sections without inserting an extra chapter into the viewport. */
export interface WindowSource extends SourceVersion {
  readonly visibleIds?: ReadonlySet<string>;
}

/** One version's chapter requests. Reading, previews, and prefetches share requests and a small cache. */
export class ChapterWindow {
  readonly #bodies = new Map<string, Chapter>();
  readonly #requests = new Map<string, Promise<Chapter>>();
  #target: string | undefined;
  #center: string | undefined;
  #order: readonly string[] | undefined;

  #dependencies: ReadonlyMap<string, readonly string[]> = new Map();
  #lastVisible: readonly string[] = [];
  arrange(
    order: readonly string[],
    dependencies: ReadonlyMap<string, readonly string[]> = new Map(),
  ): void {
    if (
      this.#dependencies.size === dependencies.size &&
      [...dependencies].every(([id, sources]) => {
        const previous = this.#dependencies.get(id);
        return sources.length === previous?.length && sources.every((v, i) => v === previous[i]);
      }) &&
      this.#order?.length === order.length &&
      order.every((id, index) => id === this.#order?.[index])
    )
      return;
    this.#order = order;
    this.#dependencies = dependencies;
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
    private readonly publish: (source: WindowSource) => void,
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
          const kept = new Set([id, ...this.#needed(this.#target), ...this.#needed(this.#center)]);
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
      await Promise.all([id, ...(this.#dependencies.get(id) ?? [])].map((key) => this.read(key)));
    } catch (error) {
      if (isSourceRemoved(error) || (this.#active && this.#target === id)) this.failed(id, error);
      return;
    }
    if (!this.#active || this.#target !== id) return;
    this.#center = id;
    this.#publish();
  }

  prefetch(id: string): void {
    for (const neighbor of this.#needed(id)) {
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

  #needed(id: string | undefined): Set<string> {
    const entries = this.#neighbors(id);
    return new Set([...entries, ...entries.flatMap((key) => this.#dependencies.get(key) ?? [])]);
  }
  #publish(): void {
    const visible = this.#neighbors(this.#center).filter(
      (id) =>
        this.#bodies.has(id) &&
        (this.#dependencies.get(id) ?? []).every((source) => this.#bodies.has(source)),
    );
    if (this.#center && !visible.includes(this.#center)) return;
    const needed = new Set([
      ...visible,
      ...visible.flatMap((id) => this.#dependencies.get(id) ?? []),
    ]);
    const chapters = [...needed].flatMap((id) => this.#bodies.get(id) ?? []);
    if (
      this.#lastVisible.length === visible.length &&
      visible.every((id, i) => id === this.#lastVisible[i]) &&
      chapters.length === this.#last.length &&
      chapters.every((entry, i) => entry === this.#last[i])
    )
      return;
    this.#last = chapters;
    this.#lastVisible = visible;
    this.publish({
      id: this.outline.versionId,
      chapters,
      ...(visible.length !== chapters.length && { visibleIds: new Set(visible) }),
    });
  }
}
