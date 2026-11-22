// Ends the processes of one verification that outlive a step, whatever their process group,
// session, or parent, by running the sandbox sweep helper (native/sandbox-sweep.c). The helper
// finds them by their sandbox: each verification's profile allows looking up a Mach service name
// unique to it and denies TRUST_SERVICE.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { TRUST_SERVICE } from "./profile.js";

const execFileAsync = promisify(execFile);

/** The file name of the sandbox sweep helper. */
export const SANDBOX_SWEEP_HELPER = "interleaf-sandbox-sweep";

export interface SandboxSweep {
  /** The path of the helper binary. */
  readonly helper: string;
  /** The verification's marker, which its profile allows looking up. */
  readonly marker: string;
}

/**
 * The installed helper: beside the Node.js binary in the application bundle's Helpers folder, or
 * beside the bundled service module in the package's dist folder, where its build puts it.
 */
export function locateSandboxSweep(moduleUrl: string): string | undefined {
  return [dirname(process.execPath), dirname(fileURLToPath(moduleUrl))]
    .map((folder) => join(folder, SANDBOX_SWEEP_HELPER))
    .find((path) => existsSync(path));
}

/** A new marker for a verification's profile. */
export function newSweepMarker(): string {
  return `org.interleaf.verification.${randomUUID()}`;
}

/**
 * Ends every process in the verification's sandbox and answers how many the sweep found running.
 *
 * @throws Error when the helper cannot run or processes survive SIGKILL
 */
export async function sweepSandbox(sweep: SandboxSweep): Promise<number> {
  const { stdout } = await execFileAsync(sweep.helper, [sweep.marker, TRUST_SERVICE], {
    encoding: "utf8",
    env: {},
    timeout: 30_000,
  });
  const found = Number(stdout.trim());
  if (!Number.isSafeInteger(found)) {
    throw new Error(`The sandbox sweep answered ${JSON.stringify(stdout.trim())}.`);
  }
  return found;
}
