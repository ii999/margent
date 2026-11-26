// Detection of the toolchains that verify code listings, and of what each one needs inside the
// sandbox: its installation directories, the symbolic links on the way to them, the directories
// for PATH, and its environment variables.
//
// Detection runs outside the sandbox, once per toolchain and catalog; the service keeps one
// catalog for its run. Xcode tools are resolved with `xcrun --find` and executed directly, with
// SDKROOT from `xcrun --show-sdk-path`, because xcrun does not work inside the sandbox: it writes
// a cache in the per-user temporary directory and may start xcodebuild.

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, readFile, readlink, realpath } from "node:fs/promises";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type ToolchainKind =
  "javascript" | "typescript" | "python" | "rust" | "go" | "c" | "cpp" | "swift" | "shell";

interface ToolchainAccess {
  /** Name and version recorded with a verification, such as "rustc 1.99.1 (2b3c5f0e9 2026-10-28)". */
  readonly name: string;
  /** Canonical directories the sandbox allows for reading and execution. */
  readonly roots: readonly string[];
  /** Symbolic links followed on the way from the executables and their libraries to the roots. */
  readonly links: readonly string[];
  /** Directories put in front of `/usr/bin:/bin` on PATH. */
  readonly pathDirs: readonly string[];
  /** Variables added to the fixed environment. */
  readonly env: Readonly<Record<string, string>>;
}

export type Toolchain = ToolchainAccess &
  (
    | { readonly kind: "typescript"; readonly node: string; readonly compiler: string }
    | { readonly kind: "go"; readonly go: string; readonly gofmt: string }
    | {
        readonly kind: Exclude<ToolchainKind, "typescript" | "go">;
        readonly executable: string;
      }
  );

export type Detection =
  | { readonly found: true; readonly toolchain: Toolchain }
  | { readonly found: false; readonly reason: string };

export interface ToolchainCatalogOptions {
  /** The Node.js binary that runs JavaScript and the TypeScript compiler. */
  readonly node: string;
  /** The folder that contains the TypeScript compiler's `lib/`; TypeScript is absent without it. */
  readonly typeScriptCompiler?: string | undefined;
  /** Directories searched for python3, rustc, and go, in order. */
  readonly searchPath: readonly string[];
}

const COMMAND_TIMEOUT_MS = 15_000;

export class ToolchainCatalog {
  readonly #options: ToolchainCatalogOptions;
  readonly #detections = new Map<ToolchainKind, Promise<Detection>>();
  #xcode: Promise<Xcode> | undefined;

  constructor(options: ToolchainCatalogOptions) {
    this.#options = options;
  }

  /** The toolchain of a kind, detected on the first request and remembered afterwards. */
  detect(kind: ToolchainKind): Promise<Detection> {
    let detection = this.#detections.get(kind);
    if (detection === undefined) {
      detection = this.#detect(kind).then(
        (toolchain): Detection => ({ found: true, toolchain }),
        (error: unknown): Detection => ({
          found: false,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      this.#detections.set(kind, detection);
    }
    return detection;
  }

  async #detect(kind: ToolchainKind): Promise<Toolchain> {
    switch (kind) {
      case "javascript":
        return { kind, executable: this.#options.node, ...(await this.#node()) };
      case "typescript":
        return this.#typeScript();
      case "python":
        return this.#python();
      case "rust":
        return this.#rust();
      case "go":
        return this.#go();
      case "c":
        return { kind, ...(await this.#xcodeTool("clang", firstLine)) };
      case "cpp":
        return { kind, ...(await this.#xcodeTool("clang++", firstLine)) };
      case "swift":
        return {
          kind,
          ...(await this.#xcodeTool("swiftc", (output) => lineContaining(output, "Swift version"))),
        };
      case "shell":
        return {
          kind,
          executable: "/bin/sh",
          name: firstLine(await run("/bin/sh", ["--version"])),
          roots: [],
          links: [],
          pathDirs: [],
          env: {},
        };
    }
  }

  async #node(): Promise<ToolchainAccess> {
    const node = this.#options.node;
    const access = await binaryAccess(node);
    return {
      name: `Node.js ${await run(node, ["--version"])}`,
      ...access,
      pathDirs: [dirname(node)],
      env: {},
    };
  }

  async #typeScript(): Promise<Toolchain> {
    const given = this.#options.typeScriptCompiler;
    if (given === undefined) {
      throw new Error("no TypeScript compiler directory was given");
    }
    const compiler = await realpath(given);
    await access(join(compiler, "lib", "typescript.js"), constants.R_OK);
    await access(join(compiler, "lib", "tsc.js"), constants.R_OK);
    const manifest = JSON.parse(await readFile(join(compiler, "package.json"), "utf8")) as {
      version?: unknown;
    };
    const version = typeof manifest.version === "string" ? manifest.version : "unknown version";
    const node = await this.#node();
    return {
      kind: "typescript",
      node: this.#options.node,
      compiler,
      name: `TypeScript ${version}`,
      roots: [...node.roots, compiler],
      links: [...node.links, ...(await symlinksOn(given))],
      pathDirs: node.pathDirs,
      env: {},
    };
  }

  async #python(): Promise<Toolchain> {
    const found = await this.#which("python3");
    // /usr/bin/python3 is an xcrun shim for the Python of the Command Line Tools or Xcode.
    const xcode = found === "/usr/bin/python3" ? await this.#activeXcode() : undefined;
    const executable = xcode === undefined ? found : await xcrunFind("python3");
    const [prefix, basePrefix] = JSON.parse(
      await run(executable, [
        "-I",
        "-c",
        "import sys, json; print(json.dumps([sys.prefix, sys.base_prefix]))",
      ]),
    ) as [string, string];
    const binary = await binaryAccess(executable);
    const access: ToolchainAccess = {
      name: await run(executable, ["--version"]),
      // A virtual environment lives apart from the interpreter it was made from.
      roots: [...binary.roots, await realpath(prefix), await realpath(basePrefix)],
      links: binary.links,
      pathDirs: [dirname(executable)],
      env: { PYTHONDONTWRITEBYTECODE: "1" },
    };
    return {
      kind: "python",
      executable,
      ...(xcode === undefined ? access : withXcode(access, xcode)),
    };
  }

  async #rust(): Promise<Toolchain> {
    const found = await this.#which("rustc");
    const sysroot = await realpath(await run(found, ["--print", "sysroot"]));
    // A rustup proxy reads its settings from the home directory; the sysroot's own rustc does not.
    const own = join(sysroot, "bin", "rustc");
    const executable = (await isExecutable(own)) ? own : found;
    const binary = await binaryAccess(executable);
    const access: ToolchainAccess = {
      name: await run(executable, ["--version"]),
      roots: [...binary.roots, sysroot],
      links: binary.links,
      pathDirs: [dirname(executable)],
      env: {},
    };
    // rustc links with the cc on PATH, which is Xcode's clang.
    return { kind: "rust", executable, ...withXcode(access, await this.#activeXcode()) };
  }

  async #go(): Promise<Toolchain> {
    const found = await this.#which("go");
    const goroot = await realpath(await run(found, ["env", "GOROOT"]));
    const go = join(goroot, "bin", "go");
    const gofmt = join(goroot, "bin", "gofmt");
    for (const tool of [go, gofmt]) {
      if (!(await isExecutable(tool))) {
        throw new Error(`${tool} is missing from the Go installation`);
      }
    }
    const binary = await binaryAccess(go);
    const version = await run(go, ["version"]);
    const access: ToolchainAccess = {
      name: /\bgo\d+(?:\.\d+)*\S*/u.exec(version)?.[0] ?? version,
      roots: [...binary.roots, goroot],
      links: [...binary.links, ...(await symlinksOn(found))],
      pathDirs: [dirname(go)],
      env: {
        GOTOOLCHAIN: "local",
        GOPROXY: "off",
        GOFLAGS: "-mod=mod",
        GOTELEMETRY: "off",
      },
    };
    // cgo compiles and links with Xcode's clang.
    return { kind: "go", go, gofmt, ...withXcode(access, await this.#activeXcode()) };
  }

  async #xcodeTool(
    tool: string,
    version: (output: string) => string,
  ): Promise<ToolchainAccess & { readonly executable: string }> {
    const xcode = await this.#activeXcode();
    const executable = await xcrunFind(tool);
    const access: ToolchainAccess = {
      name: version(await run(executable, ["--version"])),
      roots: [],
      links: await symlinksOn(executable),
      pathDirs: [],
      env: {},
    };
    return { executable, ...withXcode(access, xcode) };
  }

  #activeXcode(): Promise<Xcode> {
    this.#xcode ??= activeXcode();
    return this.#xcode;
  }

  async #which(command: string): Promise<string> {
    for (const dir of this.#options.searchPath) {
      if (dir === "") {
        continue;
      }
      const candidate = join(dir, command);
      if (await isExecutable(candidate)) {
        return candidate;
      }
    }
    throw new Error(`${command} was not found on the search path`);
  }
}

interface Xcode {
  /** The .app bundle or Command Line Tools directory, which the toolchain reads as a whole. */
  readonly root: string;
  /** The bin directory of the active toolchain, which holds clang, cc, ld, and swiftc. */
  readonly binDir: string;
  readonly sdk: string;
}

async function activeXcode(): Promise<Xcode> {
  const developerDir = await realpath(await run("/usr/bin/xcode-select", ["-p"]));
  // Xcode reads its own Info.plist and version.plist above Contents/Developer.
  const bundle = /^(.*\.app)\/Contents\/Developer$/u.exec(developerDir)?.[1];
  return {
    root: bundle ?? developerDir,
    binDir: dirname(await xcrunFind("clang")),
    sdk: await run("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"]),
  };
}

function withXcode(access: ToolchainAccess, xcode: Xcode): ToolchainAccess {
  return {
    ...access,
    roots: [...access.roots, xcode.root],
    // The cc on PATH is the toolchain's clang, so linkers that rustc or go invoke avoid xcrun.
    pathDirs: [...access.pathDirs, xcode.binDir],
    env: { ...access.env, SDKROOT: xcode.sdk },
  };
}

async function xcrunFind(tool: string): Promise<string> {
  return run("/usr/bin/xcrun", ["--find", tool]);
}

const SYSTEM_LIBRARY_PREFIXES = ["/usr/lib/", "/System/"];

/**
 * The installation directory of an executable plus those of the non-system dynamic libraries it
 * loads, followed transitively. Rust from Homebrew, for example, loads libLLVM from the llvm
 * formula, which loads z3 and zstd.
 */
async function binaryAccess(
  executable: string,
): Promise<{ readonly roots: string[]; readonly links: string[] }> {
  const resolved = await realpath(executable);
  const roots = new Set<string>([installRootOf(resolved)]);
  const links = new Set(await symlinksOn(executable));
  const seen = new Set<string>();
  const queue = [resolved];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    for (const line of (await linkedLibraries(file)).split("\n").slice(1)) {
      const library = line.trim().split(" (")[0] ?? "";
      if (
        library === "" ||
        library.startsWith("@") ||
        SYSTEM_LIBRARY_PREFIXES.some((prefix) => library.startsWith(prefix))
      ) {
        continue;
      }
      let target: string;
      try {
        target = await realpath(library);
      } catch {
        // A library that does not exist cannot be loaded, so it needs no access.
        continue;
      }
      roots.add(installRootOf(target));
      for (const link of await symlinksOn(library)) {
        links.add(link);
      }
      queue.push(target);
    }
  }
  return { roots: [...roots], links: [...links] };
}

/**
 * The output of `otool -L` for a file. otool comes with the Command Line Tools; without them no
 * toolchain that links a non-system library is installed either, so the list is empty.
 */
async function linkedLibraries(file: string): Promise<string> {
  try {
    return await run("/usr/bin/otool", ["-L", file]);
  } catch {
    return "";
  }
}

/**
 * The installation directory that contains a resolved file: the keg directory for Homebrew
 * formulae (/opt/homebrew/Cellar/<name>/<version>), otherwise the parent of its bin or lib
 * directory, otherwise its directory.
 */
function installRootOf(file: string): string {
  const keg = /^(\/opt\/homebrew\/Cellar\/[^/]+\/[^/]+)\//u.exec(file)?.[1];
  if (keg !== undefined) {
    return keg;
  }
  const dir = dirname(file);
  return ["bin", "lib"].includes(basename(dir)) ? dirname(dir) : dir;
}

/** Every symbolic link met while resolving a path, including links inside link targets. */
async function symlinksOn(target: string, found = new Set<string>()): Promise<string[]> {
  let current = "/";
  for (const part of target.split("/").filter((segment) => segment !== "")) {
    const next = join(current, part);
    let isLink: boolean;
    try {
      isLink = (await lstat(next)).isSymbolicLink();
    } catch {
      break;
    }
    if (isLink) {
      if (!found.has(next)) {
        found.add(next);
        await symlinksOn(resolve(current, await readlink(next)), found);
      }
      current = await realpath(next);
    } else {
      current = next;
    }
  }
  return [...found];
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function run(file: string, args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(file, args, {
      encoding: "utf8",
      timeout: COMMAND_TIMEOUT_MS,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const detail =
      typeof stderr === "string" && stderr.trim() !== "" ? `: ${firstLine(stderr)}` : "";
    throw new Error(`${file} ${args.join(" ")} failed${detail}`, { cause: error });
  }
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0]?.trim() ?? "";
}

function lineContaining(text: string, fragment: string): string {
  return (
    text
      .split("\n")
      .find((line) => line.includes(fragment))
      ?.trim() ?? firstLine(text)
  );
}

/** The search path for toolchains: PATH, then the usual installation directories on macOS. */
export function defaultSearchPath(path: string | undefined, home: string): string[] {
  return [
    ...(path ?? "").split(delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/local/go/bin",
    join(home, ".cargo", "bin"),
  ];
}
