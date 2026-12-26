import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CLONE_LIMIT_GIB, cloneSizes, type Measure, measureNext, sizeStep } from "./clone-size.ts";
import { distillStatus } from "./distill.ts";
import { checkInvariants } from "./invariants.ts";
import { verify } from "./landing.ts";
import { DEFAULT_SESSION_OPTS, isHalted, paneStates, registeredSessions, type SessionOpts, type SessionRecord } from "./sessions.ts";
import { readJson, withLock, writeJson, type Paths } from "./state.ts";

/** The status kinds that need Linus. `working:`, `waiting-ci:`, and `waiting-verify:` belong to Dijkstra. */
export const WAKE_KINDS = new Set(["needs-decision", "waiting-user", "waiting-approval", "waiting-merge", "parked", "done"]);

/** The context use, in percent, at which Linus restarts a Dijkstra. Dijkstra restarts each Ken at the same use. */
export const RESTART_PERCENT = 40;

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
 * context use reaches RESTART_PERCENT into a `context:` event, and each leased clone that
 * reaches CLONE_LIMIT_GIB into a `disk:` event. An event stays until Linus acknowledges it.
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
    // One scan can give two events of one lane, thus the kind is a part of the name.
    const id = `${now.toISOString().replace(/[:.]/g, "-")}-${lane}-${status.split(":")[0]}`;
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
  for (const { clone, lane, gib } of cloneSizes(paths)) {
    const before = Number(seen[`disk:${lane}`] ?? 0);
    const step = sizeStep(gib, before);
    if (step === before) continue;
    seen[`disk:${lane}`] = String(step);
    changed = true;
    if (step > before) emit(lane, `disk: ${clone} uses ${Math.round(gib)} GiB, and the limit is ${CLONE_LIMIT_GIB} GiB`);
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
  const invariants = checkInvariants(paths);
  const driftKey = [...invariants.modified.map((k) => `m:${k}`), ...invariants.deleted.map((k) => `d:${k}`)].join(",");
  if ((seen["invariants"] ?? "") !== driftKey) {
    seen["invariants"] = driftKey;
    changed = true;
    if (driftKey) {
      const details = invariants.warnings.filter((w) => !w.startsWith("new user")).join("; ");
      emit("bell-labs", `invariant: ${details}`);
    }
  }
  const distill = distillStatus(paths);
  const distillKey = distill.due ? distill.reasons.join("; ") : "";
  if ((seen["distill"] ?? "") !== distillKey) {
    seen["distill"] = distillKey;
    changed = true;
    if (distillKey) emit("bell-labs", `distill: ${distillKey}. Run bell-labs distill prepare`);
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
export const watch = (paths: Paths, opts: { pollMs: number; timeoutMs?: number; sleep: (ms: number) => void; measure?: Measure }): LaneEvent[] => {
  for (let waited = 0; ; waited += opts.pollMs) {
    scan(paths);
    const events = pending(paths);
    if (events.length || (opts.timeoutMs !== undefined && waited >= opts.timeoutMs)) return events;
    measureNext(paths, Date.now(), opts.measure);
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
/** How often `dijkstra-watch` checks a PR at `waiting-approval:` for a human approval, in seconds. */
export const APPROVAL_WAIT_S = 180;
type WaitTier = keyof typeof DIJKSTRA_WAIT_S;
const WAIT_KINDS = new Set(["waiting-ci", "waiting-verify"]);
const INACTIVE_KINDS = new Set(["parked", "done"]);
const USER_KINDS = new Set(["waiting-user", "waiting-approval", "waiting-merge", "needs-decision", ...INACTIVE_KINDS]);
/** The watcher verifies these proofs again, thus a lane at one of them needs a watcher, also while it waits for a person. */
const VERIFIED_KINDS = new Set(["waiting-verify", "waiting-approval"]);

const isWorking = (kind: string) => !WAIT_KINDS.has(kind) && !USER_KINDS.has(kind);

type LaneLook = { status: string; written: number; pane: "runs" | "down" | "none"; context: number; stalled: boolean };
/** The last `verify` of each lane: the time of the status file that it saw, and its own time. */
type Verifications = Record<string, { written: number; at: number }>;
type DijkstraLook = { lanes: string[]; look: Record<string, LaneLook>; verified?: Verifications };

export type DijkstraWatchOpts = {
  pollMs: number;
  sleep: (ms: number) => void;
  waitMs: Record<WaitTier, number>;
  /** Poll interval for `waiting-approval:` lanes. Defaults to `waitMs.waiting` when omitted. */
  approvalWaitMs?: number;
  session: SessionOpts;
  verify: (paths: Paths, lane: string) => { gaps: string[] };
  now: () => number;
  stallMs: number;
  keepAwake: (paths: Paths, id: string) => void;
};

/** A working lane that wrote nothing for this long waits on something that hangs, for example a background shell. */
export const STALL_MS = 20 * 60_000;
/** Each look at the transcripts reads the folder of the subagents, thus a watcher judges the stall at most once in this time. */
const STALL_CHECK_MS = 60_000;
export const DEFAULT_DIJKSTRA_WATCH_OPTS: DijkstraWatchOpts = {
  pollMs: 2000,
  sleep: Bun.sleepSync,
  waitMs: { working: DIJKSTRA_WAIT_S.working * 1000, waiting: DIJKSTRA_WAIT_S.waiting * 1000, idle: DIJKSTRA_WAIT_S.idle * 1000, user: DIJKSTRA_WAIT_S.user },
  approvalWaitMs: APPROVAL_WAIT_S * 1000,
  session: DEFAULT_SESSION_OPTS,
  verify: (paths, lane) => verify(paths, lane),
  now: Date.now,
  stallMs: STALL_MS,
  keepAwake: (paths, id) => keepAwake(paths, id, Date.now(), holdAwake),
};

const laneList = (paths: Paths, id: string): string[] => {
  const list = join(paths.state, "dijkstra", id, "lanes");
  return existsSync(list) ? readFileSync(list, "utf8").split("\n").map((l) => l.trim()).filter(Boolean) : [];
};

/** The transcript of an agy conversation: `brain/<conversation>/.system_generated/logs/transcript_full.jsonl`. */
const AGY_TRANSCRIPT = /\/\.system_generated\/logs\/transcript_full\.jsonl$/;

/**
 * The transcripts of the subagents of a session. Claude Code keeps them in a folder beside the transcript.
 * agy keeps one file for each subagent, named by the conversation of the subagent, whose transcript is
 * in the folder of that conversation.
 */
const subagentTranscripts = (transcript: string): string[] => {
  if (!AGY_TRANSCRIPT.test(transcript)) {
    const dir = join(transcript.replace(/\.jsonl$/, ""), "subagents");
    return existsSync(dir) ? readdirSync(dir).map((file) => join(dir, file)) : [];
  }
  const conversation = transcript.replace(AGY_TRANSCRIPT, "");
  const dir = join(conversation, ".system_generated", "subagents");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => join(dirname(conversation), file.replace(/\.json$/, ""), ".system_generated", "logs", "transcript_full.jsonl"))
    .filter((file) => existsSync(file));
};

/**
 * The last write of the lane: its status file, its transcript, and each transcript of its subagents. The status line
 * of Claude Code and agy, and the Pi extension, record the path of the transcript. With no transcript, the progress is unknown.
 */
const lastProgress = (paths: Paths, lane: string, written: number): number | undefined => {
  const record = join(paths.state, "transcript", lane);
  if (!existsSync(record)) return undefined;
  const transcript = readFileSync(record, "utf8").trim();
  if (!existsSync(transcript)) return undefined;
  let last = Math.max(written, statSync(transcript).mtimeMs);
  for (const file of subagentTranscripts(transcript)) last = Math.max(last, statSync(file).mtimeMs);
  return last;
};

/** A look that does not judge the stall keeps the judgment of the look before it. */
type StallJudge = { now: number; stallMs: number; before?: DijkstraLook } | { before: DijkstraLook };

const stalledAt = (paths: Paths, lane: string, status: string, written: number, judge: StallJudge): boolean => {
  if (!isWorking(status.split(":")[0])) return false;
  if (!("now" in judge)) return judge.before.look[lane]?.stalled ?? false;
  if (judge.now - written < judge.stallMs) return false;
  const last = lastProgress(paths, lane, written);
  return last !== undefined && judge.now - last >= judge.stallMs;
};

const lookAt = (paths: Paths, id: string, opts: SessionOpts, judge: StallJudge): DijkstraLook => {
  const lanes = laneList(paths, id);
  const sessions = new Map(registeredSessions(paths).map((s) => [s.id, s]));
  const watched = lanes.flatMap((lane) => sessions.get(lane) ?? []);
  const panes = watched.length > 0 ? paneStates(watched, opts) : new Map<string, { dead: boolean }>();
  const look: Record<string, LaneLook> = {};
  for (const lane of lanes) {
    const file = statusFile(paths, lane);
    const record = sessions.get(lane);
    const pane = record && panes.get(record.target);
    const status = existsSync(file) ? readStatus(file) : "";
    const written = existsSync(file) ? statSync(file).mtimeMs : 0;
    look[lane] = {
      status,
      written,
      pane: !record ? "none" : pane && !pane.dead ? "runs" : "down",
      context: contextOf(paths, lane) ?? 0,
      stalled: stalledAt(paths, lane, status, written, judge),
    };
  }
  return { lanes, look };
};

const tierOf = (now: DijkstraLook): WaitTier => {
  const kinds = Object.values(now.look).map((l) => l.status.split(":")[0]);
  // A Dijkstra whose lanes are all parked or done monitors no active work and enters the idle teardown timer.
  if (kinds.length === 0 || kinds.every((k) => INACTIVE_KINDS.has(k))) return "idle";
  if (kinds.some(isWorking)) return "working";
  return kinds.some((k) => WAIT_KINDS.has(k)) ? "waiting" : "user";
};

/** What needs the Dijkstra now: a pane that stopped, a context that reached RESTART_PERCENT, a lane with no progress, a change of its lanes. */
const needs = (before: DijkstraLook, now: DijkstraLook, stallMs: number): string[] => {
  const reasons = before.lanes.join("\n") === now.lanes.join("\n") ? [] : ["your lane list changed"];
  for (const lane of now.lanes) {
    const was = before.look[lane];
    const is = now.look[lane];
    if (was?.pane === "runs" && is.pane === "down") reasons.push(`${lane}: the pane stopped`);
    if ((was?.context ?? 0) < RESTART_PERCENT && is.context >= RESTART_PERCENT) reasons.push(`${lane}: context ${is.context}%`);
    if (!was?.stalled && is.stalled) reasons.push(`${lane}: no progress for ${Math.round(stallMs / 60_000)} min`);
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
    const kind = status.split(":")[0];
    const last = verified[lane];
    if (!VERIFIED_KINDS.has(kind)) continue;
    const interval = kind === "waiting-approval" ? (opts.approvalWaitMs ?? opts.waitMs.waiting) : opts.waitMs.waiting;
    if (last && last.written === written && opts.now() - last.at < interval) continue;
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
  const before = readJson<DijkstraLook | null>(seenFile, null) ?? lookAt(paths, id, opts.session, { now: opts.now(), stallMs: opts.stallMs });
  const verified: Verifications = { ...before.verified };
  let halted = false;
  let judged = Number.NEGATIVE_INFINITY;
  let last = before;
  writeJson(watcherFile(paths, id), { pid: process.pid, at: Date.now() } satisfies WatcherRecord);
  try {
    for (let waited = 0; ; waited += opts.pollMs) {
      if (isHalted(paths)) halted = true;
      else {
        const at = opts.now();
        const judge: StallJudge = at - judged >= STALL_CHECK_MS ? { now: at, stallMs: opts.stallMs } : { before: last };
        if ("now" in judge) judged = at;
        const now = lookAt(paths, id, opts.session, judge);
        last = now;
        const reasons = halted ? ["Bell Labs resumed"] : [...needs(before, now, opts.stallMs), ...verifyProofs(paths, now, verified, opts)];
        const tier = tierOf(now);
        if (tier === "working") opts.keepAwake(paths, id);
        const limit = opts.waitMs[tier];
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

/**
 * With no assertion, the Mac sleeps after the idle time of its power settings, and each run of a lane stops until it
 * wakes. An assertion outlives the watcher, thus it spans the pass between two watchers, and its time limit ends it
 * when no lane works.
 */
export const keepAwake = (paths: Paths, id: string, now: number, hold: (seconds: number) => void): void => {
  const file = join(paths.state, "dijkstra", id, "awake");
  const until = readJson<{ until: number } | null>(file, null)?.until ?? 0;
  if (until - now > AWAKE_RENEW_MS) return;
  hold(AWAKE_S);
  writeJson(file, { until: now + AWAKE_S * 1000 });
};

const AWAKE_S = 600;
const AWAKE_RENEW_MS = 5 * 60_000;

const holdAwake = (seconds: number): void => {
  // `-i` prevents the idle sleep, the sleep that stopped the lanes. The assertion ends with its time limit, not with this process.
  spawn("caffeinate", ["-i", "-t", String(seconds)], { detached: true, stdio: "ignore" }).unref();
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
