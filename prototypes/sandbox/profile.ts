// Builds the SBPL profile that sandbox-exec applies to a verification process.
//
// The profile denies everything by default and then allows:
// - reading, mapping, and executing files under the system directories and the
//   installation directories of the detected toolchains;
// - reading and writing under the per-run temporary directory;
// - reading the metadata of the ancestors of those directories, so that path
//   resolution (realpath, getcwd, dyld) can walk down to them;
// - forking, signalling processes in the same sandbox, and reading sysctls.
// Network access is never allowed, so every socket operation outside the
// syslog socket that system.sb permits is denied.

import path from "node:path";

export interface ProfileOptions {
  /** Canonical path of the directory the process may read and write. */
  readonly tempDir: string;
  /** Canonical installation directories of the toolchains the process may read and execute. */
  readonly toolchainRoots: readonly string[];
  /** Symbolic links the process follows to reach the roots, such as /opt/homebrew/bin/rustc. */
  readonly toolchainLinks: readonly string[];
}

/**
 * System locations a compiler or interpreter needs regardless of the toolchain.
 * None of them holds data that belongs to the reader.
 */
const SYSTEM_READ_ROOTS: readonly string[] = [
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/private/etc",
  "/private/var/db/timezone",
  "/private/var/select",
  "/Library/Apple",
  "/Library/Preferences/Logging",
];

/** Symlinks at the root of the file system that resolve into /private. */
const ROOT_SYMLINKS: readonly string[] = ["/etc", "/tmp", "/var"];

function quote(value: string): string {
  return JSON.stringify(value);
}

function ancestorsOf(dir: string): string[] {
  const result: string[] = [];
  let current = dir;
  let parent = path.dirname(current);
  while (parent !== current) {
    result.push(parent);
    current = parent;
    parent = path.dirname(current);
  }
  return result;
}

export function buildProfile(options: ProfileOptions): string {
  const { tempDir, toolchainRoots, toolchainLinks } = options;
  for (const p of [tempDir, ...toolchainRoots, ...toolchainLinks]) {
    if (!path.isAbsolute(p)) throw new Error(`Sandbox paths must be absolute: ${p}`);
  }

  const readRoots = [...new Set([...SYSTEM_READ_ROOTS, ...toolchainRoots])].sort();
  const metadataLiterals = new Set<string>([...ROOT_SYMLINKS, ...toolchainLinks]);
  for (const p of [tempDir, ...readRoots, ...toolchainLinks]) {
    for (const ancestor of ancestorsOf(p)) metadataLiterals.add(ancestor);
  }

  const subpaths = (paths: readonly string[]) =>
    paths.map((p) => `  (subpath ${quote(p)})`).join("\n");
  const literals = (paths: Iterable<string>) =>
    [...paths]
      .sort()
      .map((p) => `  (literal ${quote(p)})`)
      .join("\n");

  return `(version 1)
(deny default)

;; Baseline rules Apple ships for system processes: dyld, libSystem, logging,
;; /dev/null, /dev/urandom, and a few mach services. It grants no network access.
(import "system.sb")

(allow process-fork)
(allow signal (target same-sandbox))
(allow sysctl-read)

;; Path resolution down to the allowed directories: their ancestors and the
;; symbolic links on the way. Only these entries are listed, so the names and
;; attributes of the other entries in those directories stay hidden.
(allow file-read-metadata
${literals(metadataLiterals)})

;; System directories and toolchain installations: read, map, and execute.
(allow file-read* file-map-executable process-exec
${subpaths(readRoots)})

;; The per-run temporary directory: the only writable location. Programs the
;; toolchain builds there may run.
(allow file-read* file-write* file-map-executable process-exec
  (subpath ${quote(tempDir)}))
`;
}
