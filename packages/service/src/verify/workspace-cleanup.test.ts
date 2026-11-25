// The removal of a verification workspace when the lookup of the workspace folder fails, under
// real sandbox-exec with Node.js as the JavaScript toolchain.

import { existsSync } from "node:fs";
import type * as FileSystem from "node:fs/promises";
import { basename, dirname, sep } from "node:path";
import { expect, it, vi } from "vitest";
import { testSandboxSweep } from "../testing/sandbox-sweep.js";
import { Verifier, WORKSPACE_FOLDER } from "./verifier.js";

/** A lookup failure of the workspace folder that starts once a listing is written. */
const fault = vi.hoisted(() => ({
  armed: false,
  failing: false,
  workspace: undefined as string | undefined,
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
    lstat: (async (...args: Parameters<typeof fs.lstat>) => {
      const [path] = args;
      if (fault.failing && typeof path === "string" && basename(path) === WORKSPACE_FOLDER) {
        throw Object.assign(new Error("EIO: i/o error, lstat"), { code: "EIO" });
      }
      return fs.lstat(...args);
    }) as typeof fs.lstat,
  };
});

it("keeps a workspace pending when its folder cannot be looked up, and removes it later", async () => {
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

  // The lookup works again, and the next verification removes the pending workspace.
  fault.failing = false;
  await verifier.verify({ language: "js", code: "console.log(2);\n", runnable: false });
  expect(existsSync(workspace)).toBe(false);
  expect(events).toEqual(["kept", "removed"]);
}, 30_000);
