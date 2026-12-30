import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request, type OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { SECRET_COOKIE_NAME } from "./access.js";
import type { Handlers } from "./api.js";
import { EVENTS_PATH, startTransport, type Transport } from "./transport.js";

const SECRET = "0123456789abcdef".repeat(4);
const WRONG_SECRET = "fedcba9876543210".repeat(4);
const PAGE = "<!doctype html><title>test page</title>";
const ASSET = "0123456789abcdef0123456789abcdef.png";

const notFound = () => Promise.resolve({ status: 404, body: { error: "notFound" } } as const);

/** Handlers that answer the library route and record the imports they receive. */
const imports: unknown[] = [];
const handlers: Handlers = {
  subscribeLayer: () => Promise.resolve(false),
  unsubscribeLayer: () => undefined,
  releaseLayer: () => undefined,
  revokeDevice: () => undefined,
  readingWindow: () => undefined,
  library: () => Promise.resolve({ status: 200, body: { sources: [] } }),
  searchReading: notFound,
  importSource: (_params, body) => {
    imports.push(body);
    return Promise.resolve({
      status: 200,
      body: { ok: false, error: { kind: "notFound", path: "/missing" } },
    });
  },
  setSourceTrust: notFound,
  setSourceFiction: notFound,
  listLenses: notFound,
  saveLens: notFound,
  deleteLens: notFound,
  readingTask: notFound,
  cancelReadingTask: notFound,
  startOperation: notFound,
  cancelOperation: notFound,
  pinPopover: notFound,
  dismissPopover: notFound,
  agent: notFound,
  setModel: notFound,
  document: notFound,
  removeSource: notFound,
  chapter: notFound,
  locate: notFound,
  updateSource: notFound,
  versions: notFound,
  versionDocument: notFound,
  versionChapter: notFound,
  versionLayer: notFound,
  setPosition: notFound,
  readerProfile: () => Promise.resolve({ status: 200, body: { entries: [] } }),
  addProfileEntry: notFound,
  updateProfileEntry: notFound,
  deleteProfileEntry: notFound,
  readingHistory: () => Promise.resolve({ status: 200, body: { explained: [], passages: 0 } }),
  deleteHistoryRecord: notFound,
  clearHistory: () => Promise.resolve({ status: 204 }),
  explainedTerms: notFound,
  reportPause: notFound,
  reportGloss: notFound,
  listRules: notFound,
  createRule: notFound,
  updateRule: notFound,
  deleteRule: notFound,
  retryRule: notFound,
  submitTransaction: notFound,
  settings: () =>
    Promise.resolve({
      status: 200,
      body: {
        library: "/library",
        ownWriting: [],
        budget: { mode: "high", lowBudget: { importScan: false, rulesAhead: false } },
        gate: { link: true, image: true },
      },
    }),
  setOwnWriting: notFound,
  setBudget: notFound,
  setGate: notFound,
  allowPatchItem: notFound,
  allowPopoverItem: notFound,
  listConversations: notFound,
  startConversation: notFound,
  getConversation: notFound,
  sendConversationMessage: notFound,
  cancelConversation: notFound,
  deleteConversation: notFound,
  allowConversationItem: notFound,
  scanSource: notFound,
  reportMeasurements: () => Promise.resolve({ status: 204 }),
  measurementReport: notFound,
  measurementExport: notFound,
  usageSummary: notFound,
};

let webRoot: string;
let transport: Transport;
let address: string;

beforeAll(async () => {
  webRoot = await mkdtemp(join(tmpdir(), "margent-transport-"));
  await writeFile(join(webRoot, "index.html"), PAGE);
  await writeFile(join(webRoot, "reading-sandbox-abc123.js"), "");
  transport = await startTransport({
    secret: SECRET,
    webRoot,
    log: () => undefined,
    handlers: () => handlers,
    fetched: () => Promise.resolve(undefined),
    asset: (_source, _version, name) =>
      Promise.resolve(
        name === ASSET ? { bytes: new Uint8Array([1, 2, 3]), mediaType: "image/png" } : undefined,
      ),
  });
  address = `127.0.0.1:${String(transport.port)}`;
});

afterAll(async () => {
  await transport.close();
  await rm(webRoot, { recursive: true });
});

interface Reply {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

function send(
  method: string,
  path: string,
  headers: OutgoingHttpHeaders,
  body?: string,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { host: "127.0.0.1", port: transport.port, method, path, headers, setHost: false },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (text += chunk));
        response.on("end", () => {
          resolve({ status: response.statusCode ?? 0, body: text, headers: response.headers });
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

async function get(
  path: string,
  headers: OutgoingHttpHeaders,
): Promise<{ status: number; body: string }> {
  const { status, body } = await send("GET", path, headers);
  return { status, body };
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
    expect(result).toEqual({ hello: { type: "hello", service: "margent" } });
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

describe("service interface", () => {
  const authorized = (): OutgoingHttpHeaders => ({ Host: address, Cookie: cookie });

  it("answers a route with JSON and a content security policy limited to the service", async () => {
    const reply = await send("GET", "/api/library", authorized());
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({ sources: [] });
    const policy = String(reply.headers["content-security-policy"]);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`connect-src http://${address} ws://${address}`);
    expect(policy).not.toMatch(/\*|https?:\/\/(?!127\.0\.0\.1)/u);
  });

  it("puts the content security policy on the web core's pages", async () => {
    const reply = await send("GET", "/", authorized());
    expect(String(reply.headers["content-security-policy"])).toContain(
      `script-src http://${address}`,
    );
  });

  it("permits WebAssembly only in the standalone reading worker and disables its network", async () => {
    const page = await send("GET", "/", authorized());
    expect(page.headers["content-security-policy"]).not.toContain("unsafe-eval");
    const worker = await send("GET", "/reading-sandbox-abc123.js", authorized());
    expect(worker.headers["content-security-policy"]).toBe(
      "default-src 'none'; script-src 'wasm-unsafe-eval'; worker-src 'none'",
    );
  });

  it("passes a body that matches the route's schema to the handler", async () => {
    const input = { input: { kind: "path", path: "/missing" } };
    const reply = await send(
      "POST",
      "/api/library/import",
      { ...authorized(), "Content-Type": "application/json" },
      JSON.stringify(input),
    );
    expect(reply.status).toBe(200);
    expect(imports.at(-1)).toEqual(input);
  });

  const invalid: [string, OutgoingHttpHeaders, string | undefined][] = [
    ["no body", { "Content-Type": "application/json" }, undefined],
    [
      "a body of another shape",
      { "Content-Type": "application/json" },
      '{"input":{"kind":"disk"}}',
    ],
    ["a body that is not JSON", { "Content-Type": "application/json" }, "{"],
    [
      "a body of another content type",
      { "Content-Type": "text/plain" },
      '{"input":{"kind":"path","path":"/a"}}',
    ],
  ];

  it.each(invalid)("refuses a request with %s", async (_label, headers, body) => {
    const before = imports.length;
    const reply = await send("POST", "/api/library/import", { ...authorized(), ...headers }, body);
    expect(reply.status).toBe(400);
    expect(imports.length).toBe(before);
  });

  it("refuses path parameters that do not match the schema", async () => {
    const reply = await send("GET", "/api/sources/..%2f..%2fetc/chapters/x", authorized());
    expect(reply.status).toBe(400);
  });

  it("answers an unknown route with 404 and a known route with another method with 405", async () => {
    expect((await send("GET", "/api/nothing", authorized())).status).toBe(404);
    expect((await send("DELETE", "/api/library", authorized())).status).toBe(405);
  });

  it("serves an asset with a policy that runs and loads nothing", async () => {
    const reply = await send(
      "GET",
      `/api/sources/abcdefghij/versions/klmnopqrst/assets/${ASSET}`,
      authorized(),
    );
    expect(reply.status).toBe(200);
    expect(reply.headers["content-type"]).toBe("image/png");
    expect(String(reply.headers["content-security-policy"])).toContain("sandbox");
  });

  it("refuses asset names that are not content hashes", async () => {
    const reply = await send(
      "GET",
      "/api/sources/abcdefghij/versions/klmnopqrst/assets/..%2fdocument.json",
      authorized(),
    );
    expect(reply.status).toBe(404);
  });
});
