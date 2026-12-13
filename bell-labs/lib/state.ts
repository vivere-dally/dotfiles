import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** `home` is the folder where a Linus starts. `machine` holds what all Linuses on the machine share. */
export type Paths = { home: string; state: string; machine: string };

export const pathsFor = (home: string, machine = join(homedir(), ".bell-labs")): Paths => ({
  home,
  state: join(home, ".bell-labs"),
  machine,
});

/** `timedOut`: the command ran for `timeoutMs` and got SIGTERM. */
export type Result = { ok: boolean; out: string; err: string; timedOut?: boolean };

export const run = (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Result => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", input, env: env ?? process.env, timeout: timeoutMs });
  const timedOut = r.error !== undefined && "code" in r.error && r.error.code === "ETIMEDOUT";
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.error?.message ?? "").trim(), ...(timedOut ? { timedOut } : {}) };
};

export const git = (cwd: string, ...args: string[]): Result => run("git", args, cwd);

const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 10_000;

/** A directory is the lock, because mkdir either makes it or fails, on each file system. */
export const withLock = <T>(file: string, fn: () => T): T => {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  for (let waited = 0; ; waited += 50) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
      else if (waited > LOCK_WAIT_MS) throw new Error(`${lock} is held by another process`);
      else Bun.sleepSync(50);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
};

// Only this CLI writes these files, under withLock, thus they hold the shape that the caller stored.
export const readJson = <T>(file: string, fallback: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback);

/** Replaces the file whole: a reader that opens it at the same time gets the old file or the new one, never a part. */
export const writeFileAtomic = (file: string, text: string, mode?: number): void => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, file);
};

export const writeJson = (file: string, value: unknown): void => writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);

/** Adds `pattern` to the local excludes of a clone, unless git ignores `path` already. */
export const excludeLocally = (clone: string, path: string, pattern: string): void => {
  if (git(clone, "check-ignore", "-q", path).ok) return;
  const exclude = join(clone, ".git", "info", "exclude");
  const body = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  writeFileSync(exclude, `${body}${body.endsWith("\n") || body === "" ? "" : "\n"}${pattern}\n`);
};

export const update = <T>(file: string, fallback: T, change: (value: T) => void): T =>
  withLock(file, () => {
    const value = readJson(file, fallback);
    change(value);
    writeJson(file, value);
    return value;
  });

const STATE_FILES: Record<string, string> = {
  "PIPELINE.md": "# Pipeline\n",
  "DIRECTIVES.md": "# Directives\n",
  "DECISIONS.md": "# Decisions\n",
  "cards.md": "# Cards\n",
  "REPOS.md": "# Repos\n",
  "handover.md": "# Handover\n",
  "repos.json": "{}\n",
  "clones.json": '{\n  "clones": []\n}\n',
};

export const init = (paths: Paths): string[] => {
  const made: string[] = [];
  for (const dir of ["lanes", "dijkstra", "events", "memory", "digest"]) mkdirSync(join(paths.state, dir), { recursive: true });
  mkdirSync(paths.machine, { recursive: true });
  for (const [name, body] of Object.entries(STATE_FILES)) {
    const file = join(paths.state, name);
    if (!existsSync(file)) {
      writeFileSync(file, body);
      made.push(file);
    }
  }
  return made;
};

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Deletes the `tmp/` folder of this Linus when the last deletion is 7 days old or more. */
export const weeklyTmpClean = (paths: Paths, now = new Date()): boolean => {
  const stamp = join(paths.state, "tmp-cleaned");
  const last = existsSync(stamp) ? Date.parse(readFileSync(stamp, "utf8").trim()) : Number.NaN;
  if (!Number.isNaN(last) && now.getTime() - last < WEEK_MS) return false;
  rmSync(join(paths.home, "tmp"), { recursive: true, force: true });
  mkdirSync(paths.state, { recursive: true });
  writeFileSync(stamp, `${now.toISOString()}\n`);
  return true;
};
