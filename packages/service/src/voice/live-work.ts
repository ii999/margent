import { randomUUID } from "node:crypto";
import type { VoiceContext } from "@margent/protocol";
import type { SessionPeer, VoiceQuestion } from "./session.js";

export type LiveAction =
  | { kind: "ask"; text: string; focus: "auto" | VoiceQuestion["focus"]; replace?: boolean }
  | { kind: "turn"; direction: -1 | 1 }
  | { kind: "cancel" };

export interface Invocation {
  readonly id: string;
  readonly name: string;
}

export type ToolOutcome =
  | { answer: string }
  | { delivered_in_reader: true }
  | { moved: boolean; direction: "next" | "previous" }
  | { cancelled: boolean }
  | { error: "unavailable" | "busy" | "failed" | "unverified_link" | "cancelled" | "timeout" };

interface Pending {
  readonly call: Invocation;
  readonly request: Extract<LiveAction, { kind: "ask" }>;
  readonly context: VoiceContext;
}

interface Job extends Pending {
  readonly controller: AbortController;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface Page {
  call: Invocation;
  token: string;
  direction: -1 | 1;
  timer: ReturnType<typeof setTimeout>;
}

// Keep document mutations ordered. The voice connection and page controls never wait on this queue.
export class ReadingWork {
  readonly #peer: SessionPeer;
  readonly #finish: (call: Invocation, result: ToolOutcome) => void;
  readonly #waiting: Pending[] = [];
  #job: Job | undefined;
  #page: Page | undefined;
  #previous: { id: string; anchor: VoiceContext["anchor"] } | undefined;

  constructor(peer: SessionPeer, finish: (call: Invocation, result: ToolOutcome) => void) {
    this.#peer = peer;
    this.#finish = finish;
  }

  get active() {
    return !!this.#job || !!this.#page;
  }

  invoke(call: Invocation, action: LiveAction, context: VoiceContext) {
    switch (action.kind) {
      case "cancel": {
        const cancelled = this.active;
        if (cancelled) this.cancel(true);
        this.#finish(call, { cancelled });
        return;
      }
      case "turn": {
        if (!context.pages || this.#page) {
          this.#finish(call, { error: context.pages ? "busy" : "unavailable" });
          return;
        }
        const token = randomUUID();
        const timer = setTimeout(() => {
          if (this.#page?.token !== token) return;
          this.#page = undefined;
          this.#finish(call, { error: "timeout" });
          this.#peer.deliver({ type: "notice", reason: "taskFailed" });
          this.#status();
        }, 12_000);
        this.#page = { call, token, direction: action.direction, timer };
        this.#peer.deliver({ type: "turn", token, direction: action.direction });
        this.#status();
        return;
      }
      case "ask": {
        if (action.focus === "selection" && !context.anchor) {
          this.#finish(call, { error: "unavailable" });
          return;
        }
        if (action.replace) this.#stopAgent(true);
        if (this.#waiting.length >= 6) {
          this.#finish(call, { error: "busy" });
          this.#peer.deliver({ type: "notice", reason: "busy" });
          return;
        }
        this.#waiting.push({ call, request: action, context });
        this.#next();
      }
    }
  }

  turned(token: string, moved: boolean) {
    const page = this.#page;
    if (page?.token !== token) return;
    this.#page = undefined;
    clearTimeout(page.timer);
    this.#finish(page.call, { moved, direction: page.direction === 1 ? "next" : "previous" });
    this.#status();
  }

  cancel(notify: boolean) {
    this.#stopAgent(notify);
    const page = this.#page;
    if (page) {
      this.#page = undefined;
      clearTimeout(page.timer);
      if (notify) this.#finish(page.call, { error: "cancelled" });
    }
    if (notify) {
      this.#peer.deliver({ type: "notice", reason: "cancelled" });
      this.#status();
    }
  }

  #stopAgent(notify: boolean) {
    const job = this.#job;
    this.#job = undefined;
    if (job) {
      clearTimeout(job.timer);
      job.controller.abort();
      if (notify) this.#finish(job.call, { error: "cancelled" });
    }
    for (const pending of this.#waiting.splice(0)) {
      if (notify) this.#finish(pending.call, { error: "cancelled" });
    }
  }

  #status() {
    this.#peer.deliver({ type: "work", active: !!this.#job, queued: this.#waiting.length });
  }

  #next() {
    const next = this.#job ? undefined : this.#waiting.shift();
    if (!next) {
      this.#status();
      return;
    }
    const { request, context, call } = next;
    const previous = this.#previous;
    if (!previous && request.focus === "follow_up") {
      this.#finish(call, { error: "unavailable" });
      this.#peer.deliver({ type: "notice", reason: "taskFailed" });
      this.#next();
      return;
    }
    const usePrevious =
      previous &&
      (request.focus === "follow_up" ||
        (request.focus === "auto" &&
          JSON.stringify(previous.anchor) === JSON.stringify(context.anchor)));
    const focus = usePrevious
      ? "follow_up"
      : context.anchor && request.focus !== "document"
        ? "selection"
        : "document";
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (this.#job?.call !== call) return;
      controller.abort();
      this.#complete(call, { error: "timeout" });
    }, 180_000);
    this.#job = { ...next, controller, timer };
    this.#peer.deliver({ type: "agent", focus });
    this.#status();
    void this.#peer
      .ask({ text: request.text, focus, context, previous: previous?.id, controller })
      .then(
        (result) => {
          if (this.#job?.call !== call) return;
          this.#previous = {
            id: result.conversationId,
            anchor:
              focus === "follow_up"
                ? previous?.anchor
                : focus === "selection"
                  ? context.anchor
                  : undefined,
          };
          this.#peer.deliver({ type: "result", ...result });
          this.#complete(call, { answer: result.text });
        },
        () => {
          if (this.#job?.call === call) this.#complete(call, { error: "failed" });
        },
      );
  }

  #complete(call: Invocation, outcome: ToolOutcome) {
    if (!this.#job) return;
    clearTimeout(this.#job.timer);
    this.#job = undefined;
    if ("error" in outcome) this.#peer.deliver({ type: "notice", reason: "taskFailed" });
    this.#finish(call, outcome);
    this.#next();
  }
}
