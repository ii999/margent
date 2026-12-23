import { randomUUID } from "node:crypto";
import type { AuthEvent, AuthPrompt } from "@earendil-works/pi-ai";
import { encodeAccount, SubscriptionStore, type Subscription } from "./subscriptions.js";

export type SubscriptionCommand =
  | { type: "subscription"; action: "start"; id: string; provider: string }
  | { type: "subscription"; action: "answer"; id: string; prompt: string; value: string }
  | { type: "subscription"; action: "cancel"; id: string }
  | { type: "subscription"; action: "drain"; id: string }
  | { type: "subscription"; action: "saved"; id: string; accepted: boolean };

export function subscriptionCommand(
  record: Record<string, unknown>,
): SubscriptionCommand | undefined {
  const { id, action, provider, prompt, value, accepted } = record;
  if (typeof id !== "string" || !/^[a-z0-9-]{1,80}$/iu.test(id)) return;
  const type = "subscription";
  if (action === "start" && typeof provider === "string") return { type, action, id, provider };
  if (action === "cancel" || action === "drain") return { type, action, id };
  if (
    action === "answer" &&
    typeof prompt === "string" &&
    typeof value === "string" &&
    value.length <= 65536
  )
    return { type, action, id, prompt, value };
  if (action === "saved" && typeof accepted === "boolean") return { type, action, id, accepted };
  return;
}

interface Attempt {
  readonly id: string;
  readonly controller: AbortController;
  prompt?: { id: string; resolve: (input: string) => void };
}

interface Update {
  event: "subscription";
  id: string;
  provider: string;
  step: string;
  [key: string]: unknown;
}

/** A single native sheet owns the browser callback, optional manual entry and device flow.
 * Neither authorization URLs nor credentials go through the HTTP or web view interfaces. */
export class SubscriptionLogin {
  readonly store = new SubscriptionStore(
    (...args) => this.#persist(...args),
    (provider, failed) => {
      this.status(provider, failed);
    },
  );
  readonly #providers: readonly Subscription[];
  readonly #device: string;
  readonly #send: (event: Update) => void;
  #active: Attempt | undefined;
  #stopping = false;
  readonly #saves = new Map<string, (accepted: boolean) => void>();

  constructor(providers: readonly Subscription[], device: string, send: (event: Update) => void) {
    this.#providers = providers;
    this.#device = device;
    this.#send = send;
  }

  receive(command: SubscriptionCommand): void {
    if (command.action === "saved") {
      this.#saves.get(command.id)?.(command.accepted);
      return;
    }
    if (this.#stopping) return;
    if (command.action === "drain") {
      this.#stopping = true;
      this.#cancel();
      void this.store.drain().then(() => {
        this.#send({ event: "subscription", step: "drained", id: command.id, provider: "" });
      });
      return;
    }
    if (command.action === "start") {
      this.#cancel();
      const attempt: Attempt = { id: command.id, controller: new AbortController() };
      this.#active = attempt;
      void this.#run(command.provider, attempt);
      return;
    }
    const active = this.#active;
    if (command.id !== active?.id) return;
    if (command.action === "cancel") {
      this.#cancel();
      return;
    }
    if (active.prompt?.id === command.prompt) active.prompt.resolve(command.value);
  }

  #cancel(): void {
    const previous = this.#active;
    this.#active = undefined;
    previous?.controller.abort();
  }

  close(): void {
    this.#cancel();
    for (const finish of this.#saves.values()) finish(false);
  }

  status(provider: string, failed: boolean): void {
    this.#send({
      event: "subscription",
      step: failed ? "reconnect" : "connected",
      id: randomUUID(),
      provider,
    });
  }

  #persist(provider: string, expected: string, credential: string): Promise<void> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        finish(false);
      }, 30000);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        this.#saves.delete(id);
        if (ok) resolve();
        else reject(new Error("Could not save the refreshed subscription. Sign in again."));
      };
      this.#saves.set(id, finish);
      this.#send({ event: "subscription", step: "refresh", provider, id, expected, credential });
    });
  }

  async #run(provider: string, attempt: Attempt): Promise<void> {
    const { controller, id } = attempt;
    const signal = controller.signal;
    const send = (step: string, fields: Record<string, unknown> = {}) => {
      if (this.#active === attempt)
        this.#send({ event: "subscription", id, provider, step, ...fields });
    };
    const notify = (event: AuthEvent) => {
      if (event.type === "auth_url") send("browser", { url: event.url });
      else if (event.type === "device_code")
        send("device", { url: event.verificationUri, code: event.userCode });
      else if (event.type === "progress") send("progress");
    };
    const prompt = (request: AuthPrompt) =>
      new Promise<string>((resolve, reject) => {
        const combined = request.signal ? AbortSignal.any([signal, request.signal]) : signal;
        combined.throwIfAborted();
        const token = randomUUID();
        const dispose = () => {
          combined.removeEventListener("abort", abort);
          if (attempt.prompt?.id === token) delete attempt.prompt;
        };
        const abort = () => {
          dispose();
          reject(new Error("Login cancelled."));
        };
        combined.addEventListener("abort", abort, { once: true });
        attempt.prompt = {
          id: token,
          resolve: (value) => {
            dispose();
            resolve(value);
          },
        };
        if (request.type === "select")
          send("select", { prompt: token, choices: request.options.map((o) => o.id) });
        else if (request.type === "manual_code") send("manual", { prompt: token });
        else if (request.type === "text" && provider === "plan-github-copilot")
          send("domain", { prompt: token });
        else {
          dispose();
          reject(new Error("Unsupported sign-in prompt."));
        }
      });
    const timer = setTimeout(
      () => {
        controller.abort();
      },
      15 * 60 * 1000,
    );
    try {
      const oauth = this.#providers.find((plan) => plan.id === provider)?.subscription.auth.oauth;
      if (!oauth?.isSubscription) throw new Error("Unknown subscription.");
      const value = await oauth.login(
        { signal, notify, prompt },
        { agentName: "Margent", getDeviceId: () => this.#device },
      );
      signal.throwIfAborted();
      send("complete", { credential: encodeAccount(value) });
    } catch (error) {
      // Provider errors can contain callback URLs and token endpoint responses.
      send("failed", {
        reason: signal.aborted
          ? "expired"
          : error instanceof Error && error.message.includes("Port 1455")
            ? "port"
            : "login",
      });
    } finally {
      clearTimeout(timer);
      if (this.#active === attempt) this.#active = undefined;
      controller.abort();
    }
  }
}
