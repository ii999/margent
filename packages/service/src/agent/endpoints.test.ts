// OpenAI-compatible endpoints the reader added in the shell, from the credentials line to a model
// call at the endpoint's address, against a local server that answers as such an endpoint does.

import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LaunchConfigError, parseShellMessage } from "../launch.js";
import { Credentials } from "./credentials.js";
import { PiRuntime } from "./pi.js";
import { OFFERED_PROVIDERS, type Endpoint } from "./providers.js";
import { AgentSettings } from "./agent.js";
import type { Installation } from "../library/installation.js";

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

beforeEach(async () => {
  received = [];
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      received.push({
        url: request.url,
        headers: request.headers,
        body: JSON.parse(body) as Record<string, unknown>,
      });
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (choice: object, usage?: object) =>
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, ...choice }], ...(usage === undefined ? {} : { usage }) })}\n\n`;
      response.write(
        chunk({ delta: { role: "assistant", content: "An answer " }, finish_reason: null }),
      );
      response.write(chunk({ delta: { content: "from the endpoint." }, finish_reason: null }));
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
    maxTokens: 500,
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
    credentials.replace({ [ID]: KEY }, [ID], [endpoint()]);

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
    expect(request?.body).toMatchObject({ model: "qwen-reader", max_tokens: 500, stream: true });
    expect(request?.body).not.toHaveProperty("store");
    expect(request?.body).not.toHaveProperty("max_completion_tokens");
    expect((request?.body["messages"] as { role: string }[])[0]?.role).toBe("system");
  });

  it("follow a changed address and stop being callable once removed", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    credentials.replace({ [ID]: KEY }, [ID], [endpoint("http://127.0.0.1:9/v1")]);
    credentials.replace({ [ID]: KEY }, [ID], [endpoint()]);
    expect((await call(runtime, "qwen-large")).outcome.kind).toBe("completed");
    expect(received.map((request) => request.body["model"])).toEqual(["qwen-large"]);

    credentials.replace({}, [], []);
    expect(runtime.model(ID, "qwen-reader")).toBeUndefined();
    expect((await call(runtime)).outcome).toMatchObject({ kind: "failed" });
    expect(received).toHaveLength(1);
  });

  it("move a running session to the address the reader changed", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    credentials.replace({ [ID]: KEY }, [ID], [endpoint()]);
    const session = await runtime.startSession({
      model: { provider: ID, id: "qwen-reader" },
      systemPrompt: "You help the reader.",
      tools: [],
      onUsage: () => undefined,
    });
    await session.prompt("First question.");
    credentials.replace({ [ID]: KEY }, [ID], [endpoint(address.replace(/\/v1$/u, "/v2"))]);
    await session.prompt("Second question.");
    const [, large] = endpoint().models;
    if (large === undefined) throw new Error("The endpoint has two models");
    credentials.replace({ [ID]: KEY }, [ID], [{ ...endpoint(), models: [large] }]);
    await expect(session.prompt("Third question.")).rejects.toThrow();
    session.dispose();
    expect(received.map((request) => request.url)).toEqual([
      "/v1/chat/completions",
      "/v2/chat/completions",
    ]);
  });

  it("take no key for an endpoint whose notice the reader has not agreed to", async () => {
    const credentials = new Credentials(OFFERED_PROVIDERS);
    const runtime = await PiRuntime.create({ credentials });
    credentials.replace({ [ID]: KEY }, [], [endpoint()]);
    expect(credentials.has(ID)).toBe(false);
    expect((await call(runtime)).outcome).toMatchObject({ kind: "failed" });
    expect(received).toEqual([]);
  });
});

describe("the endpoints of the credentials line", () => {
  const line = (endpoints: unknown, credentials: Record<string, string> = { [ID]: KEY }) =>
    JSON.stringify({ type: "credentials", credentials, agreed: [ID], endpoints });
  const valid = {
    id: ID,
    name: " Team gateway ",
    baseUrl: "https://gateway.example.com/v1/",
    models: [{ id: "qwen-reader", contextWindow: 32_000, maxTokens: 2000 }],
  };

  it("are read with the name trimmed and the address without its trailing slash", () => {
    expect(parseShellMessage(line([valid])).endpoints).toEqual([
      { ...valid, name: "Team gateway", baseUrl: "https://gateway.example.com/v1" },
    ]);
  });

  it.each([
    ["an ID of another form", { ...valid, id: "anthropic" }],
    ["an address of another scheme", { ...valid, baseUrl: "file:///etc/v1" }],
    [
      "an address with user information",
      { ...valid, baseUrl: "https://user:pw@gateway.example.com/v1" },
    ],
    [
      "an address with a query",
      { ...valid, baseUrl: "https://gateway.example.com/v1?key=secret-in-url" },
    ],
    ["an address with an empty query", { ...valid, baseUrl: "https://gateway.example.com/v1?" }],
    ["no models", { ...valid, models: [] }],
    [
      "output beyond the context window",
      { ...valid, models: [{ id: "m", contextWindow: 2048, maxTokens: 4096 }] },
    ],
    [
      "a model ID with a control character",
      { ...valid, models: [{ id: "m\n", contextWindow: 2048, maxTokens: 10 }] },
    ],
  ])("refuse the whole line for %s, naming no value", (_, invalid) => {
    let error: unknown;
    try {
      parseShellMessage(line([invalid]));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(LaunchConfigError);
    const message = (error as Error).message;
    expect(message).toMatch(/^Endpoint 1 of the credentials message/u);
    expect(message).not.toContain(KEY);
    expect(message).not.toContain("secret-in-url");
    expect(message).not.toContain("pw@");
  });

  it("refuse a line that lists an endpoint twice or leaves out the list", () => {
    expect(() => parseShellMessage(line([valid, valid]))).toThrow(LaunchConfigError);
    expect(() =>
      parseShellMessage(JSON.stringify({ type: "credentials", credentials: {}, agreed: [] })),
    ).toThrow(LaunchConfigError);
  });
});
