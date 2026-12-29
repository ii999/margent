// The images that the service fetched for agent output, as files of this writer. An image is
// published once a stored patch refers to it, and one that nothing refers to is deleted; its bytes
// stay in memory so that undo can bring it back.

import type { Patch } from "@margent/document";
import { FetchedName } from "@margent/protocol";
import { Compile } from "typebox/compile";
import { describeError, DiagnosticError } from "../diagnostics.js";
import { assetDigest } from "../import/assets.js";
import type { LibraryStorage } from "./storage.js";

const fetchedName = Compile(FetchedName);
const DELETED_BYTES = 256 * 1024 * 1024;

/** The images that stored patches and conversations of a source refer to, as `<writer>/<name>`. */
type CommittedImages = (
  sourceId: string,
  options?: { readonly maintain?: boolean },
) => Promise<ReadonlySet<string>>;

/** The caller checks that the source is not removed before each call. */
export class FetchedImages {
  readonly #storage: LibraryStorage;
  readonly #writerId: string;
  readonly #committed: CommittedImages;
  /** Images deleted from disk whose bytes may still be needed by undo or redo, most recent last. */
  readonly #deleted = new Map<string, Uint8Array>();
  #deletedBytes = 0;
  /** Newly fetched files that have yet to appear in a committed patch. */
  readonly #provisional = new Set<string>();
  /** Committed stages and removed references whose files may still be staged, by source. */
  readonly #committedStaged = new Map<string, Set<string>>();

  constructor(storage: LibraryStorage, writerId: string, committed: CommittedImages) {
    this.#storage = storage;
    this.#writerId = writerId;
    this.#committed = committed;
  }

  /** Drops what is kept about a removed source. */
  forget(sourceId: string): void {
    const prefix = `${sourceId}/`;
    for (const [key, bytes] of this.#deleted) {
      if (!key.startsWith(prefix)) continue;
      this.#deleted.delete(key);
      this.#deletedBytes -= bytes.byteLength;
    }
    for (const key of this.#provisional) if (key.startsWith(prefix)) this.#provisional.delete(key);
    this.#committedStaged.delete(sourceId);
  }

  /** Stores an image fetched for agent output in a source; `name` is derived from its content. */
  async store(sourceId: string, name: string, bytes: Uint8Array): Promise<string> {
    const asset = `${this.#writerId}/${name}`;
    if (await this.#storage.writeFetched(sourceId, name, bytes)) {
      this.#provisional.add(`${sourceId}/${asset}`);
    }
    return asset;
  }

  /** Records that these patches committed their fetched images. */
  trackCommitted(sourceId: string, patches: Iterable<Patch>): void {
    for (const patch of patches) {
      for (const asset of fetchedAssets(patch)) this.#provisional.delete(`${sourceId}/${asset}`);
    }
  }

  /** The bytes of a published image, or of a staged one that a stored patch refers to. */
  async read(sourceId: string, writer: string, name: string): Promise<Uint8Array | undefined> {
    const bytes = await this.#storage.readFetched(sourceId, writer, name);
    if (bytes !== undefined) return bytes;
    const staged = await this.#storage.readStagedFetched(sourceId, writer, name);
    if (staged !== undefined) {
      // Serving reads the records without the log maintenance that writes, so that a failing
      // write elsewhere in the source cannot hide a committed image.
      const committed = await this.#committed(sourceId, { maintain: false });
      return committed.has(`${writer}/${name}`) ? staged : undefined;
    }
    // The atomic rename may have moved the file between the two reads.
    return this.#storage.readFetched(sourceId, writer, name);
  }

  /** Stages missing files of this writer from memory for patches being added or replaced. */
  async stageRestored(
    sourceId: string,
    changes: Iterable<{ readonly patch: Patch; readonly operationIndex: number }>,
    staged: Set<string>,
  ): Promise<{ operationIndex: number; asset: string } | undefined> {
    const prefix = `${this.#writerId}/`;
    const assets = new Map<string, number>();
    for (const { patch, operationIndex } of changes) {
      for (const asset of fetchedAssets(patch)) {
        if (asset.startsWith(prefix) && !assets.has(asset)) assets.set(asset, operationIndex);
      }
    }
    if (assets.size === 0) return undefined;
    const { published, staged: staging } = await this.#storage.listFetched(sourceId);
    const present = new Set(published);
    const pending = new Set(staging);
    let committed: ReadonlySet<string> | undefined;
    const restore = new Map<string, Uint8Array>();
    for (const [asset, operationIndex] of assets) {
      const name = asset.slice(prefix.length);
      if (!fetchedName.Check(name)) return { operationIndex, asset };
      if (present.has(name)) continue;
      if (pending.has(name)) {
        committed ??= await this.#committed(sourceId);
        if (committed.has(asset)) continue;
        // A stage that a stored patch referred to keeps its bytes until cleanup moves them to
        // memory, so a restore before that cleanup takes them from the stage.
        if (this.#committedStaged.get(sourceId)?.has(name) === true) {
          const bytes = await this.#storage.readStagedFetched(sourceId, this.#writerId, name);
          if (bytes !== undefined && name.startsWith(`${assetDigest(bytes)}.`)) {
            staged.add(name);
            continue;
          }
        }
      }
      const bytes = this.#deleted.get(`${sourceId}/${asset}`);
      if (bytes === undefined || !name.startsWith(`${assetDigest(bytes)}.`)) {
        return { operationIndex, asset };
      }
      restore.set(name, bytes);
    }
    for (const [name, bytes] of restore) {
      staged.add(name);
      await this.#storage.stageFetched(sourceId, name, bytes);
    }
    return undefined;
  }

  /** Publishes stages created by a transaction whose patch record has been stored. */
  async publishRestored(sourceId: string, staged: ReadonlySet<string>): Promise<void> {
    if (staged.size === 0) return;
    const remembered = this.rememberCommittedStages(sourceId, staged);
    for (const name of staged) {
      await this.#storage.publishFetched(sourceId, name);
      remembered.delete(name);
    }
    if (remembered.size === 0) this.#committedStaged.delete(sourceId);
  }

  /**
   * Notes images that a stored patch refers to or referred to, so that the cleanup of their stages
   * keeps their bytes.
   */
  rememberCommittedStages(sourceId: string, names: Iterable<string>): Set<string> {
    const remembered = this.#committedStaged.get(sourceId) ?? new Set<string>();
    for (const name of names) remembered.add(name);
    this.#committedStaged.set(sourceId, remembered);
    return remembered;
  }

  /** Discards stages left by failed submissions while preserving earlier committed restores. */
  async discardUncommittedStages(sourceId: string): Promise<void> {
    const { staged } = await this.#storage.listFetched(sourceId);
    if (staged.length === 0) {
      this.#committedStaged.delete(sourceId);
      return;
    }
    await this.#reconcileStages(sourceId, staged, await this.#committed(sourceId));
  }

  /**
   * Finishes committed restores and removes fetched images that no stored patch or kept popover
   * refers to. A staged image needs a stored patch reference to reach its final path.
   */
  async removeUnused(sourceId: string, kept: ReadonlySet<string>): Promise<void> {
    const { published, staged } = await this.#storage.listFetched(sourceId);
    if (staged.length === 0) this.#committedStaged.delete(sourceId);
    if (published.length === 0 && staged.length === 0) return;
    const committed = await this.#committed(sourceId);
    // A stage that cannot be finished or removed does not keep unrelated images on disk.
    const failures: unknown[] = [];
    if (staged.length > 0) {
      try {
        await this.#reconcileStages(sourceId, staged, committed, new Set(published));
      } catch (error) {
        failures.push(error);
      }
    }
    const writer = this.#writerId;
    for (const name of published) {
      const asset = `${writer}/${name}`;
      if (committed.has(asset) || kept.has(asset)) continue;
      const key = `${sourceId}/${asset}`;
      try {
        const bytes = this.#provisional.has(key)
          ? undefined
          : await this.#storage.readFetched(sourceId, writer, name);
        await this.#storage.deleteFetched(sourceId, name);
        if (bytes !== undefined) this.#keepDeleted(key, bytes);
        this.#provisional.delete(key);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new DiagnosticError(
        `Image cleanup failed for source ${sourceId}: ${failures.map(describeError).join("; ")}`,
        { cause: new AggregateError(failures) },
      );
    }
  }

  /** With a published inventory, also finishes restores whose final file is missing. */
  async #reconcileStages(
    sourceId: string,
    staged: readonly string[],
    committed: ReadonlySet<string>,
    published?: ReadonlySet<string>,
  ): Promise<void> {
    const writer = this.#writerId;
    const remembered = this.#committedStaged.get(sourceId);
    const pending = new Set<string>();
    const failures: unknown[] = [];
    for (const name of staged) {
      const asset = `${writer}/${name}`;
      const key = `${sourceId}/${asset}`;
      const referenced = fetchedName.Check(name) && committed.has(asset);
      const wasCommitted = referenced || remembered?.has(name) === true;
      try {
        if (referenced) {
          if (published === undefined || published.has(name)) pending.add(name);
          else await this.#storage.publishFetched(sourceId, name);
        } else {
          const bytes = wasCommitted
            ? await this.#storage.readStagedFetched(sourceId, writer, name)
            : undefined;
          await this.#storage.deleteStagedFetched(sourceId, name);
          if (bytes !== undefined) this.#keepDeleted(key, bytes);
        }
      } catch (error) {
        if (wasCommitted) pending.add(name);
        failures.push(error);
      }
    }
    if (pending.size === 0) this.#committedStaged.delete(sourceId);
    else this.#committedStaged.set(sourceId, pending);
    if (failures.length > 0) {
      throw new DiagnosticError(
        `Image staging cleanup failed for source ${sourceId}: ${failures.map(describeError).join("; ")}`,
        { cause: new AggregateError(failures) },
      );
    }
  }

  #keepDeleted(key: string, bytes: Uint8Array): void {
    const previous = this.#deleted.get(key);
    if (previous !== undefined) {
      this.#deleted.delete(key);
      this.#deletedBytes -= previous.byteLength;
    }
    this.#deleted.set(key, bytes);
    this.#deletedBytes += bytes.byteLength;
    for (const [oldest, value] of this.#deleted) {
      if (this.#deletedBytes <= DELETED_BYTES) break;
      this.#deleted.delete(oldest);
      this.#deletedBytes -= value.byteLength;
    }
  }
}

/** The fetched images a patch refers to, as `<writer>/<name>`. */
export function fetchedAssets(value: unknown): string[] {
  const assets: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    if (
      record["type"] === "figure" &&
      record["blocked"] === undefined &&
      typeof record["fetchedFrom"] === "string" &&
      typeof record["asset"] === "string" &&
      record["asset"] !== ""
    ) {
      assets.push(record["asset"]);
    }
    for (const child of Object.values(record)) visit(child);
  };
  visit(value);
  return assets;
}
