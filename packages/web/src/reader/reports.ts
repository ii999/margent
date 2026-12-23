import { isOffline } from "../mobile-cache.js";
import type { Connection } from "../connection.js";

interface Report<Request> {
  readonly request: Request;
  readonly qualifiedAt: number;
  status: "pending" | "sending" | "reported" | "expired";
}

/**
 * How long an undelivered report is retried. The service keeps receipts of the newest report IDs,
 * enough for every report that can qualify within this time; a retry after it could record the
 * report a second time.
 */
const RETRY_LIMIT_MS = 60 * 60_000;

/**
 * Reports to the reading history that the service deduplicates by the ID the client chose. A
 * report keeps its request, and so its ID, across retries: a failed one is sent again when the
 * connection to the service is restored.
 */
export class ReportQueue<Request> {
  readonly #reports: Report<Request>[] = [];
  readonly #deliver: (request: Request) => Promise<unknown>;
  readonly #description: string;
  #reconnects = 0;

  /** `description` names the report in the system log, such as "a reading pause". */
  constructor(deliver: (request: Request) => Promise<unknown>, description: string) {
    this.#deliver = deliver;
    this.#description = description;
  }

  /** Sends the reports that are still pending whenever the connection is restored. */
  follow(connection: Connection): () => void {
    return connection.onState((state) => {
      if (state !== "connected") return;
      this.#reconnects++;
      for (const report of this.#reports) void this.#send(report);
    });
  }

  add(request: Request): void {
    const report: Report<Request> = { request, qualifiedAt: Date.now(), status: "pending" };
    this.#reports.push(report);
    void this.#send(report);
  }

  async #send(report: Report<Request>): Promise<void> {
    if (report.status !== "pending" || isOffline()) return;
    report.status = "sending";
    let attempt: number;
    do {
      if (Date.now() - report.qualifiedAt > RETRY_LIMIT_MS) {
        report.status = "expired";
        const subject = this.#description.charAt(0).toUpperCase() + this.#description.slice(1);
        console.error(`${subject} was not recorded because it could not be sent within an hour`);
        return;
      }
      attempt = this.#reconnects;
      try {
        await this.#deliver(report.request);
        report.status = "reported";
        return;
      } catch (error) {
        console.error(`Could not record ${this.#description}`, error);
      }
      // A reconnect can arrive before the failed request settles.
    } while (attempt !== this.#reconnects);
    report.status = "pending";
  }
}
