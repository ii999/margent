import {
  createHash,
  createPrivateKey,
  randomBytes,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import { hostname } from "node:os";
import { once } from "node:events";
import { createServer, type Server as HttpsServer } from "node:https";
import type { IncomingMessage, ServerResponse, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { isAbsolute, join, relative, sep } from "node:path";
import { realpath } from "node:fs/promises";
import { parse, stringify } from "smol-toml";
import { Type, type Static } from "typebox";
import { Compile } from "typebox/compile";
import {
  MOBILE_ADMIN_PATH,
  MOBILE_CODE_TTL_MS,
  MOBILE_PAIR_PATH,
  MOBILE_PAIR_VERSION,
  MOBILE_SESSION_PATH,
  MOBILE_TUNNEL_VERSION,
  MobileEndpoint,
  MobilePairRequest,
  MobileVersions,
  isMobilePublicOrigin,
  mobileOrigin,
  negotiateMobileVersions,
  type MobileHostStatus,
  type MobilePairCode,
} from "@margent/protocol";
import { describeError, DiagnosticError } from "./diagnostics.js";
import { readTextIfExists, syncFolder, writeFileAtomic } from "./library/files.js";
import { mobileAddresses } from "./mobile-addresses.js";
import { mobileTunnel } from "./mobile-tunnel.js";

type Server = HttpServer | HttpsServer;

function validEndpoint(value: MobileEndpoint): boolean {
  return (
    value.publicOrigin === undefined ||
    ((value.address === "127.0.0.1" || value.address === "auto") &&
      isMobilePublicOrigin(value.publicOrigin))
  );
}

export interface MobileIdentity {
  key: string;
  cert: string;
}
export interface MobileOptions {
  dataFolder: string;
  libraryFolder?: string;
  identity?: MobileIdentity;
  requestIdentity?: () => Promise<MobileIdentity | undefined>;
  addresses?: () => Promise<string[]>;
  automaticAddresses?: () => string[];
  publish?: (service?: { address: string; port: number; name: string }) => void;
}
interface Dispatch {
  request(req: IncomingMessage, res: ServerResponse, device: string, origin: string): void;
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, device: string): void;
  retire(device?: string): void;
  log(message: string): void;
}
const endpoint = Compile(MobileEndpoint);
const pair = Compile(MobilePairRequest);
const versions = Compile(MobileVersions);
const State = Type.Object({
  enabled: Type.Boolean(),
  endpoint: Type.Union([MobileEndpoint, Type.Null()]),
  devices: Type.Array(
    Type.Object({
      id: Type.String({ pattern: "^[a-f0-9]{32}$" }),
      name: Type.String(),
      digest: Type.String({ pattern: "^[a-f0-9]{64}$" }),
      pin: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    }),
  ),
});
type State = Static<typeof State>;
const stateSchema = Compile(State);
const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(32).toString("hex");

export function mobileReply(res: ServerResponse, status: number, value?: unknown): void {
  res.writeHead(status, {
    "Cache-Control": "no-store",
    ...(value === undefined ? { "Content-Length": 0 } : { "Content-Type": "application/json" }),
    "Referrer-Policy": "no-referrer",
  });
  res.end(value === undefined ? undefined : JSON.stringify(value));
}

async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") return undefined;
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > 16384) {
      req.resume();
      return undefined;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}
function rangesValid(value: MobileVersions): boolean {
  return value.service.min <= value.service.max && value.bridge.min <= value.bridge.max;
}

/** Each source address gets its own fixed failure window. Issuing a new code does not reset it. */
export class PairingFailures {
  #buckets = new Map<string, { count: number; until: number }>();
  #nextSweep = 0;
  blocked(address: string, now: number): boolean {
    const entry = this.#buckets.get(address);
    return !!entry && entry.until > now && entry.count >= 5;
  }
  record(address: string, now: number): void {
    if (now >= this.#nextSweep) {
      for (const [key, entry] of this.#buckets) if (entry.until <= now) this.#buckets.delete(key);
      this.#nextSweep = now + 60000;
    }
    const entry = this.#buckets.get(address);
    if (entry && entry.until > now) entry.count++;
    else this.#buckets.set(address, { count: 1, until: now + 60000 });
  }
  reset(address: string): void {
    this.#buckets.delete(address);
  }
}

export class MobileHost {
  #state: State = { enabled: false, endpoint: null, devices: [] };
  #listeners = new Map<Server, { endpoint: MobileEndpoint; sockets: Set<Duplex> }>();
  #listener(domain: boolean) {
    return [...this.#listeners.entries()].find(
      ([, listener]) => !!listener.endpoint.publicOrigin === domain,
    );
  }
  #admissions = new WeakMap<IncomingMessage, Server>();
  #responses = new Map<ServerResponse, string>();
  #code: { server: Server; digest: string; expires: number } | undefined;
  #failures = new PairingFailures();
  #queue: Promise<void> = Promise.resolve();
  #problem: string | undefined;
  /** The problem last logged, which the watch of the endpoint finds again every two seconds. */
  #logged: string | undefined;
  #pin: string | undefined;
  #identity: MobileIdentity | undefined;
  #storageAvailable = true;
  #timer: NodeJS.Timeout | undefined;
  #closed = false;
  readonly #file: string;
  constructor(
    readonly options: MobileOptions,
    readonly dispatch: Dispatch,
  ) {
    this.#file = join(options.dataFolder, "mobile-access.toml");
  }

  /** Shows a problem in the mobile settings and logs its cause once until it changes or ends. */
  #fail(problem: string, error: unknown): void {
    this.#problem = problem;
    const entry = `mobile access: ${problem} ${describeError(error)}`;
    if (this.#logged === entry) return;
    this.#logged = entry;
    this.dispatch.log(entry);
  }

  #serial<T>(action: () => T | Promise<T>): Promise<T> {
    const next = this.#queue.then(action);
    this.#queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  async #persist(next: State, revokedDevice?: string): Promise<void> {
    if (!this.#storageAvailable) throw new Error("Enrollment storage unavailable.");
    await writeFileAtomic(
      this.#file,
      stringify({
        enabled: next.enabled,
        devices: next.devices,
        ...(next.endpoint ? { endpoint: next.endpoint } : {}),
      }),
    );
    try {
      await syncFolder(this.options.dataFolder);
    } catch (error) {
      this.#state = next;
      this.#stop();
      this.#fail("Cannot commit mobile access settings.", error);
      throw error;
    }
    this.#state = next;
    if (revokedDevice !== undefined) {
      this.dispatch.retire(revokedDevice);
      for (const [response, owner] of this.#responses)
        if (owner === revokedDevice) response.destroy();
    }
  }
  #addresses(): Promise<string[]> {
    return (this.options.addresses ?? mobileAddresses)();
  }
  async start(): Promise<void> {
    try {
      if (this.options.libraryFolder) {
        const path = relative(
          await realpath(this.options.libraryFolder),
          await realpath(this.options.dataFolder),
        );
        if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep))
          throw new DiagnosticError("The data folder lies inside the library folder.");
      }
      const text = await readTextIfExists(this.#file);
      if (text !== undefined) {
        const saved: unknown = { endpoint: null, ...parse(text) };
        if (
          !stateSchema.Check(saved) ||
          (saved.enabled && !saved.endpoint) ||
          (saved.endpoint && !validEndpoint(saved.endpoint))
        )
          throw new DiagnosticError("The settings file does not have the expected content.");
        this.#state = saved;
      }
    } catch (error) {
      this.#storageAvailable = false;
      this.#fail("Cannot read mobile access settings.", error);
      return;
    }
    if (this.options.identity) {
      try {
        this.#useIdentity(this.options.identity);
      } catch (error) {
        this.#fail("Invalid desktop TLS identity.", error);
      }
    }
    if (this.#state.enabled) {
      // A locked keychain must not hold up the desktop listener's readiness.
      void this.#serial(() => this.#bind()).catch((error: unknown) => {
        this.#fail("Cannot start mobile access.", error);
      });
    }
  }

  #useIdentity(identity: MobileIdentity): void {
    const cert = new X509Certificate(identity.cert);
    const jwk = cert.publicKey.export({ format: "jwk" });
    if (
      jwk.crv !== "P-256" ||
      !jwk.x ||
      !jwk.y ||
      !cert.checkPrivateKey(createPrivateKey(identity.key))
    )
      throw new Error("Invalid desktop TLS identity.");
    this.#pin = hash(
      Buffer.concat([
        Buffer.from([4]),
        Buffer.from(jwk.x, "base64url"),
        Buffer.from(jwk.y, "base64url"),
      ]),
    );
    this.#identity = identity;
  }
  #stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const server of this.#listeners.keys()) this.#disconnect(server);
    this.#failures = new PairingFailures();
  }
  #disconnect(server: Server): void {
    const listener = this.#listeners.get(server);
    if (!listener) return;
    this.#listeners.delete(server);
    if (this.#code?.server === server) this.#code = undefined;
    if (!listener.endpoint.publicOrigin) this.options.publish?.();
    if (!this.#listeners.size) this.dispatch.retire();
    server.close();
    for (const socket of listener.sockets) socket.destroy();
  }
  async close(): Promise<void> {
    this.#closed = true;
    await this.#serial(() => {
      this.#stop();
    });
  }
  async #bind(): Promise<void> {
    this.#stop();
    this.#problem = undefined;
    const selected = this.#state.endpoint;
    if (!this.#state.enabled || !selected) return;
    if (!this.#identity) {
      try {
        const identity = await this.options.requestIdentity?.();
        if (!identity) throw new DiagnosticError("The desktop application supplied none.");
        this.#useIdentity(identity);
      } catch (error) {
        this.#fail("Desktop TLS identity is unavailable.", error);
        return;
      }
    }
    if (this.#closed) return;
    await this.#refreshEndpoint(selected);
  }

  async #refreshEndpoint(selected: MobileEndpoint): Promise<void> {
    this.#problem = undefined;
    if (selected.publicOrigin && !this.#listener(true)) {
      await this.#listen({ ...selected, address: "127.0.0.1" });
    }
    if (selected.address === "auto" || !selected.publicOrigin) {
      let address: string | undefined;
      try {
        const assigned = await this.#addresses();
        address =
          selected.address === "auto"
            ? this.options.automaticAddresses?.().find((candidate) => assigned.includes(candidate))
            : assigned.includes(selected.address)
              ? selected.address
              : undefined;
      } catch (error) {
        this.#fail("Cannot inspect network addresses.", error);
      }
      if (this.#closed) return;
      const current = this.#listener(false);
      if (current && current[1].endpoint.address !== address) this.#disconnect(current[0]);
      if (!address) this.#problem ??= "Selected address is unavailable.";
      else if (!this.#listener(false)) await this.#listen({ address, port: selected.port });
    }
    if (this.#problem === undefined) this.#logged = undefined;
    // Watch the configured endpoint even while offline. A settings change retires this timer.
    const timer = setTimeout(() => {
      void this.#serial(async () => {
        if (this.#timer === timer && !this.#closed) await this.#refreshEndpoint(selected);
      });
    }, 2000).unref();
    this.#timer = timer;
  }

  async #listen(selected: MobileEndpoint): Promise<void> {
    let server: Server | undefined;
    try {
      if (!this.#identity) throw new Error("Missing TLS identity.");
      const tunnel = selected.publicOrigin
        ? mobileTunnel(selected.publicOrigin, this.#identity)
        : undefined;
      const directOrigin = mobileOrigin(selected);
      server =
        tunnel?.listener ??
        createServer({ ...this.#identity, minVersion: "TLSv1.2", requireHostHeader: false });
      const inner = tunnel?.inner ?? server;
      const active = server;
      const validOrigin = (req: IncomingMessage) => {
        const origin = tunnel ? tunnel.peers.get(req.socket)?.origin : directOrigin;
        return this.#listeners.has(active) &&
          origin &&
          req.headersDistinct["host"]?.length === 1 &&
          req.headers.host === new URL(origin).host &&
          (req.headers.origin === undefined || req.headers.origin === origin)
          ? origin
          : undefined;
      };
      inner.on("request", (req: IncomingMessage, res: ServerResponse) => {
        const origin = validOrigin(req);
        if (!origin) {
          mobileReply(res, 403);
          return;
        }
        this.#admissions.set(req, active);
        const address = tunnel?.peers.get(req.socket)?.address ?? req.socket.remoteAddress ?? "";
        void this.#handle(req, res, origin, active, address).catch((error: unknown) => {
          this.dispatch.log(`mobile request failed: ${describeError(error)}`);
          if (!res.headersSent) mobileReply(res, 500, { error: "internal" });
          else res.destroy();
        });
      });
      inner.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        // Node detaches its own error listener here. A peer reset must not end the service.
        socket.on("error", () => socket.destroy());
        this.#admissions.set(req, active);
        const valid = validOrigin(req);
        const device = valid && this.device(req);
        if (!device) {
          socket.end(
            `HTTP/1.1 ${valid ? "401 Unauthorized" : "403 Forbidden"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
          );
          return;
        }
        this.dispatch.upgrade(req, socket, head, device.id);
      });
      const sockets = new Set<Duplex>();
      server.on("connection", (socket: Duplex) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
      });
      server.listen({
        host: selected.address,
        port: selected.port,
        ipv6Only: selected.address.includes(":"),
      });
      await once(server, "listening");
      this.#listeners.set(server, { endpoint: selected, sockets });
      if (!tunnel && this.#state.endpoint?.address === "auto" && this.#pin) {
        // Rotate the public discovery hint on each bind. It never authenticates a peer.
        const nonce = randomBytes(8).toString("hex");
        const name = "Margent-" + nonce + "-" + hash(nonce + this.#pin).slice(0, 16);
        this.options.publish?.({ address: selected.address, port: selected.port, name });
      }
      server.on("error", (error) => {
        if (this.#listeners.has(active)) {
          this.#disconnect(active);
          this.#fail("Mobile listener failed.", error);
        }
      });
    } catch (error) {
      server?.close();
      this.#fail(
        (error as NodeJS.ErrnoException).code === "EADDRINUSE"
          ? "Selected port is already in use."
          : "Cannot open the selected network endpoint.",
        error,
      );
    }
  }
  device(req: IncomingMessage) {
    const listener = this.#admissions.get(req);
    if (!listener || !this.#listeners.has(listener)) return undefined;
    const bearer = req.headers.authorization;
    if (
      req.headersDistinct["authorization"]?.length !== 1 ||
      !bearer ||
      !/^Bearer [a-f0-9]{64}$/u.test(bearer)
    )
      return undefined;
    const digest = hash(bearer.slice(7));
    return this.#state.devices.find((d) => d.digest === digest && d.pin === this.#pin);
  }
  async #handle(
    req: IncomingMessage,
    res: ServerResponse,
    origin: string,
    server: Server,
    ip: string,
  ): Promise<void> {
    if (req.url === MOBILE_PAIR_PATH && req.method === "POST") {
      if (this.#failures.blocked(ip, Date.now())) {
        res.setHeader("Connection", "close");
        mobileReply(res, 403);
        return;
      }
      const input = await body(req);
      await this.#serial(async () => {
        if (!this.#listeners.has(server)) {
          mobileReply(res, 403);
          return;
        }
        const now = Date.now();
        const existing = this.device(req);
        const presented = req.headers.authorization?.slice(7);
        const pin = this.#pin;
        if (
          this.#failures.blocked(ip, now) ||
          !pair.Check(input) ||
          !rangesValid(input.versions) ||
          input.version !==
            (this.#listeners.get(server)?.endpoint.publicOrigin
              ? MOBILE_TUNNEL_VERSION
              : MOBILE_PAIR_VERSION) ||
          !pin ||
          this.#code?.server !== server ||
          this.#code.expires <= now ||
          this.#code.digest !== hash(input.secret) ||
          (req.headers.authorization !== undefined && !existing)
        ) {
          res.setHeader("Connection", "close");
          this.#failures.record(ip, now);
          mobileReply(res, 403);
          return;
        }
        const selected = negotiateMobileVersions(input.versions);
        if ("update" in selected) {
          mobileReply(res, 409, selected);
          return;
        }
        const credential = existing && presented ? presented : token();
        const id = existing?.id ?? randomUUID().replaceAll("-", "");
        if (!existing)
          await this.#persist({
            ...this.#state,
            devices: [
              ...this.#state.devices,
              { id, name: input.name, digest: hash(credential), pin },
            ],
          });
        this.#code = undefined;
        this.#failures.reset(ip);
        mobileReply(res, 200, { deviceId: id, credential, ...selected });
      });
      return;
    }
    const device = this.device(req);
    if (!device) {
      mobileReply(res, 401);
      return;
    }
    if (req.url === MOBILE_SESSION_PATH && req.method === "POST") {
      const input = await body(req);
      if (!this.#listeners.has(server) || !this.device(req)) {
        mobileReply(res, 401);
        return;
      }
      if (!versions.Check(input) || !rangesValid(input)) {
        mobileReply(res, 400);
        return;
      }
      const selected = negotiateMobileVersions(input);
      if ("update" in selected) {
        mobileReply(res, 409, { ...selected, deviceId: device.id });
        return;
      }
      const local = this.#listener(false)?.[1].endpoint;
      const domain = this.#state.endpoint?.publicOrigin;
      mobileReply(res, 200, {
        ...selected,
        deviceId: device.id,
        routes: {
          name: hostname().replace(/\.local$/iu, ""),
          automatic: this.#state.endpoint?.address === "auto",
          ...(local ? { local: mobileOrigin(local) } : {}),
          ...(domain ? { domain } : {}),
        },
      });
      return;
    }
    this.#responses.set(res, device.id);
    res.once("close", () => this.#responses.delete(res));
    this.dispatch.request(req, res, device.id, origin);
  }
  async admin(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (path === MOBILE_ADMIN_PATH && req.method === "GET") {
      let addresses: string[] = [];
      let problem = this.#problem;
      try {
        addresses = await this.#addresses();
      } catch (error) {
        this.dispatch.log(
          `mobile access: the network addresses could not be listed: ${describeError(error)}`,
        );
        problem ??= "Cannot inspect network addresses.";
      }
      const localEndpoint = this.#listener(false)?.[1].endpoint;
      const status: MobileHostStatus = {
        enabled: this.#state.enabled,
        endpoint: this.#state.endpoint,
        online: this.#listeners.size > 0,
        ...(localEndpoint ? { localEndpoint } : {}),
        domainOnline: !!this.#listener(true),
        pairingCodeActive: this.#code !== undefined && this.#code.expires > Date.now(),
        ...(problem ? { problem } : {}),
        addresses,
        devices: this.#state.devices.map(({ id, name }) => ({ id, name })),
      };
      mobileReply(res, 200, status);
      return;
    }
    const input = req.method === "PUT" ? await body(req) : undefined;
    await this.#serial(async () => {
      if (this.#closed) {
        mobileReply(res, 503);
        return;
      }
      if (path === MOBILE_ADMIN_PATH && req.method === "PUT") {
        if (
          input !== null &&
          (!endpoint.Check(input) ||
            !validEndpoint(input) ||
            (!input.publicOrigin &&
              input.address !== "auto" &&
              !(await this.#addresses()).includes(input.address)))
        ) {
          mobileReply(res, 400);
          return;
        }

        await this.#persist({
          ...this.#state,
          enabled: input !== null,
          endpoint: input ?? this.#state.endpoint,
        });
        await this.#bind();
        mobileReply(
          res,
          this.#state.enabled && !this.#listeners.size ? 409 : 204,
          this.#problem ? { error: this.#problem } : undefined,
        );
        return;
      }
      if (path === MOBILE_ADMIN_PATH + "/code" && req.method === "POST") {
        const listener = this.#listener(true) ?? this.#listener(false);
        if (!listener || !this.#pin) {
          mobileReply(res, 409);
          return;
        }
        const secret = token();
        const [server, { endpoint: target }] = listener;
        this.#code = { server, digest: hash(secret), expires: Date.now() + MOBILE_CODE_TTL_MS };
        const code: MobilePairCode = {
          version: target.publicOrigin ? MOBILE_TUNNEL_VERSION : MOBILE_PAIR_VERSION,
          endpoint: mobileOrigin(target),
          pin: this.#pin,
          secret,
        };
        mobileReply(res, 200, code);
        return;
      }
      const device = this.#state.devices.find(
        (d) => path === MOBILE_ADMIN_PATH + "/devices/" + d.id,
      );
      if (device && req.method === "DELETE") {
        await this.#persist(
          {
            ...this.#state,
            devices: this.#state.devices.filter((d) => d !== device),
          },
          device.id,
        );
        mobileReply(res, 204);
        return;
      }
      mobileReply(res, 404);
    });
  }
}
