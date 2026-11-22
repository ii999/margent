// The processes of one sandboxed step: its process group and every descendant seen so far.
//
// A process that calls setsid() leaves the step's process group, so killing the group misses it.
// The tree therefore remembers every process it has seen in the group or below a process it has
// seen, identified by process ID and start time so that a reused ID is never mistaken for one of
// the step's processes, and ends all of them. A descendant that leaves the group and whose parent
// exits before the next sample is not seen and cannot be ended this way.

import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly residentKiB: number;
  readonly zombie: boolean;
  /** The start time as ps prints it, which tells a process from a later one with the same ID. */
  readonly started: string;
}

const TERMINATE_ATTEMPTS = 10;
const TERMINATE_RETRY_MS = 20;

export class ProcessTree {
  readonly #group: number;
  /** Start times of the processes seen in the tree, by process ID. */
  readonly #seen = new Map<number, string>();
  /**
   * Whether a sample found the process group empty. A process group ID can be reused once the
   * group has no member, so from then on the group is neither signalled nor used to find members.
   */
  #groupGone = false;

  /** @param group the process group ID, which is the process ID of the step's first process */
  constructor(group: number) {
    this.#group = group;
  }

  /** Records the tree's current processes and answers their resident memory in bytes. */
  async sample(): Promise<number> {
    const members = this.#members(await listProcesses());
    return members.reduce((sum, row) => sum + row.residentKiB, 0) * 1024;
  }

  /**
   * Sends SIGKILL to the process group at once. Processes outside the group are ended by
   * `terminate`, which first checks that each one is still the process that was seen.
   */
  killGroup(): void {
    if (!this.#groupGone) signal(-this.#group);
  }

  /**
   * Ends the group and every descendant seen, including those that left the group, and the
   * descendants they started since the last sample.
   *
   * @throws Error when processes of the tree are still alive after repeated attempts
   */
  async terminate(): Promise<void> {
    let alive: ProcessRow[] = [];
    for (let attempt = 0; attempt < TERMINATE_ATTEMPTS; attempt += 1) {
      alive = this.#members(await listProcesses()).filter((row) => !row.zombie);
      this.killGroup();
      if (alive.length === 0) {
        return;
      }
      for (const row of alive) {
        signal(row.pid);
      }
      await sleep(TERMINATE_RETRY_MS);
    }
    throw new Error(
      `Processes ${alive.map((row) => String(row.pid)).join(", ")} of a sandboxed step survived SIGKILL.`,
    );
  }

  #members(rows: readonly ProcessRow[]): ProcessRow[] {
    const children = new Map<number, ProcessRow[]>();
    for (const row of rows) {
      const siblings = children.get(row.ppid);
      if (siblings === undefined) {
        children.set(row.ppid, [row]);
      } else {
        siblings.push(row);
      }
    }
    const members = new Map<number, ProcessRow>();
    if (!this.#groupGone && !rows.some((row) => row.pgid === this.#group)) {
      this.#groupGone = true;
    }
    const queue = rows.filter(
      (row) =>
        (!this.#groupGone && row.pgid === this.#group) || this.#seen.get(row.pid) === row.started,
    );
    for (let row = queue.pop(); row !== undefined; row = queue.pop()) {
      if (members.has(row.pid)) {
        continue;
      }
      members.set(row.pid, row);
      queue.push(...(children.get(row.pid) ?? []));
    }
    for (const row of members.values()) {
      this.#seen.set(row.pid, row.started);
    }
    return [...members.values()];
  }
}

/** The processes of the computer, as `ps` lists them. */
async function listProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await execFileAsync(
    "/bin/ps",
    ["-A", "-o", "pid=,ppid=,pgid=,rss=,state=,lstart="],
    { encoding: "utf8", env: { LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024 },
  );
  const rows: ProcessRow[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/u.exec(line);
    if (match === null) {
      continue;
    }
    const [, pid, ppid, pgid, rss, state, started] = match;
    rows.push({
      pid: Number(pid),
      ppid: Number(ppid),
      pgid: Number(pgid),
      residentKiB: Number(rss),
      zombie: state?.startsWith("Z") ?? false,
      started: started ?? "",
    });
  }
  return rows;
}

/** The number of processes the current user runs. */
export async function userProcessCount(uid: number): Promise<number> {
  const { stdout } = await execFileAsync("/bin/ps", ["-U", String(uid), "-o", "pid="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.split("\n").filter((line) => line.trim() !== "").length;
}

/** Sends SIGKILL to a process, or to a group for a negative ID, if it still exists. */
function signal(target: number): void {
  try {
    process.kill(target, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      throw error;
    }
  }
}
