import { afterEach, expect, it, vi } from "vitest";
import type { VoiceEvent, VoiceFailure } from "@margent/protocol";
import { VoiceGuard } from "./guard.js";
import type { VoiceCharge } from "./usage.js";

function connected(model: "gpt-live-1.2" | "gemini-live-1" = "gemini-live-1") {
  vi.useFakeTimers();
  const reminders: Extract<VoiceEvent, { type: "reminder" }>[] = [];
  const ended = vi.fn<(reason: VoiceFailure) => void>();
  const write = vi.fn<(charge: VoiceCharge) => void>();
  const guard = new VoiceGuard(
    model,
    (event) => {
      if (event.type === "heartbeat") guard.command({ type: "heartbeat", token: event.token });
      if (event.type === "reminder") reminders.push(event);
    },
    (reason) => {
      ended(reason);
      guard.stop();
    },
    write,
  );
  guard.observe({ type: "ready" });
  const advance = (seconds: number, talk = false) => {
    for (let i = 0; i < seconds; i++) {
      guard.input(Buffer.alloc(1920));
      if (talk && i % 60 === 0)
        guard.observe({ type: "caption", speaker: "reader", text: "Explain this." });
      vi.advanceTimersByTime(1000);
    }
  };
  return { guard, ended, reminders, advance, write };
}
afterEach(() => vi.useRealTimers());

it("ignores microphone silence, model output, reader heartbeats and transport rotation for inactivity", () => {
  const { guard, ended, advance } = connected();
  advance(119);
  guard.observe({ type: "ready" });
  guard.observe({ type: "caption", speaker: "voice", text: "Still here." });
  expect(ended).not.toHaveBeenCalled();
  advance(1);
  expect(ended).toHaveBeenCalledWith("idle");
});

it("detects capture loss even with a responsive reader", () => {
  const { ended } = connected();
  vi.advanceTimersByTime(15_000);
  expect(ended).toHaveBeenCalledWith("audio");
});

it("gives recognition a bounded wait even if the provider transport responds", () => {
  const active = connected();
  active.guard.input(Buffer.alloc(48000, 44));
  active.advance(29);
  active.guard.observe({ type: "caption", speaker: "reader", text: "First utterance" });
  active.advance(2);
  expect(active.ended).not.toHaveBeenCalled();
  active.guard.input(Buffer.alloc(48000, 44));
  active.advance(30);
  expect(active.ended).toHaveBeenCalledWith("timeout");
});

it("keeps talking across successive 15 minute reminders and transport handovers", () => {
  const { guard, ended, advance, reminders } = connected();
  advance(899, true);
  expect(reminders).toHaveLength(0);
  advance(1, true);
  guard.observe({ type: "ready" });
  advance(905, true);
  expect(reminders.map((event) => event.seconds)).toEqual([900, 1800]);
  expect(ended).not.toHaveBeenCalled();
});

it("combines voice and reading estimates without ending the call or renewing idle time", () => {
  const { guard, ended, advance, reminders, write } = connected("gpt-live-1.2");
  advance(120, true);
  guard.reading(0.91);
  expect(reminders[0]?.cost).toBeCloseTo(1.01);
  guard.reading(2.1);
  guard.reading(0.1);
  expect(reminders).toHaveLength(2);
  expect(reminders[1]?.cost).toBeCloseTo(3.11);
  expect(ended).not.toHaveBeenCalled();
  // The last reader speech was at 60 seconds. Neither notice counts as activity.
  advance(60);
  expect(ended).toHaveBeenCalledWith("idle");
  guard.finish(false);
  expect(write.mock.lastCall?.[0]).toMatchObject({ cost: 0.15, voice: { incomplete: true } });
});

it("combines simultaneous time and dollar milestones into one reminder", () => {
  const { guard, ended, reminders, advance } = connected("gpt-live-1.2");
  guard.reading(0.25);
  advance(901, true);
  expect(reminders).toEqual([{ type: "reminder", seconds: 900, cost: 1 }]);
  expect(ended).not.toHaveBeenCalled();
});
