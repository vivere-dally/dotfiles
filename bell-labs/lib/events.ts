import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { registeredSessions } from "./sessions.ts";
import { readJson, withLock, writeJson, type Paths } from "./state.ts";

/** The status kinds that need Linus. `working:`, `waiting-ci:`, and `waiting-verify:` belong to Dijkstra. */
export const WAKE_KINDS = new Set(["needs-decision", "waiting-user", "waiting-merge", "parked", "done"]);

/** The context use, in percent, at which Linus restarts a Dijkstra. Dijkstra restarts each Ken at the same use. */
export const RESTART_PERCENT = 80;

export type LaneEvent = { id: string; lane: string; status: string };

const eventsDir = (paths: Paths) => join(paths.state, "events");

const statusLines = (paths: Paths): Record<string, string> => {
  const lanes = join(paths.state, "lanes");
  if (!existsSync(lanes)) return {};
  const lines: Record<string, string> = {};
  for (const lane of readdirSync(lanes)) {
    const file = join(lanes, lane, "status");
    if (existsSync(file)) lines[lane] = readFileSync(file, "utf8").split("\n")[0].trim();
  }
  return lines;
};

const dijkstraContexts = (paths: Paths): Record<string, number> => {
  const used: Record<string, number> = {};
  for (const s of registeredSessions(paths)) {
    const file = join(paths.state, "context", s.id);
    if (s.role === "dijkstra" && existsSync(file)) used[s.id] = Number(readFileSync(file, "utf8").trim());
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
