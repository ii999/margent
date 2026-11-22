/**
 * The reading history of glosses: a gloss is reported as opened when the reader opens it, and as
 * passed when its block leaves the view after it was in view for at least two seconds without the
 * gloss being opened. Each gloss is reported at most once per outcome while the document is open.
 */

import type { GlossReport } from "@interleaf/protocol";
import { call } from "../api.js";
import type { Connection } from "../connection.js";
import { ReportQueue } from "./reports.js";

/** How long a gloss's block must be in view before leaving it counts as passing the gloss. */
export const GLOSS_PASS_MS = 2000;

interface GlossState {
  /** When the block entered the view, while it is in view. */
  visibleSince: number | undefined;
  element: Element | undefined;
  opened: boolean;
  passed: boolean;
}

export class GlossTracker {
  readonly #queue: ReportQueue<GlossReport>;
  readonly #observer: IntersectionObserver;
  readonly #glosses = new Map<string, GlossState>();
  readonly #patchesOf = new Map<Element, Set<string>>();
  #versionId: string | undefined;

  constructor(sourceId: string, root: Element) {
    this.#queue = new ReportQueue<GlossReport>(
      (report) => call("reportGloss", { sourceId }, report),
      "a gloss report",
    );
    this.#observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          for (const patchId of this.#patchesOf.get(entry.target) ?? [])
            this.#see(patchId, entry.isIntersecting);
      },
      { root },
    );
  }

  follow(connection: Connection): () => void {
    return this.#queue.follow(connection);
  }

  setVersion(versionId: string | undefined): void {
    this.#versionId = versionId;
  }

  /** Follows whether the block `element` of gloss `patchId` is in view, until the returned call. */
  observe(patchId: string, element: Element): () => void {
    const state = this.#glosses.get(patchId) ?? {
      visibleSince: undefined,
      element: undefined,
      opened: false,
      passed: false,
    };
    this.#glosses.set(patchId, state);
    state.element = element;
    const patches = this.#patchesOf.get(element) ?? new Set();
    patches.add(patchId);
    this.#patchesOf.set(element, patches);
    this.#observer.observe(element);
    return () => {
      patches.delete(patchId);
      if (patches.size === 0) {
        this.#patchesOf.delete(element);
        this.#observer.unobserve(element);
      }
      if (state.element !== element) return;
      state.element = undefined;
      // A re-rendered chapter observes the gloss again at once; a gloss that is not observed
      // again left the view with its chapter or its patch.
      queueMicrotask(() => {
        if (state.element === undefined) this.#see(patchId, false);
      });
    };
  }

  opened(patchId: string): void {
    const state = this.#glosses.get(patchId);
    if (state === undefined || state.opened) return;
    state.opened = true;
    this.#report(patchId, "opened");
  }

  #see(patchId: string, visible: boolean): void {
    const state = this.#glosses.get(patchId);
    if (state === undefined) return;
    if (visible) {
      state.visibleSince ??= performance.now();
      return;
    }
    const since = state.visibleSince;
    state.visibleSince = undefined;
    if (
      since !== undefined &&
      performance.now() - since >= GLOSS_PASS_MS &&
      !state.opened &&
      !state.passed
    ) {
      state.passed = true;
      this.#report(patchId, "passed");
    }
  }

  #report(patchId: string, outcome: GlossReport["outcome"]): void {
    const versionId = this.#versionId;
    if (versionId === undefined) return;
    this.#queue.add({ id: crypto.randomUUID(), versionId, patchId, outcome });
  }

  destroy(): void {
    this.#observer.disconnect();
  }
}
