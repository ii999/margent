// New versions of sources whose content changed at its origin.
//
// The service observes the origins of Markdown files, Markdown file sets, and plain-text files
// that are read in place, and checks any source's origin when the reader asks. When the content
// changed, the source gains a new version: its layer and rules move to it in the source's queue
// of the documents part, and every window hears of it.

import { watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type { ServerMessage, UpdateSourceResponse } from "@interleaf/protocol";
import { describeError } from "./diagnostics.js";
import type { Documents } from "./documents.js";
import type { Library } from "./library/library.js";

/** How long an origin has to be quiet after a change before it is read again. */
export const QUIET_PERIOD = 1_500;
/** How long before a watch that could not be set up, or that ended, is set up again. */
export const WATCH_RETRY = 60_000;
/** How often a check starts again when another version appeared while it ran. */
const CHECK_ATTEMPTS = 3;

export interface VersionsOptions {
  readonly library: Library;
  readonly documents: Documents;
  readonly broadcast: (message: ServerMessage) => void;
  readonly log: (message: string) => void;
  /**
   * Runs after the layer of a source moved to a new version, such as the import scan of that
   * version and the rule scheduler.
   */
  readonly afterUpdate?: (sourceId: string, versionId: string) => Promise<void> | void;
  /**
   * Resolves once the service knows the model credentials. The work after a move waits for it,
   * so that its scan knows whether a model is available.
   */
  readonly ready?: Promise<unknown>;
  /** Runs work that no change to the source's rules interleaves with. */
  readonly exclusive?: <T>(sourceId: string, work: () => Promise<T>) => Promise<T>;
  readonly watch?: typeof watch;
  readonly quietPeriod?: number;
  readonly watchRetry?: number;
}

interface Observation {
  readonly path: string;
  /** Whether the origin is a folder of Markdown files, watched with its subfolders. */
  readonly folder: boolean;
  watcher?: FSWatcher;
  quiet?: NodeJS.Timeout;
  retry?: NodeJS.Timeout;
}

export class Versions {
  readonly #options: VersionsOptions;
  readonly #observed = new Map<string, Observation>();
  /** The running check of each source, which a later check waits for. */
  readonly #checks = new Map<string, Promise<unknown>>();
  /** Checks that observation started, and the work after moves, for tests and shutdown. */
  readonly #pending = new Set<Promise<unknown>>();
  /** The versions whose work after their move is running, by `source/version`. */
  readonly #following = new Set<string>();
  #stopped = false;

  constructor(options: VersionsOptions) {
    this.#options = options;
    options.library.onSourceRemoved((sourceId) => {
      this.#unobserve(sourceId);
    });
    // Every move this writer makes, on an update or when it finds a version without its move,
    // is announced and followed by the version's scan.
    options.library.onVersionMoved((sourceId, { versionId, from, plan }) => {
      options.broadcast({
        type: "sourceUpdated",
        sourceId,
        versionId,
        previousVersionId: from,
        reanchored: plan.reanchored,
        detached: plan.detached,
        rulesLeft: plan.rulesLeft,
      });
      options.broadcast({ type: "libraryChanged" });
      this.#follow(sourceId, versionId);
    });
  }

  /** Runs the work after the move of a source's layer to `versionId`. */
  #follow(sourceId: string, versionId: string): void {
    const { afterUpdate, log } = this.#options;
    if (afterUpdate === undefined) return;
    const key = `${sourceId}/${versionId}`;
    if (this.#following.has(key)) return;
    this.#following.add(key);
    const after = Promise.resolve(this.#options.ready)
      .then(() => {
        if (!this.#stopped) return afterUpdate(sourceId, versionId);
      })
      .catch((error: unknown) => {
        log(`the work after a new version of source ${sourceId} failed: ${describeError(error)}`);
      })
      .finally(() => {
        this.#following.delete(key);
        this.#pending.delete(after);
      });
    this.#pending.add(after);
  }

  /**
   * Runs the work after the move again for a source whose latest version awaits its import scan,
   * because that work failed or the service stopped before it ran.
   */
  async #resume(sourceId: string): Promise<void> {
    try {
      const versionId = await this.#options.library.awaitingScan(sourceId);
      if (versionId !== undefined) this.#follow(sourceId, versionId);
    } catch (error) {
      this.#options.log(
        `the scan of a new version of source ${sourceId} was not looked up: ${describeError(error)}`,
      );
    }
  }

  /**
   * Starts observing the origins of the library's sources and checks each of them once, so that
   * a change made while the service was not running is found.
   */
  async start(): Promise<void> {
    for (const source of await this.#options.library.list()) await this.#resume(source.id);
    const sources = await this.refresh();
    for (const sourceId of sources) {
      if (this.#stopped) return;
      await this.#observedCheck(sourceId);
    }
  }

  /** Observes every observed source of the library and stops observing those that left it. */
  async refresh(): Promise<string[]> {
    const sources = (await this.#options.library.list()).filter((source) => source.observed);
    const wanted = new Map(
      sources.flatMap((source) =>
        source.origin.kind === "path"
          ? [[source.id, { path: source.origin.path, folder: source.kind === "markdownSet" }]]
          : [],
      ),
    );
    for (const [sourceId, observation] of this.#observed) {
      const target = wanted.get(sourceId);
      if (target?.path !== observation.path || target.folder !== observation.folder)
        this.#unobserve(sourceId);
    }
    for (const [sourceId, target] of wanted) {
      if (!this.#observed.has(sourceId)) this.#observe(sourceId, target.path, target.folder);
    }
    return [...wanted.keys()];
  }

  /** Stops every observation; checks that are running finish. */
  stop(): void {
    this.#stopped = true;
    for (const sourceId of [...this.#observed.keys()]) this.#unobserve(sourceId);
  }

  /** Waits for the checks that observation started. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  /**
   * Reads a source's origin again and makes a new version when its content changed. Checks of
   * one source run one after another. Undefined for a source the library does not have.
   */
  update(sourceId: string): Promise<UpdateSourceResponse | undefined> {
    const previous = this.#checks.get(sourceId) ?? Promise.resolve();
    const next = previous.then(() => this.#update(sourceId));
    const barrier = next.catch(() => undefined);
    this.#checks.set(sourceId, barrier);
    void barrier.then(() => {
      if (this.#checks.get(sourceId) === barrier) this.#checks.delete(sourceId);
    });
    return next;
  }

  async #update(sourceId: string): Promise<UpdateSourceResponse | undefined> {
    const { library, documents } = this.#options;
    for (let attempt = 1; ; attempt += 1) {
      const check = await library.checkOrigin(sourceId);
      if (check === undefined) return undefined;
      if (check.outcome !== "changed") {
        await this.#resume(sourceId);
        return check;
      }
      const { update } = check;
      // Rule changes wait for the update, so that none lands on the earlier version after the
      // rules were copied from it.
      const moved = await this.#exclusive(sourceId, () =>
        documents.replaceVersion(sourceId, async (current) => {
          // Another writer's version can appear between the check and the queue.
          if (current.versionId !== update.version.metadata.previous) return undefined;
          const plan = await library.publishVersion(sourceId, update);
          return plan ?? { reanchored: 0, detached: 0, rulesLeft: 0 };
        }),
      );
      if (moved === null) return undefined;
      if (moved === undefined) {
        if (attempt >= CHECK_ATTEMPTS)
          throw new Error(`Source ${sourceId} kept gaining versions while it was checked.`);
        continue;
      }
      const source = await library.summary(sourceId);
      if (source === undefined) return undefined;
      return {
        outcome: "updated",
        source,
        reanchored: moved.reanchored,
        detached: moved.detached,
        rulesLeft: moved.rulesLeft,
      };
    }
  }

  #exclusive<T>(sourceId: string, work: () => Promise<T>): Promise<T> {
    return this.#options.exclusive === undefined ? work() : this.#options.exclusive(sourceId, work);
  }

  #observe(sourceId: string, path: string, folder: boolean): void {
    const observation: Observation = { path, folder };
    this.#observed.set(sourceId, observation);
    this.#arm(sourceId, observation);
  }

  /**
   * Watches the origin. A single file is watched through its folder, filtered by its name, so a
   * save that writes a new file and renames it over the old one is followed. A folder of Markdown
   * files is watched with its subfolders.
   */
  #arm(sourceId: string, observation: Observation): void {
    if (this.#stopped || this.#observed.get(sourceId) !== observation) return;
    const watchFile = this.#options.watch ?? watch;
    const changed = (): void => {
      this.#changed(sourceId, observation);
    };
    const failed = (error: unknown): void => {
      observation.watcher?.close();
      delete observation.watcher;
      this.#options.log(
        `the origin of source ${sourceId} is not observed until the next attempt: ${describeError(error)}`,
      );
      observation.retry = setTimeout(() => {
        delete observation.retry;
        this.#arm(sourceId, observation);
        // A change made while the watch was missing is found by reading the origin again once
        // the watch is back in place.
        if (observation.watcher !== undefined) this.#changed(sourceId, observation);
      }, this.#options.watchRetry ?? WATCH_RETRY);
      observation.retry.unref();
    };
    try {
      observation.watcher = observation.folder
        ? watchFile(observation.path, { recursive: true, persistent: false }, changed)
        : watchFile(dirname(observation.path), { persistent: false }, (_event, name) => {
            if (name === null || name === basename(observation.path)) changed();
          });
      observation.watcher.on("error", failed);
    } catch (error) {
      failed(error);
    }
  }

  #changed(sourceId: string, observation: Observation): void {
    if (this.#stopped || this.#observed.get(sourceId) !== observation) return;
    if (observation.quiet !== undefined) clearTimeout(observation.quiet);
    observation.quiet = setTimeout(() => {
      delete observation.quiet;
      void this.#observedCheck(sourceId);
    }, this.#options.quietPeriod ?? QUIET_PERIOD);
    observation.quiet.unref();
  }

  /** A check that observation started, whose failure is logged. */
  #observedCheck(sourceId: string): Promise<void> {
    const check = this.update(sourceId).then(
      (outcome) => {
        if (outcome?.outcome === "failed")
          this.#options.log(
            `the origin of source ${sourceId} could not be imported again: ${outcome.error.kind}`,
          );
      },
      (error: unknown) => {
        this.#options.log(
          `the origin of source ${sourceId} could not be checked: ${describeError(error)}`,
        );
      },
    );
    this.#pending.add(check);
    void check.finally(() => this.#pending.delete(check));
    return check;
  }

  #unobserve(sourceId: string): void {
    const observation = this.#observed.get(sourceId);
    if (observation === undefined) return;
    this.#observed.delete(sourceId);
    observation.watcher?.close();
    if (observation.quiet !== undefined) clearTimeout(observation.quiet);
    if (observation.retry !== undefined) clearTimeout(observation.retry);
  }
}
