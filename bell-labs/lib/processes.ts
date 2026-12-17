import { readdirSync, readFileSync } from "node:fs";
import { run } from "./state.ts";

/** Signal 0 sends nothing. ESRCH says that the process is gone. Each other error, for example EPERM under a sandbox, says that it exists. */
export const exists = (target: number): boolean => {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
};

/** The roots and each descendant of a root, each one time. A child in a new process group or session is still a descendant. */
export const withDescendants = <R extends { pid: number; ppid: number }>(rows: R[], roots: R[]): R[] => {
  const children = new Map<number, R[]>();
  for (const row of rows) {
    const siblings = children.get(row.ppid);
    if (siblings) siblings.push(row);
    else children.set(row.ppid, [row]);
  }
  const queue = [...roots];
  const seen = new Set<number>();
  const tree: R[] = [];
  for (let row = queue.pop(); row; row = queue.pop()) {
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    tree.push(row);
    queue.push(...(children.get(row.pid) ?? []));
  }
  return tree;
};

/**
 * The pids whose environment holds `mark`, a `NAME=value` entry. `ps -E` puts the environment after the command, a
 * space before each entry. awk keeps only the lines with the mark, thus the environment of each other process does
 * not come into this process. The entry `MARK=<mark>` of the awk itself is not a match.
 */
const markedPids = (mark: string): number[] => {
  if (process.platform === "linux") {
    return readdirSync("/proc")
      .filter((name) => /^\d+$/.test(name))
      .filter((pid) => {
        try {
          return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(mark);
        } catch {
          // The process ended, or it belongs to another user.
          return false;
        }
      })
      .map(Number);
  }
  const r = run("/bin/sh", ["-c", `/bin/ps -axE -o pid=,command= | /usr/bin/awk 'index($0, " " ENVIRON["MARK"])'`], undefined, undefined, { ...process.env, LC_ALL: "C", MARK: mark });
  return r.out
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((words) => words.includes(mark))
    .map((words) => Number(words[0]));
};

const signal = (pids: number[], name: NodeJS.Signals): void => {
  for (const pid of pids) {
    try {
      process.kill(pid, name);
    } catch {
      // The process ended before the signal came.
    }
  }
};

/**
 * Ends each process whose environment holds `mark`, and each descendant of such a process: SIGTERM, then SIGKILL
 * after `graceMs`. macOS hides the environment of a platform program, for example `/bin/sh`, thus such a program
 * ends only as a descendant of a marked process. Gives the pids that got the signal.
 */
export const endMarked = (mark: string, graceMs = 5_000): number[] => {
  const marked = new Set(markedPids(mark));
  if (marked.size === 0) return [];
  const rows = run("ps", ["-axo", "pid=,ppid="])
    .out.split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter((cols) => cols.length === 2 && cols.every(Number.isFinite))
    .map(([pid, ppid]) => ({ pid, ppid }));
  const pids = withDescendants(rows, rows.filter((row) => marked.has(row.pid)))
    .map((row) => row.pid)
    .filter((pid) => pid !== process.pid);
  signal(pids, "SIGTERM");
  for (let waited = 0; waited < graceMs && pids.some(exists); waited += 100) Bun.sleepSync(100);
  signal(pids.filter(exists), "SIGKILL");
  return pids;
};
