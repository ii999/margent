// Detects the toolchains installed on this computer and what each one needs
// inside the sandbox. Detection runs outside the sandbox.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface Toolchain {
  /** Language label used in the report. */
  readonly language: string;
  /** Command name looked up on PATH. */
  readonly command: string;
  /**
   * Path the sandboxed process executes. For Xcode tools this is the binary in
   * the active toolchain rather than the /usr/bin shim, so that xcrun does not
   * run inside the sandbox.
   */
  readonly executable: string;
  /** One-line version string. */
  readonly version: string;
  /** Canonical directories the sandbox must allow for reading and execution. */
  readonly roots: readonly string[];
  /**
   * Symbolic links passed on the way from the executable and its libraries to
   * the roots, such as /opt/homebrew/bin/rustc. Following a link needs its
   * metadata, so the profile lists each one.
   */
  readonly links: readonly string[];
  /** Directories put in front of PATH for the sandboxed process. */
  readonly pathDirs: readonly string[];
  /** Variables added to the environment of the sandboxed process. */
  readonly env: Readonly<Record<string, string>>;
}

export interface AbsentToolchain {
  readonly language: string;
  readonly command: string;
}

function run(file: string, args: readonly string[]): string {
  return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function which(command: string): string | undefined {
  for (const dir of (process.env["PATH"] ?? "").split(":")) {
    if (dir === "") continue;
    const candidate = path.join(dir, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Not in this directory.
    }
  }
  return undefined;
}

/** Every symbolic link met while resolving a path, including links inside link targets. */
function symlinksOn(target: string, found = new Set<string>()): Set<string> {
  let current = "/";
  for (const part of target.split("/").filter((p) => p !== "")) {
    const next = path.join(current, part);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(next);
    } catch {
      return found;
    }
    if (stat.isSymbolicLink()) {
      if (!found.has(next)) {
        found.add(next);
        symlinksOn(path.resolve(current, fs.readlinkSync(next)), found);
      }
      current = fs.realpathSync(next);
    } else {
      current = next;
    }
  }
  return found;
}

/**
 * Returns the installation directory that contains a resolved file: the keg
 * directory for Homebrew formulae (/opt/homebrew/Cellar/<name>/<version>),
 * otherwise the parent of its bin or lib directory.
 */
function installRootOf(resolved: string): string {
  const keg = /^(\/opt\/homebrew\/Cellar\/[^/]+\/[^/]+)\//.exec(resolved);
  const kegDir = keg?.[1];
  if (kegDir !== undefined) return kegDir;
  const dir = path.dirname(resolved);
  return ["bin", "lib"].includes(path.basename(dir)) ? path.dirname(dir) : dir;
}

interface Access {
  roots: string[];
  links: string[];
}

const SYSTEM_PREFIXES = ["/usr/lib/", "/System/"];

/**
 * The executable plus the non-system dynamic libraries it loads, followed
 * transitively. Rust from Homebrew, for example, loads libLLVM from the llvm
 * formula, which loads z3 and zstd.
 */
function binaryAccess(executable: string): Access {
  const roots = new Set<string>([installRootOf(fs.realpathSync(executable))]);
  const links = symlinksOn(executable);
  const seen = new Set<string>();
  const queue = [fs.realpathSync(executable)];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const line of run("/usr/bin/otool", ["-L", file]).split("\n").slice(1)) {
      const dep = line.trim().split(" (")[0] ?? "";
      if (dep === "" || dep.startsWith("@") || SYSTEM_PREFIXES.some((p) => dep.startsWith(p)))
        continue;
      if (!fs.existsSync(dep)) continue;
      const resolved = fs.realpathSync(dep);
      roots.add(installRootOf(resolved));
      symlinksOn(dep, links);
      queue.push(resolved);
    }
  }
  return { roots: [...roots], links: [...links] };
}

interface Xcode {
  /** The .app bundle (or Command Line Tools directory), which the toolchain reads as a whole. */
  readonly root: string;
  /** bin directory of the active toolchain, which holds clang, cc, ld, and swiftc. */
  readonly binDir: string;
  readonly sdk: string;
}

let xcode: Xcode | undefined;

/** The Xcode installation that the /usr/bin shims dispatch to. */
function activeXcode(): Xcode {
  if (xcode !== undefined) return xcode;
  const developerDir = fs.realpathSync(run("/usr/bin/xcode-select", ["-p"]));
  // Xcode reads its own Info.plist and version.plist above Contents/Developer.
  const bundle = /^(.*\.app)\/Contents\/Developer$/.exec(developerDir);
  xcode = {
    root: bundle?.[1] ?? developerDir,
    binDir: path.dirname(run("/usr/bin/xcrun", ["--find", "clang"])),
    sdk: run("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"]),
  };
  return xcode;
}

interface Detected {
  executable?: string;
  version: string;
  access: Access;
  pathDirs?: string[];
  env?: Record<string, string>;
}

function withXcode(detected: Detected): Detected {
  const xc = activeXcode();
  return {
    ...detected,
    access: { roots: [...detected.access.roots, xc.root], links: detected.access.links },
    // cc on PATH is the toolchain's clang, so linkers invoked by rustc or go
    // do not go through xcrun.
    pathDirs: [...(detected.pathDirs ?? []), xc.binDir],
    env: { ...detected.env, SDKROOT: xc.sdk },
  };
}

function xcodeTool(
  name: string,
  versionLine: (output: string) => string,
): (found: string) => Detected {
  return (found) => {
    const executable = path.join(activeXcode().binDir, name);
    return withXcode({
      executable,
      version: versionLine(run(found, ["--version"])),
      access: { roots: [], links: [...symlinksOn(executable)] },
    });
  };
}

interface Detector {
  readonly language: string;
  readonly command: string;
  readonly detect: (found: string) => Detected;
}

const DETECTORS: readonly Detector[] = [
  {
    language: "C",
    command: "clang",
    detect: xcodeTool("clang", (out) => out.split("\n")[0] ?? ""),
  },
  {
    language: "JavaScript",
    command: "node",
    detect: (exe) => ({ version: `node ${run(exe, ["--version"])}`, access: binaryAccess(exe) }),
  },
  {
    language: "Python",
    command: "python3",
    detect: (exe) => {
      const [prefix, basePrefix] = JSON.parse(
        run(exe, [
          "-I",
          "-c",
          "import sys, json; print(json.dumps([sys.prefix, sys.base_prefix]))",
        ]),
      ) as [string, string];
      const binary = binaryAccess(exe);
      return {
        version: run(exe, ["--version"]),
        access: {
          // A virtual environment lives apart from the interpreter it was made from.
          roots: [...binary.roots, fs.realpathSync(prefix), fs.realpathSync(basePrefix)],
          links: binary.links,
        },
        env: { PYTHONDONTWRITEBYTECODE: "1" },
      };
    },
  },
  {
    language: "Rust",
    command: "rustc",
    detect: (exe) => {
      const binary = binaryAccess(exe);
      return withXcode({
        version: run(exe, ["--version"]),
        access: {
          roots: [...binary.roots, fs.realpathSync(run(exe, ["--print", "sysroot"]))],
          links: binary.links,
        },
      });
    },
  },
  {
    language: "Go",
    command: "go",
    detect: (exe) => {
      const binary = binaryAccess(exe);
      return withXcode({
        version: run(exe, ["version"]),
        access: {
          roots: [...binary.roots, fs.realpathSync(run(exe, ["env", "GOROOT"]))],
          links: binary.links,
        },
        env: { GOTOOLCHAIN: "local", GOPROXY: "off", GOFLAGS: "-mod=mod" },
      });
    },
  },
  {
    language: "Swift",
    command: "swiftc",
    detect: xcodeTool(
      "swiftc",
      (out) => out.split("\n").find((l) => l.includes("Swift version")) ?? "",
    ),
  },
];

export function detectToolchains(): { present: Toolchain[]; absent: AbsentToolchain[] } {
  const present: Toolchain[] = [];
  const absent: AbsentToolchain[] = [];
  for (const { language, command, detect } of DETECTORS) {
    const found = which(command);
    if (found === undefined) {
      absent.push({ language, command });
      continue;
    }
    const d = detect(found);
    const executable = d.executable ?? found;
    present.push({
      language,
      command,
      executable,
      version: d.version,
      roots: [...new Set(d.access.roots)].sort(),
      links: [...new Set(d.access.links)].sort(),
      pathDirs: [path.dirname(executable), ...(d.pathDirs ?? [])],
      env: d.env ?? {},
    });
  }
  return { present, absent };
}
