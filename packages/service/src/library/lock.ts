// The lock that admits one service per library on one computer.
//
// Each writer, which is one installation of the service on one computer, has its own lock file in
// the library's `locks` folder, named by the writer ID and holding the process ID of the service
// that holds it and a random token that identifies this acquisition. A lock file of another writer
// belongs to another computer that synchronizes the same folder, and is ignored: writers never
// share a file, so services on two computers do not conflict. A lock whose process no longer
// exists was left by a service that ended without a clean shutdown and is replaced.
//
// A lock is created by linking a complete file into place, which fails when a lock exists, so it
// is never read half written. Replacing a stale lock takes several steps that other starting
// services can interleave with, so a service first claims the stale lock by creating a guard file
// named after the stale lock's token, which only one service can create, and removes the lock only
// if it still holds that token. A guard left by a service that ended mid-claim is replaced in the
// same way. No other step removes a lock except its holder's release, so a lock that another
// service created in the meantime is never removed in place of the stale one.

import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parse, stringify, TomlDate } from "smol-toml";
import { errorCode, isNotFound } from "./files.js";

const LOCKS_FOLDER = "locks";
const ATTEMPTS = 50;
const RETRY_DELAY_MS = 20;

export interface LibraryLock {
  readonly path: string;
  release(): Promise<void>;
}

/** Another running service of this writer holds the library. */
export interface LockHeld {
  readonly kind: "libraryInUse";
  readonly pid: number;
  readonly lockFile: string;
}

export type LockResult = { ok: true; lock: LibraryLock } | { ok: false; refusal: LockHeld };

/** What a lock or guard file says: the holder's process ID and the acquisition's token. */
interface Holder {
  readonly pid: number | undefined;
  readonly token: string;
}

export async function acquireLibraryLock(
  library: string,
  writerId: string,
  pid: number = process.pid,
  isRunning: (pid: number) => boolean = processIsRunning,
): Promise<LockResult> {
  const folder = join(library, LOCKS_FOLDER);
  await mkdir(folder, { recursive: true });
  const path = join(folder, `${writerId}.lock`);
  const token = newToken();
  const content = stringify({ pid, token, host: hostname(), started: new TomlDate(new Date()) });

  const isStale = (holder: Holder): boolean =>
    holder.pid === undefined || holder.pid === pid || !isRunning(holder.pid);

  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (await claim(folder, path, `${writerId}.lock.`, content, isStale)) {
      await removeGuards(folder, writerId);
      return { ok: true, lock: heldLock(path, token) };
    }
    const holder = await readHolder(path);
    if (holder?.pid !== undefined && !isStale(holder)) {
      return { ok: false, refusal: { kind: "libraryInUse", pid: holder.pid, lockFile: path } };
    }
    await sleep(RETRY_DELAY_MS);
  }
  throw new Error(
    `The library lock ${path} could not be acquired after ${String(ATTEMPTS)} tries.`,
  );
}

function newToken(): string {
  return randomBytes(16).toString("hex");
}

/** Creates `path` with `content` unless it exists. Returns whether this call created it. */
async function createExclusively(folder: string, path: string, content: string): Promise<boolean> {
  const temporary = join(folder, `.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(temporary, content);
  try {
    await link(temporary, path);
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      return false;
    }
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Creates the file at `path` with `content`. When the file exists and its holder is stale, the
 * caller first claims, in the same way, the guard file of the stale holder, which gives it alone
 * the right to remove the stale file. A guard whose own holder ended before it finished is stale
 * in turn and is replaced through a guard of its own. A chain of guards grows by one only when a
 * service ends mid-claim, so it is always finite, and a service that ends at any step leaves
 * nothing that stops a later service. Returns whether this call created the file.
 */
async function claim(
  folder: string,
  path: string,
  guardPrefix: string,
  content: string,
  isStale: (holder: Holder) => boolean,
): Promise<boolean> {
  if (await createExclusively(folder, path, content)) {
    return true;
  }
  const holder = await readHolder(path);
  if (holder === undefined || !isStale(holder)) {
    return false;
  }
  const guard = join(folder, guardName(guardPrefix, basename(path), holder.token));
  if (!(await claim(folder, guard, guardPrefix, content, isStale))) {
    return false;
  }
  try {
    if ((await readHolder(path))?.token === holder.token) {
      await rm(path, { force: true });
    }
  } finally {
    await rm(guard, { force: true });
  }
  return createExclusively(folder, path, content);
}

/**
 * The name of the guard that claims the removal of the file `name` while `token` holds it. The
 * name has a fixed length however long the chain of guards becomes.
 */
export function guardName(prefix: string, name: string, token: string): string {
  return `${prefix}${createHash("sha256").update(`${name}\n${token}`).digest("hex").slice(0, 32)}`;
}

/**
 * Removes the guard files of stale locks. Once a new lock is in place, a guard can no longer lead
 * to a removal, because every claimant checks that the lock still holds the stale token.
 */
async function removeGuards(folder: string, writerId: string): Promise<void> {
  const prefix = `${writerId}.lock.`;
  for (const name of await readdir(folder)) {
    if (name.startsWith(prefix)) {
      await rm(join(folder, name), { force: true });
    }
  }
}

function heldLock(path: string, token: string): LibraryLock {
  return {
    path,
    release: async () => {
      if ((await readHolder(path))?.token === token) {
        await rm(path, { force: true });
      }
    },
  };
}

/**
 * The holder named in a lock or guard file, or undefined when the file is gone. A file that
 * cannot be read as a lock is identified by a digest of its bytes and names no process.
 */
async function readHolder(path: string, attempt = 0): Promise<Holder | undefined> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    // A competing starter can leave a Windows lock file briefly pending deletion.
    if (process.platform === "win32" && errorCode(error) === "EPERM" && attempt < ATTEMPTS) {
      await sleep(RETRY_DELAY_MS);
      return readHolder(path, attempt + 1);
    }
    throw error;
  }
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  try {
    const { pid, token } = parse(bytes.toString("utf8"));
    return {
      pid: typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined,
      token: typeof token === "string" && /^[0-9a-f]{32}$/u.test(token) ? token : digest,
    };
  } catch {
    return { pid: undefined, token: digest };
  }
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return errorCode(error) === "EPERM";
  }
}
