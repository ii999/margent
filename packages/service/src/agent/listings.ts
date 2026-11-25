// Verification of the code listings that the agent rewrites as a whole.
//
// Such a rewrite lands with its verification pending. When the verifier's outcome is known, the
// service replaces the patch with the outcome in a transaction that no client's undo history
// holds. A patch that changed or left the layer meanwhile keeps its state: the change that
// replaced it starts a verification of its own.

import { randomUUID } from "node:crypto";
import { inlineText, type RewritePatch } from "@interleaf/document";
import { describeError } from "../diagnostics.js";
import type { Documents } from "../documents.js";
import type { SettledVerification, VerifyRequest, VerifyResult } from "../verify/index.js";

/** The verifier as the service's parts use it. */
export interface ListingVerifier {
  verify(request: VerifyRequest): Promise<VerifyResult>;
}

export interface ListingsOptions {
  readonly documents: Documents;
  readonly verifier: ListingVerifier;
  readonly log: (message: string) => void;
}

/** The code of a rewrite of a whole listing. */
export function listingCode(patch: RewritePatch): string {
  return inlineText(patch.replacement);
}

export class Listings {
  readonly #options: ListingsOptions;
  readonly #running = new Set<Promise<unknown>>();
  /** Stops the verifications of a source when it is removed, by source. */
  readonly #sources = new Map<string, AbortController>();
  /** The verifications of each source that are running, with their workspaces. */
  readonly #checks = new Map<string, Set<Promise<unknown>>>();

  constructor(options: ListingsOptions) {
    this.#options = options;
    // The removal of a source completes once its verifications have ended and removed the
    // workspaces that hold its code.
    options.documents.library.onSourceRemoved((sourceId) => {
      this.#sources.get(sourceId)?.abort();
      this.#sources.delete(sourceId);
      const checks = this.#checks.get(sourceId);
      return checks === undefined ? undefined : Promise.allSettled([...checks]);
    });
  }

  /** A signal that aborts when the source is removed, and is aborted for a removed source. */
  signal(sourceId: string): AbortSignal {
    if (this.#options.documents.library.isSourceRemoved(sourceId))
      return AbortSignal.abort(new Error(`Source ${sourceId} was removed from the library.`));
    let controller = this.#sources.get(sourceId);
    if (controller === undefined) {
      controller = new AbortController();
      this.#sources.set(sourceId, controller);
    }
    return controller.signal;
  }

  /**
   * Verifies a listing. A verifier that fails for a reason of its own leaves the listing
   * unverified with that reason as the diagnostic, and the service log says why.
   */
  async check(request: VerifyRequest, sourceId: string): Promise<SettledVerification> {
    request.signal?.throwIfAborted();
    const run = this.#options.verifier.verify(request);
    this.#running.add(run);
    let checks = this.#checks.get(sourceId);
    if (checks === undefined) {
      checks = new Set();
      this.#checks.set(sourceId, checks);
    }
    checks.add(run);
    try {
      return (await run).verification;
    } catch (error) {
      request.signal?.throwIfAborted();
      const reason = describeError(error);
      this.#options.log(`a code listing could not be verified: ${reason}`);
      return { state: "unverified", reason: "noToolchain", diagnostic: reason };
    } finally {
      this.#running.delete(run);
      checks.delete(run);
      if (checks.size === 0 && this.#checks.get(sourceId) === checks) this.#checks.delete(sourceId);
    }
  }

  /**
   * Records the outcome of verifying `code` in the patch `patchId`, if the patch still holds that
   * code. Answers whether it did.
   */
  async record(
    sourceId: string,
    versionId: string,
    patchId: string,
    code: string,
    verification: SettledVerification,
  ): Promise<boolean> {
    const { documents } = this.#options;
    const current = await documents.current(sourceId);
    if (current?.versionId !== versionId) return false;
    const patch = current.layer.patches.find((candidate) => candidate.id === patchId);
    if (patch?.operation !== "rewrite" || listingCode(patch) !== code) return false;
    const result = await documents.commit(sourceId, {
      versionId,
      transactionId: randomUUID(),
      transaction: {
        operations: [{ type: "replace", patch: { ...patch, verification }, expected: patch }],
      },
    });
    return result.status === 200;
  }

  /** Verifies the listing of a committed rewrite and records the outcome in it. */
  async verifyPatch(
    sourceId: string,
    versionId: string,
    patch: RewritePatch,
    request: { readonly language: string; readonly runnable: boolean },
  ): Promise<void> {
    const code = listingCode(patch);
    const signal = this.signal(sourceId);
    const work = (async () => {
      const verification = await this.check({ ...request, code, signal }, sourceId);
      await this.record(sourceId, versionId, patch.id, code, verification);
    })();
    this.#running.add(work);
    try {
      await work;
    } catch (error) {
      if (signal.aborted) return;
      this.#options.log(
        `the verification of a code listing was not recorded: ${describeError(error)}`,
      );
    } finally {
      this.#running.delete(work);
    }
  }

  /** Resolves when every verification that has started has ended. */
  async settled(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled([...this.#running]);
  }
}
