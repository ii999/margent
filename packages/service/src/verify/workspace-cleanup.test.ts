// Startup workspace cleanup and retrying a failed workspace lookup under sandbox-exec.

import { existsSync } from "node:fs";
import type * as FileSystem from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, sep } from "node:path";
import { expect, it, vi } from "vitest";
import { testSandboxSweep } from "../testing/sandbox-sweep.js";
import { Verifier, WORKSPACE_FOLDER } from "./verifier.js";

/** A lookup failure of the workspace folder that starts once a listing is written. */
const fault = vi.hoisted(() => ({
  armed: false,
  failing: false,
  workspace: undefined as string | undefined,
  /** Whether the temporary directory cannot be resolved, as when its link is missing. */
  temporaryMissing: false,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof FileSystem>();
  return {
    ...fs,
    writeFile: (async (...args: Parameters<typeof fs.writeFile>) => {
      await fs.writeFile(...args);
      const [path] = args;
      if (fault.armed && typeof path === "string" && path.endsWith(`${sep}work${sep}main.js`)) {
        fault.armed = false;
        fault.failing = true;
        fault.workspace = dirname(dirname(path));
      }
    }) as typeof fs.writeFile,
    realpath: (async (...args: Parameters<typeof fs.realpath>) => {
      if (fault.temporaryMissing && args[0] === tmpdir()) {
        throw Object.assign(new Error("ENOENT: no such file or directory, realpath"), {
          code: "ENOENT",
        });
      }
      return fs.realpath(...args);
    }) as typeof fs.realpath,
    lstat: (async (...args: Parameters<typeof fs.lstat>) => {
      const [path] = args;
      if (fault.failing && typeof path === "string" && basename(path) === WORKSPACE_FOLDER) {
        throw Object.assign(new Error("EIO: i/o error, lstat"), { code: "EIO" });
      }
      return fs.lstat(...args);
    }) as typeof fs.lstat,
  };
});

it.runIf(process.platform !== "darwin")(
  "skips workspace lookup during startup outside macOS",
  async () => {
    const verifier = new Verifier({ log: () => undefined, sandboxSweep: undefined });
    fault.temporaryMissing = true;
    try {
      await expect(verifier.removeAbandonedWorkspaces()).resolves.toBeUndefined();
    } finally {
      fault.temporaryMissing = false;
    }
  },
);

it.runIf(process.platform === "darwin")(
  "probes again after the sandbox workspace could not be created",
  async () => {
    const verifier = new Verifier({ log: () => undefined, sandboxSweep: await testSandboxSweep() });
    const verify = () => verifier.verify({ language: "js", code: "1;\n", runnable: false });
    fault.temporaryMissing = true;
    try {
      await expect(verify()).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      fault.temporaryMissing = false;
    }
    expect((await verify()).verification).toMatchObject({ state: "verified", level: "syntax" });
  },
);

it.runIf(process.platform === "darwin")(
  "retries a failed workspace lookup",
  async () => {
    const logged: string[] = [];
    const verifier = new Verifier({
      log: (message) => logged.push(message),
      sandboxSweep: await testSandboxSweep(),
    });
    const events: string[] = [];
    fault.armed = true;

    const result = await verifier.verify({
      language: "js",
      code: "console.log(1);\n",
      runnable: false,
      onWorkspaceKept: () => events.push("kept"),
      onKeptWorkspaceRemoved: () => events.push("removed"),
    });

    expect(result.verification).toMatchObject({ state: "verified" });
    const workspace = fault.workspace;
    if (workspace === undefined) throw new Error("Expected the listing to be written.");
    expect(existsSync(`${workspace}${sep}work${sep}main.js`)).toBe(true);
    expect(events).toEqual(["kept"]);
    expect(logged.some((message) => message.includes(`${workspace} could not be removed`))).toBe(
      true,
    );

    // The temporary directory cannot be resolved during the next attempt, which proves nothing
    // about the workspace's own path, so it stays pending.
    fault.failing = false;
    fault.temporaryMissing = true;
    await expect(
      verifier.verify({ language: "js", code: "console.log(2);\n", runnable: false }),
    ).rejects.toThrow("ENOENT");
    expect(existsSync(workspace)).toBe(true);
    expect(events).toEqual(["kept"]);

    // The lookup works again, and the next verification removes the pending workspace.
    fault.temporaryMissing = false;
    await verifier.verify({ language: "js", code: "console.log(2);\n", runnable: false });
    expect(existsSync(workspace)).toBe(false);
    expect(events).toEqual(["kept", "removed"]);
  },
  30_000,
);
