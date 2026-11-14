import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

/** Every file and directory below `root`, as paths relative to it. */
export function listTree(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      found.push(relative(root, path) + (entry.isDirectory() ? "/" : ""));
      if (entry.isDirectory()) {
        walk(path);
      }
    }
  };
  walk(root);
  return found.sort();
}

export function added(before: readonly string[], after: readonly string[]): string[] {
  const known = new Set(before);
  return after.filter((path) => !known.has(path));
}

/** The environment for a child process whose home directory is `home`, without pi's own path overrides. */
export function childEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith("PI_")) {
      env[name] = value;
    }
  }
  env["HOME"] = home;
  return env;
}
