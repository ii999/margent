// The verifier of code listings: checks a listing with the reader's toolchain under the sandbox
// and answers its verification outcome.
//
// Each verification gets a new temporary directory, which holds the listing and everything its
// steps write and is removed afterwards. The sandbox profile lies beside that directory, outside
// what the steps may write. At most two verifications run at once; further requests wait in order.
// If sandbox-exec is missing or refuses its profile, nothing runs outside the sandbox: listings
// are unverified for want of a toolchain, and the service log says why.

import { execFile } from "node:child_process";
import { constants, realpathSync } from "node:fs";
import { access, chmod, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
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
import { PathScrubber, trimText } from "./text.js";
import {
  defaultSearchPath,
  ToolchainCatalog,
  type Toolchain,
  type ToolchainKind,
} from "./toolchains.js";
import type { Verification } from "@interleaf/document";

export type SettledVerification = Exclude<Verification, { state: "pending" }>;

export interface VerifyRequest {
  /** The listing's language as the listing or the model names it, such as "rs" or "Rust". */
  readonly language: string;
  readonly code: string;
  /** Whether the listing is a complete program that can run as it stands. */
  readonly runnable: boolean;
  readonly signal?: AbortSignal | undefined;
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
   * Folders that no toolchain directory may contain, such as the library and the installation's
   * data folder. The home directory is always one.
   */
  readonly protectedFolders?: readonly string[] | undefined;
}

/** At most this many verifications run at once. */
export const CONCURRENT_VERIFICATIONS = 2;

const WORKSPACE_PREFIX = "interleaf-verify-";

const STEP_NAMES: Readonly<Record<VerificationLevel, string>> = {
  syntax: "The syntax check",
  compile: "The compilation",
  run: "The program",
};

export class Verifier {
  readonly #log: Log;
  readonly #sandboxExec: string;
  readonly #home: string;
  readonly #protectedFolders: readonly string[];
  readonly #toolchains: ToolchainCatalog;
  readonly #slots = new Slots(CONCURRENT_VERIFICATIONS);
  readonly #logged = new Set<ToolchainKind>();
  #sandbox: Promise<boolean> | undefined;

  constructor(options: VerifierOptions) {
    this.#log = options.log;
    this.#sandboxExec = options.sandboxExec ?? SANDBOX_EXEC;
    this.#home = realpathSync(homedir());
    this.#protectedFolders = (options.protectedFolders ?? []).map((folder) => {
      try {
        return realpathSync(folder);
      } catch {
        return folder;
      }
    });
    this.#toolchains = new ToolchainCatalog({
      node: options.node ?? process.execPath,
      typeScriptCompiler: options.typeScriptCompiler,
      searchPath: options.searchPath ?? defaultSearchPath(process.env["PATH"], this.#home),
    });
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
    }
  }

  async #verify(language: LanguageSpec, request: VerifyRequest): Promise<VerifyResult> {
    if (!(await this.#sandboxAvailable())) {
      return unverified("noToolchain");
    }
    const toolchain = await this.#toolchain(language.toolchain);
    if (toolchain === undefined) {
      return unverified("noToolchain");
    }

    const workspace = await createWorkspace();
    try {
      const { temporaryDirectory, profile } = workspace;
      const scrubber = new PathScrubber(temporaryDirectory, this.#home);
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
      await writeFile(
        profile,
        buildProfile({ temporaryDirectory, roots: toolchain.roots, links: toolchain.links }),
      );
      const env = environment(toolchain, temporaryDirectory);

      let passed: VerificationLevel = "syntax";
      let first = true;
      for (const step of planSteps(toolchain, request.runnable, temporaryDirectory)) {
        const result = await runSandboxed({
          sandboxExec: this.#sandboxExec,
          executable: step.executable,
          args: step.args,
          cwd: temporaryDirectory,
          env,
          profile,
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
        if (first && isSandboxRefusal(result)) {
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
    } finally {
      await this.#removeWorkspace(workspace.root);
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

  /** Whether sandbox-exec applies a profile here, checked once with a program that does nothing. */
  #sandboxAvailable(): Promise<boolean> {
    this.#sandbox ??= this.#probeSandbox();
    return this.#sandbox;
  }

  async #probeSandbox(): Promise<boolean> {
    const unavailable = (reason: string): false => {
      this.#log(`verification sandbox unavailable, listings stay unverified: ${reason}`);
      return false;
    };
    try {
      await access(this.#sandboxExec, constants.X_OK);
    } catch {
      return unavailable(`${this.#sandboxExec} is missing or not executable`);
    }
    const workspace = await createWorkspace();
    try {
      const { temporaryDirectory, profile } = workspace;
      await writeFile(profile, buildProfile({ temporaryDirectory, roots: [], links: [] }));
      const result = await runSandboxed({
        sandboxExec: this.#sandboxExec,
        executable: "/usr/bin/true",
        args: [],
        cwd: temporaryDirectory,
        env: { PATH: "/usr/bin:/bin", HOME: temporaryDirectory, TMPDIR: `${temporaryDirectory}/` },
        profile,
        limits: COMPILE_LIMITS,
      });
      if (result.termination.kind === "exited" && result.termination.code === 0) {
        return true;
      }
      const scrubber = new PathScrubber(temporaryDirectory, this.#home);
      return unavailable(
        firstLine(scrubber.scrub(result.stderr)) ||
          `a program that does nothing ${describeTermination(result)}`,
      );
    } catch (error) {
      return unavailable(
        `${this.#sandboxExec} could not run (${error instanceof Error ? error.message : String(error)})`,
      );
    } finally {
      await this.#removeWorkspace(workspace.root);
    }
  }

  async #removeWorkspace(root: string): Promise<void> {
    const parent = await realpath(tmpdir());
    if (dirname(root) !== parent || !basename(root).startsWith(WORKSPACE_PREFIX)) {
      throw new Error(`Refusing to remove ${root}, which is not a verification workspace.`);
    }
    try {
      await rm(root, { recursive: true, force: true });
    } catch {
      // A step may have left directories without write or search permission, access control
      // entries that the profile now denies setting, or a tree deeper than a path can name, which
      // the system tools remove without building whole paths.
      try {
        await makeRemovable(root).catch(() => undefined);
        await execFileAsync("/bin/chmod", ["-R", "-N", root]).catch(() => undefined);
        await execFileAsync("/bin/chmod", ["-R", "u+rwx", root]).catch(() => undefined);
        await execFileAsync("/bin/rm", ["-rf", root]);
        await access(root).then(
          () => {
            throw Object.assign(new Error("still present"), { code: "EEXIST" });
          },
          () => undefined,
        );
      } catch (error) {
        this.#log(
          `verification workspace ${root} could not be removed (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`,
        );
      }
    }
  }
}

const execFileAsync = promisify(execFile);

interface Workspace {
  /** The directory that holds the profile and the temporary directory. */
  readonly root: string;
  /** The steps' working directory and the only place they may write. */
  readonly temporaryDirectory: string;
  readonly profile: string;
}

async function createWorkspace(): Promise<Workspace> {
  const root = await realpath(await mkdtemp(join(await realpath(tmpdir()), WORKSPACE_PREFIX)));
  const temporaryDirectory = join(root, "work");
  await mkdir(temporaryDirectory);
  return { root, temporaryDirectory, profile: join(root, "profile.sb") };
}

async function makeRemovable(dir: string): Promise<void> {
  await chmod(dir, 0o700);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      await makeRemovable(join(dir, entry.name));
    }
  }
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
