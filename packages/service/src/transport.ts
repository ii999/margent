// HTTP and WebSocket endpoints of the service on the loopback address.
//
// Every request and every WebSocket handshake passes the access policy before
// anything else looks at it. A refused request receives a bare 403 so that a
// caller learns nothing about which check failed; the reason goes to the log.

import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { AccessPolicy } from "./access.js";
import { StaticFiles } from "./static-files.js";

export const EVENTS_PATH = "/events";

const MAX_MESSAGE_BYTES = 1024 * 1024;

export type Log = (message: string) => void;

export interface TransportOptions {
  readonly secret: string;
  readonly webRoot: string;
  readonly log: Log;
  /** Defaults to 0, which lets the operating system choose a free port. */
  readonly port?: number;
}

export interface Transport {
  readonly port: number;
  close(): Promise<void>;
}

/** Messages the service sends over the events connection. */
type ServerMessage =
  | { readonly type: "hello"; readonly service: "interleaf" }
  | { readonly type: "pong"; readonly id: string };

export async function startTransport(options: TransportOptions): Promise<Transport> {
  const { log } = options;
  // Node.js would answer a request without a Host header with 400 by itself;
  // leaving the decision to the access policy gives every refusal the same 403.
  const server = createServer({ requireHostHeader: false });
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  // The handlers are attached only once the port is known, because the access
  // policy compares Host and Origin with it. No connection can be dispatched
  // before this point: the event loop has not polled for I/O since listening.
  const policy = new AccessPolicy(options.secret, port);
  const files = new StaticFiles(options.webRoot);
  const events = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    const decision = policy.decide(request.headers);
    if (!decision.allowed) {
      log(`refused HTTP request: ${decision.reason}`);
      response.writeHead(403, { "Content-Length": 0, Connection: "close" }).end();
      return;
    }
    files.serve(request, response).catch((error: unknown) => {
      log(`failed to serve a file: ${describe(error)}`);
      if (!response.headersSent) {
        response.writeHead(500).end();
      } else {
        response.destroy();
      }
    });
  });

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const decision = policy.decide(request.headers);
    if (!decision.allowed) {
      log(`refused WebSocket handshake: ${decision.reason}`);
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    if (pathOf(request) !== EVENTS_PATH) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    events.handleUpgrade(request, socket, head, (connection) => {
      acceptEventsConnection(connection, log);
    });
  });

  return {
    port,
    close: async () => {
      for (const client of events.clients) {
        client.close(1001, "service shutting down");
      }
      events.close();
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

function acceptEventsConnection(connection: WebSocket, log: Log): void {
  log("events connection opened");
  send(connection, { type: "hello", service: "interleaf" });

  connection.on("message", (data: RawData, isBinary: boolean) => {
    const id = isBinary ? undefined : pingId(textOf(data));
    if (id === undefined) {
      connection.close(1003, "unsupported message");
      return;
    }
    send(connection, { type: "pong", id });
  });
  connection.on("close", (code: number) => {
    log(`events connection closed (${String(code)})`);
  });
  connection.on("error", (error: Error) => {
    log(`events connection error: ${error.message}`);
  });
}

/** Returns the id of a `{"type":"ping","id":"…"}` message, or undefined for anything else. */
function pingId(text: string): string | undefined {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof message !== "object" || message === null) {
    return undefined;
  }
  const { type, id } = message as Record<string, unknown>;
  return type === "ping" && typeof id === "string" ? id : undefined;
}

function textOf(data: RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

function send(connection: WebSocket, message: ServerMessage): void {
  connection.send(JSON.stringify(message));
}

function pathOf(request: IncomingMessage): string | undefined {
  try {
    return new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    return undefined;
  }
}

function rejectUpgrade(socket: Duplex, status: number, statusText: string): void {
  socket.end(
    `HTTP/1.1 ${String(status)} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
