// File operations that the library's files need.

import { randomBytes } from "node:crypto";
import { link, lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Replaces the file at `path` in one step: the data goes to a temporary file in the same folder,
 * which is then renamed over the target, so a reader of the file sees either the old or the new
 * content and never part of either. The temporary file's name starts with `.` and
 * `temporaryPrefix` and ends with `.tmp`, so that its owner can find one that an interrupted
 * process left behind.
 */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  temporaryPrefix = "",
): Promise<void> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true });
  const temporary = join(folder, `.${temporaryPrefix}${randomBytes(6).toString("hex")}.tmp`);
  try {
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Replaces the file at `path` as `writeFileAtomic` does, and keeps the file that the replacement
 * displaces: just before the rename, the file at `path` is hard-linked as `holdName` in the same
 * folder. Returns the path of that hold file, or `undefined` when nothing was displaced. When no
 * file is at `path`, the new file is linked into place, which fails rather than replace a file
 * that appears meanwhile, and that file is then held and replaced in turn. A symbolic link at
 * `path` is replaced without a hold, without writing through it. The hold file is the displaced
 * file unless another file replaced it between the link and the rename, which no atomic exchange
 * available to Node can rule out.
 */
export async function replaceFileHolding(
  path: string,
  data: string,
  temporaryPrefix: string,
  holdName: string,
): Promise<string | undefined> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true });
  const temporary = join(folder, `.${temporaryPrefix}${randomBytes(6).toString("hex")}.tmp`);
  const hold = join(folder, holdName);
  let held: string | undefined;
  try {
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (;;) {
      const target = await lstat(path).catch((error: unknown) => {
        if (isNotFound(error)) return undefined;
        throw error;
      });
      if (target?.isSymbolicLink() === true) break;
      if (target !== undefined) {
        try {
          await link(path, hold);
          held = hold;
          break;
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
      }
      try {
        await link(temporary, path);
        await rm(temporary, { force: true });
        return undefined;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
    }
    await rename(temporary, path);
    return held;
  } catch (error) {
    await rm(temporary, { force: true });
    if (held !== undefined) await rm(held, { force: true });
    throw error;
  }
}

/** Makes the entries of a folder, such as a file just created in it, durable on disk. */
export async function syncFolder(folder: string): Promise<void> {
  // Windows FlushFileBuffers requires a handle opened with write access.
  const handle = await open(folder, process.platform === "win32" ? "r+" : "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Creates the file at `path` with `data` unless a file exists there. The data goes to a temporary
 * file first, which is then linked into place, so the file never exists half written. Returns
 * whether this call created it.
 */
export async function createFileExclusively(
  path: string,
  data: string | Uint8Array,
): Promise<boolean> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true });
  const temporary = join(folder, `.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(temporary, data);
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
 * Where a parser failed, without the parser's message: TOML and JSON parsers quote the text
 * around the error, which may be document text, and descriptions of errors reach the log.
 */
export function parseFailure(error: unknown): string {
  if (error instanceof Error && "line" in error && "column" in error) {
    return `line ${String(error.line)}, column ${String(error.column)}`;
  }
  return "the content is malformed";
}

/**
 * Whether a folder entry exists at `path`, without following a link there.
 *
 * @throws the error of the lookup when it fails for a reason other than a missing entry
 */
export async function entryExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

/** Reads a UTF-8 file, or returns undefined when it does not exist. */
export async function readTextIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    throw error;
  }
}

export function isNotFound(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}
