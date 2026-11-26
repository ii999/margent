// The sandbox sweep helper for tests, compiled from native/sandbox-sweep.c into the temporary
// directory once per version of its source.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const SOURCE = new URL("../../native/sandbox-sweep.c", import.meta.url);

/** The path of a compiled helper; compiles it when this version of the source has none yet. */
export async function testSandboxSweep(): Promise<string> {
  const source = await readFile(SOURCE);
  const digest = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const binary = join(tmpdir(), `interleaf-test-sandbox-sweep-${digest}`);
  if (!existsSync(binary)) {
    // Test files compile in parallel; each writes its own file and renames it into place.
    const partial = `${binary}.${String(process.pid)}`;
    await execFileAsync("/usr/bin/cc", [
      "-O2",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-o",
      partial,
      SOURCE.pathname,
    ]);
    await rename(partial, binary);
  }
  return binary;
}
