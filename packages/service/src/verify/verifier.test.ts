// Verification outcomes per language, checked with the toolchains installed on this computer
// under real sandbox-exec. A language whose toolchain is absent is skipped, and its test names
// say so.

import { realpathSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testSandboxSweep } from "../testing/sandbox-sweep.js";
import { resolveLanguage } from "./languages.js";
import { defaultSearchPath, ToolchainCatalog, type ToolchainKind } from "./toolchains.js";
import { Verifier, type SettledVerification, type VerifyResult } from "./verifier.js";

const typeScriptCompiler = dirname(
  createRequire(import.meta.url).resolve("typescript/package.json"),
);
const home = realpathSync(homedir());
const searchPath = defaultSearchPath(process.env["PATH"], home);
const logged: string[] = [];
const isMacOS = process.platform === "darwin";
const sandboxTest = it.runIf(isMacOS);
const sandboxSweep = isMacOS ? await testSandboxSweep() : undefined;
const verifier = new Verifier({
  log: (message) => logged.push(message),
  sandboxSweep,
  typeScriptCompiler,
  searchPath,
});

const catalog = new ToolchainCatalog({ node: process.execPath, typeScriptCompiler, searchPath });
const present = new Map<ToolchainKind, boolean>();
for (const kind of [
  "javascript",
  "typescript",
  "python",
  "rust",
  "go",
  "c",
  "cpp",
  "swift",
  "shell",
] as const) {
  present.set(kind, isMacOS && (await catalog.detect(kind)).found);
}

const COMMANDS: Readonly<Record<ToolchainKind, string>> = {
  javascript: "Node.js",
  typescript: "the TypeScript compiler",
  python: "python3",
  rust: "rustc",
  go: "go",
  c: "clang",
  cpp: "clang++",
  swift: "swiftc",
  shell: "sh",
};

/** Defines the tests of a language, or one skipped test that names the missing toolchain. */
function describeLanguage(kind: ToolchainKind, title: string, tests: () => void): void {
  if (!isMacOS) {
    describe.skip(title, tests);
  } else if (present.get(kind) === true) {
    describe(title, tests);
  } else {
    describe(title, () => {
      it.skip(`is skipped: ${COMMANDS[kind]} is not installed on this computer`, () => undefined);
    });
  }
}

async function verify(language: string, code: string, runnable = true): Promise<VerifyResult> {
  return verifier.verify({ language, code, runnable });
}

function diagnosticOf(verification: SettledVerification): string {
  return "diagnostic" in verification ? (verification.diagnostic ?? "") : "";
}

/** The diagnostic names neither the temporary directory nor the home directory. */
function expectScrubbed(verification: SettledVerification): void {
  const diagnostic = diagnosticOf(verification);
  expect(diagnostic.length).toBeLessThanOrEqual(4_000);
  expect(diagnostic).not.toContain("margent-verify");
  expect(diagnostic).not.toContain(realpathSync(tmpdir()));
  expect(diagnostic).not.toContain(home);
}

const TIMEOUT = 60_000;

describe("language names", () => {
  it("resolves the aliases of each language", () => {
    const cases: [string, ToolchainKind][] = [
      ["js", "javascript"],
      ["JavaScript", "javascript"],
      ["ts", "typescript"],
      ["typescript", "typescript"],
      ["py", "python"],
      ["Python", "python"],
      ["rs", "rust"],
      ["rust", "rust"],
      ["go", "go"],
      ["golang", "go"],
      ["c", "c"],
      ["cpp", "cpp"],
      ["c++", "cpp"],
      ["swift", "swift"],
      ["sh", "shell"],
      ["bash", "shell"],
      ["shell", "shell"],
    ];
    for (const [name, kind] of cases) {
      expect(resolveLanguage(name)?.toolchain).toBe(kind);
    }
  });

  it("answers noChecker for a language without a checker", async () => {
    expect((await verify("haskell", 'main = putStrLn "hello"')).verification).toEqual({
      state: "unverified",
      reason: "noChecker",
    });
    expect((await verify("", "anything")).verification).toEqual({
      state: "unverified",
      reason: "noChecker",
    });
  });
});

describe.runIf(isMacOS)("missing toolchains", () => {
  it("answers noToolchain for TypeScript without a compiler directory", async () => {
    const without = new Verifier({ log: () => undefined, searchPath, sandboxSweep });
    expect(
      (await without.verify({ language: "ts", code: "", runnable: false })).verification,
    ).toEqual({
      state: "unverified",
      reason: "noToolchain",
    });
  });

  it("answers noToolchain for a toolchain that is not on the search path", async () => {
    const messages: string[] = [];
    const empty = new Verifier({
      log: (message) => messages.push(message),
      searchPath: [],
      sandboxSweep,
    });
    for (const language of ["python", "rust", "go"]) {
      expect((await empty.verify({ language, code: "x", runnable: true })).verification).toEqual({
        state: "unverified",
        reason: "noToolchain",
      });
    }
    expect(messages).toContain(
      "verification toolchain for python not available: python3 was not found on the search path",
    );
  });
});

describe("an unavailable sandbox", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "margent-verify-test-sandbox-"));
  });

  afterAll(async () => {
    if (basename(dir).startsWith("margent-verify-test-sandbox-")) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("answers noToolchain and logs why when sandbox-exec is missing", async () => {
    const messages: string[] = [];
    const missing = join(dir, "missing-sandbox-exec");
    const without = new Verifier({
      log: (message) => messages.push(message),
      sandboxSweep,
      sandboxExec: missing,
    });
    for (const language of ["js", "sh"]) {
      expect(
        (await without.verify({ language, code: "true", runnable: true })).verification,
      ).toEqual({ state: "unverified", reason: "noToolchain" });
    }
    expect(messages).toEqual([
      `verification sandbox unavailable, listings stay unverified: ${missing} is missing or not executable`,
    ]);
  });

  sandboxTest("answers noToolchain and logs why without the sandbox sweep helper", async () => {
    const messages: string[] = [];
    const missing = join(dir, "missing-sandbox-sweep");
    for (const sweep of [undefined, missing]) {
      messages.length = 0;
      const without = new Verifier({
        log: (message) => messages.push(message),
        sandboxSweep: sweep,
      });
      expect(
        (await without.verify({ language: "js", code: "true", runnable: true })).verification,
      ).toEqual({ state: "unverified", reason: "noToolchain" });
      expect(messages).toEqual([
        `verification sandbox unavailable, listings stay unverified: ${
          sweep === undefined
            ? "the sandbox sweep helper is not installed"
            : `${missing} is missing or not executable`
        }`,
      ]);
    }
  });

  sandboxTest(
    "answers noToolchain and logs why when sandbox-exec refuses the profile",
    async () => {
      // Stands in for a sandbox-exec that cannot apply profiles; it runs nothing.
      const refusing = join(dir, "refusing-sandbox-exec");
      await writeFile(
        refusing,
        '#!/bin/sh\necho "sandbox-exec: sandbox_apply: Operation not permitted" >&2\nexit 71\n',
      );
      await chmod(refusing, 0o755);
      const messages: string[] = [];
      const refused = new Verifier({
        log: (message) => messages.push(message),
        sandboxSweep,
        sandboxExec: refusing,
      });
      expect(
        (await refused.verify({ language: "js", code: "console.log(1);", runnable: true }))
          .verification,
      ).toEqual({ state: "unverified", reason: "noToolchain" });
      expect(messages).toEqual([
        "verification sandbox unavailable, listings stay unverified: sandbox-exec: sandbox_apply: Operation not permitted",
      ]);
    },
  );

  sandboxTest("verifies again once the sandbox works after a failed probe", async () => {
    // Fails like a shell that may not start another process until the file `busy` is gone.
    const busy = join(dir, "busy");
    const recovering = join(dir, "recovering-sandbox-exec");
    await writeFile(busy, "");
    await writeFile(
      recovering,
      `#!/bin/sh\nif [ -e "${busy}" ]; then echo "/bin/sh: fork: Resource temporarily unavailable" >&2; exit 1; fi\nexec /usr/bin/sandbox-exec "$@"\n`,
    );
    await chmod(recovering, 0o755);
    const messages: string[] = [];
    const recovered = new Verifier({
      log: (message) => messages.push(message),
      sandboxSweep,
      sandboxExec: recovering,
    });
    const verify = async () =>
      (await recovered.verify({ language: "js", code: "1;\n", runnable: false })).verification;
    expect(await verify()).toEqual({ state: "unverified", reason: "noToolchain" });
    expect(await verify()).toEqual({ state: "unverified", reason: "noToolchain" });
    expect(messages).toEqual([
      "verification sandbox unavailable, listings stay unverified: /bin/sh: fork: Resource temporarily unavailable",
    ]);
    await rm(busy);
    expect(await verify()).toMatchObject({ state: "verified", level: "syntax" });
  });

  sandboxTest(
    "answers noToolchain and logs why when sandbox-exec refuses a step's profile",
    async () => {
      // Lets the real sandbox-exec run the probe, and refuses every other step.
      const refusingSteps = join(dir, "refusing-steps-sandbox-exec");
      await writeFile(
        refusingSteps,
        '#!/bin/sh\nif [ "$3" = /bin/sh ]; then exec /usr/bin/sandbox-exec "$@"; fi\necho "sandbox-exec: unbound variable: x at $2" >&2\nexit 65\n',
      );
      await chmod(refusingSteps, 0o755);
      const messages: string[] = [];
      const refused = new Verifier({
        log: (message) => messages.push(message),
        sandboxSweep,
        sandboxExec: refusingSteps,
      });
      expect(
        (await refused.verify({ language: "js", code: "console.log(1);", runnable: true }))
          .verification,
      ).toEqual({ state: "unverified", reason: "noToolchain" });
      expect(messages).toContainEqual(
        "verification sandbox refused the profile for javascript (sandbox-exec exited with status 65)",
      );
      expect(messages.join("\n")).not.toContain("unbound variable");
    },
  );

  sandboxTest(
    "does not take a run that imitates a refusal for one, and logs nothing it printed",
    async () => {
      const messages: string[] = [];
      const logging = new Verifier({ log: (message) => messages.push(message), sandboxSweep });
      const { verification } = await logging.verify({
        language: "js",
        code: 'process.stderr.write("sandbox-exec: printed-token-3\\n");\nprocess.exit(65);\n',
        runnable: true,
      });
      expect(verification).toMatchObject({
        state: "failed",
        level: "run",
        diagnostic: "The program exited with a nonzero status.",
      });
      expect(messages.join("\n")).not.toContain("printed-token-3");
    },
  );
});

describeLanguage("javascript", "JavaScript", () => {
  it(
    "verifies a program at run level and answers nothing it printed",
    async () => {
      const result = await verify("js", 'console.log("hello", 6 * 7);\n');
      expect(result.verification).toEqual({
        state: "verified",
        level: "run",
        toolchain: `Node.js ${process.version}`,
      });
      expect(Object.keys(result)).toEqual(["verification"]);
    },
    TIMEOUT,
  );

  it(
    "leaves what a failing run printed out of its diagnostic",
    async () => {
      const { verification } = await verify(
        "js",
        'console.log("printed-token-1");\nconsole.error("printed-token-2");\nprocess.exit(3);\n',
      );
      expect(verification).toEqual({
        state: "failed",
        level: "run",
        toolchain: `Node.js ${process.version}`,
        diagnostic: "The program exited with a nonzero status.",
      });
    },
    TIMEOUT,
  );

  it(
    "verifies a module with imports and top-level await",
    async () => {
      const result = await verify(
        "js",
        'import { join } from "node:path";\nconsole.log(join("a", await Promise.resolve("b")));\n',
      );
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    },
    TIMEOUT,
  );

  it(
    "verifies a fragment that is not runnable at syntax level only",
    async () => {
      const result = await verify("js", "const total = items.reduce((a, b) => a + b, 0);\n", false);
      expect(result.verification).toMatchObject({ state: "verified", level: "syntax" });
    },
    TIMEOUT,
  );

  it(
    "fails a syntax error at syntax level",
    async () => {
      const { verification } = await verify("js", "console.log(1;\n");
      expect(verification).toMatchObject({ state: "failed", level: "syntax" });
      expect(diagnosticOf(verification)).toContain("SyntaxError");
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "fails a program that throws at run level, with how it ended as the diagnostic",
    async () => {
      const { verification } = await verify("js", 'throw new Error("broken");\n');
      expect(verification).toMatchObject({ state: "failed", level: "run" });
      expect(diagnosticOf(verification)).toBe("The program exited with a nonzero status.");
    },
    TIMEOUT,
  );

  it(
    "answers packages for a missing package",
    async () => {
      const { verification } = await verify(
        "js",
        'import pad from "margent-missing-package";\nconsole.log(pad);\n',
      );
      // The run reported the missing package; what it printed stays in the verifier.
      expect(verification).toEqual({ state: "unverified", reason: "packages" });
    },
    TIMEOUT,
  );
});

describeLanguage("typescript", "TypeScript", () => {
  it(
    "verifies a program at run level",
    async () => {
      const result = await verify(
        "ts",
        'enum Color { Red = "red" }\nconst name: string = Color.Red;\nconsole.log(name.toUpperCase());\n',
      );
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
      expect(result.verification).toHaveProperty(
        "toolchain",
        expect.stringMatching(/^TypeScript /u),
      );
    },
    TIMEOUT,
  );

  it(
    "verifies a fragment that is not runnable at syntax level only",
    async () => {
      const result = await verify("typescript", "const n: number = undefinedName + 1;\n", false);
      expect(result.verification).toMatchObject({ state: "verified", level: "syntax" });
    },
    TIMEOUT,
  );

  it(
    "fails a syntax error at syntax level",
    async () => {
      const { verification } = await verify("ts", "const = 1;\n");
      expect(verification).toMatchObject({ state: "failed", level: "syntax" });
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "fails a type error at compile level",
    async () => {
      const { verification } = await verify("ts", 'const n: number = "seven";\nconsole.log(n);\n');
      expect(verification).toMatchObject({ state: "failed", level: "compile" });
      expect(diagnosticOf(verification)).toContain("TS2322");
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "answers packages for a missing module",
    async () => {
      const { verification } = await verify(
        "ts",
        'import pad from "margent-missing-package";\nconsole.log(pad);\n',
      );
      expect(verification).toMatchObject({ state: "unverified", reason: "packages" });
      expect(diagnosticOf(verification)).toContain("TS2307");
    },
    TIMEOUT,
  );
});

describeLanguage("python", "Python", () => {
  it(
    "verifies a program at run level",
    async () => {
      const result = await verify("py", "print(sum(int(x) for x in [6, 7, 29]))\n");
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    },
    TIMEOUT,
  );

  it(
    "fails a syntax error at syntax level",
    async () => {
      const { verification } = await verify("python", "def broken(:\n    pass\n");
      expect(verification).toMatchObject({ state: "failed", level: "syntax" });
      expect(diagnosticOf(verification)).toContain("SyntaxError");
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "fails a program that exits with an error at run level",
    async () => {
      const { verification } = await verify("py", "raise SystemExit(3)\n");
      expect(verification).toMatchObject({ state: "failed", level: "run" });
      expect(diagnosticOf(verification)).toBe("The program exited with a nonzero status.");
    },
    TIMEOUT,
  );

  it(
    "answers packages for a missing module",
    async () => {
      const { verification } = await verify("py", "import margent_missing_module\n");
      expect(verification).toEqual({ state: "unverified", reason: "packages" });
    },
    TIMEOUT,
  );
});

describeLanguage("rust", "Rust", () => {
  it(
    "verifies a program at run level",
    async () => {
      const result = await verify(
        "rs",
        'fn main() {\n    let v = vec![6u32, 7];\n    println!("{}", v.iter().product::<u32>());\n}\n',
      );
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
      expect(result.verification).toHaveProperty("toolchain", expect.stringMatching(/^rustc /u));
    },
    TIMEOUT,
  );

  it(
    "verifies an item without a main function at syntax level",
    async () => {
      const result = await verify("rust", "pub fn double(x: u32) -> u32 {\n    x * 2\n}\n", false);
      expect(result.verification).toMatchObject({ state: "verified", level: "syntax" });
    },
    TIMEOUT,
  );

  it(
    "fails a syntax error at syntax level",
    async () => {
      const { verification } = await verify("rs", "fn main() {\n    let = 1;\n}\n");
      expect(verification).toMatchObject({ state: "failed", level: "syntax" });
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "fails a program that panics at run level",
    async () => {
      const { verification } = await verify("rs", 'fn main() {\n    panic!("broken");\n}\n');
      expect(verification).toMatchObject({ state: "failed", level: "run" });
      expect(diagnosticOf(verification)).toBe("The program exited with a nonzero status.");
    },
    TIMEOUT,
  );

  it(
    "answers packages for a missing crate",
    async () => {
      const { verification } = await verify(
        "rs",
        'use rand::Rng;\n\nfn main() {\n    println!("{}", rand::thread_rng().gen::<u8>());\n}\n',
      );
      expect(verification).toMatchObject({ state: "unverified", reason: "packages" });
      expect(diagnosticOf(verification)).toContain("E0432");
    },
    TIMEOUT,
  );
});

describeLanguage("go", "Go", () => {
  it(
    "verifies a program at run level",
    async () => {
      const result = await verify(
        "go",
        'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println(6 * 7) }\n',
      );
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    },
    TIMEOUT,
  );

  it(
    "fails a syntax error at syntax level",
    async () => {
      const { verification } = await verify("golang", "package main\n\nfunc main() {\n");
      expect(verification).toMatchObject({ state: "failed", level: "syntax" });
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "fails a type error at compile level",
    async () => {
      const { verification } = await verify(
        "go",
        'package main\n\nfunc main() { var n int = "seven"; _ = n }\n',
      );
      expect(verification).toMatchObject({ state: "failed", level: "compile" });
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "answers packages for a missing module",
    async () => {
      const { verification } = await verify(
        "go",
        'package main\n\nimport "github.com/margent/missing"\n\nfunc main() { missing.Run() }\n',
      );
      expect(verification).toMatchObject({ state: "unverified", reason: "packages" });
    },
    TIMEOUT,
  );
});

describeLanguage("c", "C", () => {
  it(
    "verifies a program at run level",
    async () => {
      const result = await verify(
        "c",
        '#include <stdio.h>\n\nint main(void) {\n    printf("%d\\n", 6 * 7);\n    return 0;\n}\n',
      );
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    },
    TIMEOUT,
  );

  it(
    "fails a syntax error at syntax level",
    async () => {
      const { verification } = await verify("c", "int main(void) {\n    return 0\n}\n");
      expect(verification).toMatchObject({ state: "failed", level: "syntax" });
      expect(diagnosticOf(verification)).toContain("main.c:2");
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "fails a program that exits with an error at run level",
    async () => {
      const { verification } = await verify("c", "int main(void) {\n    return 4;\n}\n");
      expect(verification).toMatchObject({ state: "failed", level: "run" });
      expect(diagnosticOf(verification)).toBe("The program exited with a nonzero status.");
    },
    TIMEOUT,
  );

  it(
    "answers packages for a missing library header",
    async () => {
      const { verification } = await verify(
        "c",
        "#include <margent_missing/library.h>\n\nint main(void) { return 0; }\n",
      );
      expect(verification).toMatchObject({ state: "unverified", reason: "packages" });
    },
    TIMEOUT,
  );
});

describeLanguage("cpp", "C++", () => {
  it(
    "verifies a program at run level",
    async () => {
      const result = await verify(
        "c++",
        "#include <iostream>\n#include <vector>\n\nint main() {\n    std::vector<int> v{6, 7};\n    std::cout << v[0] * v[1] << '\\n';\n}\n",
      );
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    },
    TIMEOUT,
  );

  it(
    "fails an undefined function at compile level, where it is linked",
    async () => {
      const { verification } = await verify(
        "cpp",
        "int helper();\n\nint main() { return helper(); }\n",
      );
      expect(verification).toMatchObject({ state: "failed", level: "compile" });
      expectScrubbed(verification);
    },
    TIMEOUT,
  );
});

describeLanguage("swift", "Swift", () => {
  it(
    "verifies a program at run level",
    async () => {
      const result = await verify("swift", "let factors = [6, 7]\nprint(factors.reduce(1, *))\n");
      expect(result.verification).toMatchObject({ state: "verified", level: "run" });
    },
    TIMEOUT,
  );

  it(
    "fails a syntax error at syntax level",
    async () => {
      const { verification } = await verify("swift", "let = 1\n");
      expect(verification).toMatchObject({ state: "failed", level: "syntax" });
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "fails a type error at compile level",
    async () => {
      const { verification } = await verify("swift", 'let n: Int = "seven"\nprint(n)\n');
      expect(verification).toMatchObject({ state: "failed", level: "compile" });
      expectScrubbed(verification);
    },
    TIMEOUT,
  );

  it(
    "answers packages for a missing module",
    async () => {
      const { verification } = await verify("swift", "import MargentMissingModule\n\nprint(1)\n");
      expect(verification).toMatchObject({ state: "unverified", reason: "packages" });
    },
    TIMEOUT,
  );
});

describeLanguage("shell", "Shell", () => {
  it(
    "verifies a script at syntax level, since shell has no run step",
    async () => {
      const result = await verify("bash", 'for n in 6 7; do\n  echo "$n"\ndone\n');
      expect(result.verification).toMatchObject({ state: "verified", level: "syntax" });
    },
    TIMEOUT,
  );

  it(
    "fails a syntax error at syntax level",
    async () => {
      const { verification } = await verify("sh", "if true; then\n  echo yes\n");
      expect(verification).toMatchObject({ state: "failed", level: "syntax" });
      expectScrubbed(verification);
    },
    TIMEOUT,
  );
});

describeLanguage("javascript", "the queue", () => {
  it(
    "runs at most two verifications at once",
    async () => {
      // Three programs that each take 700 ms finish in one round with three slots and need two
      // rounds with two.
      const program = "setTimeout(() => undefined, 700);\n";
      const started = performance.now();
      const results = await Promise.all([1, 2, 3].map(() => verify("js", program)));
      for (const result of results) {
        expect(result.verification).toMatchObject({ state: "verified", level: "run" });
      }
      expect(performance.now() - started).toBeGreaterThanOrEqual(1400);
    },
    TIMEOUT,
  );

  it(
    "rejects an aborted verification and ends its program",
    async () => {
      const controller = new AbortController();
      const pending = verifier.verify({
        language: "js",
        code: "for (;;) {}\n",
        runnable: true,
        signal: controller.signal,
      });
      setTimeout(() => {
        controller.abort(new Error("no longer needed"));
      }, 500);
      await expect(pending).rejects.toThrow("no longer needed");
    },
    TIMEOUT,
  );
});

sandboxTest("logs each toolchain once", () => {
  const javascript = logged.filter((line) =>
    line.startsWith("verification toolchain for javascript"),
  );
  expect(javascript).toHaveLength(1);
});

describe("toolchain roots", () => {
  sandboxTest(
    "does not use a toolchain whose installation directory holds a protected folder",
    async () => {
      const messages: string[] = [];
      const guarded = new Verifier({
        log: (message) => messages.push(message),
        sandboxSweep,
        protectedFolders: [join(dirname(process.execPath), "library")],
      });
      const { verification } = await guarded.verify({
        language: "js",
        code: "1;\n",
        runnable: false,
      });
      expect(verification).toEqual({ state: "unverified", reason: "noToolchain" });
      expect(messages).toContainEqual(
        expect.stringContaining("verification toolchain for javascript not used"),
      );
    },
  );

  it("counts a root that is the home directory or one of its ancestors as covering it", async () => {
    const { covers } = await import("./verifier.js");
    expect(covers("/Users/reader", "/Users/reader")).toBe(true);
    expect(covers("/Users", "/Users/reader")).toBe(true);
    expect(covers("/", "/Users/reader")).toBe(true);
    expect(covers("/Users/reader/.local/share/fnm", "/Users/reader")).toBe(false);
    expect(covers("/Users/read", "/Users/reader")).toBe(false);
  });
});
