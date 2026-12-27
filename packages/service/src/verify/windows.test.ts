// Run against the installed Windows supervisor. The only network peer is a disposable loopback
// listener and the only private data is a sentinel in our own temporary test directory.
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Verifier, WORKSPACE_FOLDER, type VerifierOptions } from "./verifier.js";
import { COMPILE_LIMITS, RUN_LIMITS, type StepResult } from "./runner.js";
import { PathScrubber } from "./text.js";
import { buildWindowsGo } from "./windows-tools.js";
import {
  createWindowsWorkspace,
  IsolationUnavailable,
  ownsWindowsWorkspace,
  WindowsSandbox,
} from "./windows.js";

const directory = fileURLToPath(new URL("../../../../apps/windows/Verifier/bin", import.meta.url));
const runtime = resolve(process.env["MARGENT_TEST_RUNTIME"] ?? directory);
const supervisor = join(runtime, "margent-verify.exe");
const staged = process.env["MARGENT_TEST_RUNTIME"] !== undefined;
const run = process.platform === "win32" && (staged || existsSync(supervisor));
const logs: string[] = [];
const options: VerifierOptions = {
  windowsSandbox: supervisor,
  sandboxSweep: undefined,
  node: staged ? join(runtime, "node.exe") : process.execPath,
  typeScriptCompiler: staged
    ? join(runtime, "typescript")
    : dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
  log: (message) => logs.push(message),
};
const verifier = new Verifier(options);
const timeout = 90000;

it("scrubs Windows diagnostics with compiler casing, slash and JSON escaping conventions", () => {
  const home = "C:\\Users\\Li.(test)+";
  const root = home + "\\AppData\\Local\\Temp\\margent-verify\\741-AbcDef";
  const scrubber = new PathScrubber(root, home);
  const diagnostic = [
    root.toLowerCase() + "\\work\\main.swift",
    root.toUpperCase().replaceAll("\\", "/") + "/work/example.ts",
    JSON.stringify(home.toLowerCase() + "\\other"),
    "C:\\Users\\LiZtest",
  ].join("\n");
  expect(scrubber.scrub(diagnostic)).toBe(
    [
      "<tmp>\\work\\main.swift",
      "<tmp>/work/example.ts",
      JSON.stringify("~\\other"),
      "C:\\Users\\LiZtest",
    ].join("\n"),
  );
});

it("confirms a Go device failure independently before reporting an unavailable compiler", async () => {
  const step = {
    level: "compile",
    executable: "go.exe",
    args: ["build", "-o", "main", "main.go"],
  } as const;
  const denied: StepResult = {
    termination: { kind: "exited", code: 1 },
    stdout: "",
    stderr: "go: error obtaining buildID for go tool compile: open NUL: Access is denied.\r\n",
    elapsedMs: 210,
    sweptProcesses: 0,
  };
  const attempt = (control: StepResult) =>
    buildWindowsGo(step, COMPILE_LIMITS, (command, limits) => {
      if (command.args.includes("main.go")) {
        expect(command.args).toEqual(["build", "-p", "2", "-o", "main", "main.go"]);
        return Promise.resolve(denied);
      }
      expect(command.args).toEqual(["build", "-p", "2", "unicode/utf8"]);
      expect(limits).toEqual({
        ...COMPILE_LIMITS,
        timeMs: COMPILE_LIMITS.timeMs - denied.elapsedMs,
      });
      return Promise.resolve(control);
    });
  await expect(attempt(denied)).rejects.toThrow(IsolationUnavailable);
  await expect(
    attempt({ ...denied, termination: { kind: "exited", code: 0 }, stderr: "" }),
  ).resolves.toBe(denied);
});

describe.runIf(run)("isolated Windows code listings", () => {
  let privateFolder: string;
  let sentinel: string;
  let workspaceNames: string[];
  async function workspaces() {
    const folder = join(tmpdir(), WORKSPACE_FOLDER);
    if (!existsSync(folder)) return [];
    return (await readdir(folder))
      .filter((name) => name.startsWith(String(process.pid) + "-"))
      .sort();
  }
  beforeAll(async () => {
    privateFolder = await mkdtemp(join(tmpdir(), "margent-private-"));
    sentinel = join(privateFolder, "library.txt");
    await writeFile(sentinel, "private-test-sentinel");
    workspaceNames = await workspaces();
  });
  afterAll(async () => {
    await rm(privateFolder, { recursive: true, force: true });
    expect(await workspaces()).toEqual(workspaceNames);
    expect(logs.join("\n")).not.toContain("private-test-sentinel");
  });

  async function verify(language: string, code: string, runnable = true) {
    return (await verifier.verify({ language, code, runnable })).verification;
  }

  it(
    "applies the shared syntax, compile and run levels to the shipped runtimes",
    async () => {
      expect(await verify("js", "const x = ;")).toMatchObject({ state: "failed", level: "syntax" });
      expect(
        await verify(
          "js",
          'import {join} from "node:path"; console.log(join("a", await Promise.resolve("b")));',
        ),
      ).toMatchObject({ state: "verified", level: "run" });
      expect(await verify("ts", "const x: = 3")).toMatchObject({
        state: "failed",
        level: "syntax",
      });
      expect(await verify("ts", "const x: number = 'str';")).toMatchObject({
        state: "failed",
        level: "compile",
      });
      expect(await verify("ts", "const x: number = 3; console.log(x);")).toMatchObject({
        state: "verified",
        level: "run",
      });
      const failed = await verify("js", 'console.error("private-test-sentinel"); process.exit(3)');
      expect(failed).toMatchObject({
        state: "failed",
        level: "run",
        diagnostic: "The program exited with a nonzero status.",
      });
      expect(await verify("js", 'require("missing-example-dependency");')).toEqual({
        state: "unverified",
        reason: "packages",
      });
    },
    timeout,
  );

  it(
    "keeps missing tools and unavailable isolation unverified",
    async () => {
      const without = new Verifier({
        ...options,
        windowsSandbox: join(privateFolder, "absent.exe"),
      });
      const result = await without.verify({ language: "js", code: "const x = 3", runnable: true });
      expect(result.verification).toEqual({ state: "unverified", reason: "noToolchain" });
      const incomplete = join(privateFolder, "partial-typescript");
      await mkdir(join(incomplete, "lib"), { recursive: true });
      await writeFile(join(incomplete, "package.json"), "{}");
      const damaged = new Verifier({ ...options, typeScriptCompiler: incomplete });
      expect(
        (await damaged.verify({ language: "ts", code: "const value = 1", runnable: true }))
          .verification,
      ).toEqual({
        state: "unverified",
        reason: "noToolchain",
      });
      const empty = new Verifier({ ...options, typeScriptCompiler: undefined, searchPath: [] });
      for (const language of ["ts", "python", "rust", "go", "c", "cpp", "swift", "sh"]) {
        expect((await empty.verify({ language, code: "", runnable: true })).verification).toEqual({
          state: "unverified",
          reason: "noToolchain",
        });
      }
    },
    timeout,
  );

  it(
    "allows its own scratch files and denies a private file, outside writes and loopback connections",
    async () => {
      const listener = createServer((socket) => socket.end());
      let connected = false;
      listener.on("connection", () => {
        connected = true;
      });
      listener.listen(0, "127.0.0.1");
      await once(listener, "listening");
      const port = (listener.address() as AddressInfo).port;
      try {
        const code = [
          'const fs = require("node:fs");',
          'fs.writeFileSync("own.txt","inside");',
          'if(fs.readFileSync("own.txt","utf8") !== "inside") process.exit(1);',
          "const file = " + JSON.stringify(sentinel) + ";",
          "try { fs.readFileSync(file); process.exit(2); } catch {}",
          'try { fs.writeFileSync(file,"changed"); process.exit(3); } catch {}',
          'const client = require("node:net").connect(' + String(port) + ',"127.0.0.1");',
          'client.once("connect", () => process.exit(4));',
          'client.once("error", () => process.exit(0));',
          "client.setTimeout(2000, () => process.exit(0));",
        ].join("\n");
        expect(await verify("js", code)).toMatchObject({ state: "verified", level: "run" });
        expect(connected).toBe(false);
        expect(await readFile(sentinel, "utf8")).toBe("private-test-sentinel");
      } finally {
        listener.close();
      }
    },
    timeout,
  );

  it(
    "bounds output, ends the job on timeout and cancels before workspace removal",
    async () => {
      const overflow = await verify("js", 'process.stdout.write("x".repeat(100000));');
      expect(overflow).toMatchObject({ state: "failed", level: "run" });
      expect(overflow).toHaveProperty("diagnostic", expect.stringContaining("output exceeded"));
      const timedOut = await verify("js", "setTimeout(()=>{},30000)");
      expect(timedOut).toMatchObject({ state: "failed", level: "run" });
      expect(timedOut).toHaveProperty("diagnostic", expect.stringContaining("time limit"));
      const abort = new AbortController();
      const task = verifier.verify({
        language: "js",
        code: "setTimeout(()=>{},30000)",
        runnable: true,
        signal: abort.signal,
      });
      const timer = setTimeout(() => {
        abort.abort(new Error("cancel test"));
      }, 1800);
      try {
        await expect(task).rejects.toThrow("cancel test");
      } finally {
        clearTimeout(timer);
      }
      expect(await workspaces()).toEqual(workspaceNames);
    },
    timeout,
  );

  it("creates private workspaces exclusively and refuses junctions during setup and cleanup", async () => {
    const parent = join(privateFolder, WORKSPACE_FOLDER);
    const root = join(parent, "123-abcdef");
    await createWindowsWorkspace(supervisor, root);
    await writeFile(join(root, "existing.txt"), "keep");
    expect(await ownsWindowsWorkspace(supervisor, root)).toBe(true);
    await expect(createWindowsWorkspace(supervisor, root)).rejects.toThrow(IsolationUnavailable);
    expect(await readFile(join(root, "existing.txt"), "utf8")).toBe("keep");

    const alias = join(parent, "123-ab1234");
    await symlink(root, alias, "junction");
    expect(await ownsWindowsWorkspace(supervisor, alias)).toBe(false);
    const other = join(privateFolder, "other");
    await mkdir(other);
    const redirected = join(other, WORKSPACE_FOLDER);
    await symlink(parent, redirected, "junction");
    expect(await ownsWindowsWorkspace(supervisor, join(redirected, "123-abcdef"))).toBe(false);
    await expect(
      createWindowsWorkspace(supervisor, join(redirected, "123-123abc")),
    ).rejects.toThrow(IsolationUnavailable);
    expect(existsSync(join(parent, "123-123abc"))).toBe(false);
  });

  it(
    "ends descendants even on normal exit and distinguishes writes from stdout",
    async () => {
      const root = join(privateFolder, WORKSPACE_FOLDER, "123-100001");
      await createWindowsWorkspace(supervisor, root);
      try {
        expect(await ownsWindowsWorkspace(supervisor, root)).toBe(true);
        expect(await ownsWindowsWorkspace(supervisor, privateFolder)).toBe(false);
        const sandbox = new WindowsSandbox(supervisor, root);
        const tool = await sandbox.prepare(
          "javascript",
          { node: options.node ?? process.execPath, searchPath: [] },
          [privateFolder],
        );
        if (tool.kind !== "javascript") throw new Error("Missing Node.js runtime");
        const run = (code: string, fileBytes = RUN_LIMITS.fileBytes) =>
          sandbox.run(
            {
              level: "run",
              executable: tool.executable,
              args: ["-e", code],
            },
            { ...RUN_LIMITS, fileBytes },
          );
        const child = await run(
          [
            'const {spawn} = require("node:child_process");',
            'const {existsSync} = require("node:fs");',
            // Wait for the actual child program, not just a successful CreateProcess.
            `const script = 'require("node:fs").writeFileSync("ready","1");setTimeout(()=>{},30000)';`,
            // Node ends attached children when it exits on Windows. Only a detached child is left to sweep.
            'const p = spawn(process.execPath, ["--preserve-symlinks", "--preserve-symlinks-main", "-e", script], {stdio:"inherit", detached:true});',
            "const timer = setInterval(() => {",
            '  if (!existsSync("ready")) return;',
            "  clearInterval(timer); console.log(p.pid); p.unref();",
            "}, 10);",
            'p.once("exit", () => { clearInterval(timer); process.exitCode = 1; });',
          ].join("\n"),
        );
        expect(child.termination, child.stderr).toEqual({ kind: "exited", code: 0 });
        expect(child.sweptProcesses).toBeGreaterThanOrEqual(1);
        expect(child.stdout.trim()).toMatch(/^[1-9]\d*$/u);
        expect(() => process.kill(Number(child.stdout), 0)).toThrow(/ESRCH/u);
        const writer = await run(
          'require("node:fs").writeFileSync("scratch.bin",Buffer.alloc(65536))',
          16384,
        );
        expect(writer.termination).toEqual({ kind: "limit", limit: "writes" });
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
      }
    },
    timeout,
  );

  for (const [language, good, bad] of [
    ["python", 'print("Hello")', "if bad syntax"],
    ["sh", "echo hello", "if then"],
    ["c", '#include <stdio.h>\nint main(void){ puts("ok"); return 0; }', "int main( {"],
    ["cpp", "#include <iostream>\nint main(){ std::cout << 3; }", "int main( {"],
    ["rust", 'fn main(){ println!("hello"); }', "fn bad( {"],
    [
      "go",
      'package main\nimport "fmt"\nfunc main(){ fmt.Println(3) }',
      "package main\nfunc bad( {",
    ],
    ["swift", "print(42)", "func bad( {"],
  ] as const) {
    it(
      "checks valid listings when available: " + language,
      async (context) => {
        const valid = await verify(language, good);
        if (valid.state === "unverified" && valid.reason === "noToolchain")
          context.skip(logs.at(-1) ?? "Not installed");
        expect(valid, valid.state === "failed" ? valid.diagnostic : undefined).toMatchObject({
          state: "verified",
          level: language === "sh" ? "syntax" : "run",
        });
      },
      timeout,
    );
    it(
      "rejects invalid syntax when available: " + language,
      async (context) => {
        const invalid = await verify(language, bad, false);
        if (invalid.state === "unverified" && invalid.reason === "noToolchain")
          context.skip(logs.at(-1) ?? "Not installed");
        expect(invalid).toMatchObject({ state: "failed", level: "syntax" });
        expect(JSON.stringify(invalid)).not.toContain(WORKSPACE_FOLDER);
      },
      timeout,
    );
  }
});
