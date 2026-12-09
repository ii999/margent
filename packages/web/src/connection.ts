/**
 * The events connection to the service. It reconnects after a delay when the connection drops,
 * and tells listeners about the connection state and every message.
 */

import { EVENTS_PATH, type ServerMessage, type ClientMessage } from "@margent/protocol";
import { call, clientId } from "./api.js";
import { LayerSession } from "./layer-session.js";

type EventSocket = Pick<WebSocket, "readyState" | "send" | "close" | "addEventListener">;

declare global {
  interface Window {
    margentOpenEventSocket?: (url: URL) => EventSocket;
  }
}

export type ConnectionState = "connecting" | "connected" | "disconnected";

type Listener = (message: ServerMessage) => void;
type StateListener = (state: ConnectionState) => void;

const RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000];

export class Connection {
  readonly mobileHost =
    typeof window === "undefined" ? undefined : window.webkit?.messageHandlers?.margentConnection;
  #generation = 0;
  #heartbeat = 0;
  #socket: EventSocket | undefined;
  #reconnectTimer = 0;
  readonly #layers = new Map<string, LayerSession>();

  createLayer(sourceId: string): LayerSession {
    return new LayerSession(sourceId, {
      send: (message) => {
        this.send(message);
      },
      submit: (body) => call("submitTransaction", { sourceId }, body),
    });
  }

  subscribeLayer(sourceId: string, session: LayerSession): void {
    this.#layers.set(sourceId, session);
    if (this.#state === "connected") session.subscribe();
  }

  closeLayer(sourceId: string): void {
    this.send({ type: "unsubscribeLayer", sourceId });
    this.#layers.delete(sourceId);
  }

  /** Sends a message if the connection is open; a closed connection drops it. */
  send(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }
  #state: ConnectionState = "connecting";
  #attempt = 0;
  #connections = 0;
  readonly #listeners = new Set<Listener>();
  readonly #stateListeners = new Set<StateListener>();

  connect(): void {
    if (this.#socket === undefined) this.#open();
  }

  disconnect(): void {
    this.#generation++;
    window.clearInterval(this.#heartbeat);
    window.clearTimeout(this.#reconnectTimer);
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
    this.#setState("disconnected");
  }

  get state(): ConnectionState {
    return this.#state;
  }

  /**
   * How many times the connection was established again after its first `hello`. A request that
   * began before the count changed may have missed the events sent while the window was
   * disconnected.
   */
  get reconnections(): number {
    return Math.max(0, this.#connections - 1);
  }

  onMessage(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onState(listener: StateListener): () => void {
    this.#stateListeners.add(listener);
    return () => this.#stateListeners.delete(listener);
  }

  #open(): void {
    const generation = ++this.#generation;
    if (this.mobileHost) {
      void this.mobileHost.postMessage("authorize").then(
        (authorized) => {
          if (generation !== this.#generation) return;
          if (authorized) this.#openSocket();
          else this.#retry();
        },
        () => {
          if (generation === this.#generation) this.#retry();
        },
      );
    } else this.#openSocket();
  }

  #retry(): void {
    if (this.#state === "connected") void this.mobileHost?.postMessage("offline");
    this.disconnect();
    const delay =
      RECONNECT_DELAYS_MS[Math.min(this.#attempt++, RECONNECT_DELAYS_MS.length - 1)] ?? 5000;
    this.#reconnectTimer = window.setTimeout(() => {
      this.#setState("connecting");
      this.#open();
    }, delay);
  }

  #openSocket(): void {
    const url = new URL(EVENTS_PATH, window.location.href);
    url.searchParams.set("clientId", clientId);
    const socket = window.margentOpenEventSocket
      ? window.margentOpenEventSocket(url)
      : new WebSocket(new URL(url.href.replace(/^http/, "ws")));
    this.#socket = socket;
    let live = false;
    let deadline = performance.now() + 10_000;
    if (this.mobileHost) {
      this.#heartbeat = window.setInterval(() => {
        if (socket !== this.#socket) return;
        if (performance.now() >= deadline) this.#retry();
        else this.send({ type: "ping", id: "reader" });
      }, 500);
    }
    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (this.#socket !== socket) return;
      const message = parse(event.data);
      if (message === undefined) {
        return;
      }
      if (message.type === "hello") {
        this.#connections += 1;
        if (this.mobileHost) this.send({ type: "ping", id: "reader" });
        else {
          this.#attempt = 0;
          this.#setState("connected");
          for (const layer of this.#layers.values()) layer.subscribe();
        }
      }
      if (this.mobileHost && message.type === "pong" && message.id === "reader") {
        deadline = performance.now() + 3000;
        if (!live) {
          live = true;
          this.#attempt = 0;
          this.#setState("connected");
          for (const layer of this.#layers.values()) layer.subscribe();
          void this.mobileHost.postMessage("live");
        }
      }
      if (
        message.type === "layerSnapshot" ||
        message.type === "layerTransactions" ||
        message.type === "layerTransaction"
      ) {
        for (const layer of this.#layers.values()) layer.receive(message);
      }
      for (const listener of this.#listeners) {
        listener(message);
      }
    });
    socket.addEventListener("close", (event) => {
      if (this.#socket !== socket) return;
      if (this.mobileHost && event.code === 4001) {
        this.disconnect();
        void this.mobileHost.postMessage("revoked");
      } else this.#retry();
    });
  }

  #setState(state: ConnectionState): void {
    if (state === this.#state) {
      return;
    }
    this.#state = state;
    for (const listener of this.#stateListeners) {
      listener(state);
    }
  }
}

function parse(data: unknown): ServerMessage | undefined {
  if (typeof data !== "string") {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === "object" && value !== null && "type" in value
      ? (value as ServerMessage)
      : undefined;
  } catch {
    return undefined;
  }
}
