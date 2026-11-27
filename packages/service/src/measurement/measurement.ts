// Measurement of reading with the product. The service records what it handles itself, such as the
// start of an operation or a patch the agent wrote, and takes the events that only a window sees.
// The records go to the writer's measurement log and hold IDs, kinds, times, and counts, never text.

import type { Patch, PatchLayer, Transaction } from "@interleaf/document";
import {
  EXPORT_FORMAT,
  type MeasurementEvent,
  type MeasurementExport,
  type MeasurementReport,
  type Period,
  type UsageSummary,
} from "@interleaf/protocol";
import { MAX_DRIFT } from "../library/clock.js";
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
 * conversations, for a transaction of the service, and the agent patches that the reader removed
 * or switched off, for a transaction of a client.
 */
export function transactionMeasurements(
  sourceId: string,
  previous: PatchLayer,
  transaction: Transaction,
  byClient: boolean,
): ServiceMeasurement[] {
  const before = new Map(previous.patches.map((patch) => [patch.id, patch]));
  const measurements: ServiceMeasurement[] = [];
  for (const operation of transaction.operations) {
    if (!byClient) {
      if (operation.type === "add" && countsAsCreated(operation.patch)) {
        measurements.push(created(sourceId, operation.patch));
      }
      continue;
    }
    const patchId =
      operation.type === "remove" || operation.type === "setEnabled"
        ? operation.patchId
        : undefined;
    const patch = patchId === undefined ? undefined : before.get(patchId);
    if (patch?.author !== "agent") continue;
    if (operation.type === "remove") {
      measurements.push({ kind: "patchReverted", sourceId, patchId: patch.id, how: "removed" });
    } else if (operation.type === "setEnabled" && !operation.enabled && patch.enabled) {
      measurements.push({ kind: "patchReverted", sourceId, patchId: patch.id, how: "switchedOff" });
    }
  }
  return measurements;
}

/** The reverts of the agent patches that a rule deletion removes. */
export function deletedRuleMeasurements(
  sourceId: string,
  patches: readonly Patch[],
): ServiceMeasurement[] {
  return patches
    .filter((patch) => patch.author === "agent")
    .map((patch) => ({ kind: "patchReverted", sourceId, patchId: patch.id, how: "removed" }));
}

function countsAsCreated(patch: Patch): boolean {
  return patch.author === "agent" || patch.operation === "conversation";
}

function created(sourceId: string, patch: Patch): ServiceMeasurement {
  return {
    kind: "patchCreated",
    sourceId,
    patchId: patch.id,
    operation: patch.operation,
    listing: patch.operation === "rewrite" && patch.verification !== undefined,
  };
}
