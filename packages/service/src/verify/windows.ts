// Windows uses the same language plans and diagnostics as macOS. This adapter can start only
// the installed supervisor, which starts each tool inside a new job and the listing's LPAC.
// The supervisor's stdin stays open as a lease. Cancellation or service exit closes the lease.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type { PlannedStep } from "./languages.js";
import type { StepLimits, StepResult, StepTermination } from "./runner.js";
import type { Toolchain, ToolchainCatalogOptions, ToolchainKind } from "./toolchains.js";
import { buildWindowsGo, IsolationUnavailable, stageWindowsTool } from "./windows-tools.js";
export { IsolationUnavailable };

const preservePaths = ["--preserve-symlinks", "--preserve-symlinks-main"];

function workspaceCommand(helper: string, root: string, command: "--create" | "--owns") {
  return promisify(execFile)(helper, [root, command], {
    cwd: dirname(helper),
    windowsHide: true,
    timeout: 5000,
  });
}

// Only a successful, exclusive creation gives the caller a workspace it may later remove.
export async function createWindowsWorkspace(helper: string, root: string): Promise<void> {
  try {
    await workspaceCommand(helper, root, "--create");
  } catch (error) {
    const reason = (error as { stderr?: string }).stderr?.trim() ?? "";
    throw new IsolationUnavailable(reason || "the private workspace could not be created");
  }
}

// Abandoned workspaces have no live supervisor. Recheck the parent and workspace
// ownership and reparse attributes before service-start cleanup touches them.
export async function ownsWindowsWorkspace(helper: string, root: string): Promise<boolean> {
  try {
    await workspaceCommand(helper, root, "--owns");
    return true;
  } catch {
    return false;
  }
}

export class WindowsSandbox {
  readonly #helper: string;
  readonly #root: string;
  readonly #id = randomUUID();
  readonly #signal: AbortSignal | undefined;
  readonly #tools: string;
  readonly #work: string;

  constructor(helper: string, root: string, signal?: AbortSignal) {
    this.#helper = helper;
    this.#root = root;
    this.#signal = signal;
    this.#tools = join(root, "tools");
    this.#work = join(root, "work");
  }

  async prepare(
    kind: ToolchainKind,
    options: ToolchainCatalogOptions,
    protectedFolders: readonly string[],
  ): Promise<Toolchain> {
    try {
      await this.#invoke([], 10000);
      this.#signal?.throwIfAborted();
      // Windows appends the package-specific suffix to LOCALAPPDATA for native temp files.
      await mkdir(join(this.#work, "Packages", "margent.verify." + this.#id, "AC", "Temp"), {
        recursive: true,
      });
      // Probe the tool without any listing in the workspace, under the same restrictions.
      if (kind !== "javascript" && kind !== "typescript") {
        return await stageWindowsTool(
          kind,
          this.#tools,
          options.searchPath,
          protectedFolders,
          (step, limits) => this.run(step, limits),
          this.#signal,
        );
      }
      const node = join(this.#tools, "node.exe");
      await copyFile(options.node, node);
      // Without a local package boundary Node walks up to directories outside the container.
      await writeFile(join(this.#work, "package.json"), "{}");
      const common = { roots: [this.#tools], links: [], pathDirs: [this.#tools], env: {} };
      if (kind === "javascript") {
        return { ...common, kind, executable: node, name: "Node.js " + process.version };
      }
      const given = options.typeScriptCompiler;
      if (!given) throw new IsolationUnavailable("TypeScript is not installed");
      const compiler = join(this.#tools, "typescript");
      await mkdir(join(compiler, "lib"), { recursive: true });
      const manifest = await readFile(join(given, "package.json"), "utf8");
      const { version } = JSON.parse(manifest) as { version?: unknown };
      const files = await readdir(join(given, "lib"));
      // The bundled tsc.js is a shim. A partially staged compiler must never turn a
      // valid example into a syntax or type error attributed to the reader's listing.
      const required = [
        "typescript.js",
        "tsc.js",
        "lib.es5.d.ts",
        "lib.es2023.d.ts",
        "lib.dom.d.ts",
      ];
      if (
        !required.every((file) => files.includes(file)) ||
        (!files.includes("_tsc.js") &&
          (await readFile(join(given, "lib", "tsc.js"), "utf8")).includes("./_tsc.js"))
      ) {
        throw new IsolationUnavailable("the TypeScript installation is incomplete");
      }
      await writeFile(join(compiler, "package.json"), manifest);
      for (const file of files) {
        if (/^(?:typescript\.js|_?tsc\.js|lib[.\w-]*\.d\.ts)$/u.test(file)) {
          this.#signal?.throwIfAborted();
          await copyFile(join(given, "lib", file), join(compiler, "lib", file));
        }
      }
      return {
        ...common,
        kind,
        node,
        compiler,
        name: "TypeScript " + (typeof version === "string" ? version : "unknown version"),
      };
    } catch (error) {
      this.#signal?.throwIfAborted();
      if (error instanceof IsolationUnavailable) throw error;
      throw new IsolationUnavailable("the private toolchain could not be prepared");
    }
  }

  async run(step: PlannedStep, limits: StepLimits): Promise<StepResult> {
    if (step.level === "compile" && step.executable === join(this.#tools, "go/bin/go.exe")) {
      return buildWindowsGo(step, limits, (command, bounds) => this.#step(command, bounds));
    }
    const result = await this.#step(step, limits);
    if (
      step.level !== "compile" ||
      basename(step.executable) !== "swift-frontend.exe" ||
      result.termination.kind !== "exited" ||
      result.termination.code !== 0
    )
      return result;
    // Use the frontend and linker directly. The interactive Swift driver also
    // tries to locate user configuration outside the toolchain.
    const lib = join(this.#tools, "swift/sdk/usr/lib/swift/windows/x86_64");
    const link = await this.#step(
      {
        level: "compile",
        executable: join(this.#tools, "msvc/link.exe"),
        args: [
          "/nologo",
          "/out:main.exe",
          "/subsystem:console",
          "/libpath:" + lib,
          join(lib, "swiftrt.obj"),
          "main.obj",
        ],
      },
      { ...limits, timeMs: Math.max(1, Math.floor(limits.timeMs - result.elapsedMs)) },
    );
    return {
      ...link,
      elapsedMs: result.elapsedMs + link.elapsedMs,
      sweptProcesses: result.sweptProcesses + link.sweptProcesses,
    };
  }

  async #step(step: PlannedStep, limits: StepLimits): Promise<StepResult> {
    const start = performance.now();
    const executable =
      step.executable === "./main" ? join(this.#work, "main.exe") : step.executable;
    let args = step.args.map((arg, i) =>
      arg === "main" && step.args[i - 1] === "-o" ? "main.exe" : arg,
    );
    if (executable === join(this.#tools, "node.exe")) args.unshift(...preservePaths);
    if (/^python3?\.exe$/iu.test(basename(executable))) args.unshift("-I", "-S");
    if (basename(executable) === "swift-frontend.exe" && args.includes("main.swift")) {
      const sdk = join(this.#tools, "swift/sdk");
      args = [
        step.level === "syntax" ? "-parse" : "-emit-object",
        "-sdk",
        sdk,
        "-resource-dir",
        join(sdk, "usr/lib/swift"),
        "-module-cache-path",
        join(this.#work, "module-cache"),
        ...(step.level === "compile" ? ["-o", "main.obj"] : []),
        "main.swift",
      ];
    }
    if (basename(executable) === "shfmt.exe" && args[0] === "-n")
      args = ["-ln", "posix", "-w", "main.sh"];
    if (basename(executable) === "cl.exe" && args.length > 0) {
      const cpp = args.includes("main.cpp");
      args = [
        "/nologo",
        "/utf-8",
        "/MT",
        ...(cpp ? ["/std:c++20", "/EHsc"] : ["/std:c17"]),
        step.level === "syntax" ? "/Zs" : "/Fe:main.exe",
        cpp ? "main.cpp" : "main.c",
      ];
    }
    const bytes = await this.#invoke(
      [
        String(limits.timeMs),
        String(limits.outputBytes),
        String(limits.memoryBytes),
        String(limits.processes),
        String(limits.fileBytes),
        executable,
        ...args,
      ],
      limits.timeMs + 8000,
    );
    const end = bytes.indexOf(10);
    const header = /^(exit|aborted|time|output|memory|writes) (\d+) (\d+) (\d+)$/u.exec(
      bytes.toString("ascii", 0, end),
    );
    if (!header || end < 0 || Number(header[4]) > bytes.length - end - 1)
      throw new IsolationUnavailable("invalid supervisor response");
    const code = Number(header[2]);
    const status = header[1];
    if (status === "exit" && [0xc0000135, 0xc0000142, 0xc000007b].includes(code)) {
      throw new IsolationUnavailable("the isolated tool could not load its runtime");
    }
    let termination: StepTermination;
    if (status === "exit") termination = { kind: "exited", code };
    else if (status === "aborted") termination = { kind: "aborted" };
    else if (status === "time" || status === "output" || status === "memory" || status === "writes")
      termination = { kind: "limit", limit: status };
    else throw new IsolationUnavailable("invalid supervisor status");
    const split = end + 1 + Number(header[4]);
    return {
      termination,
      stdout: bytes.toString("utf8", end + 1, split),
      stderr: bytes.toString("utf8", split),
      elapsedMs: performance.now() - start,
      sweptProcesses: Number(header[3]),
    };
  }

  async #invoke(args: string[], timeout: number): Promise<Buffer> {
    const signal = this.#signal;
    signal?.throwIfAborted();
    const child = spawn(this.#helper, [this.#root, this.#id, ...args], {
      // A previous step could have written a DLL in the scratch directory.
      cwd: dirname(this.#helper),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output: Buffer[] = [];
    let failure = "";
    child.stdout.on("data", (bytes: Buffer) => output.push(bytes));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      failure += chunk;
    });
    child.stdin.on("error", () => undefined);
    const timer = setTimeout(() => child.kill(), timeout);
    const abort = () => {
      child.stdin.end();
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const [code] = (await once(child, "close")) as [number | null];
      signal?.throwIfAborted();
      if (code !== 0) throw new IsolationUnavailable(failure.trim() || "the supervisor stopped");
      return Buffer.concat(output);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof IsolationUnavailable) throw error;
      throw new IsolationUnavailable("the supervisor is unavailable");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
}
