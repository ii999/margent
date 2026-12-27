import { expect, it, vi } from "vitest";
import type { VoiceContext, VoiceEvent } from "@margent/protocol";
import { GeminiDuplex } from "./gemini-duplex.js";
import { GeminiLive } from "./gemini-live.js";
import { GptLive } from "./gpt-live.js";
import { Microphone16k } from "./pcm.js";
import { ReadingWork } from "./live-work.js";
import type { LivePeer } from "./live-adapter.js";
import type { SessionPeer, VoiceQuestion } from "./session.js";

function wire() {
  const sent: object[] = [];
  const peer = {
    context: { pages: true },
    busy: false,
    muted: false,
    speakingEnabled: true,
    open: true,
    ready: vi.fn(),
    caption: vi.fn(),
    record: vi.fn(),
    reconnect: vi.fn(),
    ended: vi.fn(),
    failure: vi.fn(),
    deliver: vi.fn(),
    invoke: vi.fn(),
    audio: vi.fn(),
    send: (msg: object) => {
      sent.push(msg);
    },
  } satisfies LivePeer;
  return { peer, sent };
}

it("converts arbitrary Apple and browser capture chunk boundaries without aliases or clock drift", () => {
  const convert = (hz: number) => {
    const pcm = Buffer.alloc(48000);
    for (let n = 0; n < 24000; n++)
      pcm.writeInt16LE(Math.round(10000 * Math.sin((2 * Math.PI * hz * n) / 24000)), n * 2);
    const converter = new Microphone16k();
    const fragments: Buffer[] = [];
    for (let i = 0; i < pcm.length; i += 958)
      fragments.push(converter.convert(pcm.subarray(i, i + 958)));
    const out = Buffer.concat(fragments);
    expect(out.length).toBe(32000);
    expect(out.compare(new Microphone16k().convert(pcm))).toBe(0);
    converter.reset();
    expect(converter.convert(Buffer.alloc(120)).every((v) => v === 0)).toBe(true);
    let crossings = 0,
      peak = 0;
    for (let i = 128; i < out.length; i += 2) {
      if (out.readInt16LE(i - 2) < 0 && out.readInt16LE(i) >= 0) crossings++;
      peak = Math.max(peak, Math.abs(out.readInt16LE(i)));
    }
    return { crossings, peak };
  };
  const tone = convert(440);
  expect(tone.peak).toBeGreaterThan(9900);
  expect(tone.crossings).toBeGreaterThan(435);
  expect(tone.crossings).toBeLessThan(441);
  expect(convert(10000).peak).toBeLessThan(60);
});

it("keeps Duplex alive without forwarding the muted microphone and answers a pending task only once", () => {
  vi.useFakeTimers();
  const { peer, sent } = wire();
  const duplex = new GeminiDuplex(peer, "zh-Hans");
  try {
    duplex.receive({ event_type: "interaction.created", interaction_id: "live" });
    duplex.input(Buffer.alloc(1920, 1));
    duplex.mute();
    vi.advanceTimersByTime(300);
    expect(sent).toHaveLength(4);
    expect(sent.at(-1)).toEqual({
      event_type: "input.audio.append",
      data: Buffer.alloc(3200).toString("base64"),
    });
    const call = {
      event_type: "function_call",
      call_id: "run",
      name: "ask_reading_agent",
      arguments: { request: "Find Mercury" },
    };
    duplex.receive(call);
    duplex.receive(call);
    vi.advanceTimersByTime(10_000);
    expect(sent).toContainEqual({
      event_type: "function_result",
      name: "ask_reading_agent",
      call_id: "run",
      is_error: false,
      result: { pending: true, task_id: "run" },
    });
    const check = {
      event_type: "function_call",
      call_id: "poll",
      name: "check_reading_task",
      arguments: { task_id: "run" },
    };
    duplex.receive(check);
    duplex.receive(check);
    duplex.result({ id: "run", name: call.name }, { answer: "Page 8." });
    expect(sent.at(-1)).toMatchObject({ call_id: "poll", result: { answer: "Page 8." } });
    expect(peer.invoke).toHaveBeenCalledTimes(1);
    expect(duplex.start()).toEqual({ event_type: "interaction.connect", id: "live" });
    duplex.dispose();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    duplex.dispose();
    vi.useRealTimers();
  }
});

it("GPT-Live uses delegation time to separate speech, page turns and cancellation from ordinary conversation", () => {
  vi.useFakeTimers();
  const { peer, sent } = wire();
  const live = new GptLive(peer, "zh-Hans");
  const speech = (delta: string, start_ms: number) => {
    live.receive({
      type: "session.input_transcript.delta",
      delta,
      start_ms,
      end_ms: start_ms + 300,
    });
  };
  const ask = (id: string, offset_ms: number) => {
    live.receive({
      type: "session.delegation.created",
      delegation: { id, target: "client" },
      offset_ms,
    });
  };
  try {
    speech("好的。", 0);
    vi.advanceTimersByTime(5000);
    expect(peer.invoke).not.toHaveBeenCalled();
    ask("next", 4200);
    ask("cancel", 6600);
    speech("下一页。", 3600);
    speech("取消任务。", 5800);
    vi.advanceTimersByTime(300);
    expect(peer.invoke).toHaveBeenNthCalledWith(
      1,
      { id: "next", name: "client" },
      { kind: "turn", direction: 1 },
    );
    expect(peer.invoke).toHaveBeenNthCalledWith(
      2,
      { id: "cancel", name: "client" },
      { kind: "cancel" },
    );
    ask("empty", 9600);
    vi.advanceTimersByTime(2500);
    expect(peer.invoke).toHaveBeenCalledTimes(2);
    expect(peer.deliver).toHaveBeenCalledWith({ type: "notice", reason: "missed" });
    expect(sent.at(-1)).toMatchObject({ delegation_id: "empty" });
  } finally {
    live.dispose();
    vi.useRealTimers();
  }
});

it("GPT-Live preserves speech until the matching unmute acknowledgement and drops it on a second mute", () => {
  vi.useFakeTimers();
  const { peer, sent } = wire();
  const live = new GptLive(peer, "en");
  const toggle = (muted: boolean) => {
    live.mute(muted);
    const command = sent.at(-1);
    if (!command || !("event_id" in command)) throw new Error("Missing microphone command");
    return {
      type: muted ? "session.input_audio.muted" : "session.input_audio.unmuted",
      client_event_id: command.event_id,
    };
  };
  const frames = () => sent.filter((event) => "audio" in event);
  try {
    const muted = toggle(true);
    const stale = toggle(false);
    live.input(Buffer.from([1, 0]));
    live.receive(muted);
    expect(frames()).toHaveLength(0);
    live.receive(toggle(true));
    const ready = toggle(false);
    live.receive(stale);
    const word = Buffer.from([2, 1, 3, 2]);
    live.input(word);
    expect(frames()).toHaveLength(0);
    live.receive(ready);
    expect(frames()).toEqual([
      { type: "session.input_audio.append", audio: word.toString("base64") },
    ]);
    expect(vi.getTimerCount()).toBe(0);
    toggle(true);
    vi.advanceTimersByTime(3000);
    expect(peer.failure).toHaveBeenCalledWith("timeout");
  } finally {
    live.dispose();
    vi.useRealTimers();
  }
});

it("Gemini replaces the available page tools in-session and rejects invented client coordinates", () => {
  const { peer, sent } = wire();
  const live = new GeminiLive(peer, "en");
  expect(JSON.stringify(live.start())).toContain("turn_page");
  Object.assign(peer.context, { pages: false });
  live.contextChanged();
  expect(JSON.stringify(sent)).not.toContain("turn_page");
  live.receive({
    toolCall: {
      functionCalls: [
        {
          id: "bad",
          name: "ask_reading_agent",
          args: { request: "Highlight", sourceId: "unrelated" },
        },
      ],
    },
  });
  expect(peer.invoke).not.toHaveBeenCalled();
  expect(sent.at(-1)).toMatchObject({
    toolResponse: { functionResponses: [{ id: "bad", response: { error: "unavailable" } }] },
  });
  live.receive({
    serverContent: {
      interrupted: true,
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AQACAA==" } }] },
    },
  });
  expect(peer.audio).not.toHaveBeenCalled();
  expect(peer.deliver).toHaveBeenCalledWith({ type: "cut" });
});

it("a correction supersedes an unfinished edit, and cancellation discards late results without blocking navigation", async () => {
  const events: VoiceEvent[] = [];
  const sent: object[] = [];
  const pending: {
    question: VoiceQuestion;
    finish: (answer: { conversationId: string; text: string }) => void;
  }[] = [];
  const peer: SessionPeer = {
    deliver: (event) => {
      events.push(event);
    },
    record: vi.fn(),
    input: vi.fn(),
    closed: vi.fn(),
    log: vi.fn(),
    ask: (question) =>
      new Promise((resolve) => {
        pending.push({ question, finish: resolve });
      }),
  };
  const work = new ReadingWork(peer, (call, outcome) => {
    sent.push({ call, outcome });
  });
  const context: VoiceContext = { pages: true };
  const call = (id: string) => ({ id, name: "ask_reading_agent" });
  work.invoke(call("old"), { kind: "ask", focus: "auto", text: "Add a note" }, context);
  work.invoke(
    call("replace"),
    { kind: "ask", focus: "auto", text: "Highlight instead", replace: true },
    context,
  );
  expect(pending[0]?.question.controller.signal.aborted).toBe(true);
  expect(pending[1]?.question.controller.signal.aborted).toBe(false);
  work.invoke(call("follow"), { kind: "ask", focus: "auto", text: "And a note" }, context);
  work.invoke({ id: "move", name: "turn_page" }, { kind: "turn", direction: -1 }, context);
  const page = events.find((e) => e.type === "turn");
  if (!page) throw new Error("Page request missing");
  work.turned("unrelated", true);
  work.turned(page.token, false);
  expect(sent.at(-1)).toMatchObject({ outcome: { direction: "previous", moved: false } });
  work.invoke({ id: "stop", name: "cancel_reading_task" }, { kind: "cancel" }, context);
  for (const { question, finish } of pending) {
    expect(question.controller.signal.aborted).toBe(true);
    finish({ conversationId: "no", text: "stale" });
  }
  await Promise.resolve();
  expect(pending).toHaveLength(2);
  expect(JSON.stringify(sent)).not.toContain("stale");
  expect(sent).toHaveLength(5);
  expect(work.active).toBe(false);
  expect(events.at(-1)).toEqual({ type: "work", active: false, queued: 0 });
});
