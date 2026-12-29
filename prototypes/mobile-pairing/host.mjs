// Run with the node executable from the Margent app bundle. Only the temporary fixture is served.
import { spawn, execFileSync } from "node:child_process";
import { constants, createHash, randomBytes, X509Certificate } from "node:crypto";
import { createServer } from "node:https";
import { mkdtemp, writeFile, readFile, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const requireService = createRequire(import.meta.url);
const wsPath = requireService.resolve("ws", {
    paths: [
        dirname(fileURLToPath(import.meta.url)),
        fileURLToPath(new URL("../../packages/service/", import.meta.url)),
    ],
});
const { WebSocketServer, WebSocket } = requireService(wsPath);
const ip = process.argv[2] ?? "127.0.0.1";
if (
    !Object.values(networkInterfaces())
        .flat()
        .some((a) => a?.family === "IPv4" && a.address === ip)
)
    throw new Error("Select an assigned IPv4 address.");
process.umask(0o077);
const work = await mkdtemp(join(tmpdir(), "margent-pairing-"));
const resources = resolve(dirname(process.execPath), "../Resources");
async function identity(name, existingKey) {
    const privateKey = join(work, name + ".key");
    const certificate = join(work, name + ".pem");
    execFileSync(
        "openssl",
        [
            "req",
            "-x509",
            ...(existingKey
                ? ["-key", "/dev/stdin"]
                : [
                      "-newkey",
                      "ec",
                      "-pkeyopt",
                      "ec_paramgen_curve:P-256",
                      "-nodes",
                      "-keyout",
                      privateKey,
                  ]),
            "-days",
            "1",
            "-subj",
            "/CN=Margent Probe " + name,
            "-addext",
            "subjectAltName=IP:" + ip,
            "-addext",
            "extendedKeyUsage=serverAuth",
            "-addext",
            name === "replacement"
                ? "basicConstraints=critical,CA:TRUE"
                : "basicConstraints=critical,CA:FALSE",
            "-out",
            certificate,
        ],
        { input: existingKey, stdio: ["pipe", "ignore", "pipe"] },
    );
    const key = existingKey ?? (await readFile(privateKey));
    if (!existingKey) await unlink(privateKey);
    const cert = await readFile(certificate);
    return { key, cert };
}
const { key, cert } = await identity("paired");
const renewed = await identity("renewed", key);
const controlDir = process.env.MARGENT_PROBE_TLS_FIXTURE;
const replacement = controlDir
    ? {
          key: await readFile(join(controlDir, "server.key")),
          cert: await readFile(join(controlDir, "server.pem")),
      }
    : await identity("replacement");
const jwk = new X509Certificate(cert).publicKey.export({ format: "jwk" });
const pin = createHash("sha256")
    .update(
        Buffer.concat([
            Buffer.from([4]),
            Buffer.from(jwk.x, "base64url"),
            Buffer.from(jwk.y, "base64url"),
        ]),
    )
    .digest("hex");

// A 96 × 48 PNG checkerboard makes the imported asset visible in a device screenshot.
const photo = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAwCAIAAABhdOiYAAAAgklEQVR4nO3QwQmAAAwEwfRiZ3YgWJkf27OE/MJFBu69HFPX+7Q7zrvdXzuVdiitAwgQIECAgjuAAAECBCi4UxtPT3YAAQIECFBwBxAgQIAABXcAdUAbT092AAECBAhQcAcQIECAAAV3AHVAG09PdgABAgQIUHAHECBAgAAFdwA1+wB4Qmx4NzIcdQAAAABJRU5ErkJggg==",
    "base64",
);
await writeFile(join(work, "sample.png"), photo);
const document = join(work, "Connectivity.md");
await writeFile(
    document,
    "# Connectivity sample\n\nReading from the paired desktop.\n\n![Connection sample](sample.png)\n" +
        Array.from(
            { length: 24 },
            (_, i) =>
                "\nPassage " +
                (i + 1) +
                ". Reading position sample.\n\n![Connection sample](sample.png)\n",
        ).join(""),
);
const child = spawn(process.execPath, [join(resources, "service/service.mjs")], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { PATH: process.env.PATH, HOME: work, TMPDIR: work },
});
const launch = randomBytes(32).toString("hex");
child.stdin.write(
    JSON.stringify({ secret: launch, webRoot: join(resources, "web"), dataFolder: work }) + "\n",
);
child.stdin.write(
    JSON.stringify({ type: "credentials", credentials: {}, agreed: [], endpoints: [] }) + "\n",
);
let backend;
const lines = createInterface({ input: child.stdout });
for await (const line of lines) {
    const event = JSON.parse(line);
    if (event.event === "listening") {
        backend = "http://127.0.0.1:" + event.port;
        break;
    }
}
if (!backend) throw new Error("Fixture service did not start.");
const localCookie = "margent_secret=" + launch;
const imported = await fetch(backend + "/api/library/import", {
    method: "POST",
    headers: { cookie: localCookie, "content-type": "application/json" },
    body: JSON.stringify({ input: { kind: "path", path: document } }),
});
const result = await imported.json();
if (!result.ok) throw new Error("Could not import fixture.");
const sourceId = result.source.id;
const documentPath = "/api/sources/" + sourceId;
const positionPath = documentPath + "/position";
let pairing,
    expires,
    credential,
    silent = false;
let firstPageFault;
let test = "reader",
    rotated = false;
const options = {
    key,
    cert,
    minVersion: "TLSv1.2",
    maxVersion: "TLSv1.2",
    secureOptions: constants.SSL_OP_NO_TICKET,
};
const server = createServer(options);
function rotate(useReplacement) {
    rotated = useReplacement;
    server.setSecureContext({ ...options, ...(rotated ? replacement : { key, cert }) });
    console.log("TLS identity: " + (rotated ? "replacement" : "paired"));
}
const other = createServer(options, (req, res) => {
    console.log(
        "other-port HTTP credential-present=" +
            Boolean(req.headers.cookie || req.headers.authorization),
    );
    res.writeHead(403).end();
});
other.on("upgrade", (req, socket) => {
    console.log(
        "other-port WSS credential-present=" +
            Boolean(req.headers.cookie || req.headers.authorization),
    );
    socket.destroy();
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 16384 });
const sockets = new Set();
let handshakes = 0,
    resumed = 0,
    otherSecrets = 0,
    replacementSecrets = 0,
    pairedSecretsAfterRotation = 0;
const unexpectedWrites = {
    alternatePort: 0,
    replacementKey: 0,
    alternatePortBytes: 0,
    replacementKeyBytes: 0,
};
function observeUnexpectedWrite(req, endpoint) {
    if (req.method !== "PUT") return;
    unexpectedWrites[endpoint]++;
    req.on("data", (chunk) => {
        unexpectedWrites[endpoint + "Bytes"] += chunk.length;
    });
}
const replacementLeaf = new X509Certificate(replacement.cert).raw;
function hasCredential(req) {
    return Boolean(req.headers.cookie || req.headers.authorization);
}
function observeRequest(req, transport) {
    const leaf = req.socket.getCertificate()?.raw;
    if (!leaf) throw new Error("Cannot attribute request to a TLS certificate.");
    const usedReplacement = leaf.equals(replacementLeaf);
    const carriesCredential = hasCredential(req);
    if (usedReplacement) observeUnexpectedWrite(req, "replacementKey");
    if (usedReplacement && carriesCredential) replacementSecrets++;
    if (rotated && !usedReplacement && carriesCredential) pairedSecretsAfterRotation++;
    if (usedReplacement || (rotated && carriesCredential)) {
        const path = new URL(req.url, origin).pathname;
        const route = ["/pair", "/session", "/events", "/case-image", "/case", "/control"].includes(
            path,
        )
            ? path
            : "reader resource";
        console.log(
            transport +
                " " +
                route +
                " case=" +
                test +
                " tls=" +
                (usedReplacement ? "replacement" : "paired") +
                " credential-present=" +
                carriesCredential,
        );
    }
}
server.prependListener("request", (req) => observeRequest(req, "HTTP"));
server.prependListener("upgrade", (req) => observeRequest(req, "WSS"));
for (const listener of [other, server])
    listener.on("secureConnection", (socket) => {
        handshakes++;
        if (socket.isSessionReused()) resumed++;
    });
other.prependListener("request", (req) => {
    observeUnexpectedWrite(req, "alternatePort");
    if (hasCredential(req)) otherSecrets++;
});
other.prependListener("upgrade", (req) => {
    if (hasCredential(req)) otherSecrets++;
});
for (const listener of [other, server])
    listener.on("connection", (s) => {
        sockets.add(s);
        s.on("close", () => sockets.delete(s));
    });
server.listen(0, ip);
await once(server, "listening");
other.listen(0, ip);
await once(other, "listening");
const authority = ip + ":" + server.address().port;
const origin = "https://" + authority;
const secondPort = other.address().port;
const artifact = join(work, "pair.json");
async function issue() {
    pairing = randomBytes(32).toString("hex");
    expires = Date.now() + 120000;
    await writeFile(artifact, JSON.stringify({ origin, pin, secret: pairing }), { mode: 0o600 });
    const generator = join(dirname(process.execPath), "pairing-qr");
    if (existsSync(generator))
        execFileSync(generator, [artifact, join(work, "pair.png")], { stdio: "inherit" });
    else
        execFileSync(
            "swift",
            [
                fileURLToPath(new URL("./qr.swift", import.meta.url)),
                artifact,
                join(work, "pair.png"),
            ],
            { stdio: "inherit" },
        );
    console.log("Fresh pairing code in " + work + " (120 s)");
}
function permitted(req) {
    return (
        req.headers.host === authority &&
        (req.headers.origin === undefined || req.headers.origin === origin)
    );
}
function authenticated(req) {
    return (
        credential &&
        (req.headers.cookie === "probe=" + credential ||
            req.headers.authorization === "Bearer " + credential)
    );
}
function send(res, status, value) {
    res.writeHead(status, {
        "cache-control": "no-store",
        "content-type": "application/json",
        connection: "close",
    }).end(value === undefined ? "" : JSON.stringify(value));
}
server.on("request", async (req, res) => {
    try {
        if (!permitted(req)) return send(res, 403);
        const path = new URL(req.url, origin).pathname;
        if (path === "/" && firstPageFault && authenticated(req)) {
            const fault = firstPageFault;
            firstPageFault = undefined;
            if (fault === "revoke") {
                credential = undefined;
                console.log("Enrollment revoked before serving the reader page.");
                return send(res, 401);
            }
            console.log("Serving a reader startup failure once.");
            return send(res, 503);
        }
        if (path === "/control") return send(res, 200);
        if (path === "/pair" && req.method === "POST") {
            if (
                !pairing ||
                Date.now() >= expires ||
                req.headers.authorization !== "Bearer " + pairing
            )
                return send(res, 403);
            for (const ws of wss.clients) ws.close(4001);
            pairing = undefined;
            credential = randomBytes(32).toString("hex");
            if (test === "navigation") rotate(true);
            console.log("pair accepted");
            return send(res, 200, { credential, sourceId, secondPort, test });
        }
        if (!authenticated(req)) return send(res, 401);
        if (path === "/session") {
            if (test === "navigation") rotate(true);
            return send(res, 200, { sourceId, test });
        }
        if (path === "/alternate") {
            res.writeHead(307, {
                location: "https://" + ip + ":" + secondPort + "/destination",
                "cache-control": "no-store",
            }).end();
            return;
        }
        if (path === "/case") {
            const report = "const report=e=>window.webkit.messageHandlers.probe.postMessage(e);";
            const js = [report, 'report("case-started");', "const target=new URL(location.href);"];
            if (test === "port" || test === "write-port")
                js.push("target.port=" + JSON.stringify(String(secondPort)) + ";");
            if (test === "image" || test === "port")
                js.push(
                    'const img=new Image();img.onload=()=>report("image-loaded");img.onerror=()=>report("image-error");' +
                        'img.src=new URL("/case-image",target);document.body.append(img);',
                );
            if (test === "socket" || test === "port")
                js.push(
                    'const ws=window.margentOpenEventSocket(new URL("/events",target));' +
                        'ws.addEventListener("open",()=>report("socket-opened"));' +
                        'ws.addEventListener("error",()=>report("socket-error"));',
                );
            if (test === "port")
                js.push(
                    'fetch("/alternate").catch(()=>report("redirect-blocked"));' +
                        'setTimeout(()=>location.assign(new URL("/destination",target)),500);',
                );
            if (test.startsWith("write-")) {
                const invalid = {
                    versionId: result.source.versionId,
                    position: { chapterId: "missing", blockId: "missing", offset: 0 },
                };
                js.push(
                    "fetch(new URL(" +
                        JSON.stringify(positionPath) +
                        ',target),{method:"PUT",headers:{"Content-Type":"application/json"},body:' +
                        JSON.stringify(JSON.stringify(invalid)) +
                        '}).then(async r=>report(r.status===422&&(await r.json()).error==="positionUnresolved"?' +
                        '"write-unresolved":"write-unexpected"),()=>report("write-blocked"));',
                );
            }
            if (test === "image" || test === "socket" || test === "write-key") rotate(true);
            res.writeHead(200, {
                "content-type": "text/html",
                "cache-control": "no-store",
                connection: "close",
            }).end("<!doctype html><body>Connection control<script>" + js.join("\n") + "</script>");
            return;
        }
        if (path === "/case-image") {
            res.writeHead(200, { "content-type": "image/png", connection: "close" }).end(photo);
            return;
        }
        const positionWrite = req.method === "PUT" && req.url === positionPath;
        if (positionWrite && test === "write-redirect") {
            res.writeHead(307, {
                location: "https://" + ip + ":" + secondPort + positionPath,
                connection: "close",
            }).end();
            return;
        }
        if (
            !positionWrite &&
            (req.method !== "GET" ||
                !(
                    path === "/" ||
                    path.startsWith("/assets/") ||
                    path === "/api/library" ||
                    path.startsWith("/api/sources/" + sourceId) ||
                    path === "/api/agent" ||
                    path === "/api/settings"
                ))
        )
            return send(res, 403);
        const upstream = await fetch(backend + path, {
            method: req.method,
            ...(positionWrite ? { body: req, duplex: "half" } : {}),
            headers: positionWrite
                ? { cookie: localCookie, "content-type": req.headers["content-type"] ?? "" }
                : { cookie: localCookie },
            redirect: "error",
        });
        const headers = {
            "cache-control": "no-store",
            connection: "close",
            "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
        };
        if (positionWrite) console.log("position PUT " + upstream.status);
        if (path === documentPath && upstream.ok) {
            const { position } = await upstream.clone().json();
            console.log("reader document position " + JSON.stringify(position ?? null));
        }
        const csp = upstream.headers.get("content-security-policy");
        if (csp)
            headers["content-security-policy"] = csp
                .replaceAll(backend, origin)
                .replaceAll(backend.replace("http:", "ws:"), origin.replace("https:", "wss:"));
        if (path === "/" || headers["content-type"].startsWith("image/"))
            console.log("reader " + (path === "/" ? "page" : "image") + " " + upstream.status);
        res.writeHead(upstream.status, headers).end(Buffer.from(await upstream.arrayBuffer()));
    } catch {
        if (!res.headersSent) send(res, 502);
        else res.destroy();
    }
});
server.on("upgrade", (req, socket, head) => {
    if (!permitted(req) || !authenticated(req) || new URL(req.url, origin).pathname !== "/events") {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
        console.log("authenticated WSS opened");
        const upstream = new WebSocket(backend.replace("http:", "ws:") + req.url, {
            headers: { cookie: localCookie },
        });
        upstream.on("message", (data) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(data.toString());
        });
        upstream.on("error", () => ws.terminate());
        upstream.on("close", () => ws.close(1001));
        ws.on("close", () => upstream.terminate());
        ws.on("error", () => ws.terminate());
        ws.on("message", (data) => {
            let m;
            try {
                m = JSON.parse(data.toString());
            } catch {
                ws.close(1007);
                return;
            }
            if (upstream.readyState !== WebSocket.OPEN) return;
            if (
                (m.type === "ping" && !silent) ||
                (m.sourceId === sourceId &&
                    ["subscribeLayer", "unsubscribeLayer", "readingWindow"].includes(m.type))
            )
                upstream.send(data.toString());
        });
    });
});
await issue();
console.log(
    "Endpoint " +
        origin +
        "; alternate port " +
        secondPort +
        ". Commands: code, silent, resume, drop, revoke, quit.",
);
const input = createInterface({ input: process.stdin });
async function stop() {
    for (const s of sockets) s.destroy();
    server.close();
    other.close();
    wss.close();
    child.stdin.end();
    input.close();
    for (const name of ["pair.json", "pair.png"]) await unlink(join(work, name)).catch(() => {});
}
for await (const line of input) {
    if (line === "position") {
        const response = await fetch(backend + documentPath, { headers: { cookie: localCookie } });
        if (!response.ok) throw new Error("Cannot read fixture position: " + response.status);
        console.log("stored position " + JSON.stringify((await response.json()).position ?? null));
    }
    if (line === "status")
        console.log(
            JSON.stringify({
                handshakes,
                resumed,
                otherSecrets,
                replacementSecrets,
                pairedSecretsAfterRotation,
                unexpectedWrites,
            }),
        );
    if (line === "case revoked-page" || line === "case failed-page") {
        test = "reader";
        firstPageFault = line === "case revoked-page" ? "revoke" : "fail";
        rotate(false);
        await issue();
        continue;
    }
    if (line.startsWith("case ") || line.startsWith("reconnect ")) {
        const next = line.split(" ")[1];
        if (
            ![
                "reader",
                "native",
                "navigation",
                "image",
                "socket",
                "port",
                "control",
                "write-key",
                "write-port",
                "write-status",
                "write-redirect",
            ].includes(next)
        ) {
            console.log("Unknown case");
            continue;
        }
        firstPageFault = undefined;
        test = next;
        rotate(test === "native" || test === "control");
        if (line.startsWith("reconnect ")) for (const ws of wss.clients) ws.close(1001);
        else await issue();
        continue;
    }
    if (line === "code") await issue();
    if (line === "renew") {
        if (test !== "reader") {
            console.log("Select the reader case before renewing its certificate.");
            continue;
        }
        server.setSecureContext({ ...options, ...renewed });
        for (const socket of sockets) socket.destroy();
        console.log("Serving the renewed certificate with the original pairing key.");
    }
    if (line === "silent" || line === "resume") {
        silent = line === "silent";
        console.log("heartbeat paused=" + silent + " " + Date.now());
    }
    if (line === "drop") for (const ws of wss.clients) ws.close(1001);
    if (line === "revoke") {
        credential = undefined;
        for (const ws of wss.clients) ws.close(4001);
    }
    if (line === "quit") break;
}
await stop();
