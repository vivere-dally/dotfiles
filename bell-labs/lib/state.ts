import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  // Close stdin when no input is given so child CLIs such as `codex exec` cannot hang waiting for EOF.
  const stdio: ["ignore" | "pipe", "pipe", "pipe"] = [input === undefined ? "ignore" : "pipe", "pipe", "pipe"];
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", input, env: env ?? process.env, timeout: timeoutMs, stdio });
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
  "PIPELINE.md": "# Pipeline\n\n## Active focus\n\n(none)\n",
  "DECISIONS.md": "# Decisions\n",
  "cards.md": "# Cards\n",
  "REPOS.md": "# Repos\n",
  "handover.md": "# Handover\n",
  "repos.json": "{}\n",
  "clones.json": '{\n  "clones": []\n}\n',
};

export const init = (paths: Paths): string[] => {
  const made: string[] = [];
  for (const dir of ["lanes", "dijkstra", "events", "memory", join("memory", "_linus"), "goals", "archive"]) {
    mkdirSync(join(paths.state, dir), { recursive: true });
  }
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

const trashDir = (paths: Paths) => join(paths.state, "trash");

export const moveToTrash = (paths: Paths, path: string, name: string): void => {
  mkdirSync(trashDir(paths), { recursive: true });
  renameSync(path, join(trashDir(paths), `${name}-${randomUUID()}`));
};

/**
 * Deletes the trash in a process of its own: a large folder takes minutes, and a landing or the start of Linus must
 * not wait for it. A delete that did not end leaves its folder there for the next release or weekly cleanup. Go makes
 * the folders of its module cache read-only, and `rm` cannot delete from such a folder.
 */
export const emptyTrash = (paths: Paths): void => {
  const dir = trashDir(paths);
  const entries = existsSync(dir) ? readdirSync(dir).map((entry) => join(dir, entry)) : [];
  if (entries.length === 0) return;
  spawn("sh", ["-c", 'find "$@" -type d ! -perm -u+w -exec chmod u+w {} +; rm -rf "$@"', "sh", ...entries], { detached: true, stdio: "ignore" }).unref();
};

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Deletes the `tmp/` folder of this Linus when the last deletion is 7 days old or more. */
export const weeklyTmpClean = (paths: Paths, now = new Date()): boolean => {
  const stamp = join(paths.state, "tmp-cleaned");
  const last = existsSync(stamp) ? Date.parse(readFileSync(stamp, "utf8").trim()) : Number.NaN;
  if (!Number.isNaN(last) && now.getTime() - last < WEEK_MS) return false;
  const tmp = join(paths.home, "tmp");
  if (existsSync(tmp)) moveToTrash(paths, tmp, "tmp");
  mkdirSync(paths.state, { recursive: true });
  writeFileSync(stamp, `${now.toISOString()}\n`);
  emptyTrash(paths);
  return true;
};
