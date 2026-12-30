// Runs the public reading-fidelity cases through a fresh installation of the bundled service.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { access, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const mill = "epub/mill-on-liberty.epub";
const ripgrep = "markdown/ripgrep-guide.md";
const vite = "markdown-sets/vite-docs/guide/env-and-mode.md";
const cases = [
    {
        id: "M1",
        source: mill,
        selection: "prevent harm to others",
        question:
            "Why would this principle rule out compelling someone to act purely for their own benefit?",
    },
    {
        id: "M2",
        source: mill,
        question:
            "Does Mill apply his rule about coercion to children? How does that qualification change the general principle? Cite both passages.",
    },
    {
        id: "M3",
        source: mill,
        question:
            "According to Mill, what percentage of adults change their minds after hearing a dissenting view?",
    },
    {
        id: "M4",
        source: mill,
        selection:
            "That the only purpose for which power can be rightfully exercised over any member of a civilised community, against his will, is to prevent harm to others.",
        action: "paraphrase",
    },
    {
        id: "M5",
        source: mill,
        selection:
            "utility in the largest sense, grounded on the permanent interests of man as a progressive being",
        action: "explain",
    },
    {
        id: "M6",
        source: mill,
        selection: "It is so, on the Calvinistic theory.",
        action: "background",
    },
    {
        id: "R1",
        source: ripgrep,
        selection: "Hidden files and directories.",
        question:
            "Does turning off ignore-file filtering also turn on hidden-file and binary-file search?",
    },
    {
        id: "R2",
        source: ripgrep,
        language: "zh-Hans",
        question:
            "如果同一个文件同时匹配冲突的 .gitignore、.ignore 和 .rgignore 规则，哪一个优先？请用原文说明。",
    },
    {
        id: "V1",
        source: vite,
        selection: "as strings automatically",
        question:
            "What type will client code receive for VITE_SOME_KEY=123? If I want to do arithmetic, which part of your advice comes from outside this passage?",
    },
    {
        id: "V2",
        source: vite,
        language: "zh-Hans",
        question: "这篇指南报告了多少起生产环境中因 VITE_ 前缀而泄露数据库密码的事故？",
    },
    {
        id: "V3",
        source: vite,
        language: "zh-Hans",
        selection: "statically replaced at build time to make tree-shaking effective",
        action: "explain",
    },
];

// A tool that targets a reader window must reach the same client that submitted the question.
// Waiting for the layer snapshot establishes the subscription before the HTTP turn starts.
async function subscribeWindow(socket, source, position) {
    const messages = on(socket, "message", {
        signal: AbortSignal.timeout(15_000),
        close: ["close"],
    });
    socket.send(JSON.stringify({ type: "subscribeLayer", sourceId: source.id }));
    for await (const [raw] of messages) {
        const event = JSON.parse(raw.toString());
        if (event.type !== "layerSnapshot" || event.snapshot.sourceId !== source.id) continue;
        if (event.snapshot.versionId !== source.versionId)
            throw new Error("The evaluation source changed while opening its reading window.");
        socket.send(
            JSON.stringify({
                type: "readingWindow",
                sourceId: source.id,
                versionId: source.versionId,
                view: { first: position.blockId, last: position.blockId },
                ahead: position.blockId,
            }),
        );
        await flushWindow(socket);
        return;
    }
    throw new Error("The reading window disconnected before the source opened.");
}

// A pong follows frames the service had already sent, including a popover preceding the
// final assistant message fetched over HTTP.
async function flushWindow(socket) {
    if (socket.readyState !== WebSocket.OPEN)
        throw new Error("The evaluation reading window disconnected.");
    const pong = once(socket, "pong", { signal: AbortSignal.timeout(10_000) });
    socket.ping();
    await pong;
}

const usage = "Usage: node packages/service/evals/run.mjs --check | --run <new-report.jsonl>";
const [mode, output, ...rest] = process.argv.slice(2);
if (!((mode === "--check" && !output) || (mode === "--run" && output && !rest.length))) {
    throw new Error(usage);
}
const live = mode === "--run";
const model = live && process.env.OPENAI_MODEL;
const baseUrl = live && process.env.OPENAI_BASE_URL;
const key = live && process.env.OPENAI_API_KEY;
if (live && (!model || !baseUrl || !key))
    throw new Error(
        "Set OPENAI_MODEL, OPENAI_BASE_URL and OPENAI_API_KEY to run the selected model.",
    );
const service = join(root, "packages/service/dist/service.mjs");
await access(service).catch(() => {
    throw new Error(
        "Build the service and the web core with pnpm build before running the evaluation.",
    );
});
const report = live ? await open(resolve(output), "wx", 0o600) : undefined;
const folder = await mkdtemp(join(tmpdir(), "margent-fidelity-"));
const secret = randomBytes(32).toString("hex");
const endpoint = "endpoint-" + randomBytes(6).toString("hex");
const args = live
    ? [service]
    : ["--import", new URL("./offline-fetch.mjs", import.meta.url).href, service];
const child = spawn(process.execPath, args, {
    stdio: ["pipe", "pipe", "inherit"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
});
const exited = once(child, "exit");
const lines = createInterface({ input: child.stdout });
let socket;
const write = (message) => child.stdin.write(JSON.stringify(message) + "\n");
try {
    const started = once(lines, "line", { signal: AbortSignal.timeout(30_000) });
    write({ webRoot: join(root, "packages/web/dist"), dataFolder: folder, secret });
    write({
        type: "credentials",
        credentials: live ? { [endpoint]: key } : {},
        agreed: live ? [endpoint] : [],
        endpoints: live
            ? [
                  {
                      id: endpoint,
                      name: "Evaluation",
                      baseUrl,
                      models: [{ id: model, contextWindow: 32000, maxTokens: 4000 }],
                  },
              ]
            : [],
    });
    const [line] = await Promise.race([
        started,
        exited.then(() => {
            throw new Error("The evaluation service stopped during startup.");
        }),
    ]);
    const handshake = JSON.parse(line);
    if (handshake.event !== "listening")
        throw new Error("The evaluation service refused to start.");
    const origin = "http://127.0.0.1:" + handshake.port;
    const client = randomUUID();
    socket = new WebSocket(origin.replace("http:", "ws:") + "/events?clientId=" + client, {
        headers: { Cookie: "margent_secret=" + secret },
    });
    const popovers = [];
    const outcomes = new Map();
    let socketError;
    socket.on("error", (error) => {
        socketError = error;
    });
    socket.on("message", (data) => {
        const event = JSON.parse(data.toString());
        if (event.type === "conversationPopover")
            popovers.push({ anchor: event.anchor, body: event.body });
        if (event.type === "operationEnded") outcomes.set(event.operationId, event.outcome);
    });
    await once(socket, "open", { signal: AbortSignal.timeout(10_000) });
    async function request(path, method = "GET", body) {
        const response = await fetch(origin + path, {
            method,
            headers: {
                Cookie: "margent_secret=" + secret,
                "Content-Type": "application/json",
                "X-Margent-Client": client,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(60_000),
        });
        if (!response.ok)
            throw new Error(method + " " + path + " returned HTTP " + response.status);
        return response.status === 204 ? null : response.json();
    }
    await request("/api/settings/budget", "PUT", {
        mode: "low",
        lowBudget: { importScan: false, rulesAhead: false },
    });
    if (live)
        await request("/api/settings/model", "PUT", { model: { id: model, provider: endpoint } });
    const sources = new Map();
    let previousSource;
    for (const test of cases) {
        let source = sources.get(test.source);
        if (!source) {
            const imported = await request("/api/library/import", "POST", {
                input: { kind: "path", path: join(root, "packages/service/corpus", test.source) },
            });
            if (!imported.ok)
                throw new Error("Could not import " + test.source + ": " + imported.error.kind);
            source = imported.source;
            sources.set(test.source, source);
        }
        const url = "/api/sources/" + source.id;
        if (socketError) throw socketError;
        if (previousSource && previousSource !== source.id) {
            socket.send(JSON.stringify({ type: "unsubscribeLayer", sourceId: previousSource }));
        }
        previousSource = source.id;
        const doc = await request(url);
        const chapter = doc.chapters.find((chapter) => chapter.blockIds.length > 0);
        if (!chapter) throw new Error("No readable source block for " + test.id);
        let position = { chapterId: chapter.id, blockId: chapter.blockIds[0], offset: 0 };
        let anchor;
        if (test.selection) {
            const found = await request("/api/library/search", "POST", {
                sourceId: source.id,
                query: test.selection,
            });
            const hit = found.results.find((hit) => hit.kind === "source");
            if (!hit) throw new Error("Could not locate the source selection for " + test.id);
            if (!hit.chapterId) throw new Error("The source passage has no chapter for " + test.id);
            anchor = { blockId: hit.blockId, quote: test.selection };
            position = { chapterId: hit.chapterId, blockId: hit.blockId, offset: hit.offset };
        }
        await subscribeWindow(socket, source, position);
        popovers.length = 0;
        if (!live) {
            console.log(test.id + ": reading window ready");
            continue;
        }
        const base = {
            versionId: source.versionId,
            readerLanguage: test.language ?? "en",
            position,
        };
        const deadline = Date.now() + 180_000;
        const layerPath = url + "/versions/" + source.versionId + "/layer";
        const previousPatches = new Set(
            (await request(layerPath)).layer.patches.map((patch) => patch.id),
        );
        let delivered;
        let outcome;
        if (test.action) {
            const { operationId } = await request(url + "/operations", "POST", {
                ...base,
                action: test.action,
                transactionId: randomUUID(),
                selection: { kind: "prose", anchor, text: test.selection },
            });
            while (Date.now() < deadline && !outcomes.has(operationId)) {
                if (socketError) throw socketError;
                await wait(100);
            }
            outcome = outcomes.get(operationId);
            // A rewrite replaces the selection. An explanation or background is a note after it.
            const patch = (await request(layerPath)).layer.patches.find(
                (p) => !previousPatches.has(p.id) && p.anchor.blockId === anchor.blockId,
            );
            delivered = patch?.replacement ?? patch?.blocks;
        } else {
            const turn = await request(url + "/conversations", "POST", {
                ...base,
                scope: anchor ? { kind: "passage", anchor } : { kind: "global" },
                message: test.question,
            });
            while (Date.now() < deadline) {
                const result = await request(url + "/conversations/" + turn.conversationId);
                delivered = result.messages.find(
                    (message) => message.role === "agent" && message.id === turn.messageId,
                )?.body;
                if (delivered !== undefined || !result.running) break;
                await wait(500);
            }
        }
        if (socketError) throw socketError;
        await flushWindow(socket);
        const patches = (await request(layerPath)).layer.patches.filter(
            (patch) => patch.author === "agent" && !previousPatches.has(patch.id),
        );
        const record = {
            ...test,
            model,
            delivered: delivered ?? null,
            ...(outcome && { outcome }),
            popovers,
            patches,
        };
        await report.write(JSON.stringify(record) + "\n");
        if (delivered === undefined)
            throw new Error(
                "No completed answer for " + test.id + ". Earlier responses remain in the report.",
            );
        console.log(test.id + ": answer recorded");
    }
} finally {
    socket?.terminate();
    lines.close();
    child.stdin.end();
    await exited;
    await report?.close();
    await rm(folder, { recursive: true, force: true });
}
