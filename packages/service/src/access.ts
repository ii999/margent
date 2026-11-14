// Authorization of every HTTP request and WebSocket handshake.
//
// A request is accepted only when it carries the launch secret in a cookie and
// names the service's own loopback address. The cookie keeps out other
// programs on the same computer. The Host check defeats DNS rebinding, where a
// web page reaches 127.0.0.1 under a host name of its own. The Origin check
// keeps a page loaded from any other origin from opening a WebSocket
// connection, which browsers do not restrict by themselves.

import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

export const SECRET_COOKIE_NAME = "interleaf_secret";

export type AccessDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: AccessDenialReason };

/** Recorded in the service log; never sent to the client. */
export type AccessDenialReason =
  "host-mismatch" | "origin-mismatch" | "missing-secret" | "ambiguous-secret" | "wrong-secret";

export class AccessPolicy {
  readonly #host: string;
  readonly #origin: string;
  readonly #secretDigest: Buffer;

  constructor(secret: string, port: number) {
    this.#host = `127.0.0.1:${String(port)}`;
    this.#origin = `http://${this.#host}`;
    this.#secretDigest = digest(secret);
  }

  decide(headers: IncomingHttpHeaders): AccessDecision {
    if (headers.host !== this.#host) {
      return { allowed: false, reason: "host-mismatch" };
    }
    if (headers.origin !== undefined && headers.origin !== this.#origin) {
      return { allowed: false, reason: "origin-mismatch" };
    }
    const presented = cookieValues(headers.cookie, SECRET_COOKIE_NAME);
    const [candidate] = presented;
    if (candidate === undefined) {
      return { allowed: false, reason: "missing-secret" };
    }
    if (presented.length > 1) {
      return { allowed: false, reason: "ambiguous-secret" };
    }
    // Comparing fixed-length digests keeps the comparison constant-time
    // regardless of the length of the presented value.
    if (!timingSafeEqual(digest(candidate), this.#secretDigest)) {
      return { allowed: false, reason: "wrong-secret" };
    }
    return { allowed: true };
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Returns every value of the cookie `name` in a Cookie header, in order. */
function cookieValues(header: string | undefined, name: string): string[] {
  if (header === undefined) {
    return [];
  }
  const values: string[] = [];
  for (const pair of header.split(";")) {
    const separator = pair.indexOf("=");
    if (separator !== -1 && pair.slice(0, separator).trim() === name) {
      values.push(pair.slice(separator + 1).trim());
    }
  }
  return values;
}
