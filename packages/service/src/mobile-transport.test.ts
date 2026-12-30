import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createWebSocketStream, WebSocket } from "ws";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  MOBILE_ADMIN_PATH,
  MOBILE_CODE_TTL_MS,
  MOBILE_PAIR_PATH,
  MOBILE_SESSION_PATH,
  MOBILE_TUNNEL_PATH,
  MOBILE_VERSIONS,
  decodeMobileCode,
  mobileOrigin,
  type MobileEnrollment,
  type MobileHostStatus,
  type DocumentResponse,
  type SourceResponse,
  type ServerMessage,
  type MobilePairCode,
} from "@margent/protocol";
import { createHandlers } from "./api.js";
import { SECRET_COOKIE_NAME } from "./access.js";
import { Installation } from "./library/installation.js";
import { FileStorage } from "./library/file-storage.js";
import { HybridClock } from "./library/clock.js";
import { Library } from "./library/library.js";
import {
  SCRIPTED_KEY,
  SCRIPTED_PROVIDER,
  createParts,
  createScriptedAgent,
  type ScriptedAgent,
} from "./testing/agent.js";
import { PairingFailures } from "./mobile-host.js";
import { startTransport, type SendToWindow, type Transport } from "./transport.js";

let dir: string;
let cert: string;
let key: string;
const desktopSecret = "a5".repeat(32);
let local: string;
let transport: Transport;
let agent: ScriptedAgent;
let enabled = ["127.0.0.1", "::1"];
const publish = vi.fn<(service?: { address: string; port: number; name: string }) => void>();
let origin: string;
let targetWindow: SendToWindow;
let sourceId: string;
let versionId: string;
let chapterId: string;
let blocks: string[];
let beforeAsset: (() => Promise<void>) | undefined;

async function unusedPort(host = "127.0.0.1") {
  const socket = createServer().listen(0, host);
  await once(socket, "listening");
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>((resolve) =>
    socket.close(() => {
      resolve();
    }),
  );
  return port;
}
async function start() {
  const installation = await Installation.open(dir);
  const storage = new FileStorage(installation.settings.library, installation.writerId);
  await storage.initialize();
  const library = new Library({ storage, installation, clock: new HybridClock() });
  agent = await createScriptedAgent({ withCredential: false });
  transport = await startTransport({
    secret: desktopSecret,
    webRoot: join(dir, "web"),
    log: () => undefined,
    mobile: {
      dataFolder: dir,
      libraryFolder: installation.settings.library,
      identity: { key, cert },
      addresses: () => Promise.resolve(enabled),
      automaticAddresses: () => enabled,
      publish,
    },
    handlers: (broadcast, sendToWindow) => {
      targetWindow = sendToWindow;
      return createHandlers(createParts(library, installation, broadcast, agent, { sendToWindow }));
    },
    asset: async () => {
      await beforeAsset?.();
      return { bytes: new Uint8Array([1]), mediaType: "image/png" };
    },
    fetched: () => Promise.resolve({ bytes: new Uint8Array([2]), mediaType: "image/png" }),
  });
  local = `http://127.0.0.1:${String(transport.port)}`;
  return library;
}
function call(
  base: string,
  path: string,
  method = "GET",
  data?: unknown,
  headers: Record<string, string> = {},
) {
  return new Promise<{
    status: number;
    text: string;
    headers: import("node:http").IncomingHttpHeaders;
  }>((resolve, reject) => {
    const url = new URL(path, base);
    const request = (url.protocol === "https:" ? https : http)(
      url,
      {
        method,
        ca: cert,
        checkServerIdentity: (_host, peer) =>
          new X509Certificate(peer.raw).checkIP(url.hostname.replace(/^\[|\]$/gu, ""))
            ? undefined
            : new Error("Fixture certificate does not cover selected IP."),
        agent: false,
        headers: {
          ...(base === local ? { cookie: `${SECRET_COOKIE_NAME}=${desktopSecret}` } : {}),
          ...(data === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString(),
            headers: response.headers,
          });
        });
        response.on("error", reject);
      },
    );
    request.once("error", reject);
    request.end(data === undefined ? undefined : JSON.stringify(data));
  });
}
const auth = (device: MobileEnrollment) => ({ authorization: "Bearer " + device.credential });
async function code(): Promise<MobilePairCode> {
  const result = await call(local, MOBILE_ADMIN_PATH + "/code", "POST");
  expect(result.status).toBe(200);
  return JSON.parse(result.text) as MobilePairCode;
}
function redeem(qr: MobilePairCode, name: string, existing?: MobileEnrollment) {
  return call(
    qr.endpoint,
    MOBILE_PAIR_PATH,
    "POST",
    { version: 1, name, secret: qr.secret, versions: MOBILE_VERSIONS },
    existing ? auth(existing) : {},
  );
}
async function enroll(name: string): Promise<MobileEnrollment> {
  const result = await redeem(await code(), name);
  expect(result.status).toBe(200);
  return JSON.parse(result.text) as MobileEnrollment;
}
function nextEvent(socket: WebSocket, type: ServerMessage["type"]): Promise<ServerMessage> {
  return new Promise((resolve) => {
    const receive = (bytes: Buffer) => {
      const event = JSON.parse(bytes.toString()) as ServerMessage;
      if (event.type === type) {
        socket.off("message", receive);
        resolve(event);
      }
    };
    socket.on("message", receive);
  });
}
async function subscribe(device?: MobileEnrollment, events: ServerMessage[] = []) {
  const base = device ? origin : local;
  const ws = new WebSocket(base.replace(/^http/u, "ws") + "/events?clientId=same", {
    ca: cert,
    headers: device ? auth(device) : { cookie: `${SECRET_COOKIE_NAME}=${desktopSecret}` },
  });
  const [hello] = (await once(ws, "message")) as [Buffer];
  expect(JSON.parse(String(hello))).toMatchObject({ type: "hello" });
  const snapshot = once(ws, "message");
  ws.on("message", (data: Buffer) => events.push(JSON.parse(data.toString()) as ServerMessage));
  ws.send(JSON.stringify({ type: "subscribeLayer", sourceId }));
  expect(JSON.parse(String((await snapshot)[0]))).toMatchObject({ type: "layerSnapshot" });
  return ws;
}
function desktopHighlight(id: string) {
  return call(local, "/api/sources/" + sourceId + "/transactions", "POST", {
    versionId,
    transactionId: id,
    transaction: {
      operations: [
        {
          type: "add",
          patch: {
            id,
            author: "reader",
            trigger: { kind: "readerAction" },
            anchor: { blockId: blocks[1], quote: "First" },
            enabled: true,
            pinned: false,
            createdAt: 1,
            kind: "annotation",
            operation: "highlight",
          },
        },
      ],
    },
  });
}
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "margent-mobile-"));
  await mkdir(join(dir, "web"));
  await writeFile(join(dir, "web", "index.html"), "reader");
  if (process.platform === "win32") {
    execFileSync(
      "pwsh",
      [
        "-NoProfile",
        "-Command",
        `
      $key=[Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
      $request=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost',$key,[Security.Cryptography.HashAlgorithmName]::SHA256)
      $names=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
      $names.AddIpAddress([Net.IPAddress]::Loopback); $names.AddIpAddress([Net.IPAddress]::IPv6Loopback)
      $request.CertificateExtensions.Add($names.Build())
      $cert=$request.CreateSelfSigned([DateTimeOffset]::Now.AddMinutes(-5),[DateTimeOffset]::Now.AddDays(1))
      [IO.File]::WriteAllText('key.pem',$key.ExportPkcs8PrivateKeyPem())
      [IO.File]::WriteAllText('cert.pem',$cert.ExportCertificatePem())`,
      ],
      { cwd: dir, stdio: "ignore" },
    );
  } else {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1,IP:::1",
        "-out",
        "cert.pem",
        "-keyout",
        "key.pem",
      ],
      { cwd: dir, stdio: "ignore" },
    );
  }
  key = await readFile(join(dir, "key.pem"), "utf8");
  cert = await readFile(join(dir, "cert.pem"), "utf8");
  const library = await start();
  const filename = join(dir, "private", "guide.md");
  await mkdir(join(dir, "private"));
  await writeFile(filename, "# Guide\n\nFirst paragraph.\n\nSecond paragraph.\n");
  const imported = await library.import({ kind: "path", path: filename });
  if (!imported.ok) throw Error("Fixture import failed.");
  sourceId = imported.source.id;
  versionId = imported.source.versionId;
  const doc = await library.source(sourceId, versionId);
  const chapter = doc.chapters[0];
  if (!chapter) throw new Error("Fixture needs a chapter.");
  chapterId = chapter.id;
  blocks = chapter.blocks.map((b) => b.id);
});
afterAll(async () => {
  await transport.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

it("binds only the selected endpoint, redeems once, isolates device state and survives restart", async () => {
  expect(JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text)).toMatchObject({
    enabled: false,
    online: false,
    devices: [],
  });
  expect((await call(local, MOBILE_ADMIN_PATH + "/code", "POST")).status).toBe(409);
  const address = { address: "127.0.0.1", port: await unusedPort() };
  origin = mobileOrigin(address);
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", address)).status).toBe(204);
  const qr = await code();
  expect(decodeMobileCode(qr)).toEqual(qr);
  const pairings = await Promise.all([redeem(qr, "A"), redeem(qr, "A")]);
  expect(pairings.map((r) => r.status).sort()).toEqual([200, 403]);
  const winner = pairings.find((r) => r.status === 200);
  if (!winner) throw new Error("Concurrent pairing failed.");
  const a = JSON.parse(winner.text) as MobileEnrollment;
  const b = await enroll("B");
  expect(a.deviceId).not.toBe(b.deviceId);
  const stored = await readFile(join(dir, "mobile-access.toml"), "utf8");
  expect(stored).not.toContain(a.credential);
  expect(stored).not.toContain(qr.secret);
  const source = "/api/sources/" + sourceId;
  for (const path of ["/", "/api/library", source, "/assets/app.js"]) {
    expect((await call(origin, path)).status).toBe(401);
  }
  expect(
    (await call(origin, "/", "GET", undefined, { ...auth(a), origin: "https://other.invalid" }))
      .status,
  ).toBe(403);
  expect(
    (await call(origin, "/", "GET", undefined, { ...auth(a), host: "localhost" })).status,
  ).toBe(403);
  expect(
    (await call(origin, "/", "GET", undefined, auth(a))).headers["content-security-policy"],
  ).toContain(origin);
  expect((await call(origin, MOBILE_ADMIN_PATH, "GET", undefined, auth(a))).status).toBe(403);
  expect(
    (
      await call(
        origin,
        "/api/library/import",
        "POST",
        { input: { kind: "path", path: "/private/file" } },
        auth(a),
      )
    ).status,
  ).toBe(403);
  for (const path of ["/api/library", source, source + "/versions/" + versionId]) {
    const reply = await call(origin, path, "GET", undefined, auth(a));
    expect(reply.status).toBe(200);
    expect(reply.text).not.toContain(dir);
    expect(reply.text).toContain("guide.md");
  }
  const filename = "ab".repeat(16) + ".png";
  for (const image of [
    source + "/versions/" + versionId + "/assets/" + filename,
    source + "/fetched/1234567890/" + filename,
  ]) {
    expect((await call(origin, image)).status).toBe(401);
    const imageResponse = await call(origin, image, "GET", undefined, auth(a));
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers["cache-control"]).toBe("no-store");
  }
  for (const [path, input] of [
    [source + "/trust", { trust: "ownWriting" }],
    ["/api/settings/gate", { link: false, image: false }],
    ["/api/settings/own-writing", { ownWriting: [dir] }],
  ] as const) {
    expect((await call(origin, path, "PUT", input, auth(a))).status).toBe(403);
  }
  const fiction = await call(origin, source + "/fiction", "PUT", { fiction: true }, auth(a));
  expect((JSON.parse(fiction.text) as SourceResponse).source.origin).toEqual({
    kind: "path",
    path: "guide.md",
  });
  const settings: unknown = JSON.parse(
    (await call(origin, "/api/settings", "GET", undefined, auth(a))).text,
  );
  expect(settings).not.toHaveProperty("library");
  expect(settings).not.toHaveProperty("ownWriting");
  const budget = { mode: "low", lowBudget: { importScan: false, rulesAhead: false } };
  expect((await call(origin, "/api/settings/budget", "PUT", budget, auth(a))).status).toBe(403);
  const accepted = await call(
    origin,
    "/api/settings/budget",
    "PUT",
    { ...budget, lowBudget: { ...budget.lowBudget, importScan: true } },
    auth(a),
  );
  expect(accepted.status).toBe(200);
  expect(JSON.parse(accepted.text)).not.toHaveProperty("ownWriting");
  const pos = (i: number) => ({ chapterId, blockId: blocks[i], offset: 0 });
  await Promise.all(
    [a, b].map(async (d, i) => {
      expect(
        (
          await call(
            origin,
            source + "/position",
            "PUT",
            { versionId, position: pos(i + 1) },
            auth(d),
          )
        ).status,
      ).toBe(204);
    }),
  );
  expect(
    (JSON.parse((await call(local, source)).text) as DocumentResponse).position,
  ).toBeUndefined();
  for (const [i, d] of [a, b].entries())
    expect(
      (JSON.parse((await call(origin, source, "GET", undefined, auth(d))).text) as DocumentResponse)
        .position,
    ).toEqual(pos(i + 1));
  const peer = await subscribe(b);
  const first = await subscribe(a);
  const desktop = await subscribe();
  const target = nextEvent(peer, "navigate");
  let leaked = false;
  first.on("message", (data: Buffer) => {
    if ((JSON.parse(data.toString()) as ServerMessage).type === "navigate") leaked = true;
  });
  expect(
    targetWindow(
      "same",
      {
        type: "navigate",
        sourceId,
        kind: "jump",
        conversationId: "00000000-0000-4000-8000-000000000001",
        messageId: "00000000-0000-4000-8000-000000000002",
        target: { blockId: blocks[1] ?? "missing" },
      },
      b.deviceId,
    ),
  ).toBe(true);
  expect(await target).toMatchObject({ type: "navigate" });
  const barrier = nextEvent(first, "pong");
  first.send(JSON.stringify({ type: "ping", id: "barrier" }));
  await barrier;
  expect(leaked).toBe(false);
  let resumeAsset!: () => void;
  const servingAsset = new Promise<void>((admitted) => {
    beforeAsset = () =>
      new Promise<void>((release) => {
        resumeAsset = release;
        admitted();
      });
  });
  const pendingAsset = call(
    origin,
    source + "/versions/" + versionId + "/assets/" + filename,
    "GET",
    undefined,
    auth(a),
  ).then(
    () => "delivered",
    (error: unknown) => (error instanceof Error && "code" in error ? error.code : error),
  );
  await servingAsset;
  const closed = once(first, "close");
  expect((await call(local, MOBILE_ADMIN_PATH + "/devices/" + a.deviceId, "DELETE")).status).toBe(
    204,
  );
  resumeAsset();
  beforeAsset = undefined;
  expect(await pendingAsset).toBe("ECONNRESET");
  expect((await closed)[0]).toBe(4001);
  expect((await call(origin, MOBILE_SESSION_PATH, "POST", MOBILE_VERSIONS, auth(a))).status).toBe(
    401,
  );
  const updates = Promise.all([
    nextEvent(peer, "layerTransaction"),
    nextEvent(desktop, "layerTransaction"),
  ]);
  const commit = await desktopHighlight("desktop-edit");
  expect(commit.status).toBe(200);
  for (const update of await updates)
    expect(update).toMatchObject({ type: "layerTransaction", sourceId });
  desktop.terminate();
  peer.terminate();
  for (const [versions, update] of [
    [{ service: { min: 2, max: 3 }, bridge: { min: 1, max: 1 } }, "desktop"],
    [{ service: { min: 1, max: 1 }, bridge: { min: 0, max: 0 } }, "phone"],
  ] as const) {
    const r = await call(origin, MOBILE_SESSION_PATH, "POST", versions, auth(b));
    expect(r.status).toBe(409);
    expect(JSON.parse(r.text)).toMatchObject({ update });
  }
  await rename(join(dir, "private", "guide.md"), join(dir, "private", "moved.md"));
  const missing = await call(origin, source + "/update", "POST", undefined, auth(b));
  expect(JSON.parse(missing.text)).toMatchObject({
    outcome: "failed",
    error: { kind: "notFound", path: "guide.md" },
  });
  await transport.close();
  await start();
  await expect
    .poll(
      async () =>
        (JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text) as MobileHostStatus).online,
    )
    .toBe(true);
  expect((await call(origin, MOBILE_SESSION_PATH, "POST", MOBILE_VERSIONS, auth(b))).status).toBe(
    200,
  );
  const moved = { address: "::1", port: await unusedPort("::1") };
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", moved)).status).toBe(204);
  origin = mobileOrigin(moved);
  const movedCode = await code();
  expect(JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text)).toMatchObject({
    pairingCodeActive: true,
    devices: [{ id: b.deviceId, name: "B" }],
  });
  const movedReply = await redeem(movedCode, "B", b);
  expect(JSON.parse(movedReply.text)).toMatchObject(b);
  expect(JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text)).toMatchObject({
    pairingCodeActive: false,
    devices: [{ id: b.deviceId, name: "B" }],
  });
  expect(
    (JSON.parse((await call(origin, source, "GET", undefined, auth(b))).text) as DocumentResponse)
      .position,
  ).toEqual(pos(2));
  const replacementCode = await code();
  expect((await call(origin, MOBILE_SESSION_PATH, "POST", MOBILE_VERSIONS, auth(a))).status).toBe(
    401,
  );
  const replacement = await redeem(replacementCode, "A");
  expect(replacement.status).toBe(200);
  const fresh = JSON.parse(replacement.text) as MobileEnrollment;
  expect(fresh.deviceId).not.toBe(a.deviceId);
  expect(fresh.credential).not.toBe(a.credential);
  expect(
    (await call(local, MOBILE_ADMIN_PATH + "/devices/" + fresh.deviceId, "DELETE")).status,
  ).toBe(204);
  const expired = await code();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + MOBILE_CODE_TTL_MS + 1);
  try {
    expect(JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text)).toMatchObject({
      pairingCodeActive: false,
    });
    expect((await redeem(expired, "Late")).status).toBe(403);
  } finally {
    clock.mockRestore();
  }
  const oversized = await call(origin, MOBILE_PAIR_PATH, "POST", { padding: "x".repeat(20000) });
  expect(oversized.status).toBe(403);
  expect(oversized.text).toBe("");
  const valid = await code();
  for (let i = 0; i < 5; i++)
    expect((await redeem({ ...valid, secret: "0".repeat(64) }, "x")).status).toBe(403);
  expect((await redeem(valid, "throttled")).status).toBe(403);
  enabled = ["127.0.0.1"];
  await expect
    .poll(
      async () =>
        (JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text) as MobileHostStatus).online,
      {
        timeout: 5000,
      },
    )
    .toBe(false);
  expect((await call(local, "/api/library")).status).toBe(200);
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", null)).status).toBe(204);
  await transport.close();
  await start();
  expect(JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text)).toMatchObject({
    enabled: false,
    devices: [{ id: b.deviceId, name: "B" }],
  });
  const busy = createServer().listen(0, "127.0.0.1");
  await once(busy, "listening");
  const occupied = { address: "127.0.0.1", port: (busy.address() as AddressInfo).port };
  try {
    expect((await call(local, MOBILE_ADMIN_PATH, "PUT", occupied)).status).toBe(409);
    expect(JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text)).toMatchObject({
      online: false,
      problem: "Selected port is already in use.",
    });
    expect((await call(local, "/api/library")).status).toBe(200);
  } finally {
    await new Promise<void>((resolve) =>
      busy.close(() => {
        resolve();
      }),
    );
  }
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", occupied)).status).toBe(204);
  expect(
    (await call(mobileOrigin(occupied), MOBILE_SESSION_PATH, "POST", MOBILE_VERSIONS, auth(b)))
      .status,
  ).toBe(200);
}, 30000);

it("resumes the enrolled phone's subscription when the selected address returns", async () => {
  const selected = { address: "127.0.0.1", port: await unusedPort() };
  enabled = [selected.address, "::1"];
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", selected)).status).toBe(204);
  origin = mobileOrigin(selected);
  const phone = await enroll("Returning phone");
  const original = await subscribe(phone);
  const closed = once(original, "close");
  const status = async () =>
    JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text) as MobileHostStatus;
  enabled = ["::1"];
  await expect
    .poll(status, { timeout: 6000 })
    .toMatchObject({ enabled: true, endpoint: selected, online: false });
  expect((await closed)[0]).not.toBe(4001);
  expect((await call(local, "/api/library")).status).toBe(200);

  enabled = [selected.address, "::1"];
  await expect
    .poll(
      async () => {
        const session = await call(
          origin,
          MOBILE_SESSION_PATH,
          "POST",
          MOBILE_VERSIONS,
          auth(phone),
        );
        return { status: session.status, body: JSON.parse(session.text) as unknown };
      },
      { timeout: 6000 },
    )
    .toMatchObject({ status: 200, body: { deviceId: phone.deviceId } });
  const resumed = await subscribe(phone);
  try {
    const update = nextEvent(resumed, "layerTransaction");
    expect((await desktopHighlight("after-address-return")).status).toBe(200);
    expect(await update).toMatchObject({
      sourceId,
      transaction: { transactionId: "after-address-return" },
    });
  } finally {
    resumed.terminate();
  }
}, 20000);

it("answers a phone's reading task before the model does, keeps its result through an outage and cancels it on revocation", async () => {
  const selected = { address: "127.0.0.1", port: await unusedPort() };
  enabled = [selected.address, "::1"];
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", selected)).status).toBe(204);
  origin = mobileOrigin(selected);
  const phone = await enroll("Reading phone");
  agent.credentials.replace({
    keys: { [SCRIPTED_PROVIDER]: SCRIPTED_KEY },
    agreed: [SCRIPTED_PROVIDER],
    endpoints: [],
    refused: [],
  });
  /** Holds the next model call until it is released, and tells whether it was cancelled. */
  const hold = () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const complete = agent.runtime.complete.bind(agent.runtime);
    const entered = new Promise<AbortSignal | undefined>((resolve) => {
      vi.spyOn(agent.runtime, "complete").mockImplementationOnce(async (request) => {
        resolve(request.signal);
        await released;
        return complete(request);
      });
    });
    return { entered, release };
  };
  const read = (transactionId: string) =>
    call(
      origin,
      "/api/sources/" + sourceId + "/reading",
      "POST",
      {
        versionId,
        transactionId,
        readerLanguage: "en",
        intent: { kind: "detail", scope: "paragraph", level: "summary", blockId: blocks[1] },
      },
      auth(phone),
    );
  agent.script([
    fauxAssistantMessage(
      JSON.stringify({ points: [{ text: "A start.", blockId: blocks[1], quote: "First" }] }),
    ),
  ]);
  const first = await subscribe(phone);
  const slow = hold();
  try {
    expect((await read("through-an-outage")).status).toBe(202);
    expect((await slow.entered)?.aborted).toBe(false);
    first.terminate();
  } finally {
    slow.release();
  }
  await expect
    .poll(
      async () =>
        (await call(local, "/api/sources/" + sourceId + "/versions/" + versionId + "/layer")).text,
    )
    .toContain("A start.");
  const events: ServerMessage[] = [];
  const second = await subscribe(phone, events);
  await expect
    .poll(() => events.find((event) => event.type === "readingTasksReplayed"))
    .toMatchObject({
      sourceId,
      running: [],
      ended: [{ transactionId: "through-an-outage", result: { kind: "applied" } }],
    });

  const revoked = hold();
  try {
    expect((await read("revoked")).status).toBe(202);
    const signal = await revoked.entered;
    const closed = once(second, "close");
    expect(
      (await call(local, MOBILE_ADMIN_PATH + "/devices/" + phone.deviceId, "DELETE")).status,
    ).toBe(204);
    expect((await closed)[0]).toBe(4001);
    expect(signal?.aborted).toBe(true);
  } finally {
    revoked.release();
  }
}, 10000);

it("moves a published listener without changing the enrolled identity or taking the domain offline", async () => {
  const port = await unusedPort();
  const auto = { address: "auto", port };
  const domain = "https://books.home.arpa";
  const status = async () =>
    JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text) as MobileHostStatus;
  enabled = ["127.0.0.1"];
  try {
    expect((await call(local, MOBILE_ADMIN_PATH, "PUT", auto)).status).toBe(204);
    const initial = await code();
    const announcement = publish.mock.calls.at(-1)?.[0];
    expect(announcement).toMatchObject({ address: "127.0.0.1", port });
    const nonce = announcement?.name.split("-")[1] ?? "";
    const hint = createHash("sha256")
      .update(nonce + initial.pin)
      .digest("hex")
      .slice(0, 16);
    expect(announcement?.name).toBe("Margent-" + nonce + "-" + hint);
    const phone = await enroll("Roaming phone");
    const old = await code();
    enabled = ["::1"];
    await expect.poll(status, { timeout: 6000 }).toMatchObject({
      online: true,
      localEndpoint: { address: "::1", port },
      pairingCodeActive: false,
    });
    const moved = await code();
    expect(moved.pin === old.pin).toBe(true);
    expect(moved.endpoint).toBe("https://[::1]:" + String(port));
    expect(publish.mock.calls.at(-1)?.[0]?.address).toBe("::1");
    const session = () =>
      call(moved.endpoint, MOBILE_SESSION_PATH, "POST", MOBILE_VERSIONS, auth(phone));
    expect((await session()).status).toBe(200);
    expect(
      (await call(local, MOBILE_ADMIN_PATH, "PUT", { ...auto, publicOrigin: domain })).status,
    ).toBe(204);
    expect(await status()).toMatchObject({
      domainOnline: true,
      localEndpoint: { address: "::1", port },
    });
    expect(JSON.parse((await session()).text)).toMatchObject({
      deviceId: phone.deviceId,
      routes: { automatic: true, domain, local: moved.endpoint },
    });
    const remote = await code();
    expect(remote.endpoint).toBe(domain);
    expect(
      (await redeem({ ...remote, version: 1, endpoint: moved.endpoint }, "Wrong listener")).status,
    ).toBe(403);
    enabled = [];
    await expect.poll(status, { timeout: 6000 }).toMatchObject({
      online: true,
      domainOnline: true,
      pairingCodeActive: true,
      problem: "Selected address is unavailable.",
    });
    expect(publish.mock.calls.at(-1)).toHaveLength(0);
    expect((await call("http://127.0.0.1:" + String(port), "/")).status).toBe(404);
    expect((await call(local, MOBILE_ADMIN_PATH, "PUT", null)).status).toBe(204);
    const stopped = await status();
    expect(stopped).toMatchObject({ enabled: false, online: false, pairingCodeActive: false });
    expect(stopped.problem).toBeUndefined();
  } finally {
    enabled = ["127.0.0.1", "::1"];
    await call(local, MOBILE_ADMIN_PATH, "PUT", null);
  }
}, 20000);

it("throttles failed redemptions independently for each source address", () => {
  const failures = new PairingFailures();
  for (let i = 0; i < 5; i++) failures.record("192.0.2.1", 1000);
  expect(failures.blocked("192.0.2.1", 1001)).toBe(true);
  expect(failures.blocked("192.0.2.2", 1001)).toBe(false);
  expect(failures.blocked("192.0.2.1", 61000)).toBe(false);
});

it("survives clients that reset the connection while their upgrade is refused", async () => {
  const endpoint = {
    address: "127.0.0.1",
    port: await unusedPort(),
    publicOrigin: "https://books.example.com",
  };
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", endpoint)).status).toBe(204);
  const crash = vi.fn();
  process.on("uncaughtException", crash);
  try {
    for (const port of [endpoint.port, transport.port]) {
      for (let attempt = 0; attempt < 60; attempt++) {
        const client = connect(port, "127.0.0.1").on("error", () => undefined);
        await once(client, "connect");
        // Unread bytes make the refusal fail with EPIPE or ECONNRESET on the service side.
        client.write(
          `GET ${MOBILE_TUNNEL_PATH} HTTP/1.1\r\nHost: refused.example\r\n` +
            `Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n${"x".repeat(attempt * 500)}`,
        );
        await new Promise((resolve) => setTimeout(resolve, attempt % 3));
        client.resetAndDestroy();
        await once(client, "close");
      }
    }
    expect((await call(local, MOBILE_ADMIN_PATH)).status).toBe(200);
    expect(crash).not.toHaveBeenCalled();
  } finally {
    process.off("uncaughtException", crash);
    await call(local, MOBILE_ADMIN_PATH, "PUT", null);
  }
});

it("carries pinned TLS and device events through an unprivileged WebSocket relay", async () => {
  const host = "books.home.arpa";
  const selected = {
    address: "127.0.0.1",
    port: await unusedPort(),
    publicOrigin: "https://" + host,
  };
  const target = "127.0.0.1:" + String(selected.port);
  const outer = "ws://" + target + MOBILE_TUNNEL_PATH;
  const direct = { address: "127.0.0.1", port: await unusedPort() };
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", direct)).status).toBe(204);
  origin = mobileOrigin(direct);
  const previous = await enroll("Migrating phone");
  for (const invalid of [
    { ...selected, address: "192.0.2.1" },
    { ...selected, publicOrigin: "https://user@books.example.com" },
    { ...selected, publicOrigin: "http://" + host },
  ])
    expect((await call(local, MOBILE_ADMIN_PATH, "PUT", invalid)).status).toBe(400);
  expect((await call(local, MOBILE_ADMIN_PATH, "PUT", selected)).status).toBe(204);
  const qr = await code();
  expect(decodeMobileCode(qr)).toMatchObject({ version: 2, endpoint: selected.publicOrigin });
  for (const path of [MOBILE_ADMIN_PATH, MOBILE_SESSION_PATH, MOBILE_PAIR_PATH, "/", "/events"]) {
    expect((await call("http://" + target, path, "GET", undefined, { host })).status).toBe(404);
  }
  const headers = { host, "x-margent-port": "4321" };
  for (const options of [
    { ...headers, host: "wrong.example" },
    { ...headers, origin: "https://evil.example" },
    { host },
  ]) {
    const denied = new WebSocket(outer, { headers: options });
    expect(String((await once(denied, "error"))[0])).toContain("403");
  }
  const invalid = new WebSocket(outer, { headers });
  await once(invalid, "open");
  invalid.send("Plaintext is not a TLS record.");
  await once(invalid, "close");
  // Simulate the native phone's ephemeral loopback adapter. The relay sees ciphertext only.
  const frames: Buffer[] = [];
  const adapter = createServer((phone) => {
    const ws = new WebSocket(outer, {
      headers: { host, "x-margent-port": String(phone.localPort) },
      perMessageDeflate: false,
    });
    const link = createWebSocketStream(ws);
    phone.on("data", (chunk: Buffer) => frames.push(chunk));
    link.on("data", (chunk: Buffer) => frames.push(chunk));
    phone.on("error", () => link.destroy());
    link.on("error", () => phone.destroy());
    phone.on("close", () => link.destroy());
    ws.on("close", () => phone.destroy());
    phone.pipe(link).pipe(phone);
  }).listen(0, "127.0.0.1");
  await once(adapter, "listening");
  origin = "https://127.0.0.1:" + String((adapter.address() as AddressInfo).port);
  try {
    const session = () =>
      call(origin, MOBILE_SESSION_PATH, "POST", MOBILE_VERSIONS, auth(previous));
    expect((await session()).status).toBe(200);
    const pair = (version: number) =>
      call(
        origin,
        MOBILE_PAIR_PATH,
        "POST",
        { version, name: "Remote", secret: qr.secret, versions: MOBILE_VERSIONS },
        auth(previous),
      );
    expect((await pair(1)).status).toBe(403);
    expect(JSON.parse((await pair(2)).text)).toMatchObject(previous);
    expect((await pair(2)).status).toBe(403);
    expect((await call(origin, "/", "GET", undefined, { ...auth(previous), host })).status).toBe(
      403,
    );
    expect((await call(origin, MOBILE_ADMIN_PATH, "GET", undefined, auth(previous))).status).toBe(
      403,
    );
    const page = await call(origin, "/", "GET", undefined, auth(previous));
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toContain(origin);
    const large = "private-reader-content".repeat(100000);
    await writeFile(join(dir, "web", "large.js"), large);
    const resource = await call(origin, "/large.js", "GET", undefined, auth(previous));
    expect(resource.text.length).toBe(large.length);
    expect(resource.text === large).toBe(true);
    expect(Math.max(...frames.map((frame) => frame.length))).toBeLessThanOrEqual(65536);
    const beforeRestart = await subscribe(previous);
    const disconnected = once(beforeRestart, "close");
    await transport.close();
    expect((await disconnected)[0]).not.toBe(4001);
    await start();
    await expect
      .poll(async () => JSON.parse((await call(local, MOBILE_ADMIN_PATH)).text) as MobileHostStatus)
      .toMatchObject({ online: true, endpoint: selected });
    expect((await session()).status).toBe(200);
    const stream = await subscribe(previous);
    const close = once(stream, "close");
    expect(
      (await call(local, MOBILE_ADMIN_PATH + "/devices/" + previous.deviceId, "DELETE")).status,
    ).toBe(204);
    expect((await close)[0]).toBe(4001);
    expect((await session()).status).toBe(401);
    const wire = Buffer.concat(frames);
    for (const secret of [
      qr.secret,
      previous.credential,
      "Bearer ",
      "subscribeLayer",
      "GET /",
      "private-reader-content",
    ])
      expect(wire.includes(secret)).toBe(false);
  } finally {
    await call(local, MOBILE_ADMIN_PATH, "PUT", null);
    adapter.close();
  }
}, 20000);
