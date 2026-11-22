// Confinement and limits of the verification sandbox, checked with real sandbox-exec. Each denial
// has a control that runs the same program outside the sandbox and shows that the action itself
// works; the network controls are skipped when this computer is offline.

import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Verifier } from "./verifier.js";

const execFileAsync = promisify(execFile);

const home = realpathSync(homedir());
const verifier = new Verifier({ log: () => undefined });

/** Runs a JavaScript program outside the sandbox, as the controls do, and answers its stdout. */
async function runOutside(code: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "interleaf-verify-control-"));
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

/** The first lines the probe programs print, by the exit status that reports each from inside. */
const OUTCOMES = [
  "denied EPERM",
  "denied ",
  "connected",
  "timeout",
  "resolved",
  "read ",
  "listed ",
  "wrote",
] as const;

/**
 * Runs a JavaScript program inside the sandbox and answers the start of its first printed line
 * from OUTCOMES. The verifier never answers what a run printed, so the program reports it through
 * its exit status.
 */
async function runInside(code: string): Promise<string> {
  const wrapped = `let first;
console.log = (...parts) => { if (first === undefined) first = parts.join(" "); };
process.on("beforeExit", () => {
  const outcomes = ${JSON.stringify(OUTCOMES)};
  const index = outcomes.findIndex((outcome) => first !== undefined && first.startsWith(outcome));
  process.exit(10 + (index < 0 ? outcomes.length : index));
});
${code}`;
  const { verification } = await verifier.verify({ language: "js", code: wrapped, runnable: true });
  if (verification.state !== "failed" || verification.level !== "run") {
    throw new Error(
      `The probe did not report through its exit status: ${JSON.stringify(verification)}`,
    );
  }
  const status = Number(/status (\d+)/u.exec(verification.diagnostic)?.[1]);
  return OUTCOMES[status - 10] ?? "unrecognized";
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
const online = (await runOutside(connectProgram(OUTSIDE_HOST, 443))) === "connected";
const offline = online ? "" : " (control skipped: this computer is offline)";

describe("the verification sandbox denies the network", () => {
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
    expect(await runInside(connectProgram(OUTSIDE_HOST, 443))).toBe("denied EPERM");
  }, 30_000);

  it("cannot connect to a listener on the loopback address, which accepts outside the sandbox", async () => {
    expect(await runOutside(connectProgram("127.0.0.1", port))).toBe("connected");
    expect(await runInside(connectProgram("127.0.0.1", port))).toBe("denied EPERM");
  }, 30_000);

  it.skipIf(!online)(
    `resolves a host name outside the sandbox${offline}`,
    async () => {
      expect(await runOutside(lookupProgram(OUTSIDE_NAME))).toBe("resolved");
    },
    30_000,
  );

  it("cannot resolve a host name inside the sandbox", async () => {
    expect(await runInside(lookupProgram(OUTSIDE_NAME))).toMatch(/^denied /u);
  }, 30_000);
});

describe("the verification sandbox confines files", () => {
  // Stand-ins for the library folder and for the reader's other files under the home directory.
  let library: string;
  let libraryFile: string;
  let personal: string;
  let personalFile: string;
  let outside: string;

  beforeAll(async () => {
    library = await mkdtemp(join(home, "interleaf-verify-test-library-"));
    await mkdir(join(library, "sources"));
    libraryFile = join(library, "sources", "book.md");
    await writeFile(libraryFile, "# A book in the library\n");
    personal = await mkdtemp(join(home, "interleaf-verify-test-home-"));
    personalFile = join(personal, "notes.txt");
    await writeFile(personalFile, "The reader's own notes.\n");
    outside = realpathSync(await mkdtemp(join(tmpdir(), "interleaf-verify-test-outside-")));
  });

  afterAll(async () => {
    for (const dir of [library, personal]) {
      if (dirname(dir) === home && basename(dir).startsWith("interleaf-verify-test-")) {
        await rm(dir, { recursive: true, force: true });
      }
    }
    if (basename(outside).startsWith("interleaf-verify-test-outside-")) {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("cannot read or list a library folder under the home directory", async () => {
    expect(await runOutside(readProgram(libraryFile))).toBe("read 24");
    expect(await runInside(readProgram(libraryFile))).toBe("denied EPERM");
    expect(await runOutside(listProgram(library))).toBe("listed 1");
    expect(await runInside(listProgram(library))).toBe("denied EPERM");
  }, 30_000);

  it("cannot read another file under the home directory or list the home directory", async () => {
    expect(await runOutside(readProgram(personalFile))).toBe("read 24");
    expect(await runInside(readProgram(personalFile))).toBe("denied EPERM");
    expect(await runOutside(listProgram(home))).toMatch(/^listed \d+$/u);
    expect(await runInside(listProgram(home))).toBe("denied EPERM");
  }, 30_000);

  it("reads its own toolchain, which may lie under the home directory", async () => {
    expect(await runInside(readProgram(process.execPath))).toBe("read ");
  }, 30_000);

  it("cannot write outside its temporary directory, and writes inside it", async () => {
    const control = join(outside, "control.txt");
    expect(await runOutside(writeProgram(control))).toBe("wrote");
    expect(await readFile(control, "utf8")).toBe("escaped");

    const escape = join(outside, "escape.txt");
    expect(await runInside(writeProgram(escape))).toBe("denied EPERM");
    expect(existsSync(escape)).toBe(false);
    const homeEscape = join(personal, "escape.txt");
    expect(await runInside(writeProgram(homeEscape))).toBe("denied EPERM");
    expect(existsSync(homeEscape)).toBe(false);

    expect(await runInside(writeProgram("inside.txt"))).toBe("wrote");
  }, 30_000);
});

/**
 * Starts a shell in a session of its own (Node.js calls setsid for a detached child) whose
 * arguments carry `marker`, so the test finds it from outside.
 */
function startEscapedChild(marker: string): string {
  return `const { spawn } = require("node:child_process");
const child = spawn("/bin/sh", ["-c", "sleep 600; :", ${JSON.stringify(marker)}], { detached: true, stdio: "ignore" });
child.unref();
`;
}

function newMarker(): string {
  return `interleaf-escaped-${String(Math.random()).slice(2)}`;
}

async function escapedAlive(marker: string): Promise<boolean> {
  try {
    await execFileAsync("/usr/bin/pgrep", ["-f", marker]);
    return true;
  } catch {
    return false;
  }
}

describe("the verification sandbox limits a program", () => {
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

  it("ends a program at the output limit", async () => {
    const result = await verifier.verify({
      language: "js",
      code: 'for (;;) process.stdout.write("y".repeat(1024));\n',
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

describe("the verification sandbox limits processor time", () => {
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
