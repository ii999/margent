// Runs one step of a verification under sandbox-exec with its limits.
//
// Each limit and where it is enforced:
// - wall time: the step's first process leads a new process group, and the step's processes are
//   ended at the deadline;
// - output: the runner counts the bytes of stdout and stderr together, keeps those up to the
//   limit, and ends the step once the limit is exceeded;
// - memory: macOS rejects RLIMIT_AS, RLIMIT_DATA, and RLIMIT_RSS, so the runner samples the
//   resident size of the process tree every 100 ms and ends the step above the limit;
// - processes: RLIMIT_NPROC, which the kernel compares with the number of processes of the whole
//   user, set by a bash wrapper before sandbox-exec to the user's current count plus the allowance;
// - file size: RLIMIT_FSIZE, set by the same wrapper, so that no single file in the temporary
//   directory grows without bound;
// - processor time: RLIMIT_CPU, set by the same wrapper to four times the wall time, which every
//   descendant inherits.
// Ending a step kills its process group. Once the step's first process has exited, the sandbox
// sweep ends every process left in the verification's sandbox, including those that left the
// group or whose parent exited, and the step's promise settles only after they are gone. No
// process of a step outlives it.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { userInfo } from "node:os";
import { ProcessTree, userProcessCount } from "./process-tree.js";
import { sweepSandbox, type SandboxSweep } from "./sweep.js";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export interface StepLimits {
  readonly timeMs: number;
  /** The most bytes stdout and stderr may carry together. */
  readonly outputBytes: number;
  /** The most resident memory of the process tree, in bytes. */
  readonly memoryBytes: number;
  /** Processes the step may run at once, in addition to the user's existing ones. */
  readonly processes: number;
  /** The largest file the step may write, in bytes. */
  readonly fileBytes: number;
}

const COMMON_LIMITS = {
  outputBytes: 64 * 1024,
  memoryBytes: 1024 * 1024 * 1024,
  processes: 64,
  fileBytes: 256 * 1024 * 1024,
} as const;

/** The limits of a syntax check or a compilation. */
export const COMPILE_LIMITS: StepLimits = { ...COMMON_LIMITS, timeMs: 30_000 };

/** The limits of a program's run. */
export const RUN_LIMITS: StepLimits = { ...COMMON_LIMITS, timeMs: 10_000 };

export type StepLimit = "time" | "output" | "memory" | "writes";

export type StepTermination =
  | { readonly kind: "exited"; readonly code: number }
  | { readonly kind: "signaled"; readonly signal: string }
  | { readonly kind: "limit"; readonly limit: StepLimit }
  | { readonly kind: "aborted" };

export interface StepResult {
  readonly termination: StepTermination;
  readonly stdout: string;
  readonly stderr: string;
  readonly elapsedMs: number;
  /** The processes the sandbox sweep found still running after the step's first process exited. */
  readonly sweptProcesses: number;
}

export interface SandboxedCommand {
  /** The sandbox-exec binary. */
  readonly sandboxExec: string;
  readonly executable: string;
  readonly args: readonly string[];
  /** The step's working directory, inside the temporary directory. */
  readonly cwd: string;
  /** The complete environment of the step. */
  readonly env: Readonly<Record<string, string>>;
  /** The SBPL profile file, outside the temporary directory. */
  readonly profile: string;
  /** The sweep that ends the processes of the profile's verification. */
  readonly sweep: SandboxSweep;
  readonly stdin?: string | undefined;
  readonly limits: StepLimits;
  readonly signal?: AbortSignal | undefined;
}

const MEMORY_SAMPLE_MS = 100;
/** The processor time each process of a step may use, as a multiple of the step's wall time. */
const CPU_TIME_FACTOR = 4;
/** How long the runner waits for the output pipes to close once every process has ended. */
const PIPE_GRACE_MS = 500;

// bash outside POSIX mode counts `ulimit -f` in KiB. A process limit above the user's hard limit
// cannot be set, so the wrapper keeps the hard limit in that case.
const WRAPPER = [
  "processes=$1; file_kib=$2; cpu=$3; sandbox=$4; profile=$5; shift 5",
  "hard=$(ulimit -H -u)",
  'if [ "$hard" != unlimited ] && [ "$hard" -lt "$processes" ]; then processes=$hard; fi',
  'ulimit -S -H -u "$processes" && ulimit -S -H -f "$file_kib" && ulimit -S -H -t "$cpu" &&',
  'exec "$sandbox" -f "$profile" "$@"',
].join("\n");

/**
 * Runs a command under sandbox-exec and answers how it ended, with its output up to the limit.
 *
 * @throws the signal's reason when the signal is aborted before the step starts
 * @throws Error when the process tree cannot be sampled or ended
 */
export async function runSandboxed(command: SandboxedCommand): Promise<StepResult> {
  command.signal?.throwIfAborted();
  const { limits } = command;
  const processes = (await userProcessCount(userInfo().uid)) + limits.processes;
  const started = performance.now();
  const child = spawn(
    "/bin/bash",
    [
      "-c",
      WRAPPER,
      "bash",
      String(processes),
      String(Math.ceil(limits.fileBytes / 1024)),
      String(Math.ceil((CPU_TIME_FACTOR * limits.timeMs) / 1000)),
      command.sandboxExec,
      command.profile,
      command.executable,
      ...command.args,
    ],
    {
      cwd: command.cwd,
      env: command.env,
      // A new session and process group, whose ID is the child's process ID.
      detached: true,
      // Without input, standard input is a pipe that ends at once.
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const exited = once(child, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
  const closed = once(child, "close");
  // A spawn failure rejects both; the first is awaited below and the second must not go unhandled.
  closed.catch(() => undefined);

  const group = child.pid;
  if (group === undefined) {
    await exited;
    throw new Error("bash could not be started for a sandboxed step.");
  }
  const tree = new ProcessTree(group);
  let ended: StepTermination | undefined;
  let failure: unknown;
  const end = (termination: StepTermination): void => {
    if (ended === undefined && failure === undefined) {
      ended = termination;
      tree.killGroup();
    }
  };

  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    // A program that exits without reading its input closes the pipe.
    if (error.code !== "EPIPE") {
      failure ??= error;
      tree.killGroup();
    }
  });
  child.stdin.end(command.stdin ?? "");

  const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
  let outputBytes = 0;
  const collect =
    (stream: "stdout" | "stderr") =>
    (chunk: Buffer): void => {
      const room = limits.outputBytes - outputBytes;
      if (room > 0) {
        output[stream].push(chunk.subarray(0, room));
      }
      outputBytes += chunk.length;
      if (outputBytes > limits.outputBytes) {
        end({ kind: "limit", limit: "output" });
      }
    };
  child.stdout.on("data", collect("stdout"));
  child.stderr.on("data", collect("stderr"));

  const deadline = setTimeout(() => {
    end({ kind: "limit", limit: "time" });
  }, limits.timeMs);
  let sampling = false;
  const sampler = setInterval(() => {
    if (sampling) {
      return;
    }
    sampling = true;
    tree.sample().then(
      (bytes) => {
        sampling = false;
        if (bytes > limits.memoryBytes) {
          end({ kind: "limit", limit: "memory" });
        }
      },
      (error: unknown) => {
        sampling = false;
        failure ??= error;
        tree.killGroup();
      },
    );
  }, MEMORY_SAMPLE_MS);
  const onAbort = (): void => {
    end({ kind: "aborted" });
  };
  command.signal?.addEventListener("abort", onAbort, { once: true });

  let code: number | null;
  let signal: NodeJS.Signals | null;
  try {
    [code, signal] = await exited;
  } finally {
    clearTimeout(deadline);
    clearInterval(sampler);
    command.signal?.removeEventListener("abort", onAbort);
  }
  const sweptProcesses = await sweepSandbox(command.sweep);
  // Every process is gone, so the pipes close at once; the grace bounds the wait all the same.
  let grace: NodeJS.Timeout | undefined;
  await Promise.race([
    closed,
    new Promise<void>((resolve) => {
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        resolve();
      }, PIPE_GRACE_MS);
    }),
  ]);
  clearTimeout(grace);
  if (failure !== undefined) {
    throw failure instanceof Error
      ? failure
      : new Error("A sandboxed step failed.", { cause: failure });
  }

  return {
    termination:
      ended ??
      (signal !== null ? { kind: "signaled", signal } : { kind: "exited", code: code ?? -1 }),
    stdout: Buffer.concat(output.stdout).toString("utf8"),
    stderr: Buffer.concat(output.stderr).toString("utf8"),
    elapsedMs: Math.round(performance.now() - started),
    sweptProcesses,
  };
}
