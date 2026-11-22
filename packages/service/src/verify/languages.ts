// The languages the verifier checks, the names a listing may give them, and the steps that check
// a listing of each.
//
// A runnable listing goes through every step of its language: the syntax check, the compilation
// where the language compiles, and the run where the language runs. A listing that is not
// runnable has the syntax check only. Steps read and write files relative to the temporary
// directory, which is their working directory.

import { join } from "node:path";
import type { Toolchain, ToolchainKind } from "./toolchains.js";

export type VerificationLevel = "syntax" | "compile" | "run";

export interface PlannedStep {
  readonly level: VerificationLevel;
  readonly executable: string;
  readonly args: readonly string[];
}

export interface LanguageSpec {
  readonly toolchain: ToolchainKind;
  /** The listing's file name in the temporary directory. */
  readonly sourceFile: string;
  /** A diagnostic that says an imported module, crate, or package is missing. */
  readonly missingPackage: RegExp | undefined;
}

const LANGUAGES: Readonly<Record<ToolchainKind, LanguageSpec>> = {
  javascript: {
    toolchain: "javascript",
    sourceFile: "main.js",
    missingPackage: /\bERR_MODULE_NOT_FOUND\b|\bCannot find (?:module|package) '/u,
  },
  typescript: {
    toolchain: "typescript",
    sourceFile: "main.ts",
    missingPackage:
      /\berror TS(?:2307|2580|2591|2792)\b|\bERR_MODULE_NOT_FOUND\b|\bCannot find (?:module|package) '/u,
  },
  python: {
    toolchain: "python",
    sourceFile: "main.py",
    missingPackage: /\bModuleNotFoundError\b/u,
  },
  rust: {
    toolchain: "rust",
    sourceFile: "main.rs",
    missingPackage: /\berror\[E0(?:432|463)\]|\bunlinked crate\b|\bmissing a crate named\b/u,
  },
  go: {
    toolchain: "go",
    sourceFile: "main.go",
    missingPackage:
      /\bcannot find package\b|\bno required module provides package\b|\bcannot find module providing package\b|\bis not in std\b/u,
  },
  c: {
    toolchain: "c",
    sourceFile: "main.c",
    missingPackage: /\bfatal error: '[^']+' file not found\b/u,
  },
  cpp: {
    toolchain: "cpp",
    sourceFile: "main.cpp",
    missingPackage: /\bfatal error: '[^']+' file not found\b/u,
  },
  swift: {
    toolchain: "swift",
    sourceFile: "main.swift",
    missingPackage: /\berror: no such module\b/u,
  },
  shell: {
    toolchain: "shell",
    sourceFile: "main.sh",
    missingPackage: undefined,
  },
};

/** Names a listing may give its language, in lowercase, with the language they name. */
const ALIASES: Readonly<Record<string, ToolchainKind>> = {
  js: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  node: "javascript",
  nodejs: "javascript",
  ts: "typescript",
  typescript: "typescript",
  mts: "typescript",
  cts: "typescript",
  py: "python",
  python: "python",
  python3: "python",
  rs: "rust",
  rust: "rust",
  go: "go",
  golang: "go",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  cxx: "cpp",
  cc: "cpp",
  swift: "swift",
  sh: "shell",
  bash: "shell",
  shell: "shell",
};

/** The language a listing's language name stands for, or undefined when no checker exists. */
export function resolveLanguage(name: string): LanguageSpec | undefined {
  const kind = ALIASES[name.trim().toLowerCase()];
  return kind === undefined ? undefined : LANGUAGES[kind];
}

/** Turns TypeScript into JavaScript and reports only syntax diagnostics. */
export const TYPESCRIPT_SYNTAX_SCRIPT = `"use strict";
const fs = require("node:fs");
const path = require("node:path");
const ts = require(path.join(process.argv[2], "lib", "typescript.js"));
const result = ts.transpileModule(fs.readFileSync("main.ts", "utf8"), {
  fileName: "main.ts",
  reportDiagnostics: true,
  compilerOptions: {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleDetection: ts.ModuleDetectionKind.Force,
  },
});
const diagnostics = result.diagnostics ?? [];
if (diagnostics.length > 0) {
  process.stderr.write(
    ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: () => process.cwd(),
      getNewLine: () => "\\n",
    }),
  );
  process.exit(1);
}
fs.writeFileSync("main.js", result.outputText);
`;

export const TYPESCRIPT_SYNTAX_SCRIPT_FILE = "typescript-syntax.cjs";

/** The steps that check a listing with a toolchain, in order. */
export function planSteps(
  toolchain: Toolchain,
  runnable: boolean,
  temporaryDirectory: string,
): PlannedStep[] {
  const steps = allSteps(toolchain, temporaryDirectory);
  return runnable ? steps : steps.filter((step) => step.level === "syntax");
}

function allSteps(toolchain: Toolchain, temporaryDirectory: string): PlannedStep[] {
  const binary = "./main";
  switch (toolchain.kind) {
    case "javascript":
      return [
        { level: "syntax", executable: toolchain.executable, args: ["--check", "main.js"] },
        { level: "run", executable: toolchain.executable, args: ["main.js"] },
      ];
    case "typescript":
      return [
        {
          level: "syntax",
          executable: toolchain.node,
          args: [TYPESCRIPT_SYNTAX_SCRIPT_FILE, toolchain.compiler],
        },
        {
          level: "compile",
          executable: toolchain.node,
          args: [
            join(toolchain.compiler, "lib", "tsc.js"),
            "--noEmit",
            "--strict",
            "--pretty",
            "false",
            "--target",
            "es2023",
            "--lib",
            "es2023,dom",
            "--module",
            "preserve",
            "--moduleDetection",
            "force",
            "--skipLibCheck",
            "main.ts",
          ],
        },
        { level: "run", executable: toolchain.node, args: ["main.js"] },
      ];
    case "python":
      return [
        {
          level: "syntax",
          executable: toolchain.executable,
          args: ["-m", "py_compile", "main.py"],
        },
        { level: "run", executable: toolchain.executable, args: ["main.py"] },
      ];
    case "rust":
      return [
        {
          level: "syntax",
          executable: toolchain.executable,
          // The syntax check accepts a fragment without a main function.
          args: [
            "--edition",
            "2021",
            "--crate-type",
            "lib",
            "--emit=metadata",
            "--out-dir",
            "metadata",
            "main.rs",
          ],
        },
        {
          level: "compile",
          executable: toolchain.executable,
          args: ["--edition", "2021", "-o", "main", "main.rs"],
        },
        { level: "run", executable: binary, args: [] },
      ];
    case "go":
      return [
        { level: "syntax", executable: toolchain.gofmt, args: ["-e", "-l", "main.go"] },
        { level: "compile", executable: toolchain.go, args: ["build", "-o", "main", "main.go"] },
        { level: "run", executable: binary, args: [] },
      ];
    case "c":
      return [
        { level: "syntax", executable: toolchain.executable, args: ["-fsyntax-only", "main.c"] },
        { level: "compile", executable: toolchain.executable, args: ["-o", "main", "main.c"] },
        { level: "run", executable: binary, args: [] },
      ];
    case "cpp":
      return [
        {
          level: "syntax",
          executable: toolchain.executable,
          args: ["-std=c++20", "-fsyntax-only", "main.cpp"],
        },
        {
          level: "compile",
          executable: toolchain.executable,
          args: ["-std=c++20", "-o", "main", "main.cpp"],
        },
        { level: "run", executable: binary, args: [] },
      ];
    case "swift":
      return [
        { level: "syntax", executable: toolchain.executable, args: ["-parse", "main.swift"] },
        {
          level: "compile",
          executable: toolchain.executable,
          args: [
            "-module-cache-path",
            join(temporaryDirectory, "module-cache"),
            "-o",
            "main",
            "main.swift",
          ],
        },
        { level: "run", executable: binary, args: [] },
      ];
    case "shell":
      return [{ level: "syntax", executable: toolchain.executable, args: ["-n", "main.sh"] }];
  }
}
