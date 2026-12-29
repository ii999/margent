// Confinement and limits of the verification sandbox, checked with real sandbox-exec. Each denial
// has a control that runs the same program outside the sandbox and shows that the action itself
// works; the network controls are skipped when this computer is offline.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testSandboxSweep } from "../testing/sandbox-sweep.js";
import { Verifier, WORKSPACE_FOLDER } from "./verifier.js";

const execFileAsync = promisify(execFile);

const home = realpathSync(homedir());
const isMacOS = process.platform === "darwin";
const sandboxSweep = isMacOS ? await testSandboxSweep() : undefined;
const verifier = new Verifier({ log: () => undefined, sandboxSweep });

/** Runs a JavaScript program outside the sandbox, as the controls do, and answers its stdout. */
async function runOutside(code: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "margent-verify-control-"));
  try {
    await writeFile(join(dir, "main.js"), code);
    const { stdout } = await execFileAsync(process.execPath, ["main.js"], {
      cwd: dir,
      encoding: "utf8",
      timeout: 20_000,
    });
    return stdout.trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Runs a JavaScript program inside the sandbox and answers whether the first line it printed
 * starts with `expected`. The verifier never answers what a run printed, so the program reports
 * the comparison through whether it exits normally.
 */
async function reportsInside(code: string, expected: string): Promise<boolean> {
  const wrapped = `let first;
console.log = (...parts) => { if (first === undefined) first = parts.join(" "); };
process.on("beforeExit", () => {
  process.exit(first !== undefined && first.startsWith(${JSON.stringify(expected)}) ? 0 : 1);
});
${code}`;
  const { verification } = await verifier.verify({ language: "js", code: wrapped, runnable: true });
  if (verification.state === "verified" && verification.level === "run") return true;
  if (verification.state === "failed" && verification.level === "run") return false;
  throw new Error(`The probe did not run: ${JSON.stringify(verification)}`);
}

function connectProgram(host: string, port: number): string {
  return `const net = require("node:net");
const socket = net.connect({ host: ${JSON.stringify(host)}, port: ${String(port)} });
socket.setTimeout(8000, () => { console.log("timeout"); socket.destroy(); });
socket.on("connect", () => { console.log("connected"); socket.destroy(); });
socket.on("error", (error) => { console.log("denied " + error.code); });
`;
}

function lookupProgram(host: string): string {
  return `require("node:dns").lookup(${JSON.stringify(host)}, (error) => {
  console.log(error ? "denied " + error.code : "resolved");
});
`;
}

function readProgram(path: string): string {
  return `const fs = require("node:fs");
try {
  console.log("read " + fs.readFileSync(${JSON.stringify(path)}).length);
} catch (error) {
  console.log("denied " + error.code);
}
`;
}

function listProgram(path: string): string {
  return `const fs = require("node:fs");
try {
  console.log("listed " + fs.readdirSync(${JSON.stringify(path)}).length);
} catch (error) {
  console.log("denied " + error.code);
}
`;
}

function writeProgram(path: string): string {
  return `const fs = require("node:fs");
try {
  fs.writeFileSync(${JSON.stringify(path)}, "escaped");
  console.log("wrote");
} catch (error) {
  console.log("denied " + error.code);
}
`;
}

const OUTSIDE_HOST = "1.1.1.1";
const OUTSIDE_NAME = "example.com";
const online = isMacOS && (await runOutside(connectProgram(OUTSIDE_HOST, 443))) === "connected";
const offline = online ? "" : " (control skipped: this computer is offline)";

describe.runIf(isMacOS)("the verification sandbox denies the network", () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });

  it.skipIf(!online)(
    `connects to an outside address outside the sandbox${offline}`,
    async () => {
      expect(await runOutside(connectProgram(OUTSIDE_HOST, 443))).toBe("connected");
    },
    30_000,
  );

  it("cannot connect to an outside address inside the sandbox", async () => {
    expect(await reportsInside(connectProgram(OUTSIDE_HOST, 443), "denied EPERM")).toBe(true);
  }, 30_000);

  it("cannot connect to a listener on the loopback address, which accepts outside the sandbox", async () => {
    expect(await runOutside(connectProgram("127.0.0.1", port))).toBe("connected");
    expect(await reportsInside(connectProgram("127.0.0.1", port), "denied EPERM")).toBe(true);
  }, 30_000);

  it.skipIf(!online)(
    `resolves a host name outside the sandbox${offline}`,
    async () => {
      expect(await runOutside(lookupProgram(OUTSIDE_NAME))).toBe("resolved");
    },
    30_000,
  );

  it("cannot resolve a host name inside the sandbox", async () => {
    expect(await reportsInside(lookupProgram(OUTSIDE_NAME), "denied ")).toBe(true);
  }, 30_000);
});

describe.runIf(isMacOS)("the verification sandbox confines files", () => {
  // Stand-ins for the library folder and for the reader's other files under the home directory.
  let library: string;
  let libraryFile: string;
  let personal: string;
  let personalFile: string;
  let outside: string;

  beforeAll(async () => {
    library = await mkdtemp(join(home, "margent-verify-test-library-"));
    await mkdir(join(library, "sources"));
    libraryFile = join(library, "sources", "book.md");
    await writeFile(libraryFile, "# A book in the library\n");
    personal = await mkdtemp(join(home, "margent-verify-test-home-"));
    personalFile = join(personal, "notes.txt");
    await writeFile(personalFile, "The reader's own notes.\n");
    outside = realpathSync(await mkdtemp(join(tmpdir(), "margent-verify-test-outside-")));
  });

  afterAll(async () => {
    for (const dir of [library, personal]) {
      if (dirname(dir) === home && basename(dir).startsWith("margent-verify-test-")) {
        await rm(dir, { recursive: true, force: true });
      }
    }
    if (basename(outside).startsWith("margent-verify-test-outside-")) {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("cannot read or list a library folder under the home directory", async () => {
    expect(await runOutside(readProgram(libraryFile))).toBe("read 24");
    expect(await reportsInside(readProgram(libraryFile), "denied EPERM")).toBe(true);
    expect(await runOutside(listProgram(library))).toBe("listed 1");
    expect(await reportsInside(listProgram(library), "denied EPERM")).toBe(true);
  }, 30_000);

  it("cannot read another file under the home directory or list the home directory", async () => {
    expect(await runOutside(readProgram(personalFile))).toBe("read 24");
    expect(await reportsInside(readProgram(personalFile), "denied EPERM")).toBe(true);
    expect(await runOutside(listProgram(home))).toMatch(/^listed \d+$/u);
    expect(await reportsInside(listProgram(home), "denied EPERM")).toBe(true);
  }, 30_000);

  it("reads its own toolchain, which may lie under the home directory", async () => {
    expect(await reportsInside(readProgram(process.execPath), "read ")).toBe(true);
  }, 30_000);

  it("cannot write outside its temporary directory, and writes inside it", async () => {
    const control = join(outside, "control.txt");
    expect(await runOutside(writeProgram(control))).toBe("wrote");
    expect(await readFile(control, "utf8")).toBe("escaped");

    const escape = join(outside, "escape.txt");
    expect(await reportsInside(writeProgram(escape), "denied EPERM")).toBe(true);
    expect(existsSync(escape)).toBe(false);
    const homeEscape = join(personal, "escape.txt");
    expect(await reportsInside(writeProgram(homeEscape), "denied EPERM")).toBe(true);
    expect(existsSync(homeEscape)).toBe(false);

    expect(await reportsInside(writeProgram("inside.txt"), "wrote")).toBe(true);
  }, 30_000);
});

/**
 * Starts a sleeping Node.js process in a session of its own (Node.js calls setsid for a detached
 * child) whose own arguments carry `marker`, so the test finds it from outside.
 */
function startEscapedChild(marker: string): string {
  return `const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)", ${JSON.stringify(marker)}], { detached: true, stdio: "ignore" });
child.unref();
`;
}

function newMarker(): string {
  return `margent-escaped-${String(Math.random()).slice(2)}`;
}

async function escapedAlive(marker: string): Promise<boolean> {
  try {
    await execFileAsync("/usr/bin/pgrep", ["-f", marker]);
    return true;
  } catch {
    return false;
  }
}

describe.runIf(isMacOS)("the verification sandbox limits a program", () => {
  it("ends a program at its time limit, with a descendant that left the process group", async () => {
    const marker = newMarker();
    const started = Date.now();
    const result = await verifier.verify({
      language: "javascript",
      code: `${startEscapedChild(marker)}for (;;) {}\n`,
      runnable: true,
    });
    const elapsed = Date.now() - started;
    expect(result.verification).toMatchObject({ state: "failed", level: "run" });
    expect(result.verification.state === "failed" && result.verification.diagnostic).toContain(
      "time limit of 10 s",
    );
    expect(elapsed).toBeGreaterThanOrEqual(10_000);
    expect(elapsed).toBeLessThan(15_000);
    expect(await escapedAlive(marker)).toBe(false);
  }, 30_000);

  it("ends a descendant that left the process group when the program exits", async () => {
    const marker = newMarker();
    const result = await verifier.verify({
      language: "javascript",
      code: `${startEscapedChild(marker)}setTimeout(() => process.exit(0), 500);\n`,
      runnable: true,
    });
    expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    expect(await escapedAlive(marker)).toBe(false);
  }, 30_000);

  it("cannot make a file in its temporary directory immutable", async () => {
    expect(
      await reportsInside(
        `const { execFileSync } = require("node:child_process");
require("node:fs").writeFileSync("kept.txt", "x");
try {
  execFileSync("/usr/bin/chflags", ["uchg", "kept.txt"], { stdio: "ignore" });
  console.log("wrote");
} catch {
  console.log("denied EPERM");
}
`,
        "denied EPERM",
      ),
    ).toBe(true);
  }, 30_000);

  it("cannot give a file in its temporary directory an access control entry", async () => {
    expect(
      await reportsInside(
        `const { execFileSync } = require("node:child_process");
require("node:fs").writeFileSync("kept.txt", "x");
try {
  execFileSync("/bin/chmod", ["+a", "everyone deny delete", "kept.txt"], { stdio: "ignore" });
  console.log("wrote");
} catch {
  console.log("denied EPERM");
}
`,
        "denied EPERM",
      ),
    ).toBe(true);
  }, 30_000);

  it("ends a sleeping process that left the process group through a parent that exited at once", async () => {
    const marker = newMarker();
    // The shell lives for a moment only, so the sampler never sees the sleeper, whose parent is
    // then launchd and whose process group is the shell's.
    const sleeper = `${process.execPath} -e 'setTimeout(() => {}, 600000)' ${marker} &`;
    const result = await verifier.verify({
      language: "javascript",
      code: `require("node:child_process").spawn("/bin/sh", ["-c", ${JSON.stringify(sleeper)}], { detached: true, stdio: "ignore" }).unref();
setTimeout(() => process.exit(0), 1000);
`,
      runnable: true,
    });
    expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    expect(await escapedAlive(marker)).toBe(false);
  }, 30_000);

  it("still starts processes after the reader's own processes grow by hundreds", async () => {
    const program = `require("node:child_process").execFileSync("/usr/bin/true");\n`;
    const verify = () => verifier.verify({ language: "js", code: program, runnable: true });
    expect((await verify()).verification).toMatchObject({ state: "verified", level: "run" });
    const sleepers: ChildProcess[] = [];
    try {
      for (let index = 0; index < 600; index += 1) {
        sleepers.push(spawn("/bin/sleep", ["120"], { stdio: "ignore" }));
      }
      expect((await verify()).verification).toMatchObject({ state: "verified", level: "run" });
    } finally {
      for (const sleeper of sleepers) sleeper.kill("SIGKILL");
    }
  }, 60_000);

  it("leaves the targets of symbolic links in a deep temporary directory unchanged when removing it", async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), "margent-verify-test-target-"));
    const victim = join(outsideDir, "folder");
    const victimFile = join(victim, "file");
    const entry = "group:everyone deny delete";
    try {
      await mkdir(victim);
      await writeFile(victimFile, "kept");
      await execFileAsync("/bin/chmod", ["+a", entry, victim, victimFile]);
      await chmod(victimFile, 0o400);
      await chmod(victim, 0o500);
      const result = await verifier.verify({
        language: "js",
        code: `const fs = require("node:fs");
for (let depth = 0; depth < 40; depth += 1) {
  fs.mkdirSync("d".repeat(200));
  process.chdir("d".repeat(200));
}
fs.symlinkSync(${JSON.stringify(victim)}, "folder-link");
fs.symlinkSync(${JSON.stringify(victimFile)}, "file-link");
`,
        runnable: true,
      });
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
      for (const path of [victim, victimFile]) {
        const { stdout } = await execFileAsync("/bin/ls", ["-led", path], { encoding: "utf8" });
        expect(stdout).toContain(entry);
      }
      expect((await stat(victim)).mode & 0o777).toBe(0o500);
      expect((await stat(victimFile)).mode & 0o777).toBe(0o400);
    } finally {
      await execFileAsync("/bin/chmod", ["-R", "-N", outsideDir]).catch(() => undefined);
      await execFileAsync("/bin/chmod", ["-R", "u+rwx", outsideDir]).catch(() => undefined);
      await rm(outsideDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("removes a temporary directory nested deeper than a path can name", async () => {
    const marker = newMarker();
    const result = await verifier.verify({
      language: "js",
      code: `const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(marker)}, "x");
for (let depth = 0; depth < 40; depth += 1) {
  fs.mkdirSync("d".repeat(200));
  process.chdir("d".repeat(200));
}
`,
      runnable: true,
    });
    expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    const workspaces = join(realpathSync(tmpdir()), WORKSPACE_FOLDER);
    const left = (await readdir(workspaces)).filter((name) =>
      existsSync(join(workspaces, name, "work", marker)),
    );
    expect(left).toEqual([]);
  }, 30_000);

  it("ends a program at the output limit", async () => {
    // process.stdout.write queues in memory once the pipe is full, so that on a busy machine the
    // program could reach the memory bound first. writeSync waits for the pipe instead.
    const result = await verifier.verify({
      language: "js",
      code: 'const fs = require("node:fs");\nfor (;;) fs.writeSync(1, "y".repeat(1024));\n',
      runnable: true,
    });
    expect(result.verification).toMatchObject({ state: "failed", level: "run" });
    expect(result.verification.state === "failed" && result.verification.diagnostic).toContain(
      "output exceeded the limit of 64 KiB",
    );
  }, 30_000);

  it("ends a program above the memory bound", async () => {
    const result = await verifier.verify({
      language: "js",
      code: "const kept = [];\nfor (;;) kept.push(Buffer.alloc(32 * 2 ** 20, 1));\n",
      runnable: true,
    });
    expect(result.verification).toMatchObject({ state: "failed", level: "run" });
    expect(result.verification.state === "failed" && result.verification.diagnostic).toContain(
      "memory use exceeded the limit of 1 GiB",
    );
  }, 30_000);
});

describe.runIf(isMacOS)("the verification sandbox limits processor time", () => {
  it("limits the processor time of every process, which a descendant that leaves the group keeps", async () => {
    const { verification } = await verifier.verify({
      language: "js",
      code: `const { execSync } = require("node:child_process");
process.exit(execSync("ulimit -t", { shell: "/bin/sh", encoding: "utf8" }).trim() === "40" ? 0 : 1);
`,
      runnable: true,
    });
    expect(verification).toMatchObject({ state: "verified", level: "run" });
  });
});
