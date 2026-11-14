// The service program as the shell runs it: bundled, configured over standard input, and reporting
// on standard output.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const SECRET = "0123456789abcdef".repeat(4);
let program: string;
let webRoot: string;
const running: ChildProcessWithoutNullStreams[] = [];

beforeAll(async () => {
  const folder = await mkdtemp(join(tmpdir(), "interleaf-service-"));
  program = join(folder, "service.mjs");
  webRoot = folder;
  await build({
    entryPoints: [fileURLToPath(new URL("main.ts", import.meta.url))],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22.19",
    outfile: program,
    banner: {
      js: "import { createRequire as __interleafCreateRequire } from 'node:module'; const require = __interleafCreateRequire(import.meta.url);",
    },
    logLevel: "silent",
  });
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
  const child = spawn(process.execPath, [program], { stdio: "pipe" });
  running.push(child);
  child.stdin.write(`${JSON.stringify({ secret: SECRET, webRoot, dataFolder })}\n`);
  const lines = createInterface({ input: child.stdout });
  const [line] = (await once(lines, "line")) as [string];
  return { child, event: JSON.parse(line) as Record<string, unknown> };
}

describe("service program", () => {
  it("refuses to run on a library that another of its services holds, and says why", async () => {
    const data = await mkdtemp(join(tmpdir(), "interleaf-data-"));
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
    const data = await mkdtemp(join(tmpdir(), "interleaf-data-"));
    const first = await start(data);
    first.child.kill("SIGKILL");
    await once(first.child, "exit");

    const next = await start(data);
    expect(next.event).toMatchObject({ event: "listening" });
  });

  it("releases the lock when the shell closes standard input", async () => {
    const data = await mkdtemp(join(tmpdir(), "interleaf-data-"));
    const first = await start(data);
    first.child.stdin.end();
    const [status] = (await once(first.child, "exit")) as [number];
    expect(status).toBe(0);
    expect(await readdir(join(data, "Library", "locks"))).toEqual([]);
  });
});
