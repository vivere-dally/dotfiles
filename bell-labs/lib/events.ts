import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson, type Paths } from "./state.ts";

/** The status kinds that need Linus. `working:`, `waiting-ci:`, and `waiting-verify:` belong to Dijkstra. */
export const WAKE_KINDS = new Set(["needs-decision", "waiting-user", "waiting-merge", "parked", "done"]);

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

/** Turns each new status line of a wake kind into an event file. The event stays until Linus acknowledges it. */
export const scan = (paths: Paths, now = new Date()): void => {
  const seenFile = join(paths.state, "watch.json");
  const seen = readJson<Record<string, string>>(seenFile, {});
  let changed = false;
  for (const [lane, status] of Object.entries(statusLines(paths))) {
    if (seen[lane] === status) continue;
    seen[lane] = status;
    changed = true;
    const kind = status.split(":")[0];
    if (!WAKE_KINDS.has(kind)) continue;
    mkdirSync(eventsDir(paths), { recursive: true });
    const id = `${now.toISOString().replace(/[:.]/g, "-")}-${lane}`;
    writeFileSync(join(eventsDir(paths), `${id}.md`), `lane: ${lane}\nstatus: ${status}\n`);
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
