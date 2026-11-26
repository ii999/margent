// The SBPL profile that sandbox-exec applies to every step of a verification.
//
// The profile denies everything by default and then allows:
// - reading, mapping, and executing files under the system directories and the installation
//   directories of the step's toolchain;
// - reading and writing under the verification's temporary directory, except setting file flags
//   and access control lists, so that no file there can be made undeletable and outlive the
//   verification;
// - reading the metadata of the ancestors of those directories and of the symbolic links on the
//   way to them, so that path resolution (realpath, getcwd, dyld) can walk down to them;
// - forking, signalling processes in the same sandbox, and reading sysctls;
// - looking up the Mach service named by the verification's marker, which no service registers.
//   Together with the denial of TRUST_SERVICE it identifies the verification's processes to the
//   sandbox sweep (native/sandbox-sweep.c), which ends those that outlive a step.
// It cannot hide other processes of the reader: the kernel answers KERN_PROCARGS2, the arguments
// and environment of any process of the same user, without consulting the sandbox, so a program
// that runs here can read them. Isolating that needs a separate user account.
// The certificate trust service is denied, because it fetches certificate addresses for its
// callers, which would be a way to the network outside the profile's denial.
// No network operation is allowed, so every socket outside the syslog socket that system.sb
// permits is denied. The library folder, the installation folder, and the rest of the home
// directory are covered by the default denial.

import { dirname, isAbsolute } from "node:path";

export interface ProfileOptions {
  /** Canonical path of the only directory the process may write. */
  readonly temporaryDirectory: string;
  /** Canonical installation directories the process may read and execute. */
  readonly roots: readonly string[];
  /** Symbolic links the process follows on the way to the roots, such as /opt/homebrew/bin/rustc. */
  readonly links: readonly string[];
  /** The Mach service name unique to the verification, which the sandbox sweep looks for. */
  readonly marker: string;
}

/** The certificate trust service, which the profile denies; the sandbox sweep checks the denial. */
export const TRUST_SERVICE = "com.apple.trustd.agent";

/** System locations a compiler or interpreter needs. None of them holds the reader's data. */
const SYSTEM_ROOTS: readonly string[] = [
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

/** Symbolic links at the root of the file system that resolve into /private. */
const ROOT_LINKS: readonly string[] = ["/etc", "/tmp", "/var"];

export function buildProfile(options: ProfileOptions): string {
  const { temporaryDirectory, roots, links, marker } = options;
  for (const path of [temporaryDirectory, ...roots, ...links]) {
    if (!isAbsolute(path)) {
      throw new Error(`A sandbox profile path is not absolute: ${path}`);
    }
  }

  const readRoots = [...new Set([...SYSTEM_ROOTS, ...roots])].sort();
  const metadata = new Set<string>([...ROOT_LINKS, ...links]);
  for (const path of [temporaryDirectory, ...readRoots, ...links]) {
    for (const ancestor of ancestorsOf(path)) {
      metadata.add(ancestor);
    }
  }

  const subpaths = readRoots.map((path) => `  (subpath ${quote(path)})`).join("\n");
  const literals = [...metadata]
    .sort()
    .map((path) => `  (literal ${quote(path)})`)
    .join("\n");

  return `(version 1)
(deny default)
(import "system.sb")

(allow process-fork)
(allow signal (target same-sandbox))
(allow sysctl-read)

(allow file-read-metadata
${literals})

(allow file-read* file-map-executable process-exec
${subpaths})

(allow file-read* file-write* file-map-executable process-exec
  (subpath ${quote(temporaryDirectory)}))

(allow mach-lookup (global-name ${quote(marker)}))

(deny file-write-flags file-write-acl)
(deny mach-lookup (global-name "com.apple.trustd" ${quote(TRUST_SERVICE)}))
`;
}

function ancestorsOf(path: string): string[] {
  const result: string[] = [];
  let current = path;
  let parent = dirname(current);
  while (parent !== current) {
    result.push(parent);
    current = parent;
    parent = dirname(current);
  }
  return result;
}

/** An SBPL string literal; SBPL strings use the same escapes as JSON for these characters. */
function quote(value: string): string {
  return JSON.stringify(value);
}
