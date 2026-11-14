import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { acquireLibraryLock, guardName } from "./lock.js";

const WRITER = "abcdefghij";
let library: string;

beforeEach(async () => {
  library = await mkdtemp(join(tmpdir(), "interleaf-lock-"));
});

const running = (pids: number[]) => (pid: number) => pids.includes(pid);

describe("library lock", () => {
  it("refuses a second service of the same writer while the first runs, naming its process", async () => {
    const first = await acquireLibraryLock(library, WRITER, 100, running([100, 200]));
    expect(first.ok).toBe(true);
    const second = await acquireLibraryLock(library, WRITER, 200, running([100, 200]));
    expect(second).toEqual({
      ok: false,
      refusal: {
        kind: "libraryInUse",
        pid: 100,
        lockFile: join(library, "locks", `${WRITER}.lock`),
      },
    });
  });

  it("replaces the lock of a service that ended without releasing it", async () => {
    await acquireLibraryLock(library, WRITER, 100, running([100]));
    const next = await acquireLibraryLock(library, WRITER, 200, running([200]));
    expect(next.ok).toBe(true);
    expect(await readdir(join(library, "locks"))).toEqual([`${WRITER}.lock`]);
  });

  it("is free again after a clean release", async () => {
    const first = await acquireLibraryLock(library, WRITER, 100, running([100, 200]));
    if (!first.ok) {
      expect.fail("The first lock was refused.");
    }
    await first.lock.release();
    expect((await acquireLibraryLock(library, WRITER, 200, running([100, 200]))).ok).toBe(true);
  });

  it("ignores the lock of another writer, which belongs to another computer", async () => {
    await mkdir(join(library, "locks"));
    await writeFile(join(library, "locks", "zzzzzzzzzz.lock"), "pid = 100\n");
    expect((await acquireLibraryLock(library, WRITER, 200, running([100, 200]))).ok).toBe(true);
  });

  it("lets exactly one of several services that start together take the lock", async () => {
    const pids = [1, 2, 3, 4, 5, 6];
    const results = await Promise.all(
      pids.map((pid) => acquireLibraryLock(library, WRITER, pid, running(pids))),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
  });

  it("lets exactly one of several services replace a stale lock together", async () => {
    const pids = [11, 12, 13, 14, 15, 16, 17, 18];
    for (let round = 0; round < 20; round += 1) {
      const folder = await mkdtemp(join(tmpdir(), "interleaf-lock-"));
      // The service that left this lock has ended.
      await acquireLibraryLock(folder, WRITER, 99, running([99]));
      const results = await Promise.all(
        pids.map((pid) => acquireLibraryLock(folder, WRITER, pid, running(pids))),
      );
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(await readdir(join(folder, "locks"))).toEqual([`${WRITER}.lock`]);
    }
  });

  it("starts after many services ended one after another while replacing a stale lock", async () => {
    await acquireLibraryLock(library, WRITER, 99, running([99]));
    const locks = join(library, "locks");
    const prefix = `${WRITER}.lock.`;
    // Each of these services claimed the file before it, by creating its guard, and ended.
    let name = `${WRITER}.lock`;
    let token = /token = "([0-9a-f]{32})"/u.exec(await readFile(join(locks, name), "utf8"))?.[1];
    for (let pid = 1; pid <= 12; pid += 1) {
      name = guardName(prefix, name, token ?? "");
      token = pid.toString(16).padStart(32, "0");
      await writeFile(join(locks, name), `pid = ${String(pid)}\ntoken = "${token}"\n`);
    }

    const starters = [200, 201, 202, 203, 204, 205];
    const results = await Promise.all(
      starters.map((pid) => acquireLibraryLock(library, WRITER, pid, running(starters))),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await readdir(locks)).toEqual([`${WRITER}.lock`]);
  });
});
