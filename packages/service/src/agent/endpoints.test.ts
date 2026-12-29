// OpenAI-compatible endpoints the reader added in the shell, from the credentials line to a model
// call at the endpoint's address, against a local server that answers as such an endpoint does.

import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LaunchConfigError, parseShellMessage } from "../launch.js";
import { Credentials } from "./credentials.js";
import { PiRuntime } from "./pi.js";
import { OFFERED_PROVIDERS, type Endpoint } from "./providers.js";
import { AgentSettings } from "./agent.js";
import { createHandlers } from "../api.js";
import { HybridClock } from "../library/clock.js";
import { FileStorage } from "../library/file-storage.js";
import { Installation } from "../library/installation.js";
import { Library } from "../library/library.js";
import { createParts } from "../testing/agent.js";

const ID = "endpoint-0123456789ab";
const KEY = "sk-gateway-5d1f0e9c8b7a6f5e";

interface Received {
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
}

let server: Server;
let address: string;
let received: Received[];
let requestTool: boolean;
let answerRequest: ((request: Received) => string) | undefined;

beforeEach(async () => {
  received = [];
  requestTool = false;
  answerRequest = undefined;
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const recorded = {
        url: request.url,
        headers: request.headers,
        body: JSON.parse(body) as Record<string, unknown>,
      };
      received.push(recorded);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (choice: object, usage?: object) =>
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, ...choice }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
      if (requestTool) {
        requestTool = false;
        response.write(
          chunk({
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "test-tool",
                  type: "function",
                  function: { name: "read_blocks", arguments: "{}" },
                },
              ],
            },
            finish_reason: null,
          }),
        );
        response.write(chunk({ delta: {}, finish_reason: "tool_calls" }));
        response.end("data: [DONE]\n\n");
        return;
      }
      const answer = answerRequest?.(recorded) ?? "An answer from the endpoint.";
      response.write(chunk({ delta: { role: "assistant", content: answer }, finish_reason: null }));
      response.write(
        chunk(
          { delta: {}, finish_reason: "stop" },
          { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        ),
      );
      response.end("data: [DONE]\n\n");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  address = `http://127.0.0.1:${String(port)}/v1`;
});

afterEach(() => {
  server.close();
});

function endpoint(baseUrl = address): Endpoint {
  return {
    id: ID,
    name: "Team gateway",
    baseUrl,
    models: [
      { id: "qwen-reader", contextWindow: 32_000, maxTokens: 2000 },
      { id: "qwen-large", contextWindow: 128_000, maxTokens: 8000 },
    ],
  };
}

function installation(): Installation {
  return { model: null, setModel: () => Promise.resolve() } as unknown as Installation;
}

async function call(runtime: PiRuntime, model = "qwen-reader") {
  let streamed = "";
  const outcome = await runtime.complete({
    model: { provider: ID, id: model },
    systemPrompt: "Explain passages.",
    prompt: "What does this mean?",
    maxAnswerTokens: 500,
    reasoning: "medium",
    cacheKey: "source:version",
    signal: new AbortController().signal,
    onText: (text) => (streamed += text),
  });
  return { outcome, streamed };
}

describe("OpenAI-compatible endpoints", () => {
  it("call the endpoint's address with the reader's key and appear in the agent status", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    const settings = new AgentSettings({ runtime, credentials, installation: installation() });
    credentials.replace({
      keys: { [ID]: KEY },
      agreed: [ID],
      endpoints: [endpoint()],
      refused: [],
    });

    const status = settings.status();
    expect(status.providers.at(-1)).toEqual({
      id: ID,
      name: "Team gateway",
      hasCredential: true,
      agreed: true,
      endpoint: { baseUrl: address },
    });
    expect(status.model).toEqual({ provider: ID, id: "qwen-reader" });
    expect(status.models.filter((model) => model.provider === ID)).toEqual([
      { provider: ID, id: "qwen-reader", name: "qwen-reader", contextWindow: 32_000 },
      { provider: ID, id: "qwen-large", name: "qwen-large", contextWindow: 128_000 },
    ]);
    // The shell's window lists only the built-in providers; it keeps the endpoints itself.
    expect(settings.providers().some((provider) => provider.id === ID)).toBe(false);

    const { outcome, streamed } = await call(runtime);
    expect(streamed).toBe("An answer from the endpoint.");
    expect(outcome).toMatchObject({
      kind: "completed",
      text: "An answer from the endpoint.",
      usage: { provider: ID, model: "qwen-reader", output: 5, cost: 0 },
    });
    const [request] = received;
    expect(request?.url).toBe("/v1/chat/completions");
    expect(request?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(request?.body).toMatchObject({ model: "qwen-reader", stream: true });
    expect(request?.body).not.toHaveProperty("store");
    expect(request?.body).not.toHaveProperty("max_completion_tokens");
    expect((request?.body["messages"] as { role: string }[])[0]?.role).toBe("system");
  });

  it("leave a reasoning model room to reason before a short answer", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    credentials.replace({
      keys: { [ID]: KEY },
      agreed: [ID],
      endpoints: [
        {
          ...endpoint(),
          models: [
            { id: "roomy", contextWindow: 128_000, maxTokens: 32_000 },
            { id: "small", contextWindow: 32_000, maxTokens: 2000 },
          ],
        },
      ],
      refused: [],
    });
    await call(runtime, "roomy");
    await call(runtime, "small");
    const [roomy, small] = received.map((request) => request.body);
    // The answer alone may take 500 tokens.
    expect(roomy?.["max_tokens"]).toBeGreaterThan(8000);
    // A model's own output limit still holds.
    expect(small?.["max_tokens"]).toBe(2000);
    // Servers that do not know the parameter may refuse the request.
    expect(roomy).not.toHaveProperty("reasoning_effort");
  });

  it("follow a changed address and stop being callable once removed", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    credentials.replace({
      keys: { [ID]: KEY },
      agreed: [ID],
      endpoints: [endpoint("http://127.0.0.1:9/v1")],
      refused: [],
    });
    credentials.replace({
      keys: { [ID]: KEY },
      agreed: [ID],
      endpoints: [endpoint()],
      refused: [],
    });
    expect((await call(runtime, "qwen-large")).outcome.kind).toBe("completed");
    expect(received.map((request) => request.body["model"])).toEqual(["qwen-large"]);

    credentials.replace({ keys: {}, agreed: [], endpoints: [], refused: [] });
    expect(runtime.model(ID, "qwen-reader")).toBeUndefined();
    expect((await call(runtime)).outcome).toMatchObject({ kind: "failed" });
    expect(received).toHaveLength(1);
  });

  it("move a running session to the address the reader changed", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    credentials.replace({
      keys: { [ID]: KEY },
      agreed: [ID],
      endpoints: [endpoint()],
      refused: [],
    });
    const session = await runtime.startSession({
      model: { provider: ID, id: "qwen-reader" },
      systemPrompt: "You help the reader.",
      tools: [],
      history: [],
      thinkingLevel: "medium",
      onUsage: () => undefined,
    });
    await session.prompt("First question.");
    credentials.replace({
      keys: { [ID]: KEY },
      agreed: [ID],
      endpoints: [endpoint(address.replace(/\/v1$/u, "/v2"))],
      refused: [],
    });
    await session.prompt("Second question.");
    const [, large] = endpoint().models;
    if (large === undefined) throw new Error("The endpoint has two models");
    credentials.replace({
      keys: { [ID]: KEY },
      agreed: [ID],
      endpoints: [{ ...endpoint(), models: [large] }],
      refused: [],
    });
    await expect(session.prompt("Third question.")).rejects.toThrow();
    session.dispose();
    expect(received.map((request) => request.url)).toEqual([
      "/v1/chat/completions",
      "/v2/chat/completions",
    ]);
  });

  it("keeps the key and address through tool calls when the endpoint is edited mid-turn", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    const replacementKey = "sk-edited-endpoint-test-key";
    const configure = (key: string, baseUrl: string) => {
      credentials.replace({
        keys: { [ID]: key },
        agreed: [ID],
        endpoints: [endpoint(baseUrl)],
        refused: [],
      });
    };
    configure(KEY, address);
    const session = await runtime.startSession({
      model: { provider: ID, id: "qwen-reader" },
      systemPrompt: "Help the reader.",
      tools: [
        {
          name: "read_blocks",
          label: "Read blocks",
          description: "Read a passage.",
          parameters: Type.Object({}),
          execute: () => {
            configure(replacementKey, address.replace(/\/v1$/u, "/v2"));
            return Promise.resolve({ text: "A passage." });
          },
        },
      ],
      history: [],
      thinkingLevel: "medium",
      onUsage: () => undefined,
    });
    try {
      requestTool = true;
      await session.prompt("Read the passage.");
      await session.prompt("Now explain it.");
    } finally {
      session.dispose();
    }
    expect(received.map(({ url, headers }) => [url, headers.authorization])).toEqual([
      ["/v1/chat/completions", `Bearer ${KEY}`],
      ["/v1/chat/completions", `Bearer ${KEY}`],
      ["/v2/chat/completions", `Bearer ${replacementKey}`],
    ]);
  });

  it("runs the conversation reviewer on the endpoint revision and key of the reading turn", async () => {
    const folder = await mkdtemp(join(tmpdir(), "margent-endpoint-review-"));
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    const configure = (key: string, baseUrl: string) => {
      credentials.replace({
        keys: { [ID]: key },
        agreed: [ID],
        endpoints: [endpoint(baseUrl)],
        refused: [],
      });
    };
    const replacementKey = "sk-edited-review-test-key";
    configure(KEY, address);
    const sourceId = "source0001";
    const versionId = "version001";
    try {
      const installation = await Installation.open(folder);
      const storage = new FileStorage(installation.settings.library, installation.writerId);
      await storage.initialize();
      await storage.writeVersion(sourceId, versionId, {
        metadata: {
          kind: "markdown",
          title: "The study",
          authors: [],
          importedAt: 1,
          origin: { kind: "path", path: join(folder, "study.md") },
        },
        document: {
          id: versionId,
          chapters: [
            {
              id: "chapter",
              title: "Chapter",
              blocks: [
                {
                  id: "p1",
                  type: "paragraph",
                  content: [{ type: "text", text: "The sample was randomized." }],
                },
              ],
            },
          ],
        },
        assets: [],
        originals: [],
      });
      const library = new Library({ storage, installation, clock: new HybridClock() });
      await library.setTrust(sourceId, "untrusted");
      const parts = createParts(library, installation, () => undefined, { credentials, runtime });
      const handlers = createHandlers(parts);
      answerRequest = () => {
        if (received.length === 1) {
          configure(replacementKey, address.replace(/\/v1$/u, "/v2"));
          return "Read [the study](https://example.org/study).";
        }
        return received.length === 2 ? '{"decisions":[]}' : "A follow-up answer.";
      };
      const first = await handlers.startConversation(
        { sourceId },
        { versionId, scope: { kind: "global" }, message: "Find a study." },
      );
      if (first.status !== 200 || first.body === null) throw new Error("Expected a conversation.");
      await parts.conversations.settled();
      const reviewMessages = received[1]?.body["messages"] as { role: string; content: string }[];
      expect(reviewMessages.map(({ role }) => role)).toEqual(["system", "user"]);
      expect(reviewMessages[1]?.content).toContain("https://example.org/study");
      expect(reviewMessages[1]?.content).not.toContain("The sample was randomized.");
      expect(
        (
          await handlers.sendConversationMessage(
            { sourceId, conversationId: first.body.conversationId },
            { versionId, message: "Tell me more." },
          )
        ).status,
      ).toBe(200);
      await parts.conversations.settled();
      expect(received.map(({ url, headers }) => [url, headers.authorization])).toEqual([
        ["/v1/chat/completions", `Bearer ${KEY}`],
        ["/v1/chat/completions", `Bearer ${KEY}`],
        ["/v2/chat/completions", `Bearer ${replacementKey}`],
      ]);
      parts.conversations.cancelAll();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("take no key for an endpoint whose notice the reader has not agreed to", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    credentials.replace({ keys: { [ID]: KEY }, agreed: [], endpoints: [endpoint()], refused: [] });
    expect(credentials.has(ID)).toBe(false);
    expect((await call(runtime)).outcome).toMatchObject({ kind: "failed" });
    expect(received).toEqual([]);
  });
});

describe("the endpoints of the credentials line", () => {
  function readCredentials(text: string) {
    const message = parseShellMessage(text);
    if (message.type !== "credentials") throw new Error("Expected a credentials message");
    return message;
  }
  const line = (endpoints: unknown, credentials: Record<string, string> = { [ID]: KEY }) =>
    JSON.stringify({ type: "credentials", credentials, agreed: [ID], endpoints });
  const valid = {
    id: ID,
    name: " Team gateway ",
    baseUrl: "https://gateway.example.com/v1/",
    models: [{ id: "qwen-reader", contextWindow: 32_000, maxTokens: 2000 }],
  };

  it("are read with the name trimmed and the address without its trailing slash", () => {
    expect(readCredentials(line([valid])).endpoints).toEqual([
      { ...valid, name: "Team gateway", baseUrl: "https://gateway.example.com/v1" },
    ]);
  });

  const other = { ...valid, id: "endpoint-ba9876543210", name: "Home server" };

  it.each([
    ["an ID of another form", { ...valid, id: "anthropic" }, "id"],
    ["an address of another scheme", { ...valid, baseUrl: "file:///etc/v1" }, "baseUrl"],
    [
      "an address with user information",
      { ...valid, baseUrl: "https://user:pw@gateway.example.com/v1" },
      "baseUrl",
    ],
    [
      "an address with a query",
      { ...valid, baseUrl: "https://gateway.example.com/v1?key=secret-in-url" },
      "baseUrl",
    ],
    [
      "an address with an empty query",
      { ...valid, baseUrl: "https://gateway.example.com/v1?" },
      "baseUrl",
    ],
    ["an IPv4 host with a leading zero", { ...valid, baseUrl: "http://010.0.0.1/v1" }, "baseUrl"],
    ["an invalid IPv6 host", { ...valid, baseUrl: "http://[::gggg]:8000/v1" }, "baseUrl"],
    ["no models", { ...valid, models: [] }, "models"],
    [
      "output beyond the context window",
      { ...valid, models: [{ id: "m", contextWindow: 2048, maxTokens: 4096 }] },
      "models",
    ],
    [
      "a model ID with a control character",
      { ...valid, models: [{ id: "m\n", contextWindow: 2048, maxTokens: 10 }] },
      "models",
    ],
  ])("leave out an endpoint with %s and keep the rest of the line", (_, invalid, problem) => {
    const message = readCredentials(line([invalid, other], { [ID]: KEY, [other.id]: KEY }));
    expect(message.endpoints.map((endpoint) => endpoint.id)).toEqual([other.id]);
    expect(message.credentials).toEqual({ [ID]: KEY, [other.id]: KEY });
    expect(message.refused).toHaveLength(1);
    const [refused] = message.refused;
    expect(refused?.problem).toBe(problem);
    expect(refused?.reason).toMatch(/^Endpoint 1 of the credentials message/u);
    expect(JSON.stringify(refused)).not.toContain(KEY);
    expect(JSON.stringify(refused)).not.toContain("secret-in-url");
    expect(JSON.stringify(refused)).not.toContain("pw@");
  });

  it("leave out a repeated endpoint and refuse a line without the list", () => {
    const message = readCredentials(line([valid, valid]));
    expect(message.endpoints).toHaveLength(1);
    expect(message.refused).toMatchObject([{ id: ID, name: "Team gateway", problem: "id" }]);
    expect(() =>
      parseShellMessage(JSON.stringify({ type: "credentials", credentials: {}, agreed: [] })),
    ).toThrow(LaunchConfigError);
  });

  it("leave out an endpoint that repeats the ID of an earlier endpoint that was left out", () => {
    const invalid = { ...valid, baseUrl: "file:///etc/v1" };
    const message = readCredentials(line([invalid, valid]));
    expect(message.endpoints).toEqual([]);
    expect(message.refused.map((refused) => refused.problem)).toEqual(["baseUrl", "id"]);
  });

  it("report a left-out endpoint in the agent status, and take no key for it", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    const settings = new AgentSettings({ runtime, credentials, installation: installation() });
    const message = readCredentials(line([{ ...valid, baseUrl: "http://[::gggg]/v1" }]));
    credentials.replace({
      keys: message.credentials,
      agreed: message.agreed,
      endpoints: message.endpoints,
      refused: message.refused,
    });
    expect(credentials.has(ID)).toBe(false);
    expect(settings.status().refusedEndpoints).toEqual([
      { id: ID, name: "Team gateway", problem: "baseUrl" },
    ]);
  });
});
