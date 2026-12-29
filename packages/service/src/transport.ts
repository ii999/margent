// Shared HTTP handlers and WebSocket subscriptions for the desktop and mobile listeners.
// Each listener applies its own authentication policy before route matching and validation.
//
// The log records route names, status codes, and errors. It never records parameters, bodies, or
// responses, so that no document text reaches it.

import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import {
  ASSET_PATH,
  BLOCK_MODEL,
  MOBILE_ADMIN_PATH,
  MOBILE_REVOKED_CLOSE,
  AssetName,
  FETCHED_PATH,
  FetchedName,
  ClientMessage,
  EVENTS_PATH,
  Id,
  mobileAccess,
  routes,
  type ErrorResponse,
  type ConversationEvent,
  type RouteBody,
  type RouteName,
  type ServerMessage,
  type SharedMessage,
} from "@margent/protocol";
import { Type, type TSchema } from "typebox";
import { Compile } from "typebox/compile";
import type { Validator } from "typebox/compile";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { MobileHost, mobileReply, type MobileOptions } from "./mobile-host.js";
import { mobileResponse } from "./mobile-response.js";
import { DESKTOP_DEVICE } from "./api.js";
import { AccessPolicy } from "./access.js";
import type { EventsConnection, Handlers, HandlerResult } from "./api.js";
import { StaticFiles } from "./static-files.js";
import { describeError } from "./diagnostics.js";

export { EVENTS_PATH };
export const CLIENT_ID_HEADER = "X-Margent-Client";
export const CLIENT_ID_QUERY = "clientId";
const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/u;

export type Broadcast = (message: SharedMessage, sourceId?: string) => void;
export type WindowEvent = Extract<ConversationEvent, { type: "navigate" | "conversationPopover" }>;
export type SendToWindow = (clientId: string, message: WindowEvent, deviceId?: string) => boolean;

const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_BODY_BYTES = 1024 * 1024;

export type Log = (message: string) => void;

export interface TransportOptions {
  readonly secret: string;
  readonly mobile?: MobileOptions;
  readonly webRoot: string;
  readonly log: Log;
  /** Defaults to 0, which lets the operating system choose a free port. */
  readonly port?: number;
  /** Creates the route handlers once the transport can broadcast events. */
  readonly handlers: (broadcast: Broadcast, sendToWindow: SendToWindow) => Handlers;
  /**
   * Reads an asset of a source version. Answers `"sourceRemoved"` when the source was removed from
   * the library, or undefined when there is no such asset.
   */
  readonly asset: (sourceId: string, versionId: string, name: string) => Promise<ServedFile>;
  /**
   * Reads an image fetched for agent output. Answers `"sourceRemoved"` when the source was removed
   * from the library, or undefined when there is no such image.
   */
  readonly fetched: (sourceId: string, writer: string, name: string) => Promise<ServedFile>;
}

/** A file that the transport serves as it is, the removal of its source, or nothing. */
export type ServedFile = { bytes: Uint8Array; mediaType: string } | "sourceRemoved" | undefined;

export interface Transport {
  readonly port: number;
  close(): Promise<void>;
}

interface CompiledRoute {
  readonly name: RouteName;
  readonly method: string;
  readonly pattern: readonly string[];
  readonly params: Validator;
  readonly body: Validator;
}

const compiledRoutes: readonly CompiledRoute[] = Object.entries(routes).map(([name, route]) => ({
  name: name as RouteName,
  method: route.method,
  pattern: route.path.split("/"),
  params: Compile(route.params as TSchema),
  body: Compile(BLOCK_MODEL, route.body as TSchema),
}));

const AssetParams = Compile(Type.Object({ sourceId: Id, versionId: Id, name: AssetName }));
const assetPattern = ASSET_PATH.split("/");
const FetchedParams = Compile(
  Type.Object({
    sourceId: Id,
    writer: Type.String({ pattern: "^[a-z0-9]{10}$" }),
    name: FetchedName,
  }),
);
const fetchedPattern = FETCHED_PATH.split("/");
const clientMessage = Compile(ClientMessage);

export async function startTransport(options: TransportOptions): Promise<Transport> {
  const { log } = options;
  // Node.js would answer a request without a Host header with 400 by itself; leaving the decision
  // to the access policy gives every refusal the same 403.
  const server = createServer({ requireHostHeader: false });
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  // The handlers are attached only once the port is known, because the access policy compares
  // Host and Origin with it. No connection can be dispatched before this point: the event loop
  // has not polled for I/O since listening.
  const policy = new AccessPolicy(options.secret, port);
  const files = new StaticFiles(options.webRoot);
  const events = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  let connections = 0;
  /** The sources each connection subscribed to, and the subscriptions it is still waiting for. */
  const subscriptions = new Map<
    WebSocket,
    {
      readonly subscribed: Set<string>;
      readonly pending: Map<string, object>;
      readonly clientId: string | undefined;
      readonly deviceId: string;
    }
  >();
  /**
   * Lets the documents part release a layer that no connection subscribes to any longer, so that
   * the next subscription loads the logs again, including records that arrived meanwhile.
   */
  const releaseIfUnused = (sourceId: string): void => {
    for (const { subscribed, pending } of subscriptions.values()) {
      if (subscribed.has(sourceId) || pending.has(sourceId)) return;
    }
    handlers.releaseLayer(sourceId);
  };
  const broadcast: Broadcast = (message, source) => {
    if (message.type === "sourceUpdated") handlers.voice?.invalidate(message.sourceId);
    const text = JSON.stringify(message);
    for (const client of events.clients) {
      // Every window hears of a removal and of a new version, also one whose subscription to the
      // source is pending.
      const sourceId =
        source ??
        (message.type === "layerSnapshot"
          ? message.snapshot.sourceId
          : message.type !== "sourceRemoved" &&
              message.type !== "sourceUpdated" &&
              "sourceId" in message
            ? message.sourceId
            : undefined);
      if (
        client.readyState === 1 &&
        (sourceId === undefined || subscriptions.get(client)?.subscribed.has(sourceId))
      ) {
        client.send(text);
      }
    }
  };
  const sendToWindow: SendToWindow = (clientId, message, deviceId = DESKTOP_DEVICE) => {
    let delivered = false;
    for (const [client, subscription] of subscriptions) {
      if (
        subscription.deviceId === deviceId &&
        subscription.clientId === clientId &&
        subscription.subscribed.has(message.sourceId) &&
        client.readyState === 1
      ) {
        send(client, message);
        delivered = true;
      }
    }
    return delivered;
  };
  const handlers = options.handlers(broadcast, sendToWindow);
  const localOrigin = "http://127.0.0.1:" + String(port);
  const mobile =
    options.mobile &&
    new MobileHost(options.mobile, {
      request: handleRequest,
      upgrade: upgradeEvents,
      log,
      retire: (device) => {
        for (const [socket, sub] of subscriptions) {
          if (
            sub.deviceId !== DESKTOP_DEVICE &&
            (device === undefined || sub.deviceId === device)
          ) {
            socket.close(device === undefined ? 1001 : MOBILE_REVOKED_CLOSE);
          }
        }
      },
    });

  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    const decision = policy.decide(request.headers);
    if (!decision.allowed) {
      log(`refused HTTP request: ${decision.reason}`);
      response.writeHead(403, { "Content-Length": 0, Connection: "close" }).end();
      return;
    }
    handleRequest(request, response, DESKTOP_DEVICE, localOrigin);
  });
  function handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    deviceId: string,
    origin: string,
  ): void {
    for (const [name, value] of Object.entries(headersFor(origin))) {
      response.setHeader(name, value);
    }
    serve(request, response, deviceId).catch((error: unknown) => {
      log(`request failed: ${describeError(error)}`);
      if (!response.headersSent) {
        sendJson(response, 500, { error: "internal" } satisfies ErrorResponse);
      } else {
        response.destroy();
      }
    });
  }

  async function serve(
    request: IncomingMessage,
    response: ServerResponse,
    deviceId: string,
  ): Promise<void> {
    const path = pathOf(request);
    if (path === undefined) {
      sendJson(response, 400, { error: "badRequest" } satisfies ErrorResponse);
      return;
    }
    if (path === MOBILE_ADMIN_PATH || path.startsWith(MOBILE_ADMIN_PATH + "/")) {
      if (deviceId !== DESKTOP_DEVICE) {
        mobileReply(response, 403);
        return;
      }
      if (!mobile) {
        mobileReply(response, 503);
        return;
      }
      await mobile.admin(request, response, path);
      return;
    }
    if (path !== "/api" && !path.startsWith("/api/")) {
      await files.serve(request, response);
      return;
    }
    const segments = path.split("/");
    const assetParams = match(assetPattern, segments);
    if (assetParams !== undefined) {
      await serveAsset(request, response, assetParams, deviceId);
      return;
    }
    const fetchedParams = match(fetchedPattern, segments);
    if (fetchedParams !== undefined) {
      await serveAsset(request, response, fetchedParams, deviceId);
      return;
    }
    let methodMismatch = false;
    for (const route of compiledRoutes) {
      const params = match(route.pattern, segments);
      if (params === undefined) {
        continue;
      }
      if (route.method !== request.method) {
        methodMismatch = true;
        continue;
      }
      await dispatch(route, params, request, response, deviceId);
      return;
    }
    sendJson(response, methodMismatch ? 405 : 404, {
      error: methodMismatch ? "badRequest" : "notFound",
    } satisfies ErrorResponse);
  }

  async function dispatch(
    route: CompiledRoute,
    params: Record<string, string>,
    request: IncomingMessage,
    response: ServerResponse,
    deviceId: string,
  ): Promise<void> {
    const body = await readJsonBody(request);
    if (body === INVALID || !route.params.Check(params) || !route.body.Check(body)) {
      log(`${route.name}: 400 (request does not match the schema)`);
      sendJson(response, 400, { error: "badRequest" } satisfies ErrorResponse);
      return;
    }
    if (deviceId !== DESKTOP_DEVICE) {
      if (mobile?.device(request)?.id !== deviceId) {
        mobileReply(response, 401);
        return;
      }
      const access = mobileAccess[route.name];
      if (
        access === "desktopOnly" ||
        (access === "webAddress" && (body as RouteBody<"importSource">).input.kind !== "address")
      ) {
        mobileReply(response, 403);
        return;
      }
    }
    const handler = handlers[route.name] as (
      params: unknown,
      body: unknown,
      clientId?: string,
      deviceId?: string,
      signal?: AbortSignal,
    ) => Promise<HandlerResult<RouteName>>;
    let clientId: string | undefined;
    if (route.name === "startConversation" || route.name === "sendConversationMessage") {
      const header = request.headers[CLIENT_ID_HEADER.toLowerCase()];
      if (header !== undefined && (typeof header !== "string" || !CLIENT_ID.test(header))) {
        sendJson(response, 400, { error: "badRequest" } satisfies ErrorResponse);
        return;
      }
      clientId = header;
    }
    // A disconnected or revoked phone must not leave a long-running reading request behind.
    const controller = new AbortController();
    const disconnect = () => {
      controller.abort();
    };
    response.once("close", disconnect);
    if (response.destroyed) disconnect();
    const result = await handler(params, body, clientId, deviceId, controller.signal).finally(
      () => {
        response.off("close", disconnect);
      },
    );
    if (response.destroyed) return;
    log(`${route.name}: ${String(result.status)}`);
    if (!("body" in result)) {
      response.writeHead(result.status).end();
    } else {
      sendJson(
        response,
        result.status,
        deviceId !== DESKTOP_DEVICE && result.status < 300
          ? mobileResponse(route.name, result.body)
          : result.body,
      );
    }
  }

  async function serveAsset(
    request: IncomingMessage,
    response: ServerResponse,
    params: Record<string, string>,
    deviceId: string,
  ): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendJson(response, 405, { error: "badRequest" } satisfies ErrorResponse);
      return;
    }
    let asset: ServedFile;
    if (AssetParams.Check(params)) {
      asset = await options.asset(params.sourceId, params.versionId, params.name);
    } else if (FetchedParams.Check(params)) {
      asset = await options.fetched(params.sourceId, params.writer, params.name);
    }
    if (asset === "sourceRemoved") {
      sendJson(response, 410, { error: "sourceRemoved" } satisfies ErrorResponse);
      return;
    }
    if (asset === undefined) {
      sendJson(response, 404, { error: "notFound" } satisfies ErrorResponse);
      return;
    }
    response.writeHead(200, {
      "Content-Type": asset.mediaType,
      "Content-Length": asset.bytes.byteLength,
      // Assets are named by their content, so a name always refers to the same bytes.
      "Cache-Control":
        deviceId === DESKTOP_DEVICE ? "private, max-age=31536000, immutable" : "no-store",
      // An image opened as a document, which an SVG file can be, runs nothing and loads nothing.
      "Content-Security-Policy":
        "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    });
    response.end(request.method === "HEAD" ? undefined : asset.bytes);
  }

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Node detaches its own error listener here. A peer reset must not end the service.
    socket.on("error", () => socket.destroy());
    const decision = policy.decide(request.headers);
    if (!decision.allowed) {
      log(`refused WebSocket handshake: ${decision.reason}`);
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    upgradeEvents(request, socket, head, DESKTOP_DEVICE);
  });
  function upgradeEvents(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    deviceId: string,
  ): void {
    if (pathOf(request) !== EVENTS_PATH) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const clientIds = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.getAll(
      CLIENT_ID_QUERY,
    );
    const clientId = clientIds[0];
    if (clientIds.length > 1 || (clientId !== undefined && !CLIENT_ID.test(clientId))) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    events.handleUpgrade(request, socket, head, (connection) => {
      const subscribed = new Set<string>();
      const pending = new Map<string, object>();
      subscriptions.set(connection, { subscribed, pending, deviceId, clientId: clientId });
      connections += 1;
      const window: EventsConnection = {
        id: connections,
        deliver: (message) => {
          const sourceId = "sourceId" in message ? message.sourceId : undefined;
          if (connection.readyState === 1 && (sourceId === undefined || subscribed.has(sourceId))) {
            send(connection, message);
          }
        },
      };
      acceptEventsConnection(connection, log, (message) => {
        if (deviceId !== DESKTOP_DEVICE && mobile?.device(request)?.id !== deviceId) return;
        if (message.type === "voice") {
          // Resubscription temporarily clears the layer. The voice owner still needs
          // to receive a hangup, even when the new snapshot never arrives.
          if (
            handlers.voice &&
            clientId &&
            (message.event.type === "stop" || subscribed.has(message.sourceId))
          ) {
            handlers.voice.receive(message, window, clientId, deviceId);
          } else if (message.event.type === "start") {
            send(connection, {
              type: "voice",
              sourceId: message.sourceId,
              sessionId: message.sessionId,
              event: { type: "error", reason: "document" },
            });
          }
        } else if (message.type === "unsubscribeLayer") {
          handlers.voice?.close(window.id, message.sourceId);
          const waiting = pending.delete(message.sourceId);
          if (subscribed.delete(message.sourceId) || waiting)
            handlers.unsubscribeLayer(message.sourceId, window);
          releaseIfUnused(message.sourceId);
        } else if (message.type === "readingWindow") {
          if (subscribed.has(message.sourceId)) handlers.readingWindow(message, window);
        } else if (message.type === "subscribeLayer") {
          const token = {};
          pending.set(message.sourceId, token);
          subscribed.delete(message.sourceId);
          handlers
            .subscribeLayer(
              message,
              (reply) => {
                if (connection.readyState !== 1 || pending.get(message.sourceId) !== token) return;
                subscribed.add(message.sourceId);
                send(connection, reply);
              },
              window,
            )
            .then((found) => {
              if (!found) log("layer subscription refused: source not found");
            })
            .catch((error: unknown) => {
              log(`layer subscription failed: ${describeError(error)}`);
            });
        }
      });
      connection.on("close", () => {
        handlers.voice?.close(window.id);
        const sources = new Set([...subscribed, ...pending.keys()]);
        pending.clear();
        subscriptions.delete(connection);
        for (const sourceId of sources) {
          handlers.unsubscribeLayer(sourceId, window);
          releaseIfUnused(sourceId);
        }
      });
    });
  }
  await mobile?.start();

  return {
    port,
    close: async () => {
      await mobile?.close();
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

/**
 * Headers on every authorized response. The content security policy lets the web core load
 * scripts, styles, images, and fonts only from the service, and connect only to the service, so
 * that displaying a document sends no request to any other host.
 */
function headersFor(origin: string): Record<string, string> {
  return {
    "Content-Security-Policy": [
      "default-src 'none'",
      `script-src ${origin}`,
      // KaTeX positions the parts of a formula with style attributes.
      `style-src ${origin} 'unsafe-inline'`,
      `img-src ${origin}`,
      `font-src ${origin}`,
      `connect-src ${origin} ${origin.replace(/^http/u, "ws")}`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}

const INVALID = Symbol("invalid body");

/** Reads a JSON body, null for a request without one, or INVALID. */
async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) {
      return INVALID;
    }
    chunks.push(chunk);
  }
  if (size === 0) {
    return null;
  }
  const type = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    return INVALID;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return INVALID;
  }
}

function match(
  pattern: readonly string[],
  segments: readonly string[],
): Record<string, string> | undefined {
  if (pattern.length !== segments.length) {
    return undefined;
  }
  const params: Record<string, string> = {};
  for (let index = 0; index < pattern.length; index += 1) {
    const expected = pattern[index] ?? "";
    const actual = segments[index] ?? "";
    if (expected.startsWith(":")) {
      if (actual === "") {
        return undefined;
      }
      try {
        params[expected.slice(1)] = decodeURIComponent(actual);
      } catch {
        return undefined;
      }
    } else if (expected !== actual) {
      return undefined;
    }
  }
  return params;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  response.end(text);
}

function acceptEventsConnection(
  connection: WebSocket,
  log: Log,
  receive: (message: ClientMessage) => void,
): void {
  log("events connection opened");
  send(connection, { type: "hello", service: "margent" });

  connection.on("message", (data: RawData, isBinary: boolean) => {
    const message = isBinary ? undefined : parseClientMessage(textOf(data));
    if (message === undefined) {
      connection.close(1003, "unsupported message");
      return;
    }
    if (message.type === "ping") send(connection, { type: "pong", id: message.id });
    else receive(message);
  });
  connection.on("close", (code: number) => {
    log(`events connection closed (${String(code)})`);
  });
  connection.on("error", (error: Error) => {
    log(`events connection error: ${error.message}`);
  });
}

function parseClientMessage(text: string): ClientMessage | undefined {
  try {
    const message: unknown = JSON.parse(text);
    return clientMessage.Check(message) ? message : undefined;
  } catch {
    return undefined;
  }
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
