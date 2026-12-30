// Measurement of reading with the product. The service records what it handles itself, such as an
// operation it accepted or a patch the agent wrote, and takes the events that only a window sees.
// The records go to the writer's measurement log and hold IDs, kinds, times, and counts, never text.

import type { Patch, PatchLayer, Transaction } from "@margent/document";
import {
  EXPORT_FORMAT,
  type Action,
  type MeasurementEvent,
  type MeasurementExport,
  type MeasurementReport,
  type Period,
  type StartedKind,
  type UsageSummary,
} from "@margent/protocol";
import { MAX_DRIFT } from "../library/clock.js";
import { measurementKey } from "../library/ids.js";
import type { Installation } from "../library/installation.js";
import type { Library } from "../library/library.js";
import type { ServiceMeasurement } from "../library/storage.js";
import { measurementReport, usageSummary } from "./report.js";

export interface MeasurementOptions {
  readonly library: Library;
  readonly installation: Installation;
  /** The version of the application, absent when the service runs without it. */
  readonly application?: string;
  readonly log: (message: string) => void;
  readonly now?: () => number;
}

export class Measurement {
  readonly #options: MeasurementOptions;
  readonly #now: () => number;

  constructor(options: MeasurementOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /**
   * Records the events a window observed. Events dated more than a day from the service's clock
   * cannot be placed in a period and are left out with a log line.
   */
  async record(events: readonly MeasurementEvent[]): Promise<void> {
    const now = this.#now();
    const kept = events.filter((event) => Math.abs(event.at - now) <= MAX_DRIFT);
    if (kept.length < events.length) {
      this.#options.log(
        `${String(events.length - kept.length)} measurement events were left out: their time is more than a day from the clock`,
      );
    }
    if (kept.length > 0) await this.#options.library.recordMeasurementEvents(kept);
  }

  async report(period: Period): Promise<MeasurementReport> {
    return measurementReport(await this.#options.library.readMeasurements(), period).report;
  }

  async export(period: Period): Promise<MeasurementExport> {
    const [records, installation] = await Promise.all([
      this.#options.library.readMeasurements(),
      this.#options.installation.measurementId(),
    ]);
    const { report, sessions } = measurementReport(records, period);
    return {
      format: EXPORT_FORMAT,
      exportedAt: this.#now(),
      application: this.#options.application ?? "development",
      installation,
      report,
      sessions,
    };
  }

  async usage(period: Period): Promise<UsageSummary> {
    const [records, sources] = await Promise.all([
      this.#options.library.readUsage(),
      this.#options.library.list(),
    ]);
    const titles = new Map(sources.map((source) => [source.id, source.title]));
    return usageSummary(records, period, (sourceId) => titles.get(sourceId) ?? null);
  }
}

/**
 * The measurements of a committed transaction: the patches the agent wrote and passage
 * conversations, for a transaction of the service, and for a transaction of a client the agent
 * patches it saved or reverted. A client saves an agent patch when the reader pins a popover or
 * keeps a suggestion. A client's operations apply in order, so a patch counts by its state before
 * and after the whole transaction: one that is there only afterwards was saved, one that is gone
 * afterwards was removed, and one that was on before and is off afterwards was switched off. Each
 * patch counts at most once. Undoing a removal saves the patch again, and the report counts a patch
 * from the first time it was saved.
 */
export function transactionMeasurements(
  sourceId: string,
  previous: PatchLayer,
  transaction: Transaction,
  byClient: boolean,
): ServiceMeasurement[] {
  if (!byClient) {
    return transaction.operations.flatMap((operation) =>
      operation.type === "add" && countsAsCreated(operation.patch)
        ? [created(sourceId, operation.patch)]
        : [],
    );
  }
  const before = new Map(previous.patches.map((patch) => [patch.id, patch]));
  // The state of each patch the transaction touches, after its operations in order.
  const after = new Map<string, { present: boolean; enabled: boolean; patch?: Patch }>();
  for (const operation of transaction.operations) {
    const patchId =
      operation.type === "add" || operation.type === "replace"
        ? operation.patch.id
        : operation.patchId;
    const state = after.get(patchId) ?? {
      present: before.has(patchId),
      enabled: before.get(patchId)?.enabled ?? false,
    };
    if (operation.type === "add" || operation.type === "replace")
      after.set(patchId, {
        present: true,
        enabled: operation.patch.enabled,
        patch: operation.patch,
      });
    else if (operation.type === "remove") after.set(patchId, { ...state, present: false });
    else if (operation.type === "setEnabled")
      after.set(patchId, { ...state, enabled: operation.enabled });
    else after.set(patchId, state);
  }
  const measurements: ServiceMeasurement[] = [];
  for (const [patchId, state] of after) {
    const patch = before.get(patchId);
    if (patch === undefined && state.present && state.patch?.author === "agent")
      measurements.push(created(sourceId, state.patch));
    if (patch?.author !== "agent") continue;
    const how = !state.present
      ? "removed"
      : patch.enabled && !state.enabled
        ? "switchedOff"
        : undefined;
    if (how !== undefined)
      measurements.push({
        kind: "patchReverted",
        sourceId,
        patch: measurementKey(sourceId, patchId),
        how,
      });
  }
  return measurements;
}

/** A start the reader made in the reading session `sessionId`, which the service accepted. */
export function startMeasurement(
  sourceId: string,
  sessionId: string | undefined,
  what: StartedKind,
  action?: Action,
): ServiceMeasurement {
  return {
    kind: "started",
    sourceId,
    ...(sessionId === undefined ? {} : { sessionId }),
    what,
    ...(action === undefined ? {} : { action }),
  };
}

/** The reverts of the agent patches that the deletion of a rule removes. */
export function deletedRuleMeasurements(
  sourceId: string,
  patches: readonly Patch[],
): ServiceMeasurement[] {
  return patches
    .filter((patch) => patch.author === "agent")
    .map((patch) => ({
      kind: "patchReverted",
      sourceId,
      patch: measurementKey(sourceId, patch.id),
      how: "removed",
    }));
}

function countsAsCreated(patch: Patch): boolean {
  return patch.author === "agent" || patch.operation === "conversation";
}

function created(sourceId: string, patch: Patch): ServiceMeasurement {
  return {
    kind: "patchCreated",
    sourceId,
    patch: measurementKey(sourceId, patch.id),
    operation: patch.operation,
    listing: patch.operation === "rewrite" && patch.verification !== undefined,
  };
}
