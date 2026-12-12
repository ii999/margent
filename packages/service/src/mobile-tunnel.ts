import { createServer, type IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { Duplex, Transform } from "node:stream";
import { createSecureContext, TLSSocket } from "node:tls";
import { createWebSocketStream, WebSocketServer } from "ws";
import { MOBILE_TUNNEL_PATH } from "@margent/protocol";
import type { MobileIdentity } from "./mobile-host.js";

interface Peer {
  address: string;
  origin: string;
  deadline: NodeJS.Timeout;
}

const frameLimit = 65536;

// A single TLS write can contain a whole image or chapter. Bound each outgoing
// WebSocket message too, without assuming any alignment of TLS records.
function boundedStream(edge: Duplex): Duplex {
  const frames = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      for (let i = 0; i < chunk.length; i += frameLimit)
        this.push(chunk.subarray(i, i + frameLimit));
      done();
    },
  });
  frames.pipe(edge);
  return Duplex.from({ readable: edge, writable: frames });
}

/**
 * Only the outer HTTP server listens on loopback. Its only operation is carrying
 * one pinned TLS connection to the in-process mobile HTTP parser. No destination
 * is dialled. The phone's ephemeral port names its inner Host and CSP origin.
 */
export function mobileTunnel(publicOrigin: string, identity: MobileIdentity) {
  const authority = new URL(publicOrigin).host;
  const context = createSecureContext({ ...identity, minVersion: "TLSv1.3" });
  const peers = new WeakMap<object, Peer>();
  const inner = createServer();
  // The in-process parser has no listening socket or automatic header sweep.
  // Bound the time to complete both TLS and the first inner request headers.
  const admitted = (req: IncomingMessage) => {
    clearTimeout(peers.get(req.socket)?.deadline);
  };
  inner.on("request", admitted);
  inner.on("upgrade", admitted);
  const listener = createServer({ headersTimeout: 10000 }, (_req, res) => {
    res.writeHead(404, { "Content-Length": 0, Connection: "close" }).end();
  });
  listener.maxConnections = 128;
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: frameLimit,
    perMessageDeflate: false,
  });
  listener.on("upgrade", (req, socket, head) => {
    // Node detaches its own error listener here. A peer reset must not end the service.
    socket.on("error", () => socket.destroy());
    const port = Number(req.headers["x-margent-port"]);
    if (
      req.url !== MOBILE_TUNNEL_PATH ||
      req.headersDistinct["host"]?.length !== 1 ||
      req.headers.host !== authority ||
      (req.headers.origin !== undefined && req.headers.origin !== publicOrigin) ||
      req.headers["x-margent-port"] !== String(port) ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      req.headers.authorization !== undefined
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    // A proxy address is a hint for throttling only. It never grants access.
    const ip = req.headers["cf-connecting-ip"];
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const stream = boundedStream(createWebSocketStream(ws));
      const tls = new TLSSocket(stream, { isServer: true, secureContext: context });
      const deadline = setTimeout(() => tls.destroy(), 15000).unref();
      peers.set(tls, {
        origin: "https://127.0.0.1:" + String(port),
        address: typeof ip === "string" && isIP(ip) ? ip : "tunnel",
        deadline,
      });
      tls.once("close", () => {
        clearTimeout(deadline);
        stream.destroy();
      });
      stream.on("error", () => tls.destroy());
      ws.once("close", () => tls.destroy());
      ws.on("message", (_, binary) => {
        if (!binary) ws.terminate();
      });
      inner.emit("connection", tls);
    });
  });
  listener.once("close", () => {
    sockets.close();
  });
  return { listener, inner, peers };
}
