// The service program as the shell runs it: bundled, configured over standard input, and reporting
// on standard output.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { bundleService } from "../build-service.mjs";

const SECRET = "0123456789abcdef".repeat(4);
let program: string;
let webRoot: string;
const running: ChildProcessWithoutNullStreams[] = [];

beforeAll(async () => {
  const folder = await mkdtemp(join(tmpdir(), "margent-service-"));
  program = join(folder, "service.mjs");
  webRoot = folder;
  await bundleService({ outfile: program, logLevel: "silent" });
}, 60_000);

afterEach(() => {
  for (const child of running.splice(0)) {
    child.kill("SIGKILL");
  }
});

interface Started {
  readonly child: ChildProcessWithoutNullStreams;
  readonly event: Record<string, unknown>;
}

async function start(dataFolder: string): Promise<Started> {
  const child = spawn(process.execPath, [program], {
    stdio: "pipe",
    env: { ...process.env, PI_OFFLINE: "1" },
  });
  running.push(child);
  child.stdin.write(`${JSON.stringify({ secret: SECRET, webRoot, dataFolder })}\n`);
  const lines = createInterface({ input: child.stdout });
  const [line] = (await once(lines, "line")) as [string];
  return { child, event: JSON.parse(line) as Record<string, unknown> };
}

describe("service program", () => {
  it("refuses to run on a library that another of its services holds, and says why", async () => {
    const data = await mkdtemp(join(tmpdir(), "margent-data-"));
    const first = await start(data);
    expect(first.event).toMatchObject({ event: "listening" });

    const second = await start(data);
    expect(second.event).toEqual({
      event: "refused",
      reason: "libraryInUse",
      pid: first.child.pid,
      library: join(data, "Library"),
    });
    const [status] = (await once(second.child, "exit")) as [number];
    expect(status).toBe(3);
  });

  it("starts after a service that held the library was ended without a clean shutdown", async () => {
    const data = await mkdtemp(join(tmpdir(), "margent-data-"));
    const first = await start(data);
    first.child.kill("SIGKILL");
    await once(first.child, "exit");

    const next = await start(data);
    expect(next.event).toMatchObject({ event: "listening" });
  });

  it("takes credentials from standard input and reveals none of them", async () => {
    const data = await mkdtemp(join(tmpdir(), "margent-data-"));
    const started = await start(data);
    let log = "";
    started.child.stderr.on("data", (chunk: Buffer) => {
      log += chunk.toString("utf8");
    });
    expect(started.event).toMatchObject({ event: "listening" });
    const providers = started.event["providers"] as { id: string; name: string }[];
    expect(providers.map((provider) => provider.id)).toContain("anthropic");
    expect(providers.find((provider) => provider.id === "anthropic")?.name).toBe("Anthropic");

    const key = "sk-ant-test-4f9c2b7e1d0a8c3f";
    const notAgreed = "sk-openai-test-77aa66bb55cc";
    started.child.stdin.write(
      `${JSON.stringify({
        type: "credentials",
        credentials: { anthropic: key, openai: notAgreed },
        agreed: ["anthropic"],
        endpoints: [],
      })}\n`,
    );
    const address = `http://127.0.0.1:${String(started.event["port"])}`;
    const headers = { Cookie: `margent_secret=${SECRET}` };
    let status: { providers: { id: string; hasCredential: boolean; agreed: boolean }[] };
    let text: string;
    do {
      text = await (await fetch(`${address}/api/agent`, { headers })).text();
      status = JSON.parse(text) as typeof status;
    } while (status.providers.every((provider) => !provider.hasCredential));
    expect(status.providers.find((provider) => provider.id === "anthropic")).toMatchObject({
      hasCredential: true,
      agreed: true,
    });
    // A credential for a provider without the reader's agreement is not taken.
    expect(status.providers.find((provider) => provider.id === "openai")).toMatchObject({
      hasCredential: false,
      agreed: false,
    });
    expect(text).not.toContain(key);
    expect(text).toContain('"model":{"provider":"anthropic"');
    started.child.stdin.write("not json, but carrying sk-ant-test-4f9c2b7e1d0a8c3f\n");
    started.child.stdin.end();
    await once(started.child, "exit");
    expect(log).toContain("credentials received for 1 providers and 0 endpoints");
    expect(log).toContain("ignored a message from the shell");
    expect(log).not.toContain(key);
    expect(log).not.toContain(notAgreed);
  });

  it("embeds the installed pi-coding-agent version into the bundle", async () => {
    const bundled = await readFile(program, "utf8");
    expect(PI_VERSION).not.toBe("0.0.0");
    expect(bundled).toContain(`VERSION = ${JSON.stringify(PI_VERSION)}`);
    expect(bundled).not.toContain('VERSION = pkg.version || "0.0.0"');
  });

  it("releases the lock when the shell closes standard input", async () => {
    const data = await mkdtemp(join(tmpdir(), "margent-data-"));
    const first = await start(data);
    first.child.stdin.end();
    const [status] = (await once(first.child, "exit")) as [number];
    expect(status).toBe(0);
    expect(await readdir(join(data, "Library", "locks"))).toEqual([]);
  });
});
