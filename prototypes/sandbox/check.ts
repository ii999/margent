// Shows that the verification sandbox lets each installed toolchain compile and
// run a program while it denies the network, the home directory, a library
// folder, and writes outside its temporary directory, and that the parent-side
// limits stop runaway programs.
//
// Usage: node prototypes/sandbox/check.ts [--keep]
//   --keep  leave the work directory (profiles, sources, binaries) in place.
//
// Everything is created under a new directory from mkdtemp in the system
// temporary directory. Exit status 0 means every expectation held.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildProfile } from "./profile.ts";
import { runSandboxed, type Limits, type RunResult } from "./runner.ts";
import { detectToolchains, type Toolchain } from "./toolchains.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const keep = process.argv.includes("--keep");
const failures: string[] = [];

function expect(ok: boolean, label: string): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) failures.push(label);
}

function describe(result: RunResult): string {
  const t = result.termination;
  const how =
    t.kind === "exited"
      ? `exit ${String(t.code)}`
      : t.kind === "signaled"
        ? `signal ${t.signal}`
        : `killed (${t.reason}: ${t.detail})`;
  return `${how} after ${String(result.elapsedMs)} ms`;
}

function indent(text: string, limit = 6): string {
  const lines = text
    .trimEnd()
    .split("\n")
    .filter((l) => l !== "");
  const shown = lines.slice(0, limit).map((l) => `      | ${l}`);
  if (lines.length > limit) shown.push(`      | ... (${String(lines.length - limit)} more lines)`);
  return shown.join("\n");
}

// ---------------------------------------------------------------------------
// Work directory layout
//   <work>/profiles/<command>.sb   generated profiles
//   <work>/tmp-<command>/          the sandbox's temporary directory per toolchain
//   <work>/library/                stand-in for the reader's library folder
//   <work>/outside/                target of the write attempt
// ---------------------------------------------------------------------------

const systemTmp = fs.realpathSync(os.tmpdir());
const work = fs.realpathSync(fs.mkdtempSync(path.join(systemTmp, "interleaf-sandbox-")));
const profilesDir = path.join(work, "profiles");
const libraryDir = path.join(work, "library");
const outsideDir = path.join(work, "outside");
for (const dir of [profilesDir, path.join(libraryDir, "sources"), outsideDir])
  fs.mkdirSync(dir, { recursive: true });
const libraryFile = path.join(libraryDir, "sources", "book.md");
fs.writeFileSync(libraryFile, "# A book in the library\n");

const home = fs.realpathSync(os.homedir());
const homeFile = path.join(home, ".zshrc");

interface Sandbox {
  readonly toolchain: Toolchain;
  readonly tempDir: string;
  readonly profilePath: string;
  readonly env: Record<string, string>;
}

function prepareSandbox(toolchain: Toolchain): Sandbox {
  const tempDir = path.join(work, `tmp-${toolchain.command}`);
  fs.mkdirSync(tempDir);
  const profilePath = path.join(profilesDir, `${toolchain.command}.sb`);
  fs.writeFileSync(
    profilePath,
    buildProfile({ tempDir, toolchainRoots: toolchain.roots, toolchainLinks: toolchain.links }),
  );
  const env: Record<string, string> = {
    ...toolchain.env,
    PATH: [...toolchain.pathDirs, "/usr/bin", "/bin"].join(":"),
    HOME: tempDir,
    TMPDIR: `${tempDir}/`,
    LANG: "en_US.UTF-8",
    GOCACHE: path.join(tempDir, "go-cache"),
    GOPATH: path.join(tempDir, "go-path"),
  };
  return { toolchain, tempDir, profilePath, env };
}

function inSandbox(
  sb: Sandbox,
  command: string,
  args: readonly string[],
  limits: Partial<Limits> = {},
) {
  return runSandboxed(command, args, {
    profilePath: sb.profilePath,
    cwd: sb.tempDir,
    env: sb.env,
    limits,
  });
}

// ---------------------------------------------------------------------------
// Toolchains: compile and/or run a small program
// ---------------------------------------------------------------------------

interface Sample {
  readonly file: string;
  readonly source: string;
  readonly steps: (exe: string, dir: string) => [string, string[]][];
}

const SAMPLES: Record<string, Sample> = {
  clang: {
    file: "hello.c",
    source:
      '#include <stdio.h>\nint main(void) { printf("hello from C, %d\\n", 6 * 7); return 0; }\n',
    steps: (exe, dir) => [
      [exe, ["-O1", "-o", "hello-c", "hello.c"]],
      [path.join(dir, "hello-c"), []],
    ],
  },
  node: {
    file: "hello.js",
    source: "console.log(`hello from JavaScript, ${6 * 7}`);\n",
    steps: (exe) => [[exe, ["hello.js"]]],
  },
  python3: {
    file: "hello.py",
    source: "import json\nprint(f\"hello from Python, {json.loads('[6, 7]')[0] * 7}\")\n",
    steps: (exe) => [[exe, ["hello.py"]]],
  },
  rustc: {
    file: "hello.rs",
    source:
      'fn main() { let v: Vec<u32> = vec![6, 7]; println!("hello from Rust, {}", v.iter().product::<u32>()); }\n',
    steps: (exe, dir) => [
      [exe, ["-O", "-o", "hello-rs", "hello.rs"]],
      [path.join(dir, "hello-rs"), []],
    ],
  },
  go: {
    file: "hello.go",
    source: 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("hello from Go,", 6*7) }\n',
    steps: (exe, dir) => [
      [exe, ["build", "-o", "hello-go", "hello.go"]],
      [path.join(dir, "hello-go"), []],
    ],
  },
  swiftc: {
    file: "hello.swift",
    source: 'let factors = [6, 7]\nprint("hello from Swift, \\(factors.reduce(1, *))")\n',
    steps: (exe, dir) => [
      [
        exe,
        ["-module-cache-path", path.join(dir, "module-cache"), "-o", "hello-swift", "hello.swift"],
      ],
      [path.join(dir, "hello-swift"), []],
    ],
  },
};

async function checkToolchain(sb: Sandbox): Promise<void> {
  const { toolchain } = sb;
  const sample = SAMPLES[toolchain.command];
  if (sample === undefined) throw new Error(`No sample program for ${toolchain.command}`);
  console.log(`\n[${toolchain.language}] ${toolchain.version}`);
  console.log(`  executable: ${toolchain.executable}`);
  console.log(`  allowed toolchain roots: ${toolchain.roots.join(", ")}`);
  if (toolchain.links.length > 0)
    console.log(`  symbolic links followed: ${toolchain.links.join(", ")}`);
  fs.writeFileSync(path.join(sb.tempDir, sample.file), sample.source);
  let last: RunResult | undefined;
  for (const [command, args] of sample.steps(toolchain.executable, sb.tempDir)) {
    last = await inSandbox(sb, command, args, { timeoutMs: 120_000 });
    console.log(`  $ ${path.basename(command)} ${args.join(" ")}  -> ${describe(last)}`);
    const output = `${last.stdout}${last.stderr}`;
    if (output.trim() !== "") console.log(indent(output, 12));
    if (last.termination.kind !== "exited" || last.termination.code !== 0) break;
  }
  expect(
    last?.termination.kind === "exited" &&
      last.termination.code === 0 &&
      last.stdout.includes("42"),
    `${toolchain.language}: compiles and runs inside the sandbox`,
  );
}

// ---------------------------------------------------------------------------
// Denied actions, each with a control run outside the sandbox
// ---------------------------------------------------------------------------

interface ProbeOutcome {
  readonly outcome: "succeeded" | "failed";
  readonly detail: string;
}

function parseProbe(result: RunResult | { stdout: string; stderr: string }): ProbeOutcome {
  const line = result.stdout.trim().split("\n").pop() ?? "";
  try {
    return JSON.parse(line) as ProbeOutcome;
  } catch {
    return {
      outcome: "failed",
      detail: `probe did not report: ${`${result.stdout}${result.stderr}`.trim()}`,
    };
  }
}

function probeOutside(node: string, probe: string, args: readonly string[]): ProbeOutcome {
  try {
    const stdout = execFileSync(node, [probe, ...args], {
      encoding: "utf8",
      cwd: work,
      timeout: 15_000,
    });
    return parseProbe({ stdout, stderr: "" });
  } catch (error) {
    return { outcome: "failed", detail: String(error) };
  }
}

async function checkDenials(sb: Sandbox): Promise<void> {
  console.log(`\n[Denied actions] probes run with the JavaScript profile (${sb.profilePath})`);
  const probe = path.join(sb.tempDir, "probe.mjs");
  fs.copyFileSync(path.join(HERE, "probe.mjs"), probe);

  const server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = String((server.address() as net.AddressInfo).port);

  const escapeFile = path.join(outsideDir, "escape.txt");
  const cases: { label: string; args: string[]; controlArgs?: string[] }[] = [
    { label: "TCP connection to an outside host (1.1.1.1:443)", args: ["tcp", "1.1.1.1", "443"] },
    {
      label: `TCP connection to 127.0.0.1:${port} (a listener started by the check)`,
      args: ["tcp", "127.0.0.1", port],
    },
    { label: "DNS lookup of example.com through getaddrinfo", args: ["dns-lookup", "example.com"] },
    {
      label: "DNS query for example.com straight to the configured nameserver",
      args: ["dns-resolve", "example.com"],
    },
    { label: `read of ${homeFile}`, args: ["read", homeFile] },
    { label: `listing of ${home}`, args: ["readdir", home] },
    { label: `read of the stand-in library file ${libraryFile}`, args: ["read", libraryFile] },
    {
      label: `listing of the stand-in library folder ${libraryDir}`,
      args: ["readdir", libraryDir],
    },
    {
      label: `write outside the temporary directory (${escapeFile})`,
      args: ["write", escapeFile],
      controlArgs: ["write", path.join(outsideDir, "control.txt")],
    },
  ];

  for (const c of cases) {
    const control = probeOutside(sb.toolchain.executable, probe, c.controlArgs ?? c.args);
    const inside = parseProbe(
      await inSandbox(sb, sb.toolchain.executable, [probe, ...c.args], { timeoutMs: 20_000 }),
    );
    console.log(`  ${c.label}`);
    console.log(`      outside the sandbox: ${control.outcome} (${control.detail})`);
    console.log(`      inside the sandbox:  ${inside.outcome} (${inside.detail})`);
    expect(inside.outcome === "failed", `denied: ${c.label}`);
  }
  server.close();
  expect(!fs.existsSync(escapeFile), `no file appeared at ${escapeFile}`);

  // The same reads with a system binary, so the result does not depend on Node.js.
  for (const target of [homeFile, libraryFile]) {
    const result = await inSandbox(sb, "/bin/cat", [target]);
    console.log(`  /bin/cat ${target}  -> ${describe(result)}`);
    console.log(indent(result.stderr));
    expect(
      result.termination.kind === "exited" && result.termination.code !== 0,
      `denied: /bin/cat ${target}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function checkLimits(nodeSb: Sandbox, pythonSb: Sandbox | undefined): Promise<void> {
  console.log("\n[Limits]");

  // Running time: a busy loop with a background child; both must be gone.
  const busy = await inSandbox(
    nodeSb,
    "/bin/bash",
    ["-c", '/bin/sleep 600 & echo "child $!"; while :; do :; done'],
    {
      timeoutMs: 2_000,
    },
  );
  const childPid = Number(/child (\d+)/.exec(busy.stdout)?.[1]);
  await new Promise((r) => setTimeout(r, 200));
  console.log(`  busy loop with a background sleep, timeout 2000 ms -> ${describe(busy)}`);
  console.log(
    `      background child ${String(childPid)} alive afterwards: ${String(isAlive(childPid))}`,
  );
  expect(
    busy.termination.kind === "killed" &&
      busy.termination.reason === "timeout" &&
      !isAlive(childPid),
    "time limit kills the busy loop and its child",
  );

  // Output size.
  const yes = await inSandbox(nodeSb, "/usr/bin/yes", [], { maxOutputBytes: 64 * 1024 });
  console.log(
    `  /usr/bin/yes, output cap 64 KiB -> ${describe(yes)}; kept ${String(yes.stdout.length)} bytes`,
  );
  expect(
    yes.termination.kind === "killed" && yes.termination.reason === "output",
    "output cap kills a flooding program",
  );

  // Memory.
  const hog = await inSandbox(
    nodeSb,
    nodeSb.toolchain.executable,
    ["-e", "const a = []; for (;;) a.push(Buffer.alloc(32 * 2 ** 20, 1));"],
    { maxMemoryBytes: 256 * 2 ** 20 },
  );
  console.log(`  allocation loop, memory cap 256 MiB -> ${describe(hog)}`);
  expect(
    hog.termination.kind === "killed" && hog.termination.reason === "memory",
    "memory cap kills an allocation loop",
  );

  // File size.
  const big = await inSandbox(
    nodeSb,
    "/bin/bash",
    ["-c", '/usr/bin/head -c 4194304 /dev/zero > big.bin; echo "status $?"'],
    {
      maxFileBytes: 1024 * 1024,
    },
  );
  const bigSize = fs.statSync(path.join(nodeSb.tempDir, "big.bin")).size;
  console.log(
    `  writing 4 MiB with a 1 MiB file-size limit -> ${describe(big)}; ${big.stdout.trim()}; file has ${String(bigSize)} bytes`,
  );
  console.log(indent(big.stderr));
  expect(bigSize <= 1024 * 1024, "file-size limit stops a large write");

  if (pythonSb === undefined) {
    console.log("  python3 is absent: process-count and setsid checks skipped");
    return;
  }

  // Process count: fork until the kernel refuses.
  const forker = await inSandbox(
    pythonSb,
    pythonSb.toolchain.executable,
    [
      "-c",
      [
        "import os, time",
        "n = 0",
        "try:",
        "    while n < 1000:",
        "        if os.fork() == 0:",
        "            time.sleep(30); os._exit(0)",
        "        n += 1",
        "    print(f'forked {n} children without refusal')",
        "except OSError as e:",
        "    print(f'forked {n} children, then: {e}')",
      ].join("\n"),
    ],
    { maxProcesses: 32, timeoutMs: 3_000 },
  );
  console.log(
    `  fork loop, RLIMIT_NPROC = the user's process count at start + 32 -> ${describe(forker)}`,
  );
  console.log(indent(forker.stdout));
  // The kernel counts every process of the user, so the number of forks that
  // succeed moves with the processes other programs start and end meanwhile.
  expect(
    /forked \d+ children, then/.test(forker.stdout),
    "process limit makes fork fail in a fork loop",
  );

  // A process that calls setsid() leaves the process group, so the group kill
  // misses it. This records whether that escape works.
  const marker = path.join(pythonSb.tempDir, "escaped.pid");
  const escaper = await inSandbox(
    pythonSb,
    pythonSb.toolchain.executable,
    [
      "-c",
      [
        "import os, sys, time",
        "if os.fork() == 0:",
        "    os.setsid()",
        `    open(${JSON.stringify(marker)}, 'w').write(str(os.getpid()))`,
        "    os.closerange(0, 3)",
        "    time.sleep(600); os._exit(0)",
        "while True: pass",
      ].join("\n"),
    ],
    { timeoutMs: 2_000 },
  );
  await new Promise((r) => setTimeout(r, 200));
  const escapedPid = fs.existsSync(marker) ? Number(fs.readFileSync(marker, "utf8")) : NaN;
  const survived = Number.isInteger(escapedPid) && isAlive(escapedPid);
  console.log(`  child that calls setsid(), timeout 2000 ms -> ${describe(escaper)}`);
  console.log(
    `      process ${String(escapedPid)} in its own session alive after the group kill: ${String(survived)}`,
  );
  if (survived) {
    const commandLine = execFileSync("/bin/ps", ["-p", String(escapedPid), "-o", "command="], {
      encoding: "utf8",
    });
    if (commandLine.includes("setsid")) {
      process.kill(escapedPid, "SIGKILL");
      console.log(`      killed ${String(escapedPid)} explicitly`);
    }
  }
  console.log("      (recorded as a finding; not a pass/fail expectation)");
}

// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log(
    `macOS ${execFileSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()} ` +
      `(${execFileSync("/usr/bin/sw_vers", ["-buildVersion"], { encoding: "utf8" }).trim()}), ${os.arch()}, ${new Date().toISOString()}`,
  );
  console.log(`work directory: ${work}`);

  const { present, absent } = detectToolchains();
  for (const a of absent) console.log(`\n[${a.language}] ${a.command} not found on PATH: absent`);

  const sandboxes = present.map(prepareSandbox);
  for (const sb of sandboxes) await checkToolchain(sb);

  const nodeSb = sandboxes.find((s) => s.toolchain.command === "node");
  if (nodeSb === undefined) {
    failures.push("node is required for the denial probes and limit checks");
  } else {
    await checkDenials(nodeSb);
    await checkLimits(
      nodeSb,
      sandboxes.find((s) => s.toolchain.command === "python3"),
    );
  }

  console.log(
    `\n${failures.length === 0 ? "All expectations held." : `${String(failures.length)} expectation(s) failed:`}`,
  );
  for (const f of failures) console.log(`  - ${f}`);

  if (keep) {
    console.log(`work directory kept: ${work}`);
  } else if (
    path.dirname(work) === systemTmp &&
    path.basename(work).startsWith("interleaf-sandbox-")
  ) {
    fs.rmSync(work, { recursive: true });
  }
  process.exitCode = failures.length === 0 ? 0 : 1;
}

await main();
