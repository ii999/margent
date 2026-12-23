// Serves the built web core from one directory.

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export class StaticFiles {
  readonly #root: string;

  constructor(root: string) {
    this.#root = resolve(root);
  }

  async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const path = this.#resolve(request.url ?? "/");
    if (path === undefined) {
      response.writeHead(404).end();
      return;
    }
    const file = await this.#findFile(path);
    if (file === undefined) {
      response.writeHead(404).end();
      return;
    }
    // Only the standalone QuickJS worker needs WebAssembly. Its runtime is embedded in that
    // script, so even the worker itself needs no network, imported scripts or child workers.
    if (/^reading-sandbox-[\w-]+\.js$/u.test(basename(file.path))) {
      response.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'wasm-unsafe-eval'; worker-src 'none'",
      );
    }
    response.writeHead(200, {
      "Content-Type": CONTENT_TYPES[extname(file.path).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": file.size,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    await pipeline(createReadStream(file.path), response);
  }

  /** Maps a request target to a path inside the root, or undefined when it leaves the root. */
  #resolve(target: string): string | undefined {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(target, "http://127.0.0.1").pathname);
    } catch {
      return undefined;
    }
    if (pathname.includes("\0")) {
      return undefined;
    }
    const path = resolve(this.#root, `.${pathname}`);
    return path === this.#root || path.startsWith(this.#root + sep) ? path : undefined;
  }

  async #findFile(path: string): Promise<{ path: string; size: number } | undefined> {
    for (const candidate of [path, join(path, "index.html")]) {
      try {
        const stats = await stat(candidate);
        if (stats.isFile()) {
          return { path: candidate, size: stats.size };
        }
      } catch (error) {
        if (!isNotFound(error)) {
          throw error;
        }
      }
    }
    return undefined;
  }
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}
