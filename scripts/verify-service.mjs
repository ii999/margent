// Smoke-tests the built service against a disposable installation: loopback authorization,
// Markdown import, reading-position persistence across restarts, source removal, and clean shutdown.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const servicePath = fileURLToPath(new URL("../packages/service/dist/service.mjs", import.meta.url));
const webRoot = fileURLToPath(new URL("../packages/web/dist", import.meta.url));
await Promise.all([access(servicePath), access(join(webRoot, "index.html"))]);
if (process.platform === "darwin") {
    await access(join(dirname(servicePath), "margent-sandbox-sweep"), constants.X_OK);
}

const temp = await realpath(tmpdir());
const root = await mkdtemp(join(temp, "margent-service-check-"));
const dataFolder = join(root, "data");
const fixture = join(root, "验收 Sample.md");
const passage = "The service stores this passage through a restart.";

async function withService(drive) {
    const secret = randomBytes(32).toString("hex");
    const child = spawn(process.execPath, [servicePath], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root },
    });
    await once(child, "spawn");
    const closed = once(child, "close");
    const watchdog = setTimeout(() => child.kill(), 30_000);
    let log = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
        log += chunk;
        process.stderr.write(chunk);
    });
    child.stdin.on("error", () => undefined);
    const lines = createInterface({ input: child.stdout });
    let result;
    let exitCode;
    try {
        const config = JSON.stringify({ secret, webRoot, dataFolder });
        const credentials = JSON.stringify({
            type: "credentials",
            credentials: {},
            agreed: [],
            endpoints: [],
        });
        await new Promise((resolve, reject) => {
            child.stdin.write(`${config}\n${credentials}\n`, (error) =>
                error ? reject(error) : resolve(),
            );
        });
        let announced = false;
        for await (const line of lines) {
            const message = JSON.parse(line);
            if (message.event !== "listening") continue;
            announced = true;
            assert.ok(Number.isInteger(message.port) && child.exitCode === null);
            const origin = `http://127.0.0.1:${message.port}`;
            const request = async (path, status, { auth = true, method = "GET", body } = {}) => {
                const headers = auth ? { Cookie: `margent_secret=${secret}` } : {};
                if (body !== undefined) headers["Content-Type"] = "application/json";
                const response = await fetch(`${origin}${path}`, {
                    method,
                    headers,
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(5_000),
                });
                const payload = await response.text();
                assert.equal(response.status, status, `${method} ${path}: ${payload}`);
                return response.headers.get("content-type")?.includes("application/json")
                    ? JSON.parse(payload)
                    : payload;
            };
            result = await drive(request);
            break;
        }
        if (!announced) {
            throw new Error("The service exited without announcing its listener.");
        }
    } finally {
        lines.close();
        child.stdin.end();
        [exitCode] = await closed;
        clearTimeout(watchdog);
    }
    assert.equal(exitCode, 0, "The service should exit cleanly when stdin closes.");
    assert.doesNotMatch(log, /abandoned verification workspaces were not removed/u);
    return result;
}

try {
    await mkdir(join(root, "margent-verify"));
    await writeFile(fixture, `# Service verification\n\n${passage}\n`);
    const { source, position } = await withService(async (request) => {
        await request("/", 403, { auth: false });
        assert.match(await request("/", 200), /<html[\s>]/iu);
        assert.deepEqual((await request("/api/library", 200)).sources, []);
        const imported = await request("/api/library/import", 200, {
            method: "POST",
            body: { input: { kind: "path", path: fixture } },
        });
        assert.equal(imported.ok, true, JSON.stringify(imported));
        const source = `/api/sources/${imported.source.id}`;
        const document = await request(source, 200);
        const [chapter] = document.chapters;
        assert.match(
            JSON.stringify((await request(`${source}/chapters/${chapter.id}`, 200)).chapter),
            /The service stores this passage through a restart/u,
        );
        const position = { chapterId: chapter.id, blockId: chapter.headings[0].blockId, offset: 0 };
        await request(`${source}/position`, 204, {
            method: "PUT",
            body: { versionId: document.versionId, position },
        });
        return { source, position };
    });

    await withService(async (request) => {
        assert.deepEqual((await request(source, 200)).position, position);
        await request(source, 200, { method: "DELETE" });
        await request(source, 410);
    });

    await withService(async (request) => {
        await request(source, 410);
        assert.deepEqual((await request("/api/library", 200)).sources, []);
    });

    const resolved = await realpath(root);
    assert.equal(resolved, root);
    assert.equal(dirname(resolved), temp);
    await rm(root, { recursive: true });
    console.log("Service verified: loopback authorization, import, resume, removal, and shutdown.");
} catch (error) {
    console.error(`Verification data retained at ${root}`);
    throw error;
}
