import { randomUUID } from "node:crypto";
import { Type, type Static } from "typebox";
import { Compile } from "typebox/compile";
import { liveInstructions, voiceError, type LiveAdapter, type LivePeer } from "./live-adapter.js";
import type { Invocation, LiveAction, ToolOutcome } from "./live-work.js";

const ms = Type.Number({ minimum: 0 });
const transcript = { delta: Type.String(), start_ms: ms, end_ms: ms };
const usage = Type.Object({ seconds: ms, active_seconds: Type.Optional(ms) });
const events = Type.Union([
  Type.Object({ type: Type.Literal("session.started") }),
  Type.Object({ type: Type.Literal("session.input_audio.muted"), client_event_id: Type.String() }),
  Type.Object({
    type: Type.Literal("session.input_audio.unmuted"),
    client_event_id: Type.String(),
  }),
  Type.Object({ type: Type.Literal("session.input_transcript.delta"), ...transcript }),
  Type.Object({ type: Type.Literal("session.output_transcript.delta"), ...transcript }),
  Type.Object({ type: Type.Literal("session.output_audio.delta"), delta: Type.String() }),
  Type.Object({
    type: Type.Literal("session.delegation.created"),
    offset_ms: ms,
    delegation: Type.Object({
      id: Type.String({ minLength: 1, maxLength: 256 }),
      target: Type.Literal("client"),
    }),
  }),
  Type.Object({ type: Type.Literal("session.usage.updated"), usage }),
  Type.Object({ type: Type.Literal("session.closed"), usage }),
  Type.Object({
    type: Type.Literal("error"),
    error: Type.Object({ code: Type.Optional(Type.Union([Type.String(), Type.Null()])) }),
  }),
]);
const check = Compile(events);
const handled = new Set<string>(events.anyOf.map((s) => s.properties.type.const));
type Fragment = Extract<Static<typeof events>, { type: "session.input_transcript.delta" }>;

function actionFor(text: string, busy: boolean): LiveAction {
  // Only complete, standalone navigation or stop commands can bypass the reading agent.
  const command = text
    .toLowerCase()
    .replace(/[，。！？、,.!?\s]/gu, "")
    .replace(/^(?:请|麻烦|please)/u, "");
  if (
    /^(?:(?:帮我|给我)?(?:翻到|翻|看|去|打开)?下一[页頁](?:吧|谢谢)?|(?:gotothe|go|turntothe|turn)?nextpage|turnthepage|pageforward)$/u.test(
      command,
    )
  )
    return { kind: "turn", direction: 1 };
  if (
    /^(?:(?:帮我|给我)?(?:翻到|翻|看|回到|返回|打开)?上一[页頁](?:吧|谢谢)?|(?:gotothe|go|turntothe|turn)?previouspage|gobackonepage|pageback)$/u.test(
      command,
    )
  )
    return { kind: "turn", direction: -1 };
  if (
    /^(?:(?:停止|停下|取消|中止)(?:刚才的|上一个|当前|这个)?(?:任务|操作|阅读任务)?|别做了|stop|cancel|(?:cancel|stop)(?:the|this|that|current)?(?:task|job|request)|nevermind)$/u.test(
      command,
    )
  )
    return { kind: "cancel" };
  const replace =
    busy && /^(?:改为|改成|换成|算了改|重新来|instead|actuallyreplace)/u.test(command);
  return { kind: "ask", text, focus: "auto", replace };
}

// Each context append is limited to 500 tokens. Bound the excerpt even for non-Latin text.
function speakable(text: string): string {
  const excerpt = Buffer.from(text);
  if (excerpt.length <= 450) return text;
  const head = new TextDecoder().decode(excerpt.subarray(0, 420), { stream: true });
  const last = head.search(/[。！？.!?]\s*[^。！？.!?]*$/u);
  return (last > 0 ? head.slice(0, last + 1) : head) + "…";
}

/** Live delegates with an ID and a timeline offset, without generating a new text request.
 * Keep only recent reader fragments. A caption, pause or backchannel cannot launch a tool.
 */
export class GptLive implements LiveAdapter {
  readonly #peer: LivePeer;
  readonly #language: string;
  readonly #delegations = new Set<string>();
  readonly #requests: { id: string; offset: number; expires: number }[] = [];
  #words: Fragment[] = [];
  #consumed = -1;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #seconds = 0;
  #mic:
    | {
        id: string;
        muted: boolean;
        timer: ReturnType<typeof setTimeout>;
        frames: Buffer[];
      }
    | undefined;

  constructor(peer: LivePeer, language: string) {
    this.#peer = peer;
    this.#language = language;
  }
  start() {
    return {
      type: "session.start",
      event_id: randomUUID(),
      session: {
        model: "gpt-live-1.2",
        store: false,
        instructions:
          liveInstructions(this.#language) +
          "\nDelegate the reader's actual spoken request once. Ask the backend for help with page turns and task cancellation too. Stay available for corrections while the agent works.",
        audio: {
          format: { type: "audio/pcm", rate: 24000 },
          output: { voice: this.#language.startsWith("zh") ? "bailin" : "marin" },
        },
        delegation: { type: "client", acknowledgement_delay_ms: 650 },
      },
    };
  }

  receive(event: unknown) {
    if (!check.Check(event)) {
      if (
        event &&
        typeof event === "object" &&
        "type" in event &&
        typeof event.type === "string" &&
        !handled.has(event.type)
      )
        return;
      this.#peer.failure("provider");
      return;
    }
    switch (event.type) {
      case "session.started":
        this.#peer.ready();
        this.contextChanged();
        break;
      case "session.input_audio.muted":
      case "session.input_audio.unmuted": {
        const mic = this.#mic;
        if (mic?.id !== event.client_event_id) return;
        clearTimeout(mic.timer);
        this.#mic = undefined;
        if (mic.muted !== (event.type === "session.input_audio.muted")) {
          this.#peer.failure("provider");
          return;
        }
        for (const frame of mic.frames) this.input(frame);
        break;
      }
      case "session.input_transcript.delta": {
        this.#peer.caption("reader", event.delta);
        if (event.end_ms <= this.#consumed) return;
        this.#words.push(event);
        if (this.#words.length > 1024) this.#words.shift();
        if (this.#requests.length) this.#schedule();
        break;
      }
      case "session.output_transcript.delta":
        this.#peer.caption("voice", event.delta);
        break;
      case "session.output_audio.delta":
        this.#peer.audio(event.delta);
        break;
      case "session.delegation.created": {
        const id = event.delegation.id;
        if (this.#delegations.has(id)) return;
        this.#delegations.add(id);
        this.#requests.push({ id, offset: event.offset_ms, expires: performance.now() + 2000 });
        this.#schedule();
        break;
      }
      case "session.usage.updated":
      case "session.closed":
        this.#seconds = event.usage.active_seconds ?? event.usage.seconds;
        if (event.type === "session.closed") this.#peer.ended();
        break;
      case "error":
        this.#peer.failure(voiceError(event.error.code ?? undefined));
        break;
    }
  }

  #schedule() {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#route();
    }, 120);
  }

  #route() {
    const next = this.#requests[0];
    if (!next || !this.#peer.open) return;
    const end = next.offset;
    const joined = this.#words
      .filter((word) => word.start_ms <= end && word.end_ms > this.#consumed)
      .sort((a, b) => a.start_ms - b.start_ms);
    let first = joined.length - 1;
    while (first > 0) {
      const a = joined[first - 1],
        b = joined[first];
      if (!a || !b || b.start_ms - a.end_ms > 2200) break;
      first--;
    }
    const last = joined.at(-1);
    const text = joined
      .slice(first)
      .map((word) => word.delta)
      .join("")
      .trim();
    // Delegation and captions travel independently. Give a delayed final fragment time to arrive.
    if ((!last || !text || end - last.end_ms > 1500) && performance.now() < next.expires) {
      this.#schedule();
      return;
    }
    this.#requests.shift();
    this.#consumed = Math.max(end, this.#consumed);
    this.#words = this.#words.filter((word) => word.start_ms > end);
    if (!last || end - last.end_ms > 5000 || !text || text.length > 8000) {
      this.#peer.deliver({ type: "notice", reason: "missed" });
      this.#append(
        "session.commentary.append",
        next.id,
        "The request was unclear. Ask the reader to repeat it.",
      );
    } else {
      this.#peer.invoke({ id: next.id, name: "client" }, actionFor(text, this.#peer.busy));
    }
    if (this.#requests.length) this.#schedule();
  }

  #append(
    type: "session.thinking.append" | "session.commentary.append" | "session.instructions.append",
    id: string | null,
    content: string,
  ) {
    this.#peer.send({ type, event_id: randomUUID(), delegation_id: id, content });
  }

  contextChanged() {
    const { anchor, pages } = this.#peer.context;
    this.#append(
      "session.thinking.append",
      null,
      `Reader state: ${anchor ? "selection attached" : "no selection"}, ${pages ? "page turns available" : "scrolling view"}.`,
    );
  }
  input(bytes: Buffer) {
    if (this.#mic) {
      // Preserve the first syllable if the reader speaks before the unmute acknowledgement.
      if (!this.#mic.muted) this.#mic.frames.push(bytes);
      return;
    }
    this.#peer.send({ type: "session.input_audio.append", audio: bytes.toString("base64") });
  }
  mute(muted: boolean) {
    clearTimeout(this.#mic?.timer);
    const id = randomUUID();
    const timer = setTimeout(() => {
      this.#peer.failure("timeout");
    }, 3000);
    this.#mic = { id, muted, timer, frames: [] };
    this.#peer.send({
      type: muted ? "session.input_audio.mute" : "session.input_audio.unmute",
      event_id: id,
    });
  }
  cancelPending() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#words = [];
    for (const request of this.#requests.splice(0)) {
      this.#consumed = Math.max(this.#consumed, request.offset);
      this.#append("session.thinking.append", request.id, "The reader cancelled this request.");
    }
  }
  interrupt() {
    this.#append(
      "session.instructions.append",
      null,
      "Stop speaking now. Wait for the reader to continue. Keep existing tasks running.",
    );
  }
  result(call: Invocation, outcome: ToolOutcome) {
    const quiet =
      "delivered_in_reader" in outcome || ("error" in outcome && outcome.error === "cancelled");
    const content = "answer" in outcome ? speakable(outcome.answer) : JSON.stringify(outcome);
    this.#append(quiet ? "session.thinking.append" : "session.commentary.append", call.id, content);
  }
  finalEvent() {
    return { type: "session.close", event_id: randomUUID() };
  }
  dispose() {
    clearTimeout(this.#mic?.timer);
    this.#mic = undefined;
    clearTimeout(this.#timer);
    this.#words = [];
    if (this.#seconds)
      this.#peer.record({
        provider: "openai",
        model: "gpt-live-1.2",
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cost: (this.#seconds * 0.05) / 60,
      });
  }
}
