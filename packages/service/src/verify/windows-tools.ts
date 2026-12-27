// Discover local installations without executing anything on the host. A compiler's libraries
// and headers are copied to the private read-only tools directory. Never grant a package access
// to a user's installation or copy virtual environments, third-party packages or configuration.
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { PlannedStep } from "./languages.js";
import { COMPILE_LIMITS, type StepLimits, type StepResult } from "./runner.js";
import type { Toolchain, ToolchainKind } from "./toolchains.js";

export class IsolationUnavailable extends Error {}

type ExternalKind = Exclude<ToolchainKind, "javascript" | "typescript">;
type Run = (step: PlannedStep, limits: StepLimits) => Promise<StepResult>;

// The Go driver opens NUL for the compiler's stdin when reading tool build IDs.
// Some Windows Server installations deny that device to an AppContainer.
function goDeviceDenied(result: StepResult): boolean {
  return (
    result.termination.kind === "exited" &&
    result.termination.code !== 0 &&
    /^go: error obtaining buildID for go tool \w+: open NUL:/imu.test(result.stderr)
  );
}

export async function buildWindowsGo(
  step: PlannedStep,
  limits: StepLimits,
  run: Run,
): Promise<StepResult> {
  // Each listing builds the standard library into a fresh cache. One compiler per
  // host CPU can exhaust the job's memory even for a single import of fmt.
  const build = ["build", "-p", "2"];
  const result = await run({ ...step, args: [...build, ...step.args.slice(1)] }, limits);
  const remainingMs = Math.floor(limits.timeMs - result.elapsedMs);
  if (!goDeviceDenied(result) || remainingMs <= 0) return result;

  // Confirm on a standard package, independently of the listing and its diagnostics.
  // Keep gofmt usable and never change the system device permissions.
  const control = await run(
    { ...step, args: [...build, "unicode/utf8"] },
    { ...limits, timeMs: remainingMs },
  );
  if (goDeviceDenied(control)) {
    throw new IsolationUnavailable("Go cannot open NUL to start its compiler in isolation");
  }
  return result;
}

const local = (path: string) =>
  /^[a-z]:[\\/]/iu.test(path) && !/\\Microsoft\\WindowsApps(?:\\|$)/iu.test(path);

function within(root: string, file: string): boolean {
  const name = relative(root, file);
  return name === "" || (name !== ".." && !name.startsWith("..\\") && !name.includes(":"));
}

async function installed(folder: string): Promise<string[]> {
  if (!existsSync(folder)) return [];
  return (await readdir(folder))
    .filter((name) => /^\d+(?:\.\d+)*$/u.test(name))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map((name) => join(folder, name));
}

async function msvcRoot(paths: string[]): Promise<string | undefined> {
  const bin = paths.find(
    (path) => /\\bin\\Hostx64\\x64$/iu.test(path) && existsSync(join(path, "cl.exe")),
  );
  if (bin) return resolve(bin, "../../..");
  const programs = process.env["ProgramFiles"] ?? "C:\\Program Files";
  for (const version of await installed(join(programs, "Microsoft Visual Studio"))) {
    for (const edition of ["Community", "Professional", "Enterprise", "BuildTools"]) {
      for (const root of await installed(join(version, edition, "VC/Tools/MSVC"))) {
        if (existsSync(join(root, "bin/Hostx64/x64/cl.exe"))) return root;
      }
    }
  }
  return undefined;
}

async function pythonRoot(paths: string[]): Promise<string | undefined> {
  for (const path of paths) {
    if (!existsSync(join(path, "python.exe")) && !existsSync(join(path, "python3.exe"))) continue;
    if (existsSync(join(path, "Lib/encodings/__init__.py"))) return path;
    const config = join(dirname(path), "pyvenv.cfg");
    if (basename(path).toLowerCase() === "scripts" && existsSync(config)) {
      const home = /^home\s*=\s*(.+)$/mu.exec(await readFile(config, "utf8"))?.[1]?.trim();
      if (home && local(home) && existsSync(join(home, "Lib/encodings/__init__.py"))) return home;
    }
  }
  return undefined;
}

export async function stageWindowsTool(
  kind: ExternalKind,
  tools: string,
  searchPath: readonly string[],
  protectedFolders: readonly string[],
  run: Run,
  signal?: AbortSignal,
): Promise<Toolchain> {
  const paths = searchPath.filter(local);
  const missing = (): never => {
    throw new IsolationUnavailable("no usable installation of " + kind);
  };
  if (!paths.length) return missing();
  const find = (name: string) => paths.find((path) => existsSync(join(path, name)));
  const tool = (file: string) => join(tools, file);
  const metadata = { roots: [tools], links: [], pathDirs: [tools], env: {} };
  const blocked = (folder: string) =>
    !local(folder) ||
    protectedFolders.some((root, i) => within(folder, root) || (i !== 0 && within(root, folder)));
  let remainingFiles = 30000;
  let remainingBytes = 1536 * 1024 * 1024;
  // Resolve each installation subtree before walking, skip links and copy only the requested
  // file types. The low-privilege process can never change this tree between steps.
  async function stage(source: string, target: string, include: RegExp, recursive = true) {
    const root = await realpath(source);
    if (blocked(root)) return missing();
    async function walk(from: string, to: string): Promise<void> {
      signal?.throwIfAborted();
      await mkdir(to, { recursive: true });
      const batch: [string, string][] = [];
      const flush = async () => {
        const results = await Promise.allSettled(
          batch.splice(0).map(([src, dst]) => copyFile(src, dst)),
        );
        if (results.some((result) => result.status === "rejected")) missing();
      };
      for (const entry of await readdir(from, { withFileTypes: true })) {
        const src = join(from, entry.name);
        const dst = join(to, entry.name);
        if (
          entry.isDirectory() &&
          recursive &&
          !/^(?:site-packages|test|tests|testdata|__pycache__|\..*)$/iu.test(entry.name)
        ) {
          await walk(src, dst);
        } else if (entry.isFile() && include.test(entry.name)) {
          const stat = await lstat(src);
          if (!stat.isFile() || --remainingFiles < 0 || (remainingBytes -= stat.size) < 0)
            return missing();
          batch.push([src, dst]);
          if (batch.length >= 32) await flush();
        }
      }
      if (batch.length) await flush();
    }
    await walk(root, tool(target));
  }

  async function stageMsvc(headers: boolean): Promise<boolean> {
    const root = await msvcRoot(paths);
    const kits = join(
      process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
      "Windows Kits/10",
    );
    const sdk = (await installed(join(kits, "Lib"))).find((path) =>
      existsSync(join(path, "um/x64/kernel32.lib")),
    );
    if (!root || !sdk) return false;
    const bin = join(root, "bin/Hostx64/x64");
    await stage(bin, "msvc", /^(?:cl\.exe|link\.exe|cvtres\.exe|.+\.dll)$/iu, false);
    for (const language of await installed(bin))
      await stage(language, "msvc/" + basename(language), /\.dll$/iu, false);
    // Release CRT and standard library only. The SDK also ships large sanitizer,
    // fuzzer, instrumentation and debug archives that these plans never link.
    await stage(
      join(root, "lib/x64"),
      "lib/vc",
      /^(?:libcmt|libcpmt|libvcruntime|vcruntime|msvcrt|msvcprt|libconcrt|concrt|oldnames|legacy_stdio_definitions|delayimp|vcomp|libvcomp)\.lib$/iu,
      false,
    );
    for (const dir of ["um", "ucrt"])
      await stage(join(sdk, dir, "x64"), "lib/" + dir, /\.lib$/iu, false);
    if (headers) {
      await stage(join(root, "include"), "include/vc", /^(?:[^.]+|.+\.(?:h|hpp|inl))$/iu);
      const includes = join(kits, "Include", basename(sdk));
      for (const dir of ["shared", "ucrt", "um"])
        await stage(join(includes, dir), "include/" + dir, /\.(?:h|hpp|inl)$/iu);
    }
    return true;
  }

  let executable: string;
  let args = ["--version"];
  switch (kind) {
    case "python": {
      const root = await pythonRoot(paths);
      if (!root) return missing();
      await stage(
        root,
        "python",
        /^(?:python3?\.exe|python3\d*\.dll|vcruntime[^.]*\.dll)$/iu,
        false,
      );
      await stage(join(root, "Lib"), "python/Lib", /\.py$/iu);
      await stage(join(root, "DLLs"), "python/DLLs", /\.(?:dll|pyd)$/iu);
      executable = tool(
        existsSync(tool("python/python.exe")) ? "python/python.exe" : "python/python3.exe",
      );
      break;
    }
    case "shell": {
      // MSYS shells often require global named objects that an LPAC may not create.
      // A native shfmt can parse POSIX shell syntax without running the listing.
      const parser = find("shfmt.exe");
      if (parser) {
        await stage(parser, "sh", /^shfmt\.exe$/iu, false);
        executable = tool("sh/shfmt.exe");
        break;
      }
      const bin =
        paths.find((p) => existsSync(join(p, "sh.exe")) && existsSync(join(p, "msys-2.0.dll"))) ??
        find("sh.exe");
      if (!bin) return missing();
      await stage(
        bin,
        "usr/bin",
        /^(?:sh\.exe|msys-(?:2\.0|readline\d*|ncursesw?\d*|intl-\d+|iconv-\d+)\.dll)$/iu,
        false,
      );
      executable = tool("usr/bin/sh.exe");
      break;
    }
    case "rust": {
      const bin = find("rustc.exe");
      if (!bin) return missing();
      // A rustup shim needs access to the user's profile. Prefer the installed compiler.
      const rustup = join(homedir(), ".rustup/toolchains/stable-x86_64-pc-windows-msvc");
      const root = existsSync(join(dirname(bin), "lib/rustlib")) ? dirname(bin) : rustup;
      if (!existsSync(join(root, "bin/rustc.exe"))) return missing();
      await stage(join(root, "bin"), "rust/bin", /^(?:rustc\.exe|.+\.dll)$/iu, false);
      const lib = "lib/rustlib/x86_64-pc-windows-msvc/lib";
      await stage(join(root, lib), "rust/" + lib, /\.(?:dll|rlib|rmeta|lib)$/iu);
      await stageMsvc(false);
      executable = tool("rust/bin/rustc.exe");
      break;
    }
    case "go": {
      const bin = find("go.exe");
      if (!bin) return missing();
      const root = dirname(bin);
      await stage(bin, "go/bin", /^(?:go|gofmt)\.exe$/iu, false);
      await stage(join(root, "src"), "go/src", /(?:\.(?:go|s|h|syso|bin|dat)|^go\.(?:mod|sum))$/iu);
      await stage(join(root, "pkg/tool/windows_amd64"), "go/pkg/tool/windows_amd64", /\.exe$/iu);
      await stage(join(root, "pkg/include"), "go/pkg/include", /\.h$/iu);
      executable = tool("go/bin/go.exe");
      args = ["version"];
      break;
    }
    case "c":
    case "cpp":
      if (await stageMsvc(true)) {
        executable = tool("msvc/cl.exe");
        args = [];
        break;
      }
      // A self-contained LLVM toolchain can also check C-family fragments.
      {
        const name = kind === "c" ? "clang.exe" : "clang++.exe";
        const bin = find(name);
        if (!bin) return missing();
        await stage(bin, "llvm/bin", /^(?:clang(?:\+\+)?\.exe|lld-link\.exe|.+\.dll)$/iu, false);
        await stage(join(dirname(bin), "lib/clang"), "llvm/lib/clang", /\.(?:h|inc|lib)$/iu);
        executable = tool("llvm/bin/" + name);
      }
      break;
    case "swift": {
      const bin = find("swiftc.exe");
      if (!bin) return missing();
      // The Windows toolchain, platform SDK and runtime have separate versioned roots.
      const version = basename(resolve(bin, "../..")).split("+")[0];
      if (!version || !/^\d+(?:\.\d+)*$/u.test(version)) return missing();
      const install = resolve(bin, "../../../..");
      const sdk = join(
        install,
        "Platforms",
        version,
        "Windows.platform/Developer/SDKs/Windows.sdk",
      );
      const runtime = find("swiftCore.dll");
      if (!runtime || !existsSync(join(sdk, "usr/lib/swift/windows/x86_64/swiftCore.lib")))
        return missing();
      await stage(bin, "swift/bin", /^(?:swift-frontend\.exe|.+\.dll)$/iu);
      await stage(
        runtime,
        "swift/bin",
        /^(?:swift[^.]*|_?Foundation[^.]*|dispatch|BlocksRuntime|msvcp\d+\w*|vcruntime\d+\w*)\.dll$/iu,
        false,
      );
      const include =
        /\.(?:swiftmodule|swiftinterface|modulemap|h|inc|lib|obj|apinotes|yaml|json)$/iu;
      await stage(join(dirname(bin), "lib/swift"), "swift/lib/swift", include);
      await stage(join(dirname(bin), "lib/clang"), "swift/lib/clang", include);
      await stage(join(sdk, "usr/lib/swift"), "swift/sdk/usr/lib/swift", include);
      if (!(await stageMsvc(true))) return missing();
      executable = tool("swift/bin/swift-frontend.exe");
      args = ["-version"];
      break;
    }
  }
  const version = await run({ level: "syntax", executable, args }, COMPILE_LIMITS);
  if (version.termination.kind !== "exited" || version.termination.code !== 0) return missing();
  const label = (version.stderr.trim() || version.stdout.trim()).split(/\r?\n/u)[0]?.slice(0, 180);
  const name = label && basename(executable) === "shfmt.exe" ? "shfmt " + label : label;
  if (!name) return missing();
  return kind === "go"
    ? { ...metadata, name, kind, go: executable, gofmt: tool("go/bin/gofmt.exe") }
    : { ...metadata, name, kind, executable };
}
