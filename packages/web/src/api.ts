/**
 * The client of the service interface. The web core is served by the service it talks to, so
 * requests go to the page's own origin, and the launch secret travels in a cookie that the page
 * cannot read.
 */

import {
  pathOf,
  routes,
  type RouteBody,
  type RouteName,
  type RouteParams,
  type RouteResponse,
} from "@margent/protocol";

import { isOffline, OfflineError } from "./mobile-cache.js";

export const clientId = crypto.randomUUID();

/** A request that the service answered with an error status. */
export class ServiceError extends Error {
  override readonly name = "ServiceError";
  readonly status: number;
  readonly code: string | undefined;
  readonly reason: string | undefined;

  constructor(status: number, code: string | undefined, reason?: string) {
    super(
      `The service answered with status ${String(status)}${code === undefined ? "" : ` (${code})`}.`,
    );
    this.status = status;
    this.code = code;
    this.reason = reason;
  }
}

/** Whether a request failed because its source was removed from the library. */
export function isSourceRemoved(error: unknown): boolean {
  return error instanceof ServiceError && error.status === 410;
}

export async function call<Name extends RouteName>(
  name: Name,
  params: RouteParams<Name>,
  body: RouteBody<Name>,
  signal?: AbortSignal,
): Promise<RouteResponse<Name>> {
  if (isOffline()) throw new OfflineError();
  const route = routes[name];
  const payload = body === null ? undefined : JSON.stringify(body);
  // The last position and a small measurement batch can be sent as the page unloads.
  // Reserve space for the position in the browser's shared 64 KiB keepalive budget.
  const keepalive =
    name === "setPosition" ||
    (name === "reportMeasurements" &&
      payload !== undefined &&
      new Blob([payload]).size <= 32 * 1024);
  const response = await fetch(pathOf(route.path, params as Record<string, string>), {
    method: route.method,
    credentials: "same-origin",
    keepalive,
    ...(signal === undefined ? {} : { signal }),
    ...(payload === undefined
      ? {}
      : {
          headers: {
            "Content-Type": "application/json",
            ...((name === "startConversation" || name === "sendConversationMessage") && {
              "X-Margent-Client": clientId,
            }),
          },
          body: payload,
        }),
  });
  if (response.status === 204) {
    return null;
  }
  const value: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code =
      typeof value === "object" &&
      value !== null &&
      "error" in value &&
      typeof value.error === "string"
        ? value.error
        : undefined;
    const reason =
      typeof value === "object" &&
      value !== null &&
      "reason" in value &&
      typeof value.reason === "string"
        ? value.reason
        : undefined;
    throw new ServiceError(response.status, code, reason);
  }
  return value as RouteResponse<Name>;
}
