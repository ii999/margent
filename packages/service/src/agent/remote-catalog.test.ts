// Remote model catalog refresh and disk caching in PiRuntime against a local mock catalog server.

import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Installation } from "../library/installation.js";
import { AgentSettings } from "./agent.js";
import { Credentials } from "./credentials.js";
import { PiRuntime } from "./pi.js";
import { OFFERED_PROVIDERS, type Endpoint } from "./providers.js";

const ENDPOINT_ID = "endpoint-0123456789ab";
const FUTURE_LAST_MODIFIED = "Wed, 01 Jan 2031 00:00:00 GMT";

/** A model that no release of pi has built in, as the catalog service describes it. */
function remoteModel(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    id: "gemini-test-next",
    name: "Gemini Test Next",
    api: "google-generative-ai",
    provider: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0 },
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    type: "chat",
    ...overrides,
  };
}

function customEndpoint(): Endpoint {
  return {
    id: ENDPOINT_ID,
    name: "Local gateway",
    baseUrl: "http://127.0.0.1:9/v1",
    models: [{ id: "local-reader", contextWindow: 32_000, maxTokens: 4_000 }],
  };
}

function stubInstallation(): Installation {
  return { model: null, setModel: () => Promise.resolve() } as unknown as Installation;
}

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function startCatalogServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ readonly server: Server; readonly baseUrl: string }> {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  cleanups.push(async () => {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });
  return { server, baseUrl: `http://127.0.0.1:${String(port)}` };
}

async function tempDir(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "margent-catalog-"));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

describe("remote model catalog refresh", () => {
  it("refreshes configured built-in providers, notifies listeners, shares catalogs with sessions, and caches on disk", async () => {
    const requestedPaths: string[] = [];
    const userAgents = new Set<string | undefined>();
    const { server, baseUrl } = await startCatalogServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      requestedPaths.push(url.pathname);
      userAgents.add(request.headers["user-agent"]);
      if (url.pathname === "/api/models/providers/google") {
        response.writeHead(200, {
          "content-type": "application/json",
          "last-modified": FUTURE_LAST_MODIFIED,
          etag: '"google-v1"',
        });
        response.end(JSON.stringify([remoteModel()]));
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const folder = await tempDir();
    const cachePath = join(folder, "model-catalog.json");
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const logs: string[] = [];
    let changeCount = 0;
    let notifyChanged: (() => void) | undefined;
    const firstChange = new Promise<void>((resolve) => {
      notifyChanged = resolve;
    });

    const runtime = await PiRuntime.create({
      credentials,
      remoteCatalog: {
        baseUrl,
        cachePath,
        refreshIntervalMs: 0,
        onChange: () => {
          changeCount += 1;
          notifyChanged?.();
        },
        log: (message) => logs.push(message),
      },
    });
    cleanups.push(() => {
      runtime.dispose();
    });

    // No network requests run before any built-in provider has a credential.
    expect(requestedPaths).toEqual([]);
    expect(runtime.model("google", "gemini-test-next")).toBeUndefined();

    credentials.replace({
      keys: { google: "sk-google-test", [ENDPOINT_ID]: "sk-ep-test" },
      agreed: ["google", ENDPOINT_ID],
      endpoints: [customEndpoint()],
      refused: [],
    });

    await firstChange;
    await runtime.refreshCatalog();

    // A request in pi's name would receive the catalog for the embedded release, not the newest one.
    expect([...userAgents]).toEqual(["Margent"]);
    expect(requestedPaths).toEqual(["/api/models/providers/google"]);
    expect(changeCount).toBe(1);
    expect(runtime.model("google", "gemini-test-next")).toMatchObject({
      provider: "google",
      id: "gemini-test-next",
      name: "Gemini Test Next",
      contextWindow: 1_048_576,
    });

    const settings = new AgentSettings({
      runtime,
      credentials,
      installation: stubInstallation(),
    });
    expect(settings.status().models.some((model) => model.id === "gemini-test-next")).toBe(true);

    // A session created for a refreshed remote model resolves it through the shared store.
    const session = await runtime.startSession({
      model: { provider: "google", id: "gemini-test-next" },
      systemPrompt: "You help the reader.",
      tools: [],
      history: [],
      thinkingLevel: "medium",
      onUsage: () => undefined,
    });
    session.dispose();

    // A second refresh inside the freshness window reuses the cache without hitting the network.
    await runtime.refreshCatalog();
    expect(requestedPaths).toEqual(["/api/models/providers/google"]);
    expect(changeCount).toBe(1);

    // The refreshed catalog is persisted in Margent's cache file.
    const cached = JSON.parse(await readFile(cachePath, "utf8")) as Record<string, unknown>;
    expect(cached).toHaveProperty("google");

    // Shut down the server to verify offline restoration on a fresh runtime instance.
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });

    const offlineLogs: string[] = [];
    const offlineCredentials = new Credentials(OFFERED_PROVIDERS);
    const restored = await PiRuntime.create({
      credentials: offlineCredentials,
      remoteCatalog: {
        baseUrl,
        cachePath,
        refreshIntervalMs: 0,
        log: (message) => offlineLogs.push(message),
      },
    });
    cleanups.push(() => {
      restored.dispose();
    });

    // Restored immediately from `cachePath` before credentials or network access.
    expect(restored.model("google", "gemini-test-next")).toMatchObject({
      provider: "google",
      id: "gemini-test-next",
    });

    offlineCredentials.replace({
      keys: { google: "sk-google-test" },
      agreed: ["google"],
      endpoints: [],
      refused: [],
    });
    // Force a network refresh while offline; the cached model remains intact and errors are logged.
    await restored.refreshCatalog({ force: true });
    expect(restored.model("google", "gemini-test-next")).toMatchObject({
      provider: "google",
      id: "gemini-test-next",
    });
    expect(offlineLogs.some((line) => line.includes("model catalog refresh failed"))).toBe(true);
    expect(logs.some((line) => line.includes("model catalog updated for google"))).toBe(true);
  });

  it("withholds models that the embedded pi cannot call and keeps their last usable definition", async () => {
    const catalogs = [
      [remoteModel({ compat: { thinkingConfig: "level" } })],
      [
        remoteModel({ contextWindow: 9, compat: { settingOfALaterPi: true } }),
        remoteModel({ id: "gemini-test-value", compat: { thinkingConfig: "of-a-later-pi" } }),
        remoteModel({ id: "gemini-test-api", api: "api-of-a-later-pi" }),
        remoteModel({ id: "gemini-test-malformed", contextWindow: "large" }),
        remoteModel({ id: "gemini-test-usable" }),
      ],
    ];
    const validators: (string | undefined)[] = [];
    const { baseUrl } = await startCatalogServer((request, response) => {
      const catalog = catalogs[Math.min(validators.length, catalogs.length - 1)];
      validators.push(request.headers["if-none-match"]);
      response.writeHead(200, {
        "last-modified": FUTURE_LAST_MODIFIED,
        etag: `"v${String(validators.length)}"`,
      });
      response.end(JSON.stringify(catalog));
    });
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const logs: string[] = [];
    const runtime = await PiRuntime.create({
      credentials,
      remoteCatalog: { baseUrl, refreshIntervalMs: 0, log: (message) => logs.push(message) },
    });
    cleanups.push(() => {
      runtime.dispose();
    });
    credentials.replace({
      keys: { google: "sk-google-test" },
      agreed: ["google"],
      endpoints: [],
      refused: [],
    });
    await expect.poll(() => runtime.model("google", "gemini-test-next")).toBeDefined();
    await runtime.refreshCatalog();
    await runtime.refreshCatalog({ force: true });

    expect(runtime.model("google", "gemini-test-next")).toMatchObject({ contextWindow: 1_048_576 });
    expect(runtime.model("google", "gemini-test-usable")).toBeDefined();
    for (const id of ["gemini-test-value", "gemini-test-api", "gemini-test-malformed"]) {
      expect(runtime.model("google", id)).toBeUndefined();
    }
    expect(logs).toContain(
      "model catalog for google has 4 models that the embedded pi cannot call: gemini-test-next, gemini-test-value, gemini-test-api, gemini-test-malformed",
    );

    // An incomplete catalog is requested in full again, so that an upgraded pi receives the rest.
    await runtime.refreshCatalog({ force: true });
    expect(validators).toEqual([undefined, '"v1"', undefined]);
  });

  it("recovers from a malformed cache file and aborts in-flight refreshes on dispose", async () => {
    let requestArrived: (() => void) | undefined;
    const arrived = new Promise<void>((resolve) => {
      requestArrived = resolve;
    });
    const pendingResponses: ServerResponse[] = [];
    const { baseUrl } = await startCatalogServer((_request, response) => {
      pendingResponses.push(response);
      requestArrived?.();
    });
    cleanups.push(() => {
      for (const response of pendingResponses) response.destroy();
    });

    const folder = await tempDir();
    const cachePath = join(folder, "model-catalog.json");
    await writeFile(cachePath, "{not valid json", "utf8");

    const logs: string[] = [];
    let changed = false;
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({
      credentials,
      remoteCatalog: {
        baseUrl,
        cachePath,
        refreshIntervalMs: 0,
        onChange: () => {
          changed = true;
        },
        log: (message) => logs.push(message),
      },
    });

    expect(logs.some((line) => line.includes("model catalog cache could not be read"))).toBe(true);
    const google = OFFERED_PROVIDERS.find((provider) => provider.id === "google");
    expect(runtime.models("google").map((model) => model.id)).toContain(google?.defaultModel);

    credentials.replace({
      keys: { google: "sk-google-test" },
      agreed: ["google"],
      endpoints: [],
      refused: [],
    });
    await arrived;

    runtime.dispose();
    await runtime.refreshCatalog();
    expect(changed).toBe(false);
  });
});
