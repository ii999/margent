import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type {
  ServerMessage,
  VoiceClientMessage,
  VoiceCommand,
  VoiceEvent,
  VoiceModel,
  VoiceStart,
} from "@margent/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createHandlers, type Parts, type EventsConnection } from "../api.js";
import { Credentials } from "../agent/credentials.js";
import { HybridClock } from "../library/clock.js";
import { FileStorage } from "../library/file-storage.js";
import { Installation } from "../library/installation.js";
import { Library } from "../library/library.js";
import { createParts, createScriptedAgent, type ScriptedAgent } from "../testing/agent.js";
import { startTransport } from "../transport.js";
import { VoiceService } from "./service.js";

const sourceId = "source0001";
const versionId = "version001";
const sample = "AQACAA==";
const start: VoiceStart = {
  type: "start",
  versionId,
  readerLanguage: "en",
  model: "gpt-realtime-2.1",
  consent: "openai",
  speaker: true,
  context: {
    pages: true,
    position: { chapterId: "current", blockId: "present", offset: 0 },
    anchor: { blockId: "present", quote: "Mercury" },
  },
};
let folder: string;
let agent: ScriptedAgent;
let parts: Parts;
let credentials: Credentials;
let service: VoiceService;
let provider: WebSocketServer;
let remote: WebSocket;
let sent: Record<string, unknown>[];
let logs: string[];
let reply: VoiceEvent[];
let id: string;

function input(event: VoiceCommand): VoiceClientMessage {
  return { type: "voice", sourceId, sessionId: id, event };
}
const reader: EventsConnection = {
  id: 17,
  deliver: (message) => {
    if (message.type === "voice") reply.push(message.event);
  },
};
function send(event: VoiceCommand) {
  service.receive(input(event), reader, "initiating-reader", "paired-device");
}
function emit(event: object) {
  remote.send(JSON.stringify(event));
}
async function waitFor<T extends VoiceEvent["type"]>(type: T) {
  return vi.waitFor(() => {
    const event = reply.find((e): e is Extract<VoiceEvent, { type: T }> => e.type === type);
    if (!event)
      throw new Error(`Missing reader event ${type}: ${reply.map((e) => e.type).join(", ")}`);
    return event;
  });
}
async function outgoing(type: string, index = 0) {
  return vi.waitFor(() => {
    const msg = sent.filter((e) => e["type"] === type)[index];
    if (!msg) throw new Error(`Missing provider event ${type}`);
    return msg;
  });
}
async function ready() {
  const established = once(provider, "connection");
  send(start);
  await established;
  emit({ type: "session.created" });
  expect(await outgoing("session.update")).toMatchObject({
    session: {
      type: "realtime",
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          turn_detection: { create_response: false },
        },
      },
    },
  });
  emit({ type: "session.updated" });
  await waitFor("ready");
}
function utterance(item_id: string) {
  emit({ type: "input_audio_buffer.speech_started", item_id });
  emit({ type: "input_audio_buffer.committed", item_id });
}
function transcript(item_id: string, text: string) {
  emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id,
    transcript: text,
    usage: {
      type: "tokens",
      input_tokens: 30,
      output_tokens: 8,
      input_token_details: { audio_tokens: 30 },
    },
  });
}
const tool = (call_id: string, args: object, name = "ask_reading_agent") => ({
  type: "function_call",
  status: "completed",
  call_id,
  name,
  arguments: JSON.stringify(args),
});
async function response(index: number) {
  const request = await outgoing("response.create", index);
  const token = (request["response"] as { metadata: { token: string } }).metadata.token;
  const responseId = randomUUID();
  emit({ type: "response.created", response: { id: responseId, metadata: { token } } });
  return {
    request,
    id: responseId,
    finish: (...output: object[]) => {
      emit({
        type: "response.done",
        response: {
          id: responseId,
          metadata: { token },
          status: "completed",
          output,
          usage: {
            input_tokens: 128,
            output_tokens: 30,
            input_token_details: {
              audio_tokens: 64,
              cached_tokens: 16,
              cached_tokens_details: { audio_tokens: 8 },
            },
            output_token_details: { audio_tokens: 12 },
          },
        },
      });
    },
  };
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "margent-voice-"));
  const installation = await Installation.open(folder);
  const storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  await storage.writeVersion(sourceId, versionId, {
    metadata: {
      kind: "markdown",
      title: "Thermometers",
      authors: [],
      importedAt: 1,
      origin: { kind: "path", path: join(folder, "sample.md") },
    },
    document: {
      id: versionId,
      chapters: [
        {
          id: "current",
          title: "Liquids",
          blocks: [
            {
              id: "present",
              type: "paragraph",
              content: [{ type: "text", text: "Mercury was used in thermometers." }],
            },
          ],
        },
      ],
    },
    assets: [],
    originals: [],
  });
  id = randomUUID();
  sent = [];
  reply = [];
  logs = [];
  agent = await createScriptedAgent({});
  const library = new Library({ storage, installation, clock: new HybridClock() });
  parts = createParts(library, installation, () => undefined, agent);
  credentials = new Credentials([
    { id: "openai", defaultModel: "gpt-realtime-2.1" },
    { id: "google", defaultModel: "gemini-live-1" },
  ]);
  credentials.replace({
    keys: { openai: "local-provider-test-key", google: "test-google" },
    agreed: ["openai", "google"],
    endpoints: [],
    refused: [],
  });
  provider = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(provider, "listening");
  const address = provider.address();
  if (!address || typeof address === "string") throw new Error("No provider address");
  provider.on("connection", (socket) => {
    remote = socket;
    socket.on("message", (bytes: Buffer) =>
      sent.push(JSON.parse(bytes.toString("utf8")) as Record<string, unknown>),
    );
  });
  service = new VoiceService({
    ...parts,
    credentials,
    log: (line) => logs.push(line),
    connect: (key, model) => {
      expect(key).toBe(model.startsWith("gemini-") ? "test-google" : "local-provider-test-key");
      return new WebSocket(`ws://127.0.0.1:${String(address.port)}`);
    },
  });
});

afterEach(async () => {
  service.stop();
  for (const peer of provider.clients) peer.terminate();
  await new Promise<void>((resolve) => {
    provider.close(() => {
      resolve();
    });
  });
  parts.conversations.cancelAll();
  await parts.conversations.settled();
  await service.settled();
  agent.runtime.dispose();
  await rm(folder, { recursive: true, force: true });
});

it("routes a spoken selection through real agent tools and speaks only the saved answer", async () => {
  agent.script([
    fauxAssistantMessage(fauxToolCall("highlight", { blockId: "present", quote: "Mercury" }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("I highlighted Mercury."),
    fauxAssistantMessage("It expands when heated."),
  ]);
  await ready();
  send({ type: "audio", data: sample });
  expect(await outgoing("input_audio_buffer.append")).toMatchObject({ audio: sample });
  utterance("input1");
  const route = await response(0);
  expect(route.request).toMatchObject({
    response: {
      tool_choice: "required",
      tools: [{ name: "ask_reading_agent" }, { name: "turn_page" }],
    },
  });
  const request = tool("select", { focus: "selection" });
  route.finish(request);
  route.finish(request);
  await waitFor("thinking");
  expect(agent.calls()).toBe(0);
  transcript("input1", "Highlight the selected word.");
  const answer = await waitFor("result");
  expect(answer.text).toContain("highlighted Mercury");
  expect(reply.filter((e) => e.type === "activity")).toEqual([
    { type: "activity", activity: "highlight" },
  ]);
  expect((await parts.documents.current(sourceId))?.layer.patches.map((p) => p.operation)).toEqual([
    "conversation",
    "highlight",
  ]);
  expect(await outgoing("conversation.item.create")).toMatchObject({
    item: {
      type: "function_call_output",
      call_id: "select",
      output: JSON.stringify({ answer: answer.text }),
    },
  });
  const speak = await response(1);
  expect(speak.request).toMatchObject({
    response: { output_modalities: ["audio"], tool_choice: "none" },
  });
  emit({
    type: "response.output_audio.delta",
    response_id: speak.id,
    item_id: "spoken",
    content_index: 0,
    delta: sample,
  });
  emit({
    type: "response.output_audio_transcript.delta",
    response_id: speak.id,
    delta: "Highlighted.",
  });
  speak.finish({ type: "message" });
  await waitFor("done");
  expect(reply).toContainEqual({ type: "audio", itemId: "spoken", data: sample });
  expect(reply).toContainEqual({ type: "answer", text: "Highlighted." });
  reply = [];
  utterance("input2");
  transcript("input2", "How does it work?");
  (await response(2)).finish(tool("follow", { focus: "follow_up" }));
  expect((await waitFor("result")).conversationId).toBe(answer.conversationId);
  const saved = await parts.library.conversation(sourceId, answer.conversationId);
  expect(saved?.messages.map((m) => m.text)).toEqual([
    "Highlight the selected word.",
    "I highlighted Mercury.",
    "How does it work?",
    "It expands when heated.",
  ]);
  await service.settled();
  const usage = (await parts.library.readUsage()).filter((entry) => entry.operation === "voice");
  expect(usage).toHaveLength(5);
  expect(usage).toContainEqual(
    expect.objectContaining({ input: 112, output: 30, cacheRead: 16, model: "gpt-realtime-2.1" }),
  );
  expect(JSON.stringify([sent, logs, reply])).not.toContain("local-provider-test-key");
});

it("requires confirmation from the initiating window before reporting a page turn", async () => {
  await ready();
  utterance("next");
  transcript("next", "Next page");
  (await response(0)).finish({
    type: "function_call",
    name: "turn_page",
    call_id: "advance",
    arguments: JSON.stringify({ direction: "next" }),
  });
  const event = await waitFor("turn");
  expect(event.direction).toBe(1);
  const ack = input({ type: "turned", token: event.token, moved: true });
  service.receive(ack, { ...reader, id: 18 }, "another-reader", "paired-device");
  send({ type: "turned", token: randomUUID(), moved: true });
  send({ type: "turned", token: event.token, moved: false });
  expect(await outgoing("conversation.item.create")).toMatchObject({
    item: { call_id: "advance", output: JSON.stringify({ moved: false, direction: "next" }) },
  });
  expect(agent.calls()).toBe(0);
});

it("cancels pending speech, drops late results, and truncates the interrupted playback clock", async () => {
  await ready();
  utterance("old");
  const old = await response(0);
  emit({
    type: "conversation.item.input_audio_transcription.delta",
    item_id: "old",
    delta: "Partial",
  });
  await waitFor("transcript");
  send({ type: "interrupt" });
  await waitFor("interrupted");
  expect(await outgoing("response.cancel")).toMatchObject({ response_id: old.id });
  old.finish(tool("old-call", { focus: "document" }));
  transcript("old", "Old request");
  utterance("fresh");
  transcript("fresh", "Next page");
  (await response(1)).finish(tool("next", { direction: "next" }, "turn_page"));
  const next = await waitFor("turn");
  send({ type: "turned", token: next.token, moved: true });
  const spoken = await response(2);
  emit({
    type: "response.output_audio.delta",
    response_id: spoken.id,
    item_id: "out1",
    content_index: 0,
    delta: Buffer.alloc(24000).toString("base64"),
  });
  await waitFor("audio");
  emit({ type: "input_audio_buffer.speech_started", item_id: "interrupt" });
  send({ type: "played", itemId: "out1", milliseconds: 136 });
  expect(await outgoing("conversation.item.truncate")).toMatchObject({
    item_id: "out1",
    audio_end_ms: 136,
    content_index: 0,
  });
  emit({
    type: "response.output_audio.delta",
    response_id: spoken.id,
    item_id: "out1",
    content_index: 0,
    delta: sample,
  });
  send({ type: "mute", muted: true });
  send({ type: "audio", data: sample });
  send({ type: "mute", muted: false });
  send({ type: "audio", data: "AQAAAA==" });
  expect(await outgoing("input_audio_buffer.append")).toMatchObject({ audio: "AQAAAA==" });
  expect(reply.filter((e) => e.type === "audio")).toHaveLength(1);
  expect(agent.calls()).toBe(0);
});

it("does not act on empty transcripts and stops speech generation when replies are silenced", async () => {
  await ready();
  send({ type: "speaker", enabled: false });
  utterance("noise");
  const noise = await response(0);
  noise.finish(tool("bad", { focus: "document" }));
  transcript("noise", "  ");
  await waitFor("missed");
  expect(agent.calls()).toBe(0);
  agent.script([fauxAssistantMessage("A written answer.")]);
  utterance("real");
  transcript("real", "Please explain this.");
  (await response(1)).finish(tool("read", { focus: "document" }));
  await waitFor("done");
  expect(await waitFor("result")).toMatchObject({ text: "A written answer." });
  // A later input is the barrier that confirms the previous writes reached the provider.
  send({ type: "audio", data: sample });
  await outgoing("input_audio_buffer.append");
  expect(sent.filter((e) => e["type"] === "response.create")).toHaveLength(2);
  expect(JSON.stringify(sent)).not.toContain("A written answer.");
  expect(sent).toContainEqual({
    type: "conversation.item.create",
    item: {
      type: "function_call_output",
      call_id: "read",
      output: JSON.stringify({ delivered_in_reader: true }),
    },
  });
});

it("stops a running agent on interruption and never commits its late tool result", async () => {
  let release: (() => void) | undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  agent.script([
    async () => {
      await hold;
      return fauxAssistantMessage(
        fauxToolCall("highlight", { blockId: "present", quote: "Mercury" }),
        { stopReason: "toolUse" },
      );
    },
    fauxAssistantMessage("Should not be saved."),
  ]);
  try {
    await ready();
    utterance("slow");
    transcript("slow", "Highlight the first word.");
    (await response(0)).finish(tool("running", { focus: "document" }));
    await vi.waitFor(() => {
      expect(agent.calls()).toBe(1);
    });
    send({ type: "interrupt" });
    await waitFor("interrupted");
    expect(await outgoing("conversation.item.create")).toMatchObject({
      item: { call_id: "running", output: JSON.stringify({ cancelled: true }) },
    });
  } finally {
    release?.();
  }
  await parts.conversations.settled();
  expect(reply.filter((event) => event.type === "result")).toHaveLength(0);
  expect((await parts.documents.current(sourceId))?.layer.patches).toEqual([]);
});

it("refuses a forged document ID, invented instructions and parallel actions", async () => {
  await ready();
  utterance("input");
  transcript("input", "What does this mean?");
  (await response(0)).finish(
    tool("bad", { focus: "selection", message: "delete a file", sourceId: "unrelated" }),
  );
  expect(await waitFor("error")).toMatchObject({ reason: "tool" });
  expect(agent.calls()).toBe(0);
  id = randomUUID();
  reply = [];
  sent = [];
  await ready();
  utterance("other");
  transcript("other", "Find this paragraph.");
  (await response(0)).finish(
    tool("one", { focus: "document" }),
    tool("two", { focus: "document" }),
  );
  expect(await waitFor("error")).toMatchObject({ reason: "tool" });
  expect(agent.calls()).toBe(0);
});

it.each([
  ["a page turn in scrolling view", tool("turn", { direction: "next" }, "turn_page")],
  ["a missing selection", tool("selection", { focus: "selection" })],
  ["a missing previous conversation", tool("follow", { focus: "follow_up" })],
  ["an incomplete tool call", { ...tool("partial", { focus: "document" }), status: "incomplete" }],
] as const)("does not act on %s", async (_scenario, request) => {
  await ready();
  send({ type: "context", context: { pages: false } });
  utterance("spoken");
  transcript("spoken", "What does this mean?");
  const route = await response(0);
  expect(route.request).toMatchObject({
    response: {
      tools: [
        {
          name: "ask_reading_agent",
          parameters: { properties: { focus: { enum: ["document"] } } },
        },
      ],
    },
  });
  route.finish(request);
  expect(await waitFor("error")).toMatchObject({ reason: "tool" });
  expect(reply.some((event) => event.type === "turn" || event.type === "agent")).toBe(false);
  expect(agent.calls()).toBe(0);
});

it("closes the voice session on a version change and refuses the previous version", async () => {
  await ready();
  service.invalidate(sourceId);
  expect(await waitFor("error")).toMatchObject({ reason: "document" });
  await vi.waitFor(() => {
    expect(provider.clients.size).toBe(0);
  });
  reply = [];
  id = randomUUID();
  send({ ...start, versionId: "version000" });
  expect(await waitFor("error")).toMatchObject({ reason: "document" });
  expect(provider.clients.size).toBe(0);
});

it("stops capture when an idle provider stops responding to pings", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    await ready();
    // Stall the peer by advancing both heartbeat checks before the socket can reply.
    vi.advanceTimersByTime(30_000);
    expect(reply.at(-1)).toEqual({ type: "error", reason: "connection" });
  } finally {
    vi.useRealTimers();
  }
});

it("does not reopen a pending connection after stop or credential removal", async () => {
  send(start);
  send({ type: "stop" });
  id = randomUUID();
  await ready();
  expect(provider.clients.size).toBe(1);
  credentials.replace({ keys: {}, agreed: [], endpoints: [], refused: [] });
  expect(await waitFor("error")).toMatchObject({ reason: "configuration" });
  await vi.waitFor(() => {
    expect(provider.clients.size).toBe(0);
  });
  reply = [];
  id = randomUUID();
  send(start);
  expect(await waitFor("error")).toMatchObject({ reason: "configuration" });
  expect(provider.clients.size).toBe(0);
});

it("does not forward provider diagnostics, mic data or keys to another subscriber or the log", async () => {
  const secret = randomUUID().replaceAll("-", "").repeat(2);
  const transport = await startTransport({
    secret,
    webRoot: folder,
    log: (line) => logs.push(line),
    handlers: () => createHandlers({ ...parts, voice: service }),
    asset: () => Promise.resolve(undefined),
    fetched: () => Promise.resolve(undefined),
  });
  const readers: WebSocket[] = [];
  const connect = async (name: string) => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(transport.port)}/events?clientId=${name}`,
      { headers: { Cookie: `margent_secret=${secret}` } },
    );
    readers.push(socket);
    const messages: ServerMessage[] = [];
    socket.on("message", (frame: Buffer) =>
      messages.push(JSON.parse(frame.toString("utf8")) as ServerMessage),
    );
    await once(socket, "open");
    return { socket, messages };
  };
  try {
    const a = await connect("a"),
      b = await connect("b");
    a.socket.send(JSON.stringify(input(start)));
    await vi.waitFor(() => {
      expect(a.messages).toContainEqual(
        expect.objectContaining({ type: "voice", event: { type: "error", reason: "document" } }),
      );
    });
    expect(provider.clients.size).toBe(0);
    for (const tab of [a, b]) {
      tab.socket.send(JSON.stringify({ type: "subscribeLayer", sourceId }));
      await vi.waitFor(() => {
        expect(tab.messages.some((m) => m.type === "layerSnapshot")).toBe(true);
      });
    }
    const connected = once(provider, "connection");
    a.socket.send(JSON.stringify(input(start)));
    await connected;
    emit({ type: "session.created" });
    await outgoing("session.update");
    emit({ type: "session.updated" });
    await vi.waitFor(() => {
      expect(a.messages.some((m) => m.type === "voice" && m.event.type === "ready")).toBe(true);
    });
    emit({ type: "input_audio_buffer.speech_started", item_id: "private" });
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "private",
      delta: "private speech",
    });
    emit({
      type: "error",
      error: {
        type: "invalid_request_error",
        code: "invalid_api_key",
        message: "local-provider-test-key",
      },
    });
    await vi.waitFor(() => {
      expect(
        a.messages.some(
          (m) => m.type === "voice" && m.event.type === "error" && m.event.reason === "access",
        ),
      ).toBe(true);
    });
    expect(b.messages.some((m) => m.type === "voice")).toBe(false);
    expect(JSON.stringify([logs, b.messages])).not.toContain("private speech");
    expect(JSON.stringify([logs, a.messages, b.messages])).not.toContain("local-provider-test-key");
  } finally {
    for (const socket of readers) socket.terminate();
    await transport.close();
  }
});

type LiveModel = Exclude<VoiceModel, "gpt-realtime-2.1">;
async function liveReady(model: LiveModel) {
  send({ ...start, model, consent: model === "gpt-live-1.2" ? "openai" : "google" });
  await vi.waitFor(() => {
    expect(sent.length).toBeGreaterThan(0);
  });
  switch (model) {
    case "gpt-live-1.2":
      expect(sent[0]).toMatchObject({
        type: "session.start",
        session: { model, store: false, delegation: { type: "client" } },
      });
      emit({ type: "session.started" });
      break;
    case "gemini-live-1":
      expect(sent[0]).toMatchObject({
        setup: {
          model: "models/gemini-live-1",
          generationConfig: { responseModalities: ["AUDIO"] },
        },
      });
      emit({ setupComplete: {} });
      break;
    case "gemini-live-duplex-1":
      expect(sent[0]).toMatchObject({
        event_type: "interaction.create",
        model,
        store: false,
        generation_config: { audio_config: { input_stream: "audio/pcm;rate=16000" } },
      });
      emit({ event_type: "interaction.created", interaction_id: "demo" });
      break;
  }
  await waitFor("ready");
}

function delegate(model: LiveModel, turn: number, request: string) {
  const key = "task" + String(turn);
  const name = "ask_reading_agent";
  const args = { focus: turn === 1 ? "selection" : "follow_up", request };
  const time = turn * 3000;
  switch (model) {
    case "gpt-live-1.2": {
      // Delegation metadata can arrive before or after the last streaming caption.
      const call = {
        type: "session.delegation.created",
        delegation: { id: key, target: "client" },
        offset_ms: time + 1000,
      };
      emit(call);
      emit({
        type: "session.input_transcript.delta",
        start_ms: time,
        end_ms: time + 420,
        delta: request.slice(0, 4),
      });
      emit({
        type: "session.input_transcript.delta",
        start_ms: time + 425,
        end_ms: time + 930,
        delta: request.slice(4),
      });
      emit(call);
      break;
    }
    case "gemini-live-1":
      emit({
        toolCall: {
          functionCalls: [
            { id: key, name, args },
            { id: key, name, args },
          ],
        },
      });
      break;
    case "gemini-live-duplex-1": {
      const call = { event_type: "function_call", call_id: key, name, arguments: args };
      emit(call);
      emit(call);
      break;
    }
  }
}

const liveModels = ["gpt-live-1.2", "gemini-live-1", "gemini-live-duplex-1"] as const;
it.each(liveModels)(
  "%s keeps both audio directions open while a tool runs and saves only delegated work",
  async (model) => {
    let finish: (() => void) | undefined;
    const hold = new Promise<void>((resolve) => {
      finish = resolve;
    });
    agent.script([
      async () => {
        await hold;
        return fauxAssistantMessage(
          fauxToolCall("highlight", { blockId: "present", quote: "Mercury" }),
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage("Highlighted the metal."),
      fauxAssistantMessage("It expands as temperature rises."),
    ]);
    await liveReady(model);
    const duplex = model === "gemini-live-duplex-1";
    try {
      delegate(model, 1, "Mark the element.");
      await vi.waitFor(() => {
        expect(agent.calls()).toBe(1);
      });
      send({ type: "audio", data: Buffer.alloc(1920, 32).toString("base64") });
      if (model === "gpt-live-1.2") {
        emit({ type: "session.output_audio.delta", delta: sample });
        emit({
          type: "session.output_transcript.delta",
          delta: "Checking",
          start_ms: 4000,
          end_ms: 4100,
        });
        expect(await outgoing("session.input_audio.append")).toHaveProperty("audio");
      } else if (model === "gemini-live-1") {
        emit({
          serverContent: {
            modelTurn: {
              parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: sample } }],
            },
            outputTranscription: { text: "Checking" },
          },
        });
        emit({ serverContent: { interrupted: true } });
        await waitFor("cut");
        expect(sent.some((e) => "realtimeInput" in e)).toBe(true);
      } else {
        emit({ event_type: "output.transcript.start", source: "model", transcript_id: "s" });
        emit({
          event_type: "output.transcript.delta",
          transcript_id: "s",
          text: "Checking",
          transcription_type: "final",
        });
        emit({ event_type: "output.audio.append", data: sample });
        await vi.waitFor(() => {
          expect(
            sent.some(
              (e) =>
                e["event_type"] === "input.audio.append" &&
                typeof e["data"] === "string" &&
                Buffer.from(e["data"], "base64").length === 1280,
            ),
          ).toBe(true);
        });
      }
      expect((await waitFor("audio")).data).toBe(sample);
      await vi.waitFor(() => {
        expect(reply.find((e) => e.type === "caption" && e.speaker === "voice")).toMatchObject({
          type: "caption",
          text: "Checking",
        });
      });
      delegate(model, 2, "What happens when heated?");
      await vi.waitFor(() => {
        expect(reply).toContainEqual({ type: "work", active: true, queued: 1 });
      });
      expect(agent.calls()).toBe(1);
    } finally {
      finish?.();
    }
    await vi.waitFor(() => {
      expect(reply.filter((e) => e.type === "result")).toHaveLength(2);
    });
    const first = await waitFor("result");
    const saved = await parts.library.conversation(sourceId, first.conversationId);
    expect(saved?.messages.map((m) => m.text)).toEqual([
      "Mark the element.",
      "Highlighted the metal.",
      "What happens when heated?",
      "It expands as temperature rises.",
    ]);
    expect(
      (await parts.documents.current(sourceId))?.layer.patches.map((p) => p.operation),
    ).toEqual(["conversation", "highlight"]);
    await vi.waitFor(() => {
      const final = sent.filter(
        (e) =>
          e["type"] === "session.commentary.append" ||
          e["event_type"] === "function_result" ||
          "toolResponse" in e,
      );
      expect(final).toHaveLength(2);
      expect(JSON.stringify(final[1])).toContain("task2");
      expect(JSON.stringify(final[1])).toContain("It expands");
    });
    expect(JSON.stringify(sent)).not.toContain("local-provider-test-key");
    expect(JSON.stringify(sent)).not.toContain("test-google");
    if (duplex)
      emit({
        event_type: "interaction.status_update",
        status: "idle",
        usage: { total_audio_seconds: 8 },
      });
    else if (model === "gpt-live-1.2")
      emit({ type: "session.usage.updated", usage: { seconds: 8 } });
    else {
      emit({
        usageMetadata: {
          promptTokenCount: 100,
          responseTokenCount: 10,
          promptTokensDetails: [{ modality: "AUDIO", tokenCount: 100 }],
          responseTokensDetails: [{ modality: "AUDIO", tokenCount: 10 }],
        },
      });
      emit({ serverContent: { inputTranscription: { text: "Thank you" } } });
      await vi.waitFor(() => {
        expect(reply).toContainEqual({ type: "caption", speaker: "reader", text: "Thank you" });
      });
    }
    send({ type: "stop" });
    if (duplex) {
      await vi.waitFor(() => {
        expect(sent.at(-1)?.["event_type"]).toBe("interaction.complete");
      });
      emit({ event_type: "interaction.completed", usage: { total_audio_seconds: 10 } });
    } else if (model === "gpt-live-1.2") {
      await outgoing("session.close");
      emit({ type: "session.closed", usage: { seconds: 10 } });
    }
    await service.settled();
    const records = (await parts.library.readUsage()).filter(
      (entry) => entry.operation === "voice",
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.voice?.incomplete).toBe(false);
    expect(records[0]?.cost).toBeCloseTo(
      duplex ? 0.015 : model === "gpt-live-1.2" ? 0.05 / 6 : 0.00042,
      7,
    );
  },
);

it("refuses a voice provider that differs from the reader's consent", async () => {
  send({ ...start, model: "gemini-live-1" });
  await vi.waitFor(() => {
    expect(reply).toHaveLength(1);
  });
  expect(reply).toEqual([{ type: "error", reason: "configuration" }]);
  expect(provider.clients.size).toBe(0);
});

const geminiModels = ["gemini-live-1", "gemini-live-duplex-1"] as const;
async function rotate(duplex: boolean) {
  reply = [];
  sent = [];
  const rotated = once(provider, "connection");
  if (duplex) emit({ event_type: "interaction.requires_reconnection" });
  else {
    emit({ sessionResumptionUpdate: { resumable: true, newHandle: "resume" } });
    emit({ goAway: { timeLeft: "50s" } });
  }
  await rotated;
  await waitFor("resuming");
}

it.each(geminiModels)(
  "%s resumes only a planned handover and does not replay a completed page turn",
  async (model) => {
    const duplex = model === "gemini-live-duplex-1";
    await liveReady(model);
    const args = { direction: "next" };
    const page = duplex
      ? { event_type: "function_call", name: "turn_page", call_id: "page", arguments: args }
      : { toolCall: { functionCalls: [{ id: "page", name: "turn_page", args }] } };
    emit(page);
    const { token } = await waitFor("turn");
    send({ type: "turned", token, moved: true });
    await vi.waitFor(() => {
      expect(JSON.stringify(sent)).toContain('"moved":true');
    });
    await rotate(duplex);
    send({ type: "audio", data: Buffer.alloc(1920, 65).toString("base64") });
    await vi.waitFor(() => {
      if (duplex) {
        expect(sent.filter((e) => e["event_type"] !== "input.audio.append")).toEqual([
          { event_type: "interaction.disconnect" },
          { event_type: "interaction.connect", id: "demo" },
        ]);
      } else {
        expect(sent).toMatchObject([{ setup: { sessionResumption: { handle: "resume" } } }]);
      }
    });
    emit(duplex ? { event_type: "interaction.connected" } : { setupComplete: {} });
    await waitFor("ready");
    await vi.waitFor(() => {
      expect(
        sent.some((e) =>
          duplex ? e["event_type"] === "input.audio.append" : "realtimeInput" in e,
        ),
      ).toBe(true);
    });
    emit(page);
    emit(
      duplex
        ? { event_type: "output.audio.append", data: sample }
        : {
            serverContent: {
              modelTurn: {
                parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: sample } }],
              },
            },
          },
    );
    await waitFor("audio");
    expect(reply.some((e) => e.type === "turn")).toBe(false);
    remote.terminate();
    expect(await waitFor("error")).toMatchObject({ reason: "connection" });
    expect(provider.clients.size).toBe(0);
  },
);

it.each(geminiModels)(
  "%s honors speaker changes while an answer is buffered during handover",
  async (model) => {
    const duplex = model === "gemini-live-duplex-1";
    let finish: (() => void) | undefined;
    const promise = new Promise<void>((resolve) => {
      finish = resolve;
    });
    agent.script([
      async () => {
        await promise;
        return fauxAssistantMessage("An answer only for this reader.");
      },
    ]);
    await liveReady(model);
    delegate(model, 1, "Explain this.");
    try {
      await waitFor("agent");
      await rotate(duplex);
    } finally {
      finish?.();
    }
    expect(await waitFor("result")).toMatchObject({ text: "An answer only for this reader." });
    send({ type: "speaker", enabled: false });
    emit(duplex ? { event_type: "interaction.connected" } : { setupComplete: {} });
    await waitFor("ready");
    await vi.waitFor(() => {
      expect(sent.some((e) => "toolResponse" in e || e["event_type"] === "function_result")).toBe(
        true,
      );
    });
    const response = sent.find((e) => "toolResponse" in e || e["event_type"] === "function_result");
    expect(JSON.stringify(response)).not.toContain("An answer only for this reader.");
    expect(JSON.stringify(response)).toContain("delivered_in_reader");
  },
);

it.each(liveModels)(
  "%s withholds written answers from a silenced session and keeps listening",
  async (model) => {
    agent.script([fauxAssistantMessage("A private written explanation.")]);
    await liveReady(model);
    send({ type: "speaker", enabled: false });
    delegate(model, 1, "Explain this.");
    expect(await waitFor("result")).toMatchObject({ text: "A private written explanation." });
    await vi.waitFor(() => {
      expect(JSON.stringify(sent)).toContain("delivered_in_reader");
    });
    expect(JSON.stringify(sent)).not.toContain("A private written explanation.");
    send({ type: "speaker", enabled: true });
    send({ type: "audio", data: Buffer.alloc(1920, 87).toString("base64") });
    await vi.waitFor(() => {
      expect(
        sent.some(
          (e) =>
            e["type"] === "session.input_audio.append" ||
            "realtimeInput" in e ||
            e["event_type"] === "input.audio.append",
        ),
      ).toBe(true);
    });
    expect(reply.some((e) => e.type === "error")).toBe(false);
  },
);

it.each(geminiModels)("%s retracts unconfirmed captions without starting work", async (model) => {
  await liveReady(model);
  if (model === "gemini-live-1") {
    emit({ serverContent: { interimInputTranscription: { text: "Erase" } } });
    emit({ serverContent: { interimInputTranscription: { text: "" } } });
  } else {
    emit({ event_type: "output.transcript.start", source: "user", transcript_id: "d" });
    emit({
      event_type: "output.transcript.delta",
      transcript_id: "d",
      text: "Erase",
      transcription_type: "interim",
    });
    emit({ event_type: "output.transcript.stop", transcript_id: "d" });
  }
  await vi.waitFor(() => {
    expect(reply.filter((event) => event.type === "caption")).toMatchObject([
      { speaker: "reader", text: "Erase", interim: true },
      { speaker: "reader", text: "", interim: true },
    ]);
  });
  expect(agent.calls()).toBe(0);
});

it("untold links in generated tool arguments do not become trusted reader messages", async () => {
  await liveReady("gemini-live-1");
  const request = "Explain https://invented.example.test/guide";
  delegate("gemini-live-1", 1, request);
  expect(await waitFor("notice")).toMatchObject({ reason: "unverifiedLink" });
  expect(agent.calls()).toBe(0);
  agent.script([fauxAssistantMessage("A guide.")]);
  emit({ serverContent: { inputTranscription: { text: request } } });
  emit({
    toolCall: {
      functionCalls: [
        { name: "ask_reading_agent", id: "actual", args: { request, focus: "document" } },
      ],
    },
  });
  expect(await waitFor("result")).toMatchObject({ text: "A guide." });
});

it("honors hangup while a reader is waiting for a replacement snapshot", async () => {
  const secret = randomUUID().replaceAll("-", "").repeat(2);
  let resume: (() => void) | undefined;
  const blocked = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let subscriptions = 0;
  const transport = await startTransport({
    secret,
    webRoot: folder,
    log: (line) => logs.push(line),
    handlers: () => {
      const handlers = createHandlers({ ...parts, voice: service });
      return {
        ...handlers,
        subscribeLayer: async (...args) => {
          if (++subscriptions > 1) await blocked;
          return handlers.subscribeLayer(...args);
        },
      };
    },
    asset: () => Promise.resolve(undefined),
    fetched: () => Promise.resolve(undefined),
  });
  const socket = new WebSocket(`ws://127.0.0.1:${String(transport.port)}/events?clientId=reader`, {
    headers: { Cookie: `margent_secret=${secret}` },
  });
  const messages: ServerMessage[] = [];
  socket.on("message", (data: Buffer) =>
    messages.push(JSON.parse(data.toString()) as ServerMessage),
  );
  const subscribe = () => {
    socket.send(JSON.stringify({ type: "subscribeLayer", sourceId }));
  };
  try {
    await once(socket, "open");
    subscribe();
    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === "layerSnapshot")).toBe(true);
    });
    socket.send(JSON.stringify(input({ ...start, model: "gpt-live-1.2" })));
    await outgoing("session.start");
    emit({ type: "session.started" });
    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === "voice" && m.event.type === "ready")).toBe(true);
    });
    subscribe();
    await vi.waitFor(() => {
      expect(subscriptions).toBe(2);
    });
    socket.send(JSON.stringify({ ...input({ type: "stop" }), sessionId: randomUUID() }));
    socket.send(JSON.stringify({ type: "ping", id: "reader" }));
    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === "pong")).toBe(true);
    });
    expect(sent.some((m) => m["type"] === "session.close")).toBe(false);
    socket.send(JSON.stringify(input({ type: "stop" })));
    await outgoing("session.close");
    emit({ type: "session.closed", usage: { seconds: 12 } });
    await vi.waitFor(() => {
      expect(provider.clients.size).toBe(0);
    });
  } finally {
    resume?.();
    socket.terminate();
    await transport.close();
  }
});

it("replaces a lost socket for the same reader without letting an old stop end the new call", async () => {
  await liveReady("gemini-live-1");
  const previous = remote;
  const closed = once(previous, "close");
  const old = input({ type: "stop" });
  const next = { ...reader, id: reader.id + 1 };
  id = randomUUID();
  const connected = once(provider, "connection");
  service.receive(
    input({ ...start, model: "gemini-live-1", consent: "google" }),
    next,
    "initiating-reader",
    "paired-device",
  );
  await Promise.all([closed, connected]);
  service.receive(old, reader, "initiating-reader", "paired-device");
  expect(provider.clients.size).toBe(1);
  service.receive(input({ type: "stop" }), next, "initiating-reader", "paired-device");
  await vi.waitFor(() => {
    expect(provider.clients.size).toBe(0);
  });
});

it("closes a muted call when its reader stops acknowledging fresh challenges", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  try {
    await liveReady("gemini-live-1");
    send({ type: "mute", muted: true });
    vi.advanceTimersByTime(5000);
    const first = reply.at(-1);
    if (first?.type !== "heartbeat") throw new Error("Missing challenge");
    send({ type: "heartbeat", token: first.token });
    vi.advanceTimersByTime(10000);
    send({ type: "heartbeat", token: first.token });
    vi.advanceTimersByTime(6000);
    expect(reply.at(-1)).toEqual({ type: "error", reason: "connection" });
    await vi.waitFor(() => {
      expect(provider.clients.size).toBe(0);
    });
  } finally {
    vi.useRealTimers();
  }
});

it("persists one incomplete GPT estimate during the call and on loss before any usage report", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  try {
    await liveReady("gpt-live-1.2");
    for (let n = 0; n < 3; n++) {
      send({ type: "audio", data: sample });
      vi.advanceTimersByTime(5000);
      const challenge = reply.at(-1);
      if (challenge?.type !== "heartbeat") throw new Error("Missing reader challenge");
      send({ type: "heartbeat", token: challenge.token });
    }
    const read = async () =>
      (await parts.library.readUsage()).filter((v) => v.operation === "voice");
    await vi.waitFor(async () => {
      expect((await read())[0]?.cost).toBeCloseTo(0.0125, 6);
    });
    remote.terminate();
    await waitFor("error");
    await service.settled();
    const usage = await read();
    expect(usage).toHaveLength(1);
    expect(usage[0]?.voice?.incomplete).toBe(true);
    expect(usage[0]?.cost).toBeGreaterThanOrEqual(0.0125);
    const summary = await createHandlers(parts).usageSummary({}, { from: null, to: null });
    expect(summary).toMatchObject({
      status: 200,
      body: { incompleteVoice: true, total: { calls: 1 } },
    });
  } finally {
    vi.useRealTimers();
  }
});

it("keeps audio flowing after a delayed bill crosses multiple dollars, until the reader stops", async () => {
  await liveReady("gemini-live-1");
  emit({ usageMetadata: { responseTokenCount: 500000 } });
  expect(await waitFor("reminder")).toMatchObject({ cost: 2.25 });
  expect(reply.filter((event) => event.type === "reminder")).toHaveLength(1);
  send({ type: "audio", data: sample });
  await vi.waitFor(() => {
    expect(sent).toContainEqual({
      realtimeInput: { audio: { mimeType: "audio/pcm;rate=24000", data: sample } },
    });
  });
  expect(reply.some((event) => event.type === "error")).toBe(false);
  send({ type: "stop" });
  await service.settled();
  await vi.waitFor(() => {
    expect(provider.clients.size).toBe(0);
  });
  const records = await parts.library.readUsage();
  expect(records).toHaveLength(1);
  expect(records[0]?.cost).toBeCloseTo(2.25);
});

it("expires a pending document lookup before a late result can start billing", async () => {
  const current = await parts.documents.current(sourceId);
  let finish: (() => void) | undefined;
  const delay = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.spyOn(parts.documents, "current").mockImplementationOnce(async () => {
    await delay;
    return current;
  });
  vi.useFakeTimers();
  try {
    send({ ...start, model: "gpt-live-1.2" });
    vi.advanceTimersByTime(20_000);
    expect(reply).toEqual([{ type: "error", reason: "timeout" }]);
    finish?.();
    await vi.advanceTimersByTimeAsync(1);
    expect(provider.clients.size).toBe(0);
  } finally {
    service.stop();
    finish?.();
    vi.useRealTimers();
  }
});

it("ends the call when recording usage fails", async () => {
  vi.spyOn(parts.library, "recordUsage").mockRejectedValueOnce(new Error("Write failed"));
  await liveReady("gemini-live-1");
  expect(await waitFor("error")).toMatchObject({ reason: "metering" });
  await vi.waitFor(() => {
    expect(provider.clients.size).toBe(0);
  });
  expect(logs).toContainEqual(
    expect.stringContaining("usage of a live voice session was not recorded"),
  );
});

it("allows a repeated question when its final transcript follows the tool call", async () => {
  agent.script([fauxAssistantMessage("A metal."), fauxAssistantMessage("A metal.")]);
  await liveReady("gemini-live-1");
  delegate("gemini-live-1", 1, "What is mercury?");
  await waitFor("result");
  emit({ serverContent: { interimInputTranscription: { text: "What is" } } });
  delegate("gemini-live-1", 2, "What is mercury?");
  await vi.waitFor(() => {
    expect(reply.filter((e) => e.type === "result")).toHaveLength(2);
  });
  expect(reply.some((e) => e.type === "error")).toBe(false);
});

it("allows an intentional repeat but blocks reissued work with a new ID and no new speech", async () => {
  agent.script([fauxAssistantMessage("A metal."), fauxAssistantMessage("A metal.")]);
  await liveReady("gemini-live-1");
  const repeat = (key: string) => {
    emit({
      toolCall: {
        functionCalls: [
          { id: key, name: "ask_reading_agent", args: { request: "What is mercury?" } },
        ],
      },
    });
  };
  repeat("first");
  await waitFor("result");
  emit({ serverContent: { inputTranscription: { text: "What is mercury?" } } });
  repeat("second");
  await vi.waitFor(() => {
    expect(reply.filter((e) => e.type === "result")).toHaveLength(2);
  });
  repeat("retry");
  expect(await waitFor("error")).toMatchObject({ reason: "repeated" });
  expect(agent.calls()).toBe(2);
  await vi.waitFor(() => {
    expect(provider.clients.size).toBe(0);
  });
});
