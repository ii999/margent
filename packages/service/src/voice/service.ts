import {
  voiceProvider,
  type VoiceActivity,
  type VoiceClientMessage,
  type VoiceEvent,
  type VoiceFailure,
  type VoiceStart,
  type VoiceModel,
} from "@margent/protocol";
import type { Conversations, SpokenTurn } from "../agent/conversations.js";
import type { AgentSettings } from "../agent/agent.js";
import type { Credentials } from "../agent/credentials.js";
import { VoiceGuard } from "./guard.js";
import type { VoiceCharge } from "./usage.js";
import { describeError } from "../diagnostics.js";
import type { Documents } from "../documents.js";
import { historyBody } from "../agent/output.js";
import { contentOf } from "../gate/inputs.js";
import type { Library } from "../library/library.js";
import type { EventsConnection } from "../api.js";
import { connectRealtime } from "./openai.js";
import { RealtimeSession, type SessionPeer, type VoiceQuestion } from "./session.js";
import { LiveSession, connectLive } from "./live.js";
import type { WebSocket } from "ws";

/** Only disclose a localized activity category, never tool arguments or partial results. */
const activities = new Map<string, VoiceActivity>([
  ["read_blocks", "read"],
  ["get_view", "read"],
  ["get_contents", "read"],
  ["search", "search"],
  ["show_location", "locate"],
  ["jump_to_location", "locate"],
  ["show_popover", "locate"],
  ["highlight", "highlight"],
  ["add_margin_note", "note"],
  ["insert_after_block", "edit"],
  ["rewrite_passage", "edit"],
  ["check_code", "code"],
  ["remember_about_reader", "memory"],
]);

interface VoiceOptions {
  readonly conversations: Conversations;
  readonly documents: Documents;
  readonly credentials: Credentials;
  readonly agent: AgentSettings;
  readonly library: Library;
  readonly log: (text: string) => void;
  readonly connect?: (key: string, model: VoiceModel) => WebSocket;
}

interface Owner {
  readonly sourceId: string;
  readonly clientId: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly deliver: (event: VoiceEvent) => void;
  readonly guard: VoiceGuard;
  session?: RealtimeSession | LiveSession;
}

/** The events connection, not a client-supplied session ID, owns the provider and its audio. */
export class VoiceService {
  readonly #options: VoiceOptions;
  readonly #owners = new Map<number, Owner>();
  readonly #writes = new Set<Promise<void>>();
  readonly #closing = new Set<Promise<void>>();

  constructor(options: VoiceOptions) {
    this.#options = options;
    options.library.onSourceRemoved((id) => {
      this.invalidate(id);
    });
    options.credentials.onChange(() => {
      for (const [id, owner] of this.#owners) this.#end(id, owner, "configuration");
    });
  }

  receive(
    message: VoiceClientMessage,
    connection: EventsConnection,
    clientId: string,
    deviceId: string,
  ): void {
    const { sourceId, sessionId, event } = message;
    const current = this.#owners.get(connection.id);
    if (event.type !== "start") {
      if (current?.sessionId !== sessionId || current.sourceId !== sourceId) return;
      if (event.type === "stop") {
        this.close(connection.id, sourceId);
        return;
      }
      if (event.type !== "audio") current.guard.command(event);
      if (event.type !== "heartbeat") current.session?.receive(event);
      return;
    }
    if (current?.sessionId === sessionId) return;
    // A reconnect gets a new events socket, even if the old socket never sent FIN.
    for (const [id, other] of this.#owners) {
      if (other.clientId !== clientId || other.deviceId !== deviceId || id === connection.id)
        continue;
      if (id > connection.id) return;
      this.#end(id, other, "connection");
    }
    if (current) this.#end(connection.id, current);
    const owner: Owner = {
      sourceId,
      sessionId,
      clientId,
      deviceId,
      guard: new VoiceGuard(
        event.model,
        (reply) => {
          owner.deliver(reply);
        },
        (reason) => {
          this.#end(connection.id, owner, reason);
        },
        (usage) => {
          this.#record(connection.id, owner, usage);
        },
      ),
      deliver: (event) => {
        if (this.#owners.get(connection.id) === owner)
          connection.deliver({ type: "voice", sourceId, sessionId, event });
      },
    };
    this.#owners.set(connection.id, owner);
    void this.#open(connection.id, owner, event).catch((error: unknown) => {
      this.#options.log(`a live voice session could not be opened: ${describeError(error)}`);
      this.#end(connection.id, owner, "connection");
    });
  }

  close(connectionId: number, sourceId?: string) {
    const owner = this.#owners.get(connectionId);
    if (owner && (sourceId === undefined || sourceId === owner.sourceId))
      this.#end(connectionId, owner);
  }

  invalidate(sourceId: string) {
    for (const [id, owner] of this.#owners)
      if (owner.sourceId === sourceId) this.#end(id, owner, "document");
  }

  stop() {
    for (const id of this.#owners.keys()) this.close(id);
  }

  async settled() {
    await Promise.all(this.#closing);
    await Promise.all(this.#writes);
  }

  #end(id: number, owner: Owner, reason?: VoiceFailure) {
    if (this.#owners.get(id) !== owner) return;
    if (reason) owner.deliver({ type: "error", reason });
    this.#owners.delete(id);
    owner.guard.stop();
    owner.session?.close();
  }

  async #open(id: number, owner: Owner, start: VoiceStart) {
    const { credentials, documents, agent, connect } = this.#options;
    const current = await documents.current(owner.sourceId);
    if (this.#owners.get(id) !== owner) return;
    if (current?.versionId !== start.versionId) {
      this.#end(id, owner, "document");
      return;
    }
    const provider = voiceProvider(start.model);
    const key = credentials.key(provider);
    if (provider !== start.consent || !key || !agent.model()) {
      this.#end(id, owner, "configuration");
      return;
    }
    const peer: SessionPeer = {
      log: this.#options.log,
      deliver: (event) => {
        owner.guard.observe(event);
        owner.deliver(event);
      },
      input: (bytes) => {
        owner.guard.input(bytes);
      },
      ask: (question) => this.#ask(owner, start, question),
      record: (usage) => {
        owner.guard.record(usage);
      },
      closed: (confirmed) => {
        owner.guard.finish(confirmed);
        if (this.#owners.get(id) === owner) this.#owners.delete(id);
      },
    };
    const model = start.model;
    if (model === "gpt-realtime-2.1") {
      owner.session = new RealtimeSession(
        connect ? connect(key, model) : connectRealtime(key),
        start,
        peer,
      );
    } else {
      const session = new LiveSession(
        model,
        () => (connect ? connect(key, model) : connectLive(key, model)),
        start,
        peer,
      );
      owner.session = session;
      this.#closing.add(session.closed);
      void session.closed.then(() => {
        this.#closing.delete(session.closed);
      });
    }
  }

  #ask(
    owner: Owner,
    start: VoiceStart,
    question: VoiceQuestion,
  ): Promise<{ conversationId: string; text: string }> {
    const { sourceId, clientId, deviceId } = owner;
    const { conversations } = this.#options;
    const { focus, context, previous, controller, text } = question;
    const request = {
      message: text,
      versionId: start.versionId,
      readerLanguage: start.readerLanguage,
      ...(start.readingSession && { readingSession: start.readingSession }),
      ...(context.position && { position: context.position }),
    };
    return new Promise((resolve, reject) => {
      const spoken: SpokenTurn = {
        controller,
        onUsage: (cost) => {
          owner.guard.reading(cost);
        },
        onTool: (name) => {
          const activity = activities.get(name);
          if (activity) owner.deliver({ type: "activity", activity });
        },
        finish: (conversationId, outcome) => {
          if (outcome.kind !== "answered") {
            reject(new Error("Reading agent did not complete"));
            return;
          }
          // Use the saved, gated answer. Never send the raw model stream to a speech provider.
          const answer = contentOf(historyBody(outcome.message.body)).texts.join("\n\n").trim();
          if (!answer) reject(new Error("No speakable answer"));
          else resolve({ conversationId, text: answer });
        },
      };
      const pending =
        focus === "follow_up" && previous
          ? conversations.send(sourceId, previous, request, clientId, deviceId, spoken)
          : conversations.start(
              sourceId,
              {
                ...request,
                scope:
                  focus === "selection" && context.anchor
                    ? { kind: "passage", anchor: context.anchor }
                    : { kind: "global" },
              },
              clientId,
              deviceId,
              spoken,
            );
      void pending.then((result) => {
        if (result.status !== 200) reject(new Error("Reading request refused"));
      }, reject);
    });
  }

  #record(id: number, owner: Owner, usage: VoiceCharge) {
    const write = this.#options.library
      .recordUsage(usage, "voice", owner.sourceId)
      .catch((error: unknown) => {
        this.#options.log(
          `usage of a live voice session was not recorded: ${describeError(error)}`,
        );
        this.#end(id, owner, "metering");
      })
      .finally(() => {
        this.#writes.delete(write);
      });
    this.#writes.add(write);
  }
}
