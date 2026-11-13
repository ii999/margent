import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request, type OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { SECRET_COOKIE_NAME } from "./access.js";
import { EVENTS_PATH, startTransport, type Transport } from "./transport.js";

const SECRET = "0123456789abcdef".repeat(4);
const WRONG_SECRET = "fedcba9876543210".repeat(4);
const PAGE = "<!doctype html><title>test page</title>";

let webRoot: string;
let transport: Transport;
let address: string;

beforeAll(async () => {
  webRoot = await mkdtemp(join(tmpdir(), "interleaf-transport-"));
  await writeFile(join(webRoot, "index.html"), PAGE);
  transport = await startTransport({ secret: SECRET, webRoot, log: () => undefined });
  address = `127.0.0.1:${String(transport.port)}`;
});

afterAll(async () => {
  await transport.close();
  await rm(webRoot, { recursive: true });
});

function get(
  path: string,
  headers: OutgoingHttpHeaders,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { host: "127.0.0.1", port: transport.port, path, headers, setHost: false },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () => {
          resolve({ status: response.statusCode ?? 0, body });
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}

function openEvents(
  headers: Record<string, string>,
): Promise<{ status: number } | { hello: unknown }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${String(transport.port)}${EVENTS_PATH}`, {
      headers,
    });
    socket.on("unexpected-response", (_request, response) => {
      resolve({ status: response.statusCode ?? 0 });
      socket.terminate();
    });
    socket.on("message", (data: Buffer) => {
      resolve({ hello: JSON.parse(data.toString()) as unknown });
      socket.close();
    });
    socket.on("error", reject);
  });
}

const cookie = `${SECRET_COOKIE_NAME}=${SECRET}`;

describe("HTTP requests", () => {
  it("serves the web core with the secret cookie and the service's own host", async () => {
    const response = await get("/", { Host: address, Cookie: cookie });
    expect(response).toEqual({ status: 200, body: PAGE });
  });

  it("accepts the secret among other cookies and a matching origin", async () => {
    const response = await get("/index.html", {
      Host: address,
      Origin: `http://${address}`,
      Cookie: `theme=dark; ${cookie}; other=1`,
    });
    expect(response.status).toBe(200);
  });

  const refused: [string, () => OutgoingHttpHeaders][] = [
    ["no cookie", () => ({ Host: address })],
    ["a wrong secret", () => ({ Host: address, Cookie: `${SECRET_COOKIE_NAME}=${WRONG_SECRET}` })],
    ["a truncated secret", () => ({ Host: address, Cookie: cookie.slice(0, -1) })],
    [
      "the secret cookie twice",
      () => ({ Host: address, Cookie: `${cookie}; ${SECRET_COOKIE_NAME}=${WRONG_SECRET}` }),
    ],
    ["another host name", () => ({ Host: `localhost:${String(transport.port)}`, Cookie: cookie })],
    ["another port", () => ({ Host: "127.0.0.1:1", Cookie: cookie })],
    ["another origin", () => ({ Host: address, Origin: "http://example.com", Cookie: cookie })],
    ["a null origin", () => ({ Host: address, Origin: "null", Cookie: cookie })],
    ["no Host header", () => ({ Cookie: cookie })],
  ];

  it.each(refused)("refuses a request with %s and gives no detail", async (_label, headers) => {
    const response = await get("/", headers());
    expect(response).toEqual({ status: 403, body: "" });
  });

  it("does not serve files outside the web root", async () => {
    const response = await get("/..%2f..%2f..%2fetc%2fpasswd", { Host: address, Cookie: cookie });
    expect(response.status).toBe(404);
  });
});

describe("events connection", () => {
  it("sends hello after an authorized handshake", async () => {
    const result = await openEvents({ Host: address, Origin: `http://${address}`, Cookie: cookie });
    expect(result).toEqual({ hello: { type: "hello", service: "interleaf" } });
  });

  it("refuses a handshake without the secret", async () => {
    const result = await openEvents({ Host: address, Origin: `http://${address}` });
    expect(result).toEqual({ status: 403 });
  });

  it("refuses a handshake from another origin", async () => {
    const result = await openEvents({ Host: address, Origin: "http://evil.test", Cookie: cookie });
    expect(result).toEqual({ status: 403 });
  });

  it("refuses a handshake that names another host", async () => {
    const result = await openEvents({
      Host: `rebound.test:${String(transport.port)}`,
      Cookie: cookie,
    });
    expect(result).toEqual({ status: 403 });
  });
});
