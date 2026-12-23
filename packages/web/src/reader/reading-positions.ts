import type { DocumentResponse, PositionRequest } from "@margent/protocol";
import { call, ServiceError } from "../api.js";
import { cacheRead, cacheWrite, isOffline, mobileCache } from "../mobile-cache.js";

interface Place {
  request: PositionRequest;
  pending: boolean;
}

/** One latest position per book on this phone. Only position writes are replayable. */
class ReadingPositions {
  readonly #places = new Map<string, Place>();
  readonly #sending = new Map<string, Promise<void>>();
  readonly #ready = this.#restore();
  #retry: number | undefined;

  async #restore() {
    const places = await cacheRead<Record<string, Place>>("positions");
    for (const [id, place] of Object.entries(places ?? {})) this.#places.set(id, place);
  }

  #persist() {
    return cacheWrite("positions", Object.fromEntries(this.#places));
  }

  async apply(document: DocumentResponse, cached: boolean): Promise<DocumentResponse> {
    await this.#ready;
    const place = this.#places.get(document.source.id);
    if (place?.request.versionId !== document.versionId || (!cached && !place.pending))
      return document;
    return { ...document, position: place.request.position };
  }

  async save(sourceId: string, request: PositionRequest): Promise<void> {
    if (!mobileCache) {
      await call("setPosition", { sourceId }, request);
      return;
    }
    await this.#ready;
    this.#places.set(sourceId, { request, pending: true });
    await this.#persist();
    if (!isOffline()) await this.#send(sourceId);
  }

  async forget(sourceId: string) {
    await this.#ready;
    if (this.#places.delete(sourceId)) await this.#persist();
  }

  async resume() {
    await this.#ready;
    window.clearTimeout(this.#retry);
    this.#retry = undefined;
    for (const [sourceId, place] of this.#places) if (place.pending) void this.#send(sourceId);
  }

  #send(sourceId: string): Promise<void> {
    const active = this.#sending.get(sourceId);
    if (active) return active;
    const sending = this.#drain(sourceId).finally(() => this.#sending.delete(sourceId));
    this.#sending.set(sourceId, sending);
    return sending;
  }

  async #drain(sourceId: string): Promise<void> {
    while (!isOffline()) {
      const place = this.#places.get(sourceId);
      if (!place?.pending) return;
      try {
        await call("setPosition", { sourceId }, place.request);
      } catch (error) {
        if (this.#places.get(sourceId) !== place) continue;
        if (error instanceof ServiceError && [410, 422].includes(error.status)) {
          console.warn("The saved reading position no longer resolves on the computer", error);
          await this.forget(sourceId);
        } else if (!isOffline() && this.#retry === undefined) {
          console.warn("Will retry syncing saved reading positions", error);
          // A folder can take time to finish syncing on the computer.
          const delay = error instanceof ServiceError && error.status === 404 ? 30_000 : 5000;
          this.#retry = window.setTimeout(() => void this.resume(), delay);
        }
        return;
      }
      // A new page turn can be saved while the older upload is in flight.
      if (this.#places.get(sourceId) !== place) continue;
      place.pending = false;
      await this.#persist();
    }
  }
}

export const readingPositions = new ReadingPositions();
