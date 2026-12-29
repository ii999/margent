// The verifier of code listings: checks a listing with the reader's toolchain under the sandbox
// and answers its verification outcome.
//
// Each verification gets a new temporary directory, which holds the listing and everything its
// steps write and is removed afterwards. The sandbox profile lies beside that directory, outside
// what the steps may write. At most two verifications run at once; further requests wait in order.
// If sandbox-exec is missing or refuses its profile, or the sandbox sweep cannot find a process
// left in the sandbox, nothing runs: listings are unverified for want of a toolchain, and the
// service log says why.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants, realpathSync } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { entryExists, isNotFound } from "../library/files.js";
import type { Log } from "../transport.js";
import {
  planSteps,
  resolveLanguage,
  TYPESCRIPT_SYNTAX_SCRIPT,
  TYPESCRIPT_SYNTAX_SCRIPT_FILE,
  type LanguageSpec,
  type PlannedStep,
  type VerificationLevel,
} from "./languages.js";
import { buildProfile } from "./profile.js";
import {
  COMPILE_LIMITS,
  RUN_LIMITS,
  runSandboxed,
  SANDBOX_EXEC,
  type StepLimit,
  type StepLimits,
  type StepResult,
} from "./runner.js";
import { newSweepMarker, type SandboxSweep } from "./sweep.js";
import { PathScrubber, trimText } from "./text.js";
import {
  createWindowsWorkspace,
  IsolationUnavailable,
  ownsWindowsWorkspace,
  WindowsSandbox,
} from "./windows.js";
import {
  defaultSearchPath,
  ToolchainCatalog,
  type Toolchain,
  type ToolchainKind,
  type ToolchainCatalogOptions,
} from "./toolchains.js";
import type { Verification } from "@margent/document";

export type SettledVerification = Exclude<Verification, { state: "pending" }>;

export interface VerifyRequest {
  /** The listing's language as the listing or the model names it, such as "rs" or "Rust". */
  readonly language: string;
  readonly code: string;
  /** Whether the listing is a complete program that can run as it stands. */
  readonly runnable: boolean;
  readonly signal?: AbortSignal | undefined;
  /**
   * Called when the verification ends with its workspace, which holds the code, still on disk
   * because it could not be removed. The verifier keeps trying to remove it.
   */
  readonly onWorkspaceKept?: (() => void) | undefined;
  /** Called when a later attempt removed a workspace for which `onWorkspaceKept` was called. */
  readonly onKeptWorkspaceRemoved?: (() => void) | undefined;
}

/**
 * The outcome of a verification. It holds no output of a program's run: a program that runs can
 * read the arguments and environment of the reader's other processes, which the sandbox cannot
 * hide, so whatever it prints stays in the verifier. Diagnostics of syntax checks and compilation
 * are the toolchain's output about the listing.
 */
export interface VerifyResult {
  readonly verification: SettledVerification;
}

export interface VerifierOptions {
  readonly log: Log;
  /** The Node.js binary that runs JavaScript and the TypeScript compiler; the service's own by default. */
  readonly node?: string | undefined;
  /** The folder that contains the TypeScript compiler's `lib/`; without it TypeScript has no toolchain. */
  readonly typeScriptCompiler?: string | undefined;
  /** Directories searched for python3, rustc, and go; PATH and the usual locations by default. */
  readonly searchPath?: readonly string[] | undefined;
  /** The sandbox-exec binary; /usr/bin/sandbox-exec by default. */
  readonly sandboxExec?: string | undefined;
  /**
   * The sandbox sweep helper (`margent-sandbox-sweep`), which ends the processes that outlive a
   * step. Without it nothing runs and listings stay unverified.
   */
  readonly sandboxSweep: string | undefined;
  /** Native LPAC supervisor beside the installed Windows service. Never run a tool without it. */
  readonly windowsSandbox?: string | undefined;
  /**
   * Folders that no toolchain directory may contain, such as the library and the installation's
   * data folder. The home directory is always one.
   */
  readonly protectedFolders?: readonly string[] | undefined;
}

/** At most this many verifications run at once. */
export const CONCURRENT_VERIFICATIONS = 2;

/**
 * The folder in the temporary directory that holds the verification workspaces. Each workspace is
 * named by the process ID of the service that created it, a hyphen, and six letters or digits, so
 * that a later service recognizes the workspaces of a service that ended without removing them.
 */
export const WORKSPACE_FOLDER = "margent-verify";
const WORKSPACE_NAME = /^([1-9]\d{0,9})-[A-Za-z0-9]{6}$/u;
/** The largest process ID that macOS hands out is far below this bound. */
const PID_LIMIT = 2 ** 31 - 1;

const STEP_NAMES: Readonly<Record<VerificationLevel, string>> = {
  syntax: "The syntax check",
  compile: "The compilation",
  run: "The program",
};

export class Verifier {
  readonly #log: Log;
  readonly #sandboxExec: string;
  readonly #sandboxSweep: string | undefined;
  readonly #home: string;
  readonly #protectedFolders: readonly string[];
  readonly #toolchains: ToolchainCatalog;
  readonly #windowsHelper: string | undefined;
  readonly #catalog: ToolchainCatalogOptions;
  readonly #slots = new Slots(CONCURRENT_VERIFICATIONS);
  readonly #logged = new Set<ToolchainKind>();
  /** Workspaces of this service that could not be removed, tried again after each verification. */
  readonly #keptWorkspaces = new Map<string, (() => void) | undefined>();
  #sandbox: Promise<string | undefined> | undefined;
  /** Why the last probe failed, for the log. */
  #sandboxProblem: string | undefined;

  constructor(options: VerifierOptions) {
    this.#log = options.log;
    this.#sandboxExec = options.sandboxExec ?? SANDBOX_EXEC;
    this.#sandboxSweep = options.sandboxSweep;
    this.#home = realpathSync(homedir());
    this.#protectedFolders = (options.protectedFolders ?? []).map((folder) => {
      try {
        return realpathSync(folder);
      } catch {
        return folder;
      }
    });
    this.#windowsHelper = process.platform === "win32" ? options.windowsSandbox : undefined;
    const toolPath = process.env["MARGENT_TOOL_PATH"] ?? process.env["PATH"] ?? "";
    this.#catalog = {
      node: options.node ?? process.execPath,
      typeScriptCompiler: options.typeScriptCompiler,
      searchPath:
        options.searchPath ??
        (this.#windowsHelper
          ? toolPath.split(delimiter)
          : defaultSearchPath(process.env["PATH"], this.#home)),
    };
    this.#toolchains = new ToolchainCatalog(this.#catalog);
  }

  /**
   * Verifies a listing and answers its outcome.
   *
   * @throws the signal's reason when the request's signal is aborted before the outcome is known
   * @throws Error when a step's processes cannot be sampled or ended
   */
  async verify(request: VerifyRequest): Promise<VerifyResult> {
    const language = resolveLanguage(request.language);
    if (language === undefined) {
      return unverified("noChecker");
    }
    const release = await this.#slots.acquire(request.signal);
    try {
      return await this.#verify(language, request);
    } finally {
      release();
      await this.#retryKeptWorkspaces();
    }
  }

  async #verify(language: LanguageSpec, request: VerifyRequest): Promise<VerifyResult> {
    if (!this.#windowsHelper && !(await this.#sandboxAvailable())) {
      return unverified("noToolchain");
    }

    let workspace: Workspace | undefined;
    try {
      workspace = await createWorkspace(this.#windowsHelper);
      const { temporaryDirectory, profile, marker } = workspace;
      const windows = this.#windowsHelper
        ? new WindowsSandbox(this.#windowsHelper, workspace.root, request.signal)
        : undefined;
      const toolchain = windows
        ? await windows.prepare(language.toolchain, this.#catalog, [
            this.#home,
            ...this.#protectedFolders,
          ])
        : await this.#toolchain(language.toolchain);
      if (toolchain === undefined) return unverified("noToolchain");
      const scrubber = new PathScrubber(windows ? workspace.root : temporaryDirectory, this.#home);
      request.signal?.throwIfAborted();
      await writeFile(join(temporaryDirectory, language.sourceFile), request.code);
      if (toolchain.kind === "typescript") {
        await writeFile(
          join(temporaryDirectory, TYPESCRIPT_SYNTAX_SCRIPT_FILE),
          TYPESCRIPT_SYNTAX_SCRIPT,
        );
      }
      if (toolchain.kind === "go") {
        await mkdir(join(temporaryDirectory, "go-tmp"));
      }
      if (!windows) {
        await writeFile(
          profile,
          buildProfile({
            temporaryDirectory,
            roots: toolchain.roots,
            links: toolchain.links,
            marker,
          }),
        );
      }

      let passed: VerificationLevel = "syntax";
      let first = true;
      for (const step of planSteps(toolchain, request.runnable, temporaryDirectory)) {
        const result = windows
          ? await windows.run(step, limitsOf(step))
          : await runSandboxed({
              sandboxExec: this.#sandboxExec,
              executable: step.executable,
              args: step.args,
              cwd: temporaryDirectory,
              env: environment(toolchain, temporaryDirectory),
              profile,
              sweep: this.#sweep(marker),
              limits: limitsOf(step),
              signal: request.signal,
            });
        if (result.termination.kind === "aborted") {
          request.signal?.throwIfAborted();
          throw new Error("A verification step was aborted without an aborted signal.");
        }
        // Every step of a verification runs under the same profile, so only the first can find
        // it refused. A later step's stderr is the listing's own and may imitate a refusal. The
        // log never carries a step's output.
        if (!windows && first && isSandboxRefusal(result)) {
          this.#log(
            `verification sandbox refused the profile for ${toolchain.kind} (sandbox-exec ${describeTermination(result)})`,
          );
          return unverified("noToolchain");
        }
        first = false;
        const outcome = judge(step, result, toolchain, language, scrubber);
        if (outcome !== undefined) {
          return { verification: outcome };
        }
        passed = step.level;
      }
      return {
        verification: { state: "verified", level: passed, toolchain: toolchain.name },
      };
    } catch (error) {
      if (!(error instanceof IsolationUnavailable)) throw error;
      this.#log(`Windows verification unavailable for ${language.toolchain}: ${error.message}`);
      return unverified("noToolchain");
    } finally {
      if (workspace && !(await this.#removeWorkspace(workspace.root))) {
        this.#keptWorkspaces.set(workspace.root, request.onKeptWorkspaceRemoved);
        request.onWorkspaceKept?.();
      }
    }
  }

  async #toolchain(kind: ToolchainKind): Promise<Toolchain | undefined> {
    const detection = await this.#toolchains.detect(kind);
    // A toolchain installed directly in ~/bin or ~/lib, or one whose installation directory holds
    // the library or the data folder, would make them readable roots of the profile, so such a
    // toolchain is not used.
    const protectedFolders = [this.#home, ...this.#protectedFolders];
    const covering = detection.found
      ? detection.toolchain.roots.find((root) =>
          protectedFolders.some((folder) => covers(root, folder)),
        )
      : undefined;
    if (!this.#logged.has(kind)) {
      this.#logged.add(kind);
      this.#log(
        !detection.found
          ? `verification toolchain for ${kind} not available: ${detection.reason}`
          : covering !== undefined
            ? `verification toolchain for ${kind} not used: its installation directory ${covering} contains the home directory, the library, or the data folder`
            : `verification toolchain for ${kind}: ${detection.toolchain.name}`,
      );
    }
    return detection.found && covering === undefined ? detection.toolchain : undefined;
  }

  /**
   * Whether sandbox-exec applies a profile here, checked with a program that does nothing. Only a
   * success is remembered: a probe also fails while the computer briefly runs too many processes,
   * so the next verification probes again. The log names a reason once until it changes.
   */
  async #sandboxAvailable(): Promise<boolean> {
    const probe = (this.#sandbox ??= this.#probeSandbox());
    const problem = await probe;
    if (problem !== undefined && this.#sandbox === probe) {
      this.#sandbox = undefined;
      if (problem !== this.#sandboxProblem)
        this.#log(`verification sandbox unavailable, listings stay unverified: ${problem}`);
    }
    this.#sandboxProblem = problem;
    return problem === undefined;
  }

  /** Answers why the sandbox cannot be used, or undefined when it works. */
  async #probeSandbox(): Promise<string | undefined> {
    try {
      await access(this.#sandboxExec, constants.X_OK);
    } catch {
      return `${this.#sandboxExec} is missing or not executable`;
    }
    if (this.#sandboxSweep === undefined) {
      return "the sandbox sweep helper is not installed";
    }
    try {
      await access(this.#sandboxSweep, constants.X_OK);
    } catch {
      return `${this.#sandboxSweep} is missing or not executable`;
    }
    const workspace = await createWorkspace();
    try {
      const { temporaryDirectory, profile, marker } = workspace;
      await writeFile(profile, buildProfile({ temporaryDirectory, roots: [], links: [], marker }));
      // A shell that leaves a sleeping process behind, which the sweep must find and end.
      const result = await runSandboxed({
        sandboxExec: this.#sandboxExec,
        executable: "/bin/sh",
        args: ["-c", "/bin/sleep 60 & exit 0"],
        cwd: temporaryDirectory,
        env: { PATH: "/usr/bin:/bin", HOME: temporaryDirectory, TMPDIR: `${temporaryDirectory}/` },
        profile,
        sweep: this.#sweep(marker),
        limits: COMPILE_LIMITS,
      });
      if (result.termination.kind !== "exited" || result.termination.code !== 0) {
        const scrubber = new PathScrubber(temporaryDirectory, this.#home);
        return (
          firstLine(scrubber.scrub(result.stderr)) ||
          `a program that starts a process ${describeTermination(result)}`
        );
      }
      if (result.sweptProcesses === 0) {
        return "the sandbox sweep found no process left in the sandbox";
      }
      return undefined;
    } catch (error) {
      return `${this.#sandboxExec} could not run (${error instanceof Error ? error.message : String(error)})`;
    } finally {
      if (!(await this.#removeWorkspace(workspace.root)))
        this.#keptWorkspaces.set(workspace.root, undefined);
    }
  }

  #sweep(marker: string): SandboxSweep {
    if (this.#sandboxSweep === undefined) {
      throw new Error("A verification ran without the sandbox sweep helper.");
    }
    return { helper: this.#sandboxSweep, marker };
  }

  /**
   * Removes the workspaces that a service which is no longer running left in the workspace
   * folder, such as one ended during a verification. A workspace can hold a listing's code. Only
   * an entry that is a directory, whose name has exactly the form the verifier gives it, and whose
   * process is confirmed to be gone is removed. An entry that cannot be removed is logged, and the
   * sweep goes on.
   */
  async removeAbandonedWorkspaces(): Promise<void> {
    if (process.platform !== "darwin" && this.#windowsHelper === undefined) return;
    const folder = await workspaceFolder({ create: false });
    if (folder === undefined) return;
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const owner = WORKSPACE_NAME.exec(entry.name)?.[1];
      if (owner === undefined || !entry.isDirectory()) continue;
      const pid = Number(owner);
      if (pid > PID_LIMIT || !hasEnded(pid)) continue;
      const root = join(folder, entry.name);
      if (this.#windowsHelper && !(await ownsWindowsWorkspace(this.#windowsHelper, root))) continue;
      await this.#removeWorkspace(root);
    }
  }

  /** Tries again to remove the workspaces of this service that could not be removed. */
  async #retryKeptWorkspaces(): Promise<void> {
    for (const [root, removed] of this.#keptWorkspaces) {
      if (!(await this.#removeWorkspace(root))) continue;
      // Retries that run at once may both remove a workspace; only the one that ends its pending
      // entry reports it.
      if (this.#keptWorkspaces.delete(root)) removed?.();
    }
  }

  /**
   * Removes a workspace without following the symbolic links in it, and answers whether it is
   * confirmed to be gone. A failure is logged.
   */
  async #removeWorkspace(root: string): Promise<boolean> {
    const unconfirmed = (error: unknown): false => {
      this.#log(
        `verification workspace ${root} could not be removed (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`,
      );
      return false;
    };
    // Only the absence of the workspace at the path it was created at confirms its removal.
    try {
      if (!(await entryExists(root))) return true;
    } catch (error) {
      return unconfirmed(error);
    }
    try {
      // Nothing is deleted unless the workspace lies in the verifier's own folder and has a
      // workspace's name. A failure to look the folder up leaves the removal unconfirmed.
      const folder = await workspaceFolder({ create: false });
      if (
        folder === undefined ||
        dirname(root) !== folder ||
        !WORKSPACE_NAME.test(basename(root))
      ) {
        throw Object.assign(new Error("not a verification workspace"), { code: "EINVAL" });
      }
      const entry = await lstat(root);
      if (!entry.isDirectory()) {
        throw Object.assign(new Error("not a directory"), { code: "ENOTDIR" });
      }
      try {
        await rm(root, { recursive: true, force: true, maxRetries: this.#windowsHelper ? 3 : 0 });
      } catch (error) {
        if (this.#windowsHelper) throw error;
        // A step may have left directories without write or search permission, or a tree deeper
        // than a path can name. The system tools walk the tree without building whole paths and
        // without following symbolic links, which may point anywhere. No process of the
        // verification is left to change the tree while they walk it.
        await execFileAsync("/bin/chmod", ["-R", "u+rwx", root]).catch(() => undefined);
        await execFileAsync("/bin/rm", ["-rf", root]);
      }
      if (await entryExists(root)) {
        throw Object.assign(new Error("still present"), { code: "EEXIST" });
      }
      return true;
    } catch (error) {
      return unconfirmed(error);
    }
  }
}

const execFileAsync = promisify(execFile);

/**
 * Whether the process with this ID is confirmed to have ended. Any answer other than that no such
 * process exists, such as a process of another user that may not be signaled, counts as running.
 */
function hasEnded(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * The folder of the verification workspaces, created when `create` is set. It must be a directory
 * of this user, not a link, so that nothing else's files are taken for workspaces. Answers
 * undefined when it does not exist and is not to be created.
 *
 * @throws Error when the entry at its path is not such a directory
 */
async function workspaceFolder(options: { readonly create: boolean }): Promise<string | undefined> {
  const folder = join(await realpath(tmpdir()), WORKSPACE_FOLDER);
  if (options.create) {
    await mkdir(folder, { mode: 0o700 }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
  }
  let entry;
  try {
    entry = await lstat(folder);
  } catch (error) {
    if (!options.create && isNotFound(error)) return undefined;
    throw error;
  }
  // On Windows the supervisor verifies ownership and rejects reparse points before setup.
  if (!entry.isDirectory() || (process.platform !== "win32" && entry.uid !== process.getuid?.())) {
    throw new Error(
      `${folder} is not a folder of this user, so it holds no verification workspace.`,
    );
  }
  return folder;
}

interface Workspace {
  /** The directory that holds the profile and the temporary directory. */
  readonly root: string;
  /** The steps' working directory and the only place they may write. */
  readonly temporaryDirectory: string;
  readonly profile: string;
  /** The Mach service name that identifies the verification's processes to the sweep. */
  readonly marker: string;
}

async function createWorkspace(windowsHelper?: string): Promise<Workspace> {
  const prefix = `${String(process.pid)}-`;
  let root: string;
  if (windowsHelper) {
    root = join(
      await realpath(tmpdir()),
      WORKSPACE_FOLDER,
      prefix + randomBytes(3).toString("hex"),
    );
    await createWindowsWorkspace(windowsHelper, root);
  } else {
    const folder = await workspaceFolder({ create: true });
    if (folder === undefined) throw new Error("The verification workspace folder was not created.");
    root = await mkdtemp(join(folder, prefix));
  }
  const temporaryDirectory = join(root, "work");
  if (!windowsHelper) await mkdir(temporaryDirectory);
  return { root, temporaryDirectory, profile: join(root, "profile.sb"), marker: newSweepMarker() };
}

function environment(toolchain: Toolchain, temporaryDirectory: string): Record<string, string> {
  return {
    ...toolchain.env,
    PATH: [...toolchain.pathDirs, "/usr/bin", "/bin"].join(":"),
    HOME: temporaryDirectory,
    TMPDIR: `${temporaryDirectory}/`,
    LANG: "en_US.UTF-8",
    ...(toolchain.kind === "go"
      ? {
          GOCACHE: join(temporaryDirectory, "go-cache"),
          GOPATH: join(temporaryDirectory, "go-path"),
          GOTMPDIR: join(temporaryDirectory, "go-tmp"),
        }
      : {}),
  };
}

function limitsOf(step: PlannedStep): StepLimits {
  return step.level === "run" ? RUN_LIMITS : COMPILE_LIMITS;
}

/** The outcome of a step that did not pass, or undefined when it passed. */
function judge(
  step: PlannedStep,
  result: StepResult,
  toolchain: Toolchain,
  language: LanguageSpec,
  scrubber: PathScrubber,
): SettledVerification | undefined {
  const { termination } = result;
  if (termination.kind === "exited" && termination.code === 0) {
    return undefined;
  }
  const failed = (diagnostic: string): SettledVerification => ({
    state: "failed",
    level: step.level,
    toolchain: toolchain.name,
    diagnostic: trimText(scrubber.scrub(diagnostic.trim())),
  });
  // A run's output is never part of a diagnostic; only how the run ended is.
  if (step.level === "run") {
    if (termination.kind === "limit") return failed(limitMessage(step, termination.limit));
    if (language.missingPackage?.test(result.stderr) === true) {
      return unverified("packages").verification;
    }
    // Only whether the run ended normally is recorded, so the exit status carries nothing the
    // program chose.
    return failed(
      termination.kind === "signaled"
        ? `${STEP_NAMES.run} was ended by a signal.`
        : `${STEP_NAMES.run} exited with a nonzero status.`,
    );
  }
  if (termination.kind === "limit") {
    return failed(joinParts(limitMessage(step, termination.limit), result.stderr));
  }
  const output = joinParts(result.stdout, result.stderr);
  if (language.missingPackage?.test(output) === true) {
    return unverified("packages", trimText(scrubber.scrub(output.trim()))).verification;
  }
  return failed(
    output.trim() === "" ? `${STEP_NAMES[step.level]} ${describeTermination(result)}.` : output,
  );
}

function limitMessage(step: PlannedStep, limit: StepLimit): string {
  const limits = limitsOf(step);
  switch (limit) {
    case "time":
      return `${STEP_NAMES[step.level]} was ended at the time limit of ${String(limits.timeMs / 1000)} s.`;
    case "output":
      return `${STEP_NAMES[step.level]} was ended because its output exceeded the limit of ${String(limits.outputBytes / 1024)} KiB.`;
    case "memory":
      return `${STEP_NAMES[step.level]} was ended because its memory use exceeded the limit of ${String(limits.memoryBytes / 1024 ** 3)} GiB.`;
    case "writes":
      return `${STEP_NAMES[step.level]} was ended because its writes exceeded the limit of ${String(limits.fileBytes / 1024 ** 2)} MiB.`;
  }
}

function describeTermination(result: StepResult): string {
  const { termination } = result;
  switch (termination.kind) {
    case "exited":
      return `exited with status ${String(termination.code)}`;
    case "signaled":
      return `was ended by ${termination.signal}`;
    case "limit":
      return `was ended at its ${termination.limit} limit`;
    case "aborted":
      return "was aborted";
  }
}

/** sandbox-exec itself failed, because it could not parse or apply the profile. */
function isSandboxRefusal(result: StepResult): boolean {
  return (
    result.termination.kind === "exited" &&
    result.termination.code !== 0 &&
    result.stderr.startsWith("sandbox-exec:")
  );
}

function unverified(
  reason: "noToolchain" | "noChecker" | "packages",
  diagnostic?: string,
): VerifyResult {
  return {
    verification:
      diagnostic === undefined
        ? { state: "unverified", reason }
        : { state: "unverified", reason, diagnostic },
  };
}

function joinParts(...parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n");
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0]?.trim() ?? "";
}

/** A first-come, first-served limit on how many verifications run at once. */
class Slots {
  #free: number;
  readonly #waiting: (() => void)[] = [];

  constructor(count: number) {
    this.#free = count;
  }

  /**
   * Waits for a free slot and answers the function that frees it again.
   *
   * @throws the signal's reason when the signal is aborted before a slot is free
   */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.#free > 0) {
      this.#free -= 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const grant = (): void => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = (): void => {
          this.#waiting.splice(this.#waiting.indexOf(grant), 1);
          reject(signal?.reason as Error);
        };
        this.#waiting.push(grant);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.#waiting.shift();
      if (next === undefined) {
        this.#free += 1;
      } else {
        next();
      }
    };
  }
}

/** Whether the directory `root` is `path` or one of its ancestors. */
export function covers(root: string, path: string): boolean {
  return root === "/" || root === path || path.startsWith(`${root}/`);
}
