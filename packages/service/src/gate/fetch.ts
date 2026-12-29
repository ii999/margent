// The fetching of outside images for agent output. The service fetches them, so that the view loads
// nothing remote, and stores each as a file of this writer named by its content.

import { AssetStore } from "../import/assets.js";
import { fetchBytes, type FetchLimits } from "../import/network.js";
import { publicFetch } from "../import/public-fetch.js";
import type { Documents } from "../documents.js";
import { canonicalAddress } from "./material.js";

const LIMITS: FetchLimits = {
  maxBytes: 10 * 1024 * 1024,
  timeoutMs: 10_000,
  accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8",
};

export type FetchOutcome =
  { readonly ok: true; readonly asset: string } | { readonly ok: false; readonly reason: string };

export class ImageFetcher {
  readonly #documents: Documents;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: {
    readonly documents: Documents;
    readonly fetch?: typeof globalThis.fetch;
  }) {
    this.#documents = options.documents;
    this.#fetch = options.fetch ?? publicFetch;
  }

  /**
   * Fetches the image at `address` and stores it with the source. Returns its `asset`, which is
   * `<writer>/<name>`, or why it could not be fetched.
   */
  async fetch(sourceId: string, address: string, signal?: AbortSignal): Promise<FetchOutcome> {
    signal?.throwIfAborted();
    const canonical = canonicalAddress(address);
    if (canonical === undefined) return { ok: false, reason: "not an http or https address" };
    const fetched = await fetchBytes(this.#fetch, canonical, LIMITS, signal);
    signal?.throwIfAborted();
    if (!fetched.ok) {
      return {
        ok: false,
        reason:
          fetched.error.kind === "tooLarge"
            ? `larger than ${String(fetched.error.limitBytes)} bytes`
            : fetched.error.reason,
      };
    }
    if (canonicalAddress(fetched.value.finalUrl) === undefined) {
      return { ok: false, reason: "redirected to an address that is not http or https" };
    }
    const store = new AssetStore();
    const added = store.add(fetched.value.bytes);
    if (!added.ok) return { ok: false, reason: added.error };
    const stored = store.list()[0];
    if (stored === undefined) return { ok: false, reason: "the image was not kept" };
    return {
      ok: true,
      asset: await this.#documents.storeFetched(sourceId, stored.name, stored.bytes, signal),
    };
  }
}
