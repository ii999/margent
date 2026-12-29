import { blockText, type Chapter, type PatchLayer } from "@margent/document";
import {
  assetPath,
  fetchedPath,
  foldSearchText,
  readingMatches,
  searchableItems,
  searchLeaves,
  type DocumentResponse,
  type LayerSnapshot,
  type LibraryResponse,
  type ReadingSearchRequest,
  type ReadingSearchResponse,
  type SearchPassage,
  type SourceSummary,
} from "@margent/protocol";
import { call, isSourceRemoved, ServiceError } from "./api.js";
import {
  cacheRead,
  cacheWrite,
  discardBook,
  isOffline,
  mobileCache,
  OfflineError,
} from "./mobile-cache.js";
import { readingPositions } from "./reader/reading-positions.js";

interface SavedBook {
  versionId: string;
  first: string;
  complete: boolean;
}
interface Shelf extends LibraryResponse {
  books: Record<string, SavedBook>;
}

function bookKey(sourceId: string, versionId: string): string {
  return sourceId + "/" + versionId;
}

function chapterKey(outline: DocumentResponse, index: number): string {
  return bookKey(outline.source.id, outline.versionId) + "/chapter-" + String(index);
}

function temporaryFailure(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    error instanceof OfflineError ||
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof ServiceError && error.status >= 500)
  );
}

function cacheImage(path: string): Promise<void> {
  // Native resource handling preserves the image bytes and the original security headers.
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.fetchPriority = "low";
    image.onload = () => {
      resolve();
    };
    image.onerror = () => {
      reject(new Error("Could not save a book image."));
    };
    image.src = path;
  });
}

/** Keep opened books and warm the first few recent additions without mirroring a large desktop. */
const RECENT_BOOKS = 5;

class ReadingLibrary {
  #sources: SourceSummary[] = [];
  readonly #books = new Map<string, SavedBook>();
  readonly #uncachedOutlines = new WeakSet<DocumentResponse>();
  readonly #ready = this.#restore();
  #revision = 0;
  readonly #versions = new Map<string, string>();
  readonly #incomplete = new Set<string>();
  readonly #removed = new Set<string>();
  readonly #chapters = new Map<string, Promise<Chapter>>();
  readonly #documents = new Map<string, Promise<DocumentResponse | null>>();
  readonly #queue = new Map<string, SourceSummary>();
  #running = false;
  #live = false;
  #requests = new AbortController();
  #active: string | undefined;

  async #restore() {
    const shelf = await cacheRead<Shelf>("library");
    if (!shelf) return;
    this.#sources = shelf.sources;
    for (const [id, book] of Object.entries(shelf.books)) this.#books.set(id, book);
  }

  #saveShelf() {
    return cacheWrite("library", {
      sources: this.#sources,
      books: Object.fromEntries(this.#books),
    } satisfies Shelf);
  }

  hasBook(sourceId: string): boolean {
    return this.#books.has(sourceId);
  }

  /** A synchronizing folder can be absent from the shelf and return 404. Only a removal
   * record (410) or event authorizes discarding a saved book and its pending position. */
  async #checkMissing(source: SourceSummary): Promise<boolean> {
    try {
      await call("versions", { sourceId: source.id }, null, this.#requests.signal);
    } catch (error) {
      if (isSourceRemoved(error)) return false;
      if (!(error instanceof ServiceError && error.status === 404) && !isOffline())
        console.warn("Could not confirm removal. Keeping the saved book", error);
    }
    return true;
  }

  async library(): Promise<LibraryResponse | null> {
    if (!mobileCache) return call("library", {}, null);
    await this.#ready;
    if (isOffline()) return { sources: this.#sources };
    const revision = ++this.#revision;
    try {
      const result = await call("library", {}, null, this.#requests.signal);
      if (!result || revision !== this.#revision) return result;
      const current = new Set(result.sources.map((s) => s.id));
      const missing = this.#sources.filter((source) => !current.has(source.id));
      const saved = missing.filter((source) => this.#books.has(source.id));
      const keep = await Promise.all(saved.map((source) => this.#checkMissing(source)));
      if (revision !== this.#revision) return { sources: this.#sources };
      for (const source of missing) {
        this.#queue.delete(source.id);
        this.#versions.delete(source.id);
        if (!this.#books.has(source.id)) void discardBook(source.id);
      }
      for (const [index, source] of saved.entries()) {
        if (!keep[index]) this.#forget(source.id);
      }
      this.#sources = [...result.sources, ...saved.filter((_, index) => keep[index])];
      void this.#saveShelf();
      // A copy saved on this device stays readable while the computer cannot read its own.
      const unreadable = result.unreadable?.filter(({ id }) => !this.#books.has(id)) ?? [];
      const recent = [...result.sources]
        .sort((a, b) => b.importedAt - a.importedAt)
        .slice(0, RECENT_BOOKS);
      for (const source of result.sources) {
        this.#versions.set(source.id, source.versionId);
        const saved = this.#books.get(source.id);
        if (saved && (saved.versionId !== source.versionId || !saved.complete))
          this.#queue.set(source.id, source);
      }
      for (const source of recent) this.#queue.set(source.id, source);
      void this.#warm();
      return { sources: this.#sources, ...(unreadable.length === 0 ? {} : { unreadable }) };
    } catch (error) {
      if (!temporaryFailure(error) || !this.#sources.length) throw error;
      console.warn("Showing the saved library while the computer is unavailable", error);
      return { sources: this.#sources };
    }
  }

  #forget(sourceId: string) {
    this.#removed.add(sourceId);
    this.#queue.delete(sourceId);
    this.#versions.delete(sourceId);
    this.#books.delete(sourceId);
    this.#sources = this.#sources.filter((s) => s.id !== sourceId);
    void readingPositions.forget(sourceId);
    void discardBook(sourceId);
  }

  async remove(sourceId: string) {
    if (!mobileCache) return;
    await this.#ready;
    ++this.#revision;
    this.#forget(sourceId);
    await this.#saveShelf();
  }

  setActive(sourceId: string | undefined) {
    this.#active = sourceId;
  }

  connected(live: boolean) {
    if (!mobileCache) return;
    this.#live = live;
    if (!live) {
      this.#requests.abort();
      this.#requests = new AbortController();
      return;
    }
    void readingPositions.resume();
    // The shelf screen refreshes itself on hello. A reader restored directly also needs
    // to reconcile removals that happened while the computer was out of reach.
    if (this.#active)
      void this.library().catch((error: unknown) => {
        console.warn("Could not refresh the saved library", error);
      });
  }

  async document(sourceId: string, versionId?: string): Promise<DocumentResponse | null> {
    if (versionId !== undefined) {
      const key = bookKey(sourceId, versionId) + "/outline";
      if (isOffline()) {
        const outline = await cacheRead<DocumentResponse>(key);
        if (!outline) throw new OfflineError();
        return outline;
      }
      const outline = await call(
        "versionDocument",
        { sourceId, versionId },
        null,
        this.#requests.signal,
      );
      if (mobileCache && outline && !this.#removed.has(sourceId)) await this.#saveOutline(outline);
      return outline;
    }
    if (!mobileCache) return call("document", { sourceId }, null);
    await this.#ready;
    if (!isOffline()) {
      try {
        const result = await this.#loadOutline(sourceId);
        if (result && !this.#removed.has(sourceId)) {
          this.#queue.set(sourceId, result.source);
          void this.#warm();
        }
        return result;
      } catch (error) {
        if (isSourceRemoved(error)) await this.remove(sourceId);
        const missing = error instanceof ServiceError && error.status === 404;
        if ((!missing && !temporaryFailure(error)) || !this.#books.has(sourceId)) throw error;
        console.warn("Opening the saved book while the desktop copy is unavailable", error);
      }
    }
    const saved = this.#books.get(sourceId);
    if (!saved) throw new OfflineError();
    const outline = await cacheRead<DocumentResponse>(
      bookKey(sourceId, saved.versionId) + "/outline",
    );
    if (!outline) throw new OfflineError();
    const result = await readingPositions.apply(outline, true);
    if (saved.complete || result.position?.chapterId === saved.first) return result;
    const index = result.chapters.findIndex((c) => c.id === result.position?.chapterId);
    if (index >= 0 && (await cacheRead<Chapter>(chapterKey(result, index)))) return result;
    const blockId = result.chapters.find((c) => c.id === saved.first)?.blockIds[0];
    return blockId
      ? { ...result, position: { chapterId: saved.first, blockId, offset: 0 } }
      : result;
  }

  async #saveOutline(outline: DocumentResponse) {
    const key = bookKey(outline.source.id, outline.versionId);
    if (!(await cacheWrite(key + "/outline", outline))) this.#uncachedOutlines.add(outline);
  }

  #loadOutline(sourceId: string): Promise<DocumentResponse | null> {
    const pending = this.#documents.get(sourceId);
    if (pending) return pending;
    const load = call("document", { sourceId }, null, this.#requests.signal)
      .then(async (result) => {
        if (!result || this.#removed.has(sourceId)) return result;
        const outline = await readingPositions.apply(result, false);
        if (this.#removed.has(sourceId)) throw new ServiceError(410, "sourceRemoved");
        this.#versions.set(sourceId, outline.versionId);
        await this.#saveOutline(outline);
        return outline;
      })
      .finally(() => this.#documents.delete(sourceId));
    this.#documents.set(sourceId, load);
    return load;
  }

  chapter(outline: DocumentResponse, chapterId: string, earlier: boolean): Promise<Chapter> {
    const sourceId = outline.source.id;
    const versionId = outline.versionId;
    const index = outline.chapters.findIndex((c) => c.id === chapterId);
    const key = chapterKey(outline, index);
    if (index < 0) return Promise.reject(new Error("The chapter is outside this document."));
    if (mobileCache) {
      const pending = this.#chapters.get(key);
      if (pending) return pending;
    }
    const load = async () => {
      if (mobileCache) {
        const saved = await cacheRead<Chapter>(key);
        if (saved?.id === chapterId) return saved;
      }
      const request = earlier
        ? call("versionChapter", { sourceId, chapterId, versionId }, null, this.#requests.signal)
        : call("chapter", { sourceId, chapterId }, null, this.#requests.signal);
      const result = await request.catch((error: unknown) => {
        if (isOffline() && temporaryFailure(error)) throw new OfflineError();
        throw error;
      });
      if (result?.versionId !== versionId || result.chapter.id !== chapterId)
        throw new Error("The requested chapter belongs to a different source version.");
      if (
        mobileCache &&
        !this.#uncachedOutlines.has(outline) &&
        !this.#removed.has(sourceId) &&
        (earlier || this.#versions.get(sourceId) === versionId)
      ) {
        if (!(await cacheWrite(key, result.chapter))) {
          this.#incomplete.add(bookKey(sourceId, versionId));
        } else if (
          !earlier &&
          !this.#books.get(sourceId) &&
          this.#versions.get(sourceId) === versionId
        ) {
          await this.#publish(outline.source, { versionId, first: chapterId, complete: false });
        }
      }
      return result.chapter;
    };
    if (!mobileCache) return load();
    const request = load().finally(() => this.#chapters.delete(key));
    this.#chapters.set(key, request);
    return request;
  }

  /** A partial first download is readable. A replacement edition takes over only once
   * its chapters have been saved, so an interruption cannot displace a complete copy. */
  async #publish(source: SourceSummary, book: SavedBook) {
    const previous = this.#books.get(source.id);
    this.#books.set(source.id, book);
    if (!this.#sources.some((s) => s.id === source.id)) this.#sources = [...this.#sources, source];
    const saved = await this.#saveShelf();
    if (!saved && this.#books.get(source.id) === book) {
      if (previous) this.#books.set(source.id, previous);
      else this.#books.delete(source.id);
    }
    if (saved && previous && previous.versionId !== book.versionId) {
      void discardBook(bookKey(source.id, previous.versionId));
    }
  }

  saveLayer(snapshot: LayerSnapshot) {
    if (!mobileCache || this.#removed.has(snapshot.sourceId)) return;
    void cacheWrite(bookKey(snapshot.sourceId, snapshot.versionId) + "/layer", snapshot.layer);
  }

  async earlierLayer(sourceId: string, versionId: string) {
    if (isOffline()) return this.layer(sourceId, versionId);
    const response = await call(
      "versionLayer",
      { sourceId, versionId },
      null,
      this.#requests.signal,
    );
    if (response && !this.#removed.has(sourceId)) {
      await cacheWrite(bookKey(sourceId, versionId) + "/layer", response.layer);
    }
    return response?.layer;
  }

  layer(sourceId: string, versionId: string) {
    return cacheRead<PatchLayer>(bookKey(sourceId, versionId) + "/layer");
  }

  async #warm() {
    if (this.#running || !this.#live) return;
    this.#running = true;
    try {
      while (this.#queue.size && !isOffline()) {
        const source = this.#queue.get(this.#active ?? "") ?? this.#queue.values().next().value;
        if (!source) break;
        this.#queue.delete(source.id);
        try {
          await this.#download(source);
        } catch (error) {
          if (isSourceRemoved(error)) await this.remove(source.id);
          else if (!isOffline())
            console.warn("A book could not finish caching on this device", error);
        }
      }
    } finally {
      this.#running = false;
    }
  }

  async #download(source: SourceSummary) {
    const { id: sourceId, versionId } = source;
    const key = bookKey(sourceId, versionId);
    const saved = this.#books.get(sourceId);
    const current = () => this.#live && this.#versions.get(sourceId) === versionId;
    if (!current()) return;
    if (sourceId !== this.#active) {
      try {
        const response = await call(
          "versionLayer",
          { sourceId, versionId },
          null,
          this.#requests.signal,
        );
        if (response && current() && sourceId !== this.#active)
          await cacheWrite(key + "/layer", response.layer);
      } catch (error) {
        if (isSourceRemoved(error) || isOffline()) throw error;
        console.warn("Could not refresh saved annotations", error);
      }
    }
    if (saved?.versionId === versionId && saved.complete) return;
    this.#incomplete.delete(key);
    // The current-document route also opens conversation records. Background downloads
    // need only the immutable edition, without the side effects of opening a reader.
    const outline =
      (await cacheRead<DocumentResponse>(key + "/outline")) ??
      (await (this.#active === sourceId
        ? this.#loadOutline(sourceId)
        : this.document(sourceId, versionId)));
    if (outline?.versionId !== versionId || !current() || this.#uncachedOutlines.has(outline))
      return;
    let complete = true;
    const images = new Set<string>();
    if (source.cover) images.add(assetPath(sourceId, versionId, source.cover));
    const start = Math.max(
      0,
      outline.chapters.findIndex((c) => c.id === outline.position?.chapterId),
    );
    for (const entry of [...outline.chapters.slice(start), ...outline.chapters.slice(0, start)]) {
      if (!current()) return;
      if (this.#active && sourceId !== this.#active && this.#queue.has(this.#active)) {
        this.#queue.set(sourceId, source);
        return;
      }
      try {
        const chapter = await this.chapter(outline, entry.id, false);
        if (this.#incomplete.has(key)) return;
        for (const block of searchLeaves(chapter.blocks)) {
          if (block.type === "figure" && block.asset && !block.blocked)
            images.add(
              block.fetchedFrom
                ? fetchedPath(sourceId, block.asset)
                : assetPath(sourceId, versionId, block.asset),
            );
        }
      } catch (error) {
        if (isSourceRemoved(error) || isOffline()) throw error;
        console.warn("Could not cache a chapter", error);
        complete = false;
      }
    }
    for (const path of images) {
      if (!current()) return;
      try {
        await cacheImage(path);
      } catch (error) {
        console.warn("Could not cache a book image", error);
        complete = false;
      }
    }
    const first = outline.chapters[start]?.id;
    if (first && current() && complete && !this.#incomplete.has(key)) {
      await this.#publish(source, { versionId, first, complete: true });
    }
  }

  async search(
    request: ReadingSearchRequest,
    signal: AbortSignal,
  ): Promise<ReadingSearchResponse | null> {
    if (!isOffline()) return call("searchReading", {}, request, signal);
    await this.#ready;
    const phrase = foldSearchText(request.query.trim());
    const offset = request.offset ?? 0;
    const limit = request.limit ?? 40;
    const results: ReadingSearchResponse["results"] = [];
    let seen = 0;
    for (const source of this.#sources) {
      if (request.sourceId && request.sourceId !== source.id) continue;
      const versionId = request.versionId ?? this.#books.get(source.id)?.versionId;
      if (!versionId) continue;
      const outline = await cacheRead<DocumentResponse>(bookKey(source.id, versionId) + "/outline");
      if (!outline) continue;
      const layer = await this.layer(source.id, versionId);
      for (const [index, entry] of outline.chapters.entries()) {
        signal.throwIfAborted();
        const chapter = await cacheRead<Chapter>(chapterKey(outline, index));
        if (!chapter) continue;
        const passages = new Map<string, SearchPassage>();
        for (const block of searchLeaves(chapter.blocks)) {
          passages.set(block.id, {
            chapterId: entry.id,
            chapterTitle: entry.title,
            text: blockText(block),
          });
        }
        const patches = layer?.patches.filter((p) => passages.has(p.anchor.blockId)) ?? [];
        const items = searchableItems(passages, patches);
        for (const hit of readingMatches(
          { sourceId: source.id, sourceTitle: source.title, versionId },
          items,
          phrase,
        )) {
          if (seen++ < offset) continue;
          if (results.length === limit) return { results, nextOffset: offset + limit };
          results.push(hit);
        }
      }
    }
    return { results, nextOffset: null };
  }
}

export const readingLibrary = new ReadingLibrary();
