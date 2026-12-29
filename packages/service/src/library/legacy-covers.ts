// Covers of e-books that were imported before the importer stored a cover with the version. Each is
// extracted from the original file when the library lists the book, and kept in memory.

import type { InputKind } from "@margent/protocol";
import { describeError } from "../diagnostics.js";
import { extractCoverFromOriginal, type Asset } from "../import/index.js";
import type { StoredFile, StoredVersion } from "./storage.js";

const CACHE_BYTES = 32 * 1024 * 1024;

interface LegacyCoverOptions {
  /** The original files of a version, or undefined when its source was removed meanwhile. */
  readonly originals: (sourceId: string, versionId: string) => Promise<StoredFile[] | undefined>;
  readonly gone: (sourceId: string) => boolean;
  readonly log: (message: string) => void;
}

export class LegacyCovers {
  readonly #options: LegacyCoverOptions;
  /** Cover asset names by `source/version`, null for an original file without a cover. */
  readonly #names = new Map<string, string | null>();
  /** Extracted covers by `source/version`, the most recent last, capped in memory. */
  readonly #covers = new Map<string, Asset>();
  #cachedBytes = 0;
  /** The running extractions, by `source/version`. */
  readonly #loads = new Map<string, Promise<Asset | undefined>>();
  /** The end of the queue that runs extractions one at a time. */
  #queue: Promise<void> = Promise.resolve();

  constructor(options: LegacyCoverOptions) {
    this.#options = options;
  }

  /** Drops what is kept about a removed source. */
  forget(sourceId: string): void {
    const prefix = `${sourceId}/`;
    for (const key of this.#names.keys()) if (key.startsWith(prefix)) this.#names.delete(key);
    for (const [key, asset] of this.#covers) {
      if (!key.startsWith(prefix)) continue;
      this.#covers.delete(key);
      this.#cachedBytes -= asset.bytes.byteLength;
    }
    for (const key of this.#loads.keys()) if (key.startsWith(prefix)) this.#loads.delete(key);
  }

  /** The asset name of the cover that the original file of a version without one holds. */
  async name(sourceId: string, version: StoredVersion): Promise<string | undefined> {
    if (!hasBookCoverFormat(version.metadata.kind)) {
      return undefined;
    }
    const key = `${sourceId}/${version.id}`;
    const known = this.#names.get(key);
    if (known !== undefined) {
      return known ?? undefined;
    }
    const loaded = await this.#load(sourceId, version);
    return loaded?.name;
  }

  /** The cover named `name` of a version, which `find` looks up unless the cover is in memory. */
  async asset(
    sourceId: string,
    versionId: string,
    name: string,
    find: () => Promise<StoredVersion | undefined>,
  ): Promise<Asset | undefined> {
    const key = `${sourceId}/${versionId}`;
    const cached = this.#covers.get(key);
    if (cached !== undefined) {
      if (cached.name !== name) return undefined;
      this.#covers.delete(key);
      this.#covers.set(key, cached);
      return cached;
    }
    const known = this.#names.get(key);
    if (known !== undefined && known !== name) return undefined;
    const version = await find();
    if (
      version === undefined ||
      version.metadata.cover !== undefined ||
      !hasBookCoverFormat(version.metadata.kind)
    )
      return undefined;
    const loaded = await this.#load(sourceId, version);
    return loaded?.name === name ? loaded : undefined;
  }

  #load(sourceId: string, version: StoredVersion): Promise<Asset | undefined> {
    const key = `${sourceId}/${version.id}`;
    const running = this.#loads.get(key);
    if (running !== undefined) {
      return running;
    }
    // Extractions run one at a time: a library listing summarizes every source at once, and each
    // extraction holds a whole original e-book in memory while it parses it synchronously.
    const task = this.#queue
      .then(async (): Promise<Asset | undefined> => {
        if (this.#options.gone(sourceId)) {
          return undefined;
        }
        let originals: StoredFile[] | undefined;
        try {
          originals = await this.#options.originals(sourceId, version.id);
        } catch (error) {
          if (this.#options.gone(sourceId)) {
            return undefined;
          }
          // The miss is remembered so that later listings do not read the file again.
          this.#options.log(
            `the cover of ${sourceId}/${version.id} could not be read from its original file: ${describeError(error)}`,
          );
          this.#names.set(key, null);
          return undefined;
        }
        if (originals === undefined || this.#options.gone(sourceId)) {
          return undefined;
        }
        const primary = originals[0];
        const extracted =
          primary === undefined
            ? undefined
            : extractCoverFromOriginal(version.metadata.kind, primary.bytes);
        if (this.#options.gone(sourceId)) {
          return undefined;
        }
        this.#names.set(key, extracted?.name ?? null);
        if (extracted !== undefined) {
          this.#keep(key, extracted);
        }
        return extracted;
      })
      .finally(() => {
        if (this.#loads.get(key) === task) {
          this.#loads.delete(key);
        }
      });
    this.#queue = task.then(
      () => undefined,
      () => undefined,
    );
    this.#loads.set(key, task);
    return task;
  }

  #keep(key: string, asset: Asset): void {
    const previous = this.#covers.get(key);
    if (previous !== undefined) {
      this.#covers.delete(key);
      this.#cachedBytes -= previous.bytes.byteLength;
    }
    if (asset.bytes.byteLength > CACHE_BYTES) {
      return;
    }
    this.#covers.set(key, asset);
    this.#cachedBytes += asset.bytes.byteLength;
    for (const [oldest, entry] of this.#covers) {
      if (this.#cachedBytes <= CACHE_BYTES) break;
      this.#covers.delete(oldest);
      this.#cachedBytes -= entry.bytes.byteLength;
    }
  }
}

/** Whether a source kind can carry an embedded book cover in its original file. */
function hasBookCoverFormat(kind: InputKind): boolean {
  return kind === "epub" || kind === "azw3" || kind === "mobi";
}
