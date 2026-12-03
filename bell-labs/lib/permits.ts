import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { createConnection, type Socket } from "node:net";
import { basename, dirname, join, sep } from "node:path";
import { list } from "./clones.ts";
import { git, readJson, update, type Paths } from "./state.ts";

/** A footprint is a share of the machine: RAM in MiB, and CPU in percent of one core, as `ps` reports it. */
export type Footprint = { ram: number; cpu: number };

export const ZERO: Footprint = { ram: 0, cpu: 0 };
export const add = (a: Footprint, b: Footprint): Footprint => ({ ram: a.ram + b.ram, cpu: a.cpu + b.cpu });
export const sub = (a: Footprint, b: Footprint): Footprint => ({ ram: a.ram - b.ram, cpu: a.cpu - b.cpu });
export const maxOf = (a: Footprint, b: Footprint): Footprint => ({ ram: Math.max(a.ram, b.ram), cpu: Math.max(a.cpu, b.cpu) });
export const fits = (need: Footprint, free: Footprint): boolean => need.ram <= free.ram && need.cpu <= free.cpu;
export const fmt = (f: Footprint): string => `${f.ram} MiB, ${f.cpu}% of a core`;

/** The one check of a footprint: the server passes each `take` line through it, and `budgetFor` the file of the user. */
export const isFootprint = (value: unknown): value is Footprint =>
  typeof value === "object" && value !== null && "ram" in value && "cpu" in value && Number.isFinite(value.ram) && Number.isFinite(value.cpu);

/** A head of the queue that waited this long keeps the smaller runs behind it. */
export const HUNGRY_AFTER_MS = 60_000;

/** The book of the banker: one budget and its holders. The invariant is `held + free = budget` and `free >= 0`. */
export class Ledger {
  readonly budget: Footprint;
  #holders = new Map<number, { id: number; who: string; foot: Footprint }>();
  #next = 1;

  constructor(budget: Footprint) {
    this.budget = budget;
  }

  get held(): Footprint {
    return [...this.#holders.values()].reduce((sum, h) => add(sum, h.foot), ZERO);
  }

  get free(): Footprint {
    return sub(this.budget, this.held);
  }

  fits(need: Footprint): boolean {
    return fits(need, this.free);
  }

  /** Refuses a permit that does not fit, instead of waiting: the wait is the work of `PermitQueue`, and the book must never show a negative share. */
  take(who: string, foot: Footprint): number {
    if (!this.fits(foot)) throw new Error(`${who} needs ${fmt(foot)} but only ${fmt(this.free)} is free`);
    const id = this.#next++;
    this.#holders.set(id, { id, who, foot });
    return id;
  }

  release(id: number): void {
    if (!this.#holders.delete(id)) throw new Error(`permit ${id} is not held`);
  }

  holders(): { id: number; who: string; foot: Footprint }[] {
    return [...this.#holders.values()];
  }
}

export type Waiting<T> = { who: string; foot: Footprint; arrived: number; value: T };
export type Admitted<T> = Waiting<T> & { waited: number; permit: number };

export class PermitQueue<T> {
  #items: Waiting<T>[] = [];

  push(item: Waiting<T>): void {
    this.#items.push(item);
  }

  get head(): Waiting<T> | undefined {
    return this.#items[0];
  }

  items(): readonly Waiting<T>[] {
    return this.#items;
  }

  remove(should: (item: Waiting<T>) => boolean): void {
    this.#items = this.#items.filter((item) => !should(item));
  }

  /**
   * Admits while the ledger has room. A run that fits goes past a head that does not fit, so that small
   * runs do not wait behind a large one for no reason. Once the head has waited `hungryAfterMs`, nothing
   * passes it (EWD310, the very hungry state), so a stream of small runs cannot starve it. Each grant
   * debits the ledger at once: a check of the whole queue against the free share, with the grants after
   * it, admits more than the budget holds.
   */
  drain(now: number, ledger: Ledger, hungryAfterMs: number): Admitted<T>[] {
    const out: Admitted<T>[] = [];
    for (;;) {
      const head = this.#items[0];
      if (!head) return out;
      const hungry = now - head.arrived >= hungryAfterMs;
      const next = hungry ? head : this.#items.find((item) => ledger.fits(item.foot));
      if (!next || !ledger.fits(next.foot)) return out;
      this.#items.splice(this.#items.indexOf(next), 1);
      out.push({ ...next, waited: now - next.arrived, permit: ledger.take(next.who, next.foot) });
    }
  }
}

const MiB = 2 ** 20;

/** The rest of the machine is for the agents, the editor, and the system. */
export const BUDGET_SHARE = 0.8;

export const machineBudget = (): Footprint => ({ ram: Math.round((totalmem() * BUDGET_SHARE) / MiB), cpu: Math.round(cpus().length * 100 * BUDGET_SHARE) });

/** `permits.json` is written by the user, thus each field is checked before the server uses it. */
export const budgetFor = (machine: string): Footprint => {
  const file = join(machine, "permits.json");
  if (!existsSync(file)) return machineBudget();
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  const budget = typeof parsed === "object" && parsed !== null && "budget" in parsed ? parsed.budget : undefined;
  if (!isFootprint(budget) || budget.ram <= 0 || budget.cpu <= 0) {
    throw new Error(`${file} must hold { "budget": { "ram": <MiB>, "cpu": <percent of one core> } }, both above 0`);
  }
  return budget;
};

/** A reservation is at most the budget. A command whose recorded peak is above the budget waits for a free budget and runs alone, where a refusal would never end, because the key of the command does not change with its parallelism. */
export const withinBudget = (foot: Footprint, budget: Footprint): Footprint => ({ ram: Math.min(foot.ram, budget.ram), cpu: Math.min(foot.cpu, budget.cpu) });

export type FootprintHistory = Record<string, Footprint[]>;

/** The peak stays reserved for this many runs, so one large run holds its reservation until it scrolls out. */
const REMEMBERED_RUNS = 10;

export const footprintFile = (paths: Paths): string => join(paths.machine, "footprints.json");

export const readFootprints = (file: string): FootprintHistory => readJson<FootprintHistory>(file, {});

/**
 * The file keeps this many keys, the most recent ones. A lane that filters by test name during test-driven
 * work makes a key for each filter, and the full suite of a repo runs less often than its filters. A thousand
 * keys are a few hundred KB, which keeps the full suite of each repo on the machine.
 */
export const REMEMBERED_KEYS = 1_000;

export const recordFootprint = (file: string, key: string, foot: Footprint): FootprintHistory => {
  if (!isFootprint(foot)) throw new Error(`the peak of ${key} is not a footprint: ${JSON.stringify(foot)}`);
  return update<FootprintHistory>(file, {}, (history) => {
    // A key that is set again moves to the end, thus the first keys are the ones that no run used for the longest time.
    const runs = history[key];
    delete history[key];
    history[key] = [...(runs ?? []), foot].slice(-REMEMBERED_RUNS);
    for (const stale of Object.keys(history).slice(0, -REMEMBERED_KEYS)) delete history[stale];
  });
};

export const predictFootprint = (history: FootprintHistory, key: string, fallback: Footprint): Footprint => {
  // A run of another shape in the file, for example a null from a bad measure, takes no part in the prediction.
  const runs = Array.isArray(history[key]) ? history[key].filter(isFootprint) : [];
  if (!runs.length) return fallback;
  return runs.reduce((peak, foot) => maxOf(peak, foot));
};

/** A command with no history reserves a quarter of the budget: most suites fit in it, and one that needs more waits for its first measure. */
export const defaultFootprint = (budget: Footprint): Footprint => ({ ram: Math.round(budget.ram / 4), cpu: Math.round(budget.cpu / 4) });

/** The words of the command up to its first option or path keep `go test` apart from `go build`, and `npm run test:unit` from `npm run test:e2e`. */
export const permitKey = (repo: string, argv: string[]): string => {
  const words: string[] = [];
  for (const word of argv) {
    if (word.includes("/") || word.includes(".") || word.startsWith("-")) break;
    words.push(word);
  }
  return `${repo}:${words.join(" ") || argv[0]}`;
};

/** The repo of a folder: the clone that holds it, else the name of the folder of its git root. */
export const repoFor = (paths: Paths, cwd: string): string => {
  const clone = list(paths).find((c) => cwd === c.path || cwd.startsWith(c.path + sep));
  if (clone) return clone.repo;
  const top = git(cwd, "rev-parse", "--show-toplevel");
  return basename(top.ok ? top.out : cwd);
};

/** The answer of the server to a request: a permit, or an error with a reason. */
export type PermitReply = { op: "ok"; id: number } | { op: "error"; reason: string };

/** The request is in the queue, and the server reserves `foot` for it: at most the budget. */
export type PermitWaiting = { op: "wait"; foot: Footprint };

export type PermitStatus = {
  op: "status";
  budget: Footprint;
  held: Footprint;
  free: Footprint;
  holders: { id: number; who: string; foot: Footprint }[];
  queue: { who: string; foot: Footprint; waitedMs: number; hungry: boolean }[];
};

/** Reads the lines of one socket, one promise at a time. The end of the socket fails the read in progress. */
class Lines {
  #socket: Socket;
  #buffer = "";
  #pending: { ok: (value: unknown) => void; fail: (error: Error) => void } | null = null;

  constructor(socket: Socket) {
    this.#socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (text: string) => {
      this.#buffer += text;
      this.#flush();
    });
    socket.on("end", () => this.#pending?.fail(new Error("the permit server closed the connection")));
    socket.on("error", (error) => this.#pending?.fail(error));
  }

  next(): Promise<unknown> {
    return new Promise((ok, fail) => {
      this.#pending = { ok, fail };
      this.#flush();
    });
  }

  #flush(): void {
    for (;;) {
      const at = this.#buffer.indexOf("\n");
      const pending = this.#pending;
      if (at < 0 || !pending) return;
      const line = this.#buffer.slice(0, at);
      this.#buffer = this.#buffer.slice(at + 1);
      this.#pending = null;
      try {
        pending.ok(JSON.parse(line));
      } catch (error) {
        pending.fail(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
}

const connect = (path: string): Promise<Socket> =>
  new Promise((ok, fail) => {
    const socket = createConnection(path, () => {
      socket.off("error", fail);
      ok(socket);
    });
    socket.once("error", fail);
  });

/** One connection to the permit server, which holds at most one permit until it closes. */
export class PermitClient {
  readonly socket: Socket;
  readonly lines: Lines;

  private constructor(socket: Socket) {
    this.socket = socket;
    this.lines = new Lines(socket);
  }

  static async open(path: string): Promise<PermitClient> {
    return new PermitClient(await connect(path));
  }

  /** Sends the request. `wait` means that the request is in the queue, and `granted` gives the answer. */
  async take(who: string, foot: Footprint): Promise<PermitReply | PermitWaiting> {
    this.socket.write(`${JSON.stringify({ op: "take", who, foot })}\n`);
    // The permit server writes these lines (permit-server.ts), thus each is `wait`, `ok`, or `error`.
    return (await this.lines.next()) as PermitReply | PermitWaiting;
  }

  /** The answer of a request that waits: `ok` or `error`. */
  granted(): Promise<PermitReply> {
    // The same server writes these lines as the ones of `take` (permit-server.ts).
    return this.lines.next() as Promise<PermitReply>;
  }

  /** The close is the release. */
  close(): void {
    this.socket.end();
  }
}

const ask = async (path: string, op: "status" | "stop"): Promise<unknown> => {
  const socket = await connect(path);
  const lines = new Lines(socket);
  socket.write(`${JSON.stringify({ op })}\n`);
  const answer = await lines.next();
  socket.end();
  return answer;
};

export const permitStatus = async (path: string): Promise<PermitStatus> =>
  // The server answers `status` with a PermitStatus (permit-server.ts).
  (await ask(path, "status")) as PermitStatus;

export const permitStop = async (path: string): Promise<{ stopped: true } | { stopped: false; reason: string }> => {
  // The server answers `stop` with `stopped`, or with `error` while a permit is held or a run waits (permit-server.ts).
  const answer = (await ask(path, "stop")) as { op: "stopped" } | { op: "error"; reason: string };
  return answer.op === "stopped" ? { stopped: true } : { stopped: false, reason: answer.reason };
};

export const permitAlive = async (path: string): Promise<boolean> => {
  try {
    await permitStatus(path);
    return true;
  } catch {
    // Nothing answers on the socket: no server runs there.
    return false;
  }
};

const SERVER_START_WAIT_MS = 5_000;

/** Makes sure that a permit server answers on the socket. A server that is missing is started, then the socket is polled. */
export const ensurePermitServer = async (path: string, start: (path: string) => void = spawnPermitServer, waitMs = SERVER_START_WAIT_MS): Promise<void> => {
  if (await permitAlive(path)) return;
  start(path);
  for (const deadline = Date.now() + waitMs; Date.now() < deadline; await Bun.sleep(50)) {
    if (await permitAlive(path)) return;
  }
  throw new Error(`the permit server did not start on ${path}. Its log is next to it.`);
};

const CLI = join(import.meta.dir, "..", "bin", "bell-labs.ts");

export const permitLogPath = (path: string): string => `${path}.log`;

/**
 * The server is a detached process, thus it outlives the lane that started it, and the next lane finds it.
 * The log is appended here, and the server truncates it once it holds the socket (permit-server.ts),
 * so a second server that loses the socket leaves the log of the first. Gives the pid of the server.
 */
export const spawnPermitServer = (path: string): number | undefined => {
  const log = openSync(permitLogPath(path), "a");
  const child = spawn(process.execPath, [CLI, "permit-server", "--machine", dirname(path)], { detached: true, stdio: ["ignore", log, log] });
  child.on("error", (error) => console.error(`the permit server did not start: ${error.message}`));
  child.unref();
  closeSync(log);
  return child.pid;
};

export const statusMarkdown = (status: PermitStatus): string =>
  [
    `Budget: ${fmt(status.budget)}. Held: ${fmt(status.held)}. Free: ${fmt(status.free)}.`,
    "",
    "| Permit | Who | Reserved |",
    "| --- | --- | --- |",
    ...status.holders.map((h) => `| ${h.id} | ${h.who} | ${fmt(h.foot)} |`),
    ...(status.queue.length
      ? ["", "| Queue | Who | Reserved | Waited |", "| --- | --- | --- | --- |", ...status.queue.map((q) => `| ${q.hungry ? "head, nothing passes it" : "waiting"} | ${q.who} | ${fmt(q.foot)} | ${Math.round(q.waitedMs / 1000)} s |`)]
      : []),
  ].join("\n");
