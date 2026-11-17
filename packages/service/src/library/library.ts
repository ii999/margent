// The library: its sources, their import, their trust, and the reading positions of each device.

import {
  createLayer,
  type PatchLayer,
  type Transaction,
  type Patch,
  anchorPosition,
  blockText,
  childBlocks,
  isLeafBlock,
  resolvePosition,
  type Block,
  type Chapter,
  type SourceVersion,
} from "@interleaf/document";
import type {
  ChapterResponse,
  DocumentResponse,
  ImportInput,
  ImportResponse,
  OutlineChapter,
  OutlineHeading,
  SourcePosition,
  SourceSummary,
  TrustBasis,
  TrustLevel,
} from "@interleaf/protocol";
import { importSource, trustOfPath } from "../import/index.js";
import { compareStamped, type HybridClock } from "./clock.js";
import { newId } from "./ids.js";
import type { Installation } from "./installation.js";
import type { LibraryStorage, SourceRecord, StoredSource, StoredVersion } from "./storage.js";
import type { CallUsage } from "../agent/runtime.js";

/** The number of block trees kept in memory for the documents that are being read. */
const OPEN_VERSIONS = 4;

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
};

export interface LibraryOptions {
  readonly storage: LibraryStorage;
  readonly installation: Installation;
  readonly clock: HybridClock;
  /** The network client for web pages and remote images. Defaults to the global `fetch`. */
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
}

export type PositionOutcome = "stored" | "notFound" | "unresolved";

export class Library {
  readonly #storage: LibraryStorage;
  readonly #installation: Installation;
  readonly #clock: HybridClock;
  readonly #fetch: typeof globalThis.fetch | undefined;
  readonly #now: () => number;
  /** Recently opened block trees by `source/version`, the most recent last. */
  readonly #versions = new Map<string, Promise<SourceVersion>>();

  constructor(options: LibraryOptions) {
    this.#storage = options.storage;
    this.#installation = options.installation;
    this.#clock = options.clock;
    this.#fetch = options.fetch;
    this.#now = options.now ?? Date.now;
  }

  async currentVersion(sourceId: string): Promise<string | undefined> {
    const source = await this.#storage.readSource(sourceId);
    return source === undefined ? undefined : latestVersion(source).id;
  }

  async loadLayer(sourceId: string, versionId: string): Promise<PatchLayer> {
    const records = (await this.#observeRecords(sourceId)).sort(compareStamped);
    const patches = new Map<string, Patch>();
    for (const record of records) {
      if (record.kind !== "patches" || record.versionId !== versionId) continue;
      for (const state of record.states) {
        if (state.patch === null) patches.delete(state.patchId);
        else patches.set(state.patchId, state.patch);
      }
    }
    const layer = createLayer([...patches.values()]);
    if (!layer.ok) throw new Error("The stored layer has duplicate patch IDs.");
    return layer.value;
  }

  async persistTransaction(
    sourceId: string,
    versionId: string,
    transaction: Transaction,
    layer: PatchLayer,
  ): Promise<void> {
    const touched = new Map<string, boolean>();
    for (const operation of transaction.operations) {
      const id =
        operation.type === "add" || operation.type === "replace"
          ? operation.patch.id
          : operation.patchId;
      touched.set(
        id,
        touched.get(id) === true || operation.type === "remove" || operation.type === "replace",
      );
    }
    await this.#storage.appendRecord(sourceId, {
      kind: "patches",
      versionId,
      ...this.#clock.tick(),
      writer: this.#installation.writerId,
      states: [...touched].map(([patchId, erase]) => ({
        patchId,
        erase,
        patch: layer.patches.find((patch) => patch.id === patchId) ?? null,
      })),
    });
  }

  /** The block tree of a source version. */
  source(sourceId: string, versionId: string): Promise<SourceVersion> {
    return this.#version(sourceId, versionId);
  }

  /** The summary of a source, or undefined for an unknown source. */
  async summary(sourceId: string): Promise<SourceSummary | undefined> {
    const source = await this.#storage.readSource(sourceId);
    return source === undefined ? undefined : this.#summarize(source);
  }

  /** Appends the usage of one model call to this writer's usage log. */
  async recordUsage(usage: CallUsage, operation: string, sourceId: string): Promise<void> {
    await this.#storage.appendUsage({
      ...this.#clock.tick(),
      writer: this.#installation.writerId,
      kind: "usage",
      ...usage,
      operation,
      sourceId,
    });
  }

  async list(): Promise<SourceSummary[]> {
    const sources = await this.#storage.listSources();
    const summaries = await Promise.all(sources.map((source) => this.#summarize(source)));
    return summaries.sort((a, b) => b.importedAt - a.importedAt);
  }

  async import(input: ImportInput): Promise<ImportResponse> {
    const sourceId = newId();
    const versionId = newId();
    const imported = await importSource(input, {
      versionId,
      importedAt: this.#now(),
      ownWriting: this.#installation.settings.ownWriting,
      ...(this.#fetch === undefined ? {} : { fetch: this.#fetch }),
    });
    if (!imported.ok) {
      return { ok: false, error: imported.error };
    }
    const { metadata, version, assets, originals, warnings } = imported.value;
    await this.#storage.writeVersion(sourceId, versionId, {
      metadata: {
        kind: metadata.kind,
        title: metadata.title,
        authors: metadata.authors,
        ...(metadata.language === undefined ? {} : { language: metadata.language }),
        fiction: metadata.fiction,
        origin: metadata.origin,
        importedAt: metadata.importedAt,
      },
      document: version,
      assets: assets.map((asset) => ({ path: asset.name, bytes: asset.bytes })),
      originals,
    });
    const source = await this.#storage.readSource(sourceId);
    if (source === undefined) {
      throw new Error(`The version just written for source ${sourceId} cannot be read.`);
    }
    return { ok: true, source: await this.#summarize(source), warnings: [...warnings] };
  }

  /**
   * Records the reader's mark on a source: `ownWriting` or `untrusted` overrides the folders
   * marked in the settings, and null removes the mark. Returns undefined for an unknown source.
   */
  async setTrust(sourceId: string, trust: TrustLevel | null): Promise<SourceSummary | undefined> {
    const source = await this.#storage.readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    await this.#observeRecords(sourceId);
    const record: SourceRecord = {
      ...this.#clock.tick(),
      writer: this.#installation.writerId,
      kind: "trust",
      trust,
    };
    await this.#storage.appendRecord(sourceId, record);
    return this.#summarize(source);
  }

  /**
   * Records whether the reader considers a source fiction, or with null returns it to the
   * importer's suggestion. Returns undefined for an unknown source.
   */
  async setFiction(sourceId: string, fiction: boolean | null): Promise<SourceSummary | undefined> {
    const source = await this.#storage.readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    await this.#observeRecords(sourceId);
    await this.#storage.appendRecord(sourceId, {
      ...this.#clock.tick(),
      writer: this.#installation.writerId,
      kind: "fiction",
      fiction,
    });
    return this.#summarize(source);
  }

  async document(sourceId: string, device: string): Promise<DocumentResponse | undefined> {
    const source = await this.#storage.readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    const latest = latestVersion(source);
    const document = await this.#version(sourceId, latest.id);
    const stored = (await this.#storage.readPositions(sourceId)).get(device);
    let position: SourcePosition | undefined;
    if (stored?.versionId === latest.id) {
      const resolved = resolvePosition(document, {
        anchor: {
          blockId: stored.blockId,
          quote: stored.quote,
          ...(stored.prefix === undefined ? {} : { prefix: stored.prefix }),
          ...(stored.suffix === undefined ? {} : { suffix: stored.suffix }),
        },
        edge: stored.edge,
      });
      if (resolved.ok) {
        position = { chapterId: stored.chapterId, ...resolved.value };
      }
    }
    return {
      source: await this.#summarize(source),
      chapters: document.chapters.map(outlineOf),
      ...(position === undefined ? {} : { position }),
    };
  }

  async chapter(sourceId: string, chapterId: string): Promise<ChapterResponse | undefined> {
    const source = await this.#storage.readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    const versionId = latestVersion(source).id;
    const chapter = (await this.#version(sourceId, versionId)).chapters.find(
      (candidate) => candidate.id === chapterId,
    );
    return chapter === undefined ? undefined : { versionId, chapter };
  }

  /** The chapter of the latest version that holds a block, or undefined. */
  async locate(sourceId: string, blockId: string): Promise<string | undefined> {
    const source = await this.#storage.readSource(sourceId);
    if (source === undefined) {
      return undefined;
    }
    const document = await this.#version(sourceId, latestVersion(source).id);
    return document.chapters.find((chapter) => containsBlock(chapter.blocks, blockId))?.id;
  }

  /** Stores the position at the top of a device's view as an anchor in the source version. */
  async setPosition(
    sourceId: string,
    device: string,
    versionId: string,
    position: SourcePosition,
  ): Promise<PositionOutcome> {
    const source = await this.#storage.readSource(sourceId);
    if (source?.versions.some((version) => version.id === versionId) !== true) {
      return "notFound";
    }
    const document = await this.#version(sourceId, versionId);
    const chapter = document.chapters.find((candidate) => candidate.id === position.chapterId);
    if (chapter === undefined || !containsBlock(chapter.blocks, position.blockId)) {
      return "unresolved";
    }
    const anchored = anchorPosition(document, {
      blockId: position.blockId,
      offset: position.offset,
    });
    if (!anchored.ok) {
      return "unresolved";
    }
    const { anchor, edge } = anchored.value;
    await this.#storage.writePosition(sourceId, device, {
      versionId,
      chapterId: position.chapterId,
      blockId: anchor.blockId,
      quote: anchor.quote,
      ...(anchor.prefix === undefined ? {} : { prefix: anchor.prefix }),
      ...(anchor.suffix === undefined ? {} : { suffix: anchor.suffix }),
      edge,
      updatedAt: this.#now(),
    });
    return "stored";
  }

  async asset(
    sourceId: string,
    versionId: string,
    name: string,
  ): Promise<{ bytes: Uint8Array; mediaType: string } | undefined> {
    const mediaType = MEDIA_TYPES[name.slice(name.lastIndexOf(".") + 1)];
    if (mediaType === undefined) {
      return undefined;
    }
    const bytes = await this.#storage.readAsset(sourceId, versionId, name);
    return bytes === undefined ? undefined : { bytes, mediaType };
  }

  async #summarize(source: StoredSource): Promise<SourceSummary> {
    const latest = latestVersion(source);
    const { metadata } = latest;
    const records = await this.#observeRecords(source.id);
    const { trust, basis } = await this.#trustOf(records, latest);
    const fictionMark = records
      .filter((record) => record.kind === "fiction")
      .sort(compareStamped)
      .at(-1)?.fiction;
    return {
      id: source.id,
      versionId: latest.id,
      kind: metadata.kind,
      title: metadata.title,
      authors: [...metadata.authors],
      ...(metadata.language === undefined ? {} : { language: metadata.language }),
      origin: metadata.origin,
      importedAt: metadata.importedAt,
      trust,
      trustBasis: basis,
      fiction: fictionMark ?? metadata.fiction ?? false,
      fictionBasis: fictionMark == null ? "importer" : "source",
    };
  }

  async #trustOf(
    records: readonly SourceRecord[],
    version: StoredVersion,
  ): Promise<{ trust: TrustLevel; basis: TrustBasis }> {
    const latest = records
      .filter((record) => record.kind === "trust")
      .sort(compareStamped)
      .at(-1);
    if (latest?.trust != null) {
      return { trust: latest.trust, basis: "source" };
    }
    const { origin } = version.metadata;
    if (
      origin.kind === "path" &&
      (await trustOfPath(origin.path, this.#installation.settings.ownWriting)) === "ownWriting"
    ) {
      return { trust: "ownWriting", basis: "folder" };
    }
    return { trust: "untrusted", basis: "default" };
  }

  /** Reads every writer's records of a source and advances the clock past them. */
  async #observeRecords(sourceId: string): Promise<SourceRecord[]> {
    const records = await this.#storage.readRecords(sourceId);
    for (const record of records) {
      this.#clock.observe(record);
    }
    return records;
  }

  #version(sourceId: string, versionId: string): Promise<SourceVersion> {
    const key = `${sourceId}/${versionId}`;
    const cached = this.#versions.get(key);
    if (cached !== undefined) {
      this.#versions.delete(key);
      this.#versions.set(key, cached);
      return cached;
    }
    const loading = this.#storage.readDocument(sourceId, versionId);
    this.#versions.set(key, loading);
    loading.catch(() => this.#versions.delete(key));
    while (this.#versions.size > OPEN_VERSIONS) {
      const oldest = this.#versions.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#versions.delete(oldest);
    }
    return loading;
  }
}

function latestVersion(source: StoredSource): StoredVersion {
  const latest = source.versions.at(-1);
  if (latest === undefined) {
    throw new Error(`Source ${source.id} has no version.`);
  }
  return latest;
}

function outlineOf(chapter: Chapter): OutlineChapter {
  const headings: OutlineHeading[] = [];
  const visit = (blocks: readonly Block[]): void => {
    for (const block of blocks) {
      if (block.type === "heading") {
        headings.push({ blockId: block.id, level: block.level, text: blockText(block) });
      } else if (!isLeafBlock(block) && block.type !== "footnote") {
        visit(childBlocks(block));
      }
    }
  };
  visit(chapter.blocks);
  return { id: chapter.id, title: chapter.title, headings };
}

function containsBlock(blocks: readonly Block[], blockId: string): boolean {
  return blocks.some(
    (block) =>
      block.id === blockId || (!isLeafBlock(block) && containsBlock(childBlocks(block), blockId)),
  );
}
