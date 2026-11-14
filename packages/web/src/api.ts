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
} from "@interleaf/protocol";

/** A request that the service answered with an error status. */
export class ServiceError extends Error {
  override readonly name = "ServiceError";
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, code: string | undefined) {
    super(
      `The service answered with status ${String(status)}${code === undefined ? "" : ` (${code})`}.`,
    );
    this.status = status;
    this.code = code;
  }
}

export async function call<Name extends RouteName>(
  name: Name,
  params: RouteParams<Name>,
  body: RouteBody<Name>,
): Promise<RouteResponse<Name>> {
  const route = routes[name];
  const response = await fetch(pathOf(route.path, params as Record<string, string>), {
    method: route.method,
    credentials: "same-origin",
    ...(body === null
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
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
    throw new ServiceError(response.status, code);
  }
  return value as RouteResponse<Name>;
}
