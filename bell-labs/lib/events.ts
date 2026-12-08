import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verify } from "./landing.ts";
import { DEFAULT_SESSION_OPTS, isHalted, paneStates, registeredSessions, type SessionOpts, type SessionRecord } from "./sessions.ts";
import { readJson, withLock, writeJson, type Paths } from "./state.ts";

/** The status kinds that need Linus. `working:`, `waiting-ci:`, and `waiting-verify:` belong to Dijkstra. */
export const WAKE_KINDS = new Set(["needs-decision", "waiting-user", "waiting-approval", "waiting-merge", "parked", "done"]);

/** The context use, in percent, at which Linus restarts a Dijkstra. Dijkstra restarts each Ken at the same use. */
export const RESTART_PERCENT = 80;

export type LaneEvent = { id: string; lane: string; status: string };

const eventsDir = (paths: Paths) => join(paths.state, "events");

const statusFile = (paths: Paths, lane: string) => join(paths.state, "lanes", lane, "status");
const readStatus = (file: string): string => readFileSync(file, "utf8").split("\n")[0].trim();

const statusLines = (paths: Paths): Record<string, string> => {
  const lanes = join(paths.state, "lanes");
  if (!existsSync(lanes)) return {};
  const lines: Record<string, string> = {};
  for (const lane of readdirSync(lanes)) {
    const file = statusFile(paths, lane);
    if (existsSync(file)) lines[lane] = readStatus(file);
  }
  return lines;
};

/** The context use of a session, in percent, from its status line or its Pi extension. */
const contextOf = (paths: Paths, id: string): number | undefined => {
  const file = join(paths.state, "context", id);
  return existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : undefined;
};

const dijkstraContexts = (paths: Paths): Record<string, number> => {
  const used: Record<string, number> = {};
  for (const s of registeredSessions(paths)) {
    const percent = contextOf(paths, s.id);
    if (s.role === "dijkstra" && percent !== undefined) used[s.id] = percent;
  }
  return used;
};

/**
 * Turns each new status line of a wake kind into an event file, and each Dijkstra whose
 * context use reaches RESTART_PERCENT into a `context:` event. An event stays until Linus
 * acknowledges it.
 */
export const scan = (paths: Paths, now = new Date()): void => {
  const seenFile = join(paths.state, "watch.json");
  // A Claude Code watcher and the Pi extension can scan at the same time.
  withLock(seenFile, () => scanUnderLock(paths, seenFile, now));
};

const scanUnderLock = (paths: Paths, seenFile: string, now: Date): void => {
  const seen = readJson<Record<string, string>>(seenFile, {});
  let changed = false;
  const emit = (lane: string, status: string) => {
    mkdirSync(eventsDir(paths), { recursive: true });
    const id = `${now.toISOString().replace(/[:.]/g, "-")}-${lane}`;
    writeFileSync(join(eventsDir(paths), `${id}.md`), `lane: ${lane}\nstatus: ${status}\n`);
  };
  for (const [lane, status] of Object.entries(statusLines(paths))) {
    if (seen[lane] === status) continue;
    seen[lane] = status;
    changed = true;
    if (WAKE_KINDS.has(status.split(":")[0])) emit(lane, status);
  }
  for (const [id, used] of Object.entries(dijkstraContexts(paths))) {
    const level = used >= RESTART_PERCENT ? "high" : "low";
    if (seen[`context:${id}`] === level) continue;
    seen[`context:${id}`] = level;
    changed = true;
    if (level === "high") emit(id, `context: ${used}%`);
  }
  if (!isHalted(paths)) {
    const lines = statusLines(paths);
    for (const dijkstra of registeredSessions(paths).filter((s) => s.role === "dijkstra")) {
      const level = watcherStopped(paths, dijkstra, lines, now.getTime()) ? "stopped" : "runs";
      if (seen[`watcher:${dijkstra.id}`] === level) continue;
      seen[`watcher:${dijkstra.id}`] = level;
      changed = true;
      if (level === "stopped") emit(dijkstra.id, `dijkstra: no watcher runs while a lane needs ${dijkstra.id}`);
    }
  }
  if (changed) writeJson(seenFile, seen);
};

export const pending = (paths: Paths): LaneEvent[] =>
  (existsSync(eventsDir(paths)) ? readdirSync(eventsDir(paths)) : [])
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const text = readFileSync(join(eventsDir(paths), f), "utf8");
      return { id: f.replace(/\.md$/, ""), lane: /^lane: (.*)$/m.exec(text)?.[1] ?? "", status: /^status: (.*)$/m.exec(text)?.[1] ?? "" };
    });

/**
 * Waits until an event is pending, then returns all of them. Linus runs this as a
 * background task: its end starts a turn of Linus, and an event that comes while
 * Linus works stays in the folder for the next run.
 */
export const watch = (paths: Paths, opts: { pollMs: number; timeoutMs?: number; sleep: (ms: number) => void }): LaneEvent[] => {
  for (let waited = 0; ; waited += opts.pollMs) {
    scan(paths);
    const events = pending(paths);
    if (events.length || (opts.timeoutMs !== undefined && waited >= opts.timeoutMs)) return events;
    opts.sleep(opts.pollMs);
  }
};

/**
 * The longest wait between two passes of a Dijkstra, in seconds. A working lane needs the
 * stall check. A lane that waits for CI or for its proof needs only a look now and then. A lane
 * that waits for the user or for Linus gets no timed pass: a pass has nothing to do there, and
 * each one reads the whole context of the Dijkstra. An empty list waits 30 minutes: a Dijkstra
 * with an empty list then stops.
 */
export const DIJKSTRA_WAIT_S = { working: 300, waiting: 900, idle: 1800, user: Number.POSITIVE_INFINITY };
type WaitTier = keyof typeof DIJKSTRA_WAIT_S;
const WAIT_KINDS = new Set(["waiting-ci", "waiting-verify"]);
const USER_KINDS = new Set(["waiting-user", "waiting-approval", "waiting-merge", "needs-decision", "parked", "done"]);
/** The watcher verifies these proofs again, thus a lane at one of them needs a watcher, also while it waits for a person. */
const VERIFIED_KINDS = new Set(["waiting-verify", "waiting-approval"]);

type LaneLook = { status: string; written: number; pane: "runs" | "down" | "none"; context: number };
/** The last `verify` of each lane: the time of the status file that it saw, and its own time. */
type Verifications = Record<string, { written: number; at: number }>;
type DijkstraLook = { lanes: string[]; look: Record<string, LaneLook>; verified?: Verifications };

export type DijkstraWatchOpts = {
  pollMs: number;
  sleep: (ms: number) => void;
  waitMs: Record<WaitTier, number>;
  session: SessionOpts;
  verify: (paths: Paths, lane: string) => { gaps: string[] };
  now: () => number;
};
export const DEFAULT_DIJKSTRA_WATCH_OPTS: DijkstraWatchOpts = {
  pollMs: 2000,
  sleep: Bun.sleepSync,
  waitMs: { working: DIJKSTRA_WAIT_S.working * 1000, waiting: DIJKSTRA_WAIT_S.waiting * 1000, idle: DIJKSTRA_WAIT_S.idle * 1000, user: DIJKSTRA_WAIT_S.user },
  session: DEFAULT_SESSION_OPTS,
  verify: (paths, lane) => verify(paths, lane),
  now: Date.now,
};

const laneList = (paths: Paths, id: string): string[] => {
  const list = join(paths.state, "dijkstra", id, "lanes");
  return existsSync(list) ? readFileSync(list, "utf8").split("\n").map((l) => l.trim()).filter(Boolean) : [];
};

const lookAt = (paths: Paths, id: string, opts: SessionOpts): DijkstraLook => {
  const lanes = laneList(paths, id);
  const sessions = new Map(registeredSessions(paths).map((s) => [s.id, s]));
  const watched = lanes.flatMap((lane) => sessions.get(lane) ?? []);
  const panes = watched.length > 0 ? paneStates(watched, opts) : new Map<string, { dead: boolean }>();
  const look: Record<string, LaneLook> = {};
  for (const lane of lanes) {
    const file = statusFile(paths, lane);
    const record = sessions.get(lane);
    const pane = record && panes.get(record.target);
    look[lane] = {
      status: existsSync(file) ? readStatus(file) : "",
      written: existsSync(file) ? statSync(file).mtimeMs : 0,
      pane: !record ? "none" : pane && !pane.dead ? "runs" : "down",
      context: contextOf(paths, lane) ?? 0,
    };
  }
  return { lanes, look };
};

const tierOf = (now: DijkstraLook): WaitTier => {
  const kinds = Object.values(now.look).map((l) => l.status.split(":")[0]);
  if (kinds.length === 0) return "idle";
  if (kinds.some((k) => !WAIT_KINDS.has(k) && !USER_KINDS.has(k))) return "working";
  return kinds.some((k) => WAIT_KINDS.has(k)) ? "waiting" : "user";
};

/** What needs the Dijkstra now: a pane that stopped, a context that reached 80%, a change of its lanes. */
const needs = (before: DijkstraLook, now: DijkstraLook): string[] => {
  const reasons = before.lanes.join("\n") === now.lanes.join("\n") ? [] : ["your lane list changed"];
  for (const lane of now.lanes) {
    const was = before.look[lane];
    const is = now.look[lane];
    if (was?.pane === "runs" && is.pane === "down") reasons.push(`${lane}: the pane stopped`);
    if ((was?.context ?? 0) < RESTART_PERCENT && is.context >= RESTART_PERCENT) reasons.push(`${lane}: context ${is.context}%`);
  }
  return reasons;
};

/**
 * Runs `verify` for each proof that the Ken wrote or wrote again, and again after the wait of a
 * waiting lane, because an approval or a running check closes without the Ken. `verify` calls
 * GitHub, thus it does not run at each poll. A proof that holds goes to Linus with no pass of
 * the Dijkstra. A gap, or a `verify` that fails, needs the Dijkstra.
 */
const verifyProofs = (paths: Paths, now: DijkstraLook, verified: Verifications, opts: DijkstraWatchOpts): string[] => {
  const reasons: string[] = [];
  for (const lane of now.lanes) {
    const { status, written } = now.look[lane];
    const last = verified[lane];
    if (!VERIFIED_KINDS.has(status.split(":")[0])) continue;
    if (last && last.written === written && opts.now() - last.at < opts.waitMs.waiting) continue;
    verified[lane] = { written, at: opts.now() };
    try {
      const { gaps } = opts.verify(paths, lane);
      if (gaps.length) reasons.push(`${lane}: the proof has gaps: ${gaps.join("; ")}`);
    } catch (error) {
      reasons.push(`${lane}: bell-labs verify failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return reasons;
};

/**
 * Waits until a lane of the Dijkstra `id` needs it, or until the longest wait of its lanes
 * runs out, and gives the reasons. The look at the end of each wait is kept, thus a change
 * during the pass ends the next wait at once. While Bell Labs is halted, it waits for the resume.
 */
export const dijkstraWatch = (paths: Paths, id: string, opts: DijkstraWatchOpts = DEFAULT_DIJKSTRA_WATCH_OPTS): string[] => {
  const seenFile = join(paths.state, "dijkstra", id, "watch.json");
  const before = readJson<DijkstraLook | null>(seenFile, null) ?? lookAt(paths, id, opts.session);
  const verified: Verifications = { ...before.verified };
  let halted = false;
  writeJson(watcherFile(paths, id), { pid: process.pid, at: Date.now() } satisfies WatcherRecord);
  try {
    for (let waited = 0; ; waited += opts.pollMs) {
      if (isHalted(paths)) halted = true;
      else {
        const now = lookAt(paths, id, opts.session);
        const reasons = halted ? ["Bell Labs resumed"] : [...needs(before, now), ...verifyProofs(paths, now, verified, opts)];
        const limit = opts.waitMs[tierOf(now)];
        if (reasons.length === 0 && waited >= limit) reasons.push(`no lane needed you for ${Math.round(limit / 1000)} s`);
        if (reasons.length) {
          writeJson(seenFile, { ...now, verified: Object.fromEntries(Object.entries(verified).filter(([lane]) => now.lanes.includes(lane))) });
          return reasons;
        }
      }
      opts.sleep(opts.pollMs);
    }
  } finally {
    writeJson(watcherFile(paths, id), { pid: null, at: Date.now() } satisfies WatcherRecord);
  }
};

/** The watcher of a Dijkstra while it runs (`pid`), or the end of its last run (`pid` null). */
type WatcherRecord = { pid: number | null; at: number };
const watcherFile = (paths: Paths, id: string) => join(paths.state, "dijkstra", id, "watcher");

/** A pass re-arms the watcher in about a minute. A lane that needs the Dijkstra, and no watcher for this long, means that the Dijkstra stopped. */
export const WATCHER_GRACE_MS = 10 * 60_000;

/** Signal 0 sends nothing. A pid that the system gave again to another process reads as alive, until that process ends. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const watcherStopped = (paths: Paths, dijkstra: SessionRecord, lines: Record<string, string>, now: number): boolean => {
  const needsWatcher = (kind: string) => !USER_KINDS.has(kind) || VERIFIED_KINDS.has(kind);
  if (!laneList(paths, dijkstra.id).some((lane) => needsWatcher((lines[lane] ?? "").split(":")[0]))) return false;
  const file = watcherFile(paths, dijkstra.id);
  const record = readJson<WatcherRecord | null>(file, null);
  if (record?.pid != null && alive(record.pid)) return false;
  // A watcher that a signal ended wrote no end, thus its start is the last time that it is known to run.
  // With no record, the end of the last watcher is the time of its look, else the spawn of the Dijkstra.
  const look = join(paths.state, "dijkstra", dijkstra.id, "watch.json");
  const since = record ? record.at : existsSync(look) ? statSync(look).mtimeMs : Date.parse(dijkstra.spawnedAt);
  return now - since >= WATCHER_GRACE_MS;
};

export const ack = (paths: Paths, ids: string[]): number => {
  let removed = 0;
  for (const id of ids) {
    const file = join(eventsDir(paths), `${id}.md`);
    if (existsSync(file)) {
      rmSync(file);
      removed++;
    }
  }
  return removed;
};
