import { blockText, type SourceVersion } from "@margent/document";
import {
  annotationText,
  foldSearchText,
  readingMatches,
  searchableItems,
  searchLeaves,
  type SearchPassage,
} from "@margent/protocol";
import type {
  ReadingSearchHit,
  ReadingSearchRequest,
  ReadingSearchResponse,
} from "@margent/protocol";
import type { Library } from "./library/library.js";
import { DiagnosticError, describeError } from "./diagnostics.js";
import type { Installation } from "./library/installation.js";
import { BLOCKS_PER_GROUP, ReadingSearchIndex } from "./reading-search-index.js";

interface Passage extends SearchPassage {
  readonly group: number;
}

interface SourceIndex {
  readonly passages: ReadonlyMap<string, Passage>;
  readonly size: number;
}

// Keep the plain text of recently searched immutable versions. Rich document trees and editable
// notes are not retained by this cache. Size includes an allowance for each index entry.
const CACHE_SIZE = 32 * 1024 * 1024;
const DEFAULT_PAGE_SIZE = 40;

function indexSource(source: SourceVersion): SourceIndex {
  const passages = new Map<string, Passage>();
  let size = 0;
  for (const chapter of source.chapters) {
    for (const block of searchLeaves(chapter.blocks)) {
      const text = blockText(block);
      const group = Math.floor(passages.size / BLOCKS_PER_GROUP);
      passages.set(block.id, { chapterId: chapter.id, chapterTitle: chapter.title, text, group });
      size += 128 + 2 * (text.length + block.id.length);
    }
  }
  return { passages, size };
}

export class ReadingSearchCleanupError extends DiagnosticError {}

export class ReadingSearch {
  readonly #library: Library;
  readonly #installation: Installation;
  #purgePending = false;
  readonly #indices = new Map<string, SourceIndex>();
  readonly #building = new Map<string, Promise<void>>();
  #size = 0;
  #removals = 0;

  constructor(
    library: Library,
    installation: Installation,
    log: (message: string) => void = () => undefined,
  ) {
    this.#library = library;
    this.#installation = installation;
    this.#purgePending = true;
    try {
      this.finishRemoval();
    } catch (error) {
      // A file-system or index-format error must not prevent the reader from opening a book.
      log(describeError(error));
    }
    library.onSourceRemoved((id) => {
      this.#removals++;
      for (const key of this.#indices.keys()) {
        if (key.startsWith(`${id}/`)) this.#evict(key);
      }
      this.#purgePending = true;
      this.finishRemoval();
    });
  }

  finishRemoval(): void {
    if (!this.#purgePending) return;
    try {
      ReadingSearchIndex.purge(
        this.#installation.readingSearchIndexPath,
        this.#installation.settings.library,
        (id) => this.#library.isSourceRemoved(id),
      );
      this.#purgePending = false;
    } catch (error) {
      throw new ReadingSearchCleanupError(
        `Could not clean the local reading search index. The next search or removal will retry: ${describeError(error)}`,
        { cause: error },
      );
    }
  }

  #evict(key: string): void {
    const index = this.#indices.get(key);
    if (index !== undefined) this.#size -= index.size;
    this.#indices.delete(key);
  }

  #build(disk: ReadingSearchIndex, sourceId: string, versionId: string, index: SourceIndex) {
    const key = `${sourceId}/${versionId}`;
    let building = this.#building.get(key);
    if (building === undefined) {
      building = disk
        .index(
          sourceId,
          versionId,
          Array.from(index.passages.values(), (entry) => entry.text),
          () => this.#library.isSourceRemoved(sourceId),
        )
        .finally(() => {
          this.#building.delete(key);
        });
      this.#building.set(key, building);
    }
    return building;
  }

  async #index(
    sourceId: string,
    versionId: string,
    load: () => Promise<SourceVersion | undefined>,
  ) {
    const key = `${sourceId}/${versionId}`;
    const cached = this.#indices.get(key);
    if (cached !== undefined) {
      this.#indices.delete(key);
      this.#indices.set(key, cached);
      return cached;
    }
    const document = await load();
    if (document === undefined || this.#library.isSourceRemoved(sourceId)) return undefined;
    const index = indexSource(document);
    if (index.size <= CACHE_SIZE) {
      // Another window may have loaded the same version in the meantime.
      this.#evict(key);
      this.#indices.set(key, index);
      this.#size += index.size;
      for (const oldest of this.#indices.keys()) {
        if (this.#size <= CACHE_SIZE) break;
        this.#evict(oldest);
      }
    }
    return index;
  }

  async find(request: ReadingSearchRequest): Promise<ReadingSearchResponse | undefined> {
    // A deletion during a library-wide scan can change the offset and whether a next page
    // exists, even when all hits in the page belong to other sources.
    this.finishRemoval();
    const disk = ReadingSearchIndex.open(
      this.#installation.readingSearchIndexPath,
      this.#installation.settings.library,
    );
    try {
      for (;;) {
        const removals = this.#removals;
        const result = await this.#page(request, disk);
        if (removals === this.#removals) return result;
      }
    } finally {
      disk.close();
    }
  }

  async #page(
    request: ReadingSearchRequest,
    disk: ReadingSearchIndex,
  ): Promise<ReadingSearchResponse | undefined> {
    const { sourceId, versionId, query } = request;
    const phrase = foldSearchText(query.trim());
    const offset = request.offset ?? 0;
    const limit = request.limit ?? DEFAULT_PAGE_SIZE;
    const hits: ReadingSearchHit[] = [];
    let seen = 0;
    let foundSource = false;
    scan: for await (const source of this.#library.searchableVersions(sourceId, versionId)) {
      foundSource = true;
      let candidates = disk.candidates(source.sourceId, source.versionId, phrase);
      if (
        candidates?.size === 0 &&
        !source.layer.patches.some((patch) => {
          const text = annotationText(patch);
          return text !== undefined && foldSearchText(text).includes(phrase);
        })
      )
        continue;
      const index = await this.#index(source.sourceId, source.versionId, source.document);
      if (index === undefined) continue;
      if (this.#library.isSourceRemoved(source.sourceId)) continue;
      if (candidates === undefined) {
        await this.#build(disk, source.sourceId, source.versionId, index);
        if (this.#library.isSourceRemoved(source.sourceId)) continue;
        candidates = disk.candidates(source.sourceId, source.versionId, phrase);
        if (candidates === undefined)
          throw Error("The completed reading search index could not be read.");
      }
      const groups = candidates;
      const items = searchableItems(index.passages, source.layer.patches, (p) =>
        groups.has(p.group),
      );
      for (const hit of readingMatches(
        { sourceId: source.sourceId, versionId: source.versionId, sourceTitle: source.title },
        items,
        phrase,
      )) {
        if (seen++ < offset) continue;
        hits.push(hit);
        if (hits.length > limit) break scan;
      }
    }
    if (sourceId !== undefined && (!foundSource || this.#library.isSourceRemoved(sourceId)))
      return undefined;
    return {
      results: hits.slice(0, limit),
      nextOffset: hits.length > limit ? offset + limit : null,
    };
  }
}
