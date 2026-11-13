// Starts a command under sandbox-exec with resource limits.
//
// Limits and where each one is enforced:
// - running time: the parent starts the child as the leader of a new process
//   group and sends SIGKILL to the whole group when the deadline passes;
// - output size: the parent counts stdout and stderr bytes and kills the group
//   once the cap is exceeded, keeping only the bytes up to the cap;
// - memory: macOS rejects RLIMIT_AS, RLIMIT_DATA, and RLIMIT_RSS (setrlimit
//   fails with EINVAL), so the parent samples the resident size of the process
//   group with ps and kills the group above the cap;
// - process count: RLIMIT_NPROC, set by the bash wrapper before sandbox-exec.
//   The kernel compares it with the number of processes of the whole user, so
//   the wrapper sets it to the user's current count plus the allowance;
// - file size: RLIMIT_FSIZE, set by the same wrapper, so a single file written
//   to the temporary directory cannot grow without bound.

import { execFileSync, spawn } from "node:child_process";
import os from "node:os";

export interface Limits {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly maxMemoryBytes: number;
  /** Processes the command may run at the same time, in addition to the user's existing ones. */
  readonly maxProcesses: number;
  readonly maxFileBytes: number;
}

export const DEFAULT_LIMITS: Limits = {
  timeoutMs: 60_000,
  maxOutputBytes: 1024 * 1024,
  maxMemoryBytes: 2 * 1024 * 1024 * 1024,
  maxProcesses: 64,
  maxFileBytes: 256 * 1024 * 1024,
};

export type Termination =
  | { readonly kind: "exited"; readonly code: number }
  | { readonly kind: "signaled"; readonly signal: string }
  | {
      readonly kind: "killed";
      readonly reason: "timeout" | "output" | "memory";
      readonly detail: string;
    };

export interface RunResult {
  readonly termination: Termination;
  readonly stdout: string;
  readonly stderr: string;
  readonly elapsedMs: number;
  readonly pgid: number;
}

export interface RunOptions {
  readonly profilePath: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly limits?: Partial<Limits>;
}

const MEMORY_POLL_MS = 100;

function userProcessCount(): number {
  const uid = String(os.userInfo().uid);
  return execFileSync("/bin/ps", ["-U", uid, "-o", "pid="], { encoding: "utf8" })
    .split("\n")
    .filter((l) => l.trim() !== "").length;
}

/** Resident size in bytes of every process in the group, summed. */
function groupResidentBytes(pgid: number): number {
  const out = execFileSync("/bin/ps", ["-A", "-o", "pgid=,rss="], { encoding: "utf8" });
  let kib = 0;
  for (const line of out.split("\n")) {
    const [group, rss] = line.trim().split(/\s+/);
    if (Number(group) === pgid) kib += Number(rss);
  }
  return kib * 1024;
}

export function runSandboxed(
  command: string,
  args: readonly string[],
  options: RunOptions,
): Promise<RunResult> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const nproc = userProcessCount() + limits.maxProcesses;
  const fsizeKiB = Math.ceil(limits.maxFileBytes / 1024);
  // bash (not /bin/sh, which runs bash in POSIX mode) counts ulimit -f in KiB.
  const wrapper =
    `ulimit -S -H -u ${String(nproc)} && ulimit -S -H -f ${String(fsizeKiB)} && ` +
    `exec /usr/bin/sandbox-exec -f "$0" "$@"`;

  const started = Date.now();
  const child = spawn("/bin/bash", ["-c", wrapper, options.profilePath, command, ...args], {
    cwd: options.cwd,
    env: options.env,
    detached: true, // new session and process group; its pgid equals its pid
    stdio: ["ignore", "pipe", "pipe"],
  });

  return new Promise((resolve, reject) => {
    const pgid = child.pid;
    if (pgid === undefined) {
      // spawn could not start bash; the "error" event carries the reason.
      child.once("error", reject);
      return;
    }
    const chunks = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    let outputBytes = 0;
    let kill: Termination | undefined;

    const killGroup = (reason: "timeout" | "output" | "memory", detail: string) => {
      if (kill !== undefined) return;
      kill = { kind: "killed", reason, detail };
      try {
        process.kill(-pgid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };

    const collect = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
      const room = limits.maxOutputBytes - outputBytes;
      if (room > 0) chunks[stream].push(chunk.subarray(0, room));
      outputBytes += chunk.length;
      if (outputBytes > limits.maxOutputBytes) {
        killGroup("output", `more than ${String(limits.maxOutputBytes)} bytes of output`);
      }
    };
    child.stdout.on("data", collect("stdout"));
    child.stderr.on("data", collect("stderr"));

    const deadline = setTimeout(() => {
      killGroup("timeout", `still running after ${String(limits.timeoutMs)} ms`);
    }, limits.timeoutMs);
    const memoryPoll = setInterval(() => {
      const bytes = groupResidentBytes(pgid);
      if (bytes > limits.maxMemoryBytes) {
        const mib = (n: number) => String(Math.round(n / 2 ** 20));
        killGroup(
          "memory",
          `resident size ${mib(bytes)} MiB above ${mib(limits.maxMemoryBytes)} MiB`,
        );
      }
    }, MEMORY_POLL_MS);

    child.on("error", reject);
    // A process that left the group (setsid) may keep the pipes open after the
    // group is gone, which would delay "close" indefinitely; stop reading
    // shortly after the direct child exits.
    child.on("exit", () => {
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 500).unref();
    });
    child.on("close", (code, signal) => {
      clearTimeout(deadline);
      clearInterval(memoryPoll);
      const termination: Termination =
        kill ??
        (signal !== null ? { kind: "signaled", signal } : { kind: "exited", code: code ?? -1 });
      resolve({
        termination,
        stdout: Buffer.concat(chunks.stdout).toString("utf8"),
        stderr: Buffer.concat(chunks.stderr).toString("utf8"),
        elapsedMs: Date.now() - started,
        pgid,
      });
    });
  });
}
