import { symlink } from "node:fs/promises";
import { errorCode } from "../library/files.js";

/** Windows can deny file symlinks for an ordinary user. Directory fixtures can use junctions. */
export async function tryFileSymlink(target: string, path: string): Promise<boolean> {
  try {
    await symlink(target, path, "file");
    return true;
  } catch (error) {
    if (process.platform === "win32" && errorCode(error) === "EPERM") return false;
    throw error;
  }
}
