/** Bounded HTTP requests for web pages and remote images. */

import type { Result } from "@margent/document";
import type { LoadedImage } from "./assets.js";
import { LocalNetworkError } from "./public-fetch.js";

export interface Fetched {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  /** The address after redirects. */
  readonly finalUrl: string;
}

export interface FetchLimits {
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly accept: string;
}

export type FetchFailure =
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "localNetwork"; readonly reason: string }
  | { readonly kind: "tooLarge"; readonly limitBytes: number };

/** Identifies the product to servers in the form browsers use, which some servers require. */
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Margent/0.1";

export const PAGE_LIMITS: FetchLimits = {
  maxBytes: 50 * 1024 * 1024,
  timeoutMs: 60_000,
  accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
};

export const IMAGE_LIMITS: FetchLimits = {
  maxBytes: 50 * 1024 * 1024,
  timeoutMs: 60_000,
  accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5",
};

/** Fetches an address and reads its body up to a size limit. */
export async function fetchBytes(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  limits: FetchLimits,
  signal?: AbortSignal,
): Promise<Result<Fetched, FetchFailure>> {
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { accept: limits.accept, "user-agent": USER_AGENT },
      redirect: "follow",
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
    });
  } catch (error) {
    if (error instanceof Error && error.cause instanceof LocalNetworkError)
      return { ok: false, error: { kind: "localNetwork", reason: error.cause.message } };
    return { ok: false, error: { kind: "failed", reason: describeError(error) } };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return {
      ok: false,
      error: {
        kind: "failed",
        reason: `HTTP ${String(response.status)} ${response.statusText}`.trim(),
      },
    };
  }
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limits.maxBytes) {
    await response.body?.cancel();
    return { ok: false, error: { kind: "tooLarge", limitBytes: limits.maxBytes } };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const reader = response.body?.getReader();
    for (;;) {
      if (reader === undefined) {
        break;
      }
      const { done, value } = (await reader.read()) as { done: boolean; value?: Uint8Array };
      if (done || value === undefined) {
        break;
      }
      total += value.byteLength;
      if (total > limits.maxBytes) {
        await reader.cancel();
        return { ok: false, error: { kind: "tooLarge", limitBytes: limits.maxBytes } };
      }
      chunks.push(value);
    }
  } catch (error) {
    return { ok: false, error: { kind: "failed", reason: describeError(error) } };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    ok: true,
    value: {
      bytes,
      contentType: response.headers.get("content-type") ?? "",
      finalUrl: response.url === "" ? url : response.url,
    },
  };
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
    return `${error.message}${cause}`;
  }
  return String(error);
}

/** Loads a remote image for `loadImages`. */
export function remoteImage(
  fetchImpl: typeof globalThis.fetch,
  url: string,
): () => Promise<LoadedImage> {
  return async () => {
    const fetched = await fetchBytes(fetchImpl, url, IMAGE_LIMITS);
    if (fetched.ok) {
      return { ok: true, value: fetched.value.bytes };
    }
    return {
      ok: false,
      error:
        fetched.error.kind === "tooLarge"
          ? `larger than ${String(fetched.error.limitBytes)} bytes`
          : fetched.error.reason,
      ...(fetched.error.kind === "localNetwork" ? { localNetwork: true } : {}),
    };
  };
}
