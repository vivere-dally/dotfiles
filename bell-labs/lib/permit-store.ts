import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { availableRam } from "./host-memory.ts";
import { budgetFor, type Footprint, GUESS_HOLDS_MS, HUNGRY_AFTER_MS, type PermitStatus, RAM_RESERVE_MIB, SMALL_HOLDERS_SHARE } from "./permits.ts";
import { run, withLock } from "./state.ts";

/** `leftover`: the command ended, and processes that it left in its group hold the load that they use. */
export type PermitState = "waiting" | "held" | "leftover";

export type PermitStoreOpts = {
  /** The wrapper process whose permits this store takes. */
  pid: number;
  /** The start of that process as `ps` reads it, in seconds since the epoch. */
  pidStart: () => number;
  now: () => number;
  alive: (pid: number) => boolean;
  aliveGroup: (pgid: number) => boolean;
  /** The start of each process of the machine, in seconds since the epoch. Undefined when `ps` fails. */
  starts: () => Map<number, number> | undefined;
  /** The RAM that the machine can give to a new program, in MiB. Undefined when the machine gives no reading. */
  availableRam: () => number | undefined;
};

/** Signal 0 sends nothing. ESRCH says that the process is gone. Each other error, for example EPERM under a sandbox, says that it exists. */
const exists = (target: number): boolean => {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const START_ROW = /^\s*(\d+)\s+\w{3}\s+(\w{3})\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d+)\s*$/;

/** One `ps` of the machine, or of the one `pid`. The C locale and UTC give each process the same `lstart`, for example "Fri Dec  4 10:11:12 2026", whatever its own TZ. */
export const processStarts = (pid?: number): Map<number, number> | undefined => {
  const r = run("ps", [...(pid === undefined ? ["-ax"] : ["-p", String(pid)]), "-o", "pid=,lstart="], undefined, undefined, { ...process.env, LC_ALL: "C", TZ: "UTC" });
  if (!r.ok) return undefined;
  const starts = new Map<number, number>();
  for (const row of r.out.split("\n")) {
    const m = START_ROW.exec(row);
    const month = MONTHS.indexOf(m?.[2] ?? "");
    if (!m || month < 0) continue;
    starts.set(Number(m[1]), Date.UTC(Number(m[7]), month, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) / 1000);
  }
  return starts;
};

/**
 * A launcher such as `~/.local/bin/bun` runs first in the pid of Bun, and `ps` gives the start of the pid, but the
 * uptime of Bun misses the launcher. Under load the launcher runs for seconds, thus a start from the clock of Bun
 * makes the start check judge a live wrapper dead. When `ps` fails, the clock of Bun gives the start.
 */
const ownStart = (): number => processStarts(process.pid)?.get(process.pid) ?? Math.floor((Date.now() - process.uptime() * 1000) / 1000);

export const DEFAULT_PERMIT_STORE_OPTS: PermitStoreOpts = {
  pid: process.pid,
  pidStart: ownStart,
  now: () => Date.now(),
  alive: (pid) => exists(pid),
  aliveGroup: (pgid) => exists(-pgid),
  starts: processStarts,
  availableRam,
};

/** The start check runs one `ps` of the machine, thus it runs at most once in this time for all the runs of the machine. */
export const START_CHECK_MS = 5_000;

/**
 * A start that the clock of a process gives and the start that `ps` reads can differ by a second: `ps` drops the
 * fraction, and procps on Linux derives a start from the boot time, which moves with the clock. A pid that the
 * system gives again starts much later.
 */
const START_SLACK_S = 2;

/** The peak stays reserved for this many runs, so one large run holds its reservation until it scrolls out. */
export const REMEMBERED_RUNS = 10;

/**
 * The history keeps this many keys, the most recent ones. A lane that filters by test name during test-driven
 * work makes a key for each filter, and the full suite of a repo runs less often than its filters. A thousand
 * keys keep the full suite of each repo on the machine.
 */
export const REMEMBERED_KEYS = 1_000;

const PS_FAILED = "bell-labs permit: ps failed, thus the ledger checks each permit by its pid only. A pid that the system gives again keeps its permit.";

const RAM_UNKNOWN = "bell-labs permit: the machine gave no reading of its RAM, thus only the budget limits a run.";

const SCHEMA_VERSION = 2;

const SCHEMA = `
CREATE TABLE permits (
  -- AUTOINCREMENT never gives an id again, thus a wrapper whose row is gone cannot release the row of another run. The id is the order of arrival.
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  who        TEXT    NOT NULL,
  ram        INTEGER NOT NULL CHECK (ram >= 0),
  cpu        INTEGER NOT NULL CHECK (cpu >= 0),
  -- The RAM of the command at its last sample. The reading of the machine already holds it.
  used_ram   INTEGER NOT NULL DEFAULT 0 CHECK (used_ram >= 0),
  state      TEXT    NOT NULL CHECK (state IN ('waiting', 'held', 'leftover')),
  pid        INTEGER NOT NULL,
  pid_start  INTEGER NOT NULL,
  token      TEXT    NOT NULL,
  pgid       INTEGER,
  pgid_start INTEGER,
  arrived_ms INTEGER NOT NULL,
  granted_ms INTEGER,
  CHECK ((pgid IS NULL) = (pgid_start IS NULL))
) STRICT;

CREATE TABLE footprints (
  id  INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT    NOT NULL,
  ram INTEGER NOT NULL CHECK (ram >= 0),
  cpu INTEGER NOT NULL CHECK (cpu >= 0)
) STRICT;
CREATE INDEX footprints_by_key ON footprints (key, id);

CREATE TABLE meta (
  name  TEXT    PRIMARY KEY,
  value INTEGER NOT NULL
) STRICT;
`;

/** The part of the held shares that the commands do not use yet, over the rows that do not wait. The reading of the machine does not hold it. */
const PROMISED_RAM = "COALESCE(SUM(MAX(ram - used_ram, 0)), 0)";

/**
 * Admits one run: the first in the order of arrival whose share fits in the free budget and in the room that the
 * machine has now. A run that fits goes past a head that does not fit, so that small runs do not wait behind a
 * large one for no reason. Once the head has waited `HUNGRY_AFTER_MS`, nothing passes it (EWD310, the very hungry
 * state), so a stream of small runs cannot starve it. A share is at most the budget: a command whose recorded peak
 * is above the budget waits for a free budget and runs alone, where a refusal would never end, because the key of
 * the command does not change with its parallelism. Each grant changes the free share of the next, thus the
 * statement admits one row.
 *
 * The budget knows only the permits. A VM, an editor, and an agent also take RAM, thus a concurrent run must also
 * fit in the room that the machine has now. That room can stay below one run's share for ever, and a wait for
 * holders that have almost no RAM frees almost nothing; thus when the holders together have at most
 * `SMALL_HOLDERS_SHARE` of the budget, the head runs at once if it fits in the budget. With no holder, it also runs
 * after `HUNGRY_AFTER_MS` if a leftover from an ended command still holds budget.
 */
const GRANT = `
UPDATE permits SET state = 'held', granted_ms = $now, ram = MIN(ram, $ram), cpu = MIN(cpu, $cpu)
WHERE id = (
  SELECT w.id
  FROM permits AS w,
    (SELECT
       $ram - COALESCE(SUM(ram), 0) AS budget_ram,
       MIN($ram - COALESCE(SUM(ram), 0), $available - ${PROMISED_RAM}) AS ram,
       $cpu - COALESCE(SUM(cpu), 0) AS cpu,
       COALESCE(SUM(state = 'held'), 0) AS held,
       COALESCE(SUM(CASE WHEN state = 'held' THEN MAX(ram, used_ram) END), 0) AS held_ram
     FROM permits WHERE state <> 'waiting') AS free,
    (SELECT id, arrived_ms FROM permits WHERE state = 'waiting' ORDER BY id LIMIT 1) AS head
  WHERE w.state = 'waiting'
    AND (
      (MIN(w.ram, $ram) <= free.ram AND MIN(w.cpu, $cpu) <= free.cpu AND (w.id = head.id OR $now - head.arrived_ms < $hungry))
      OR (w.id = head.id AND (
        (free.held_ram <= $small AND MIN(w.ram, $ram) <= free.budget_ram AND MIN(w.cpu, $cpu) <= free.cpu)
        OR (free.held = 0 AND $now - head.arrived_ms >= $hungry)
      ))
    )
  ORDER BY w.id
  LIMIT 1
)
RETURNING id`;

type Holder = { id: number; state: PermitState; pid: number; pid_start: number; pgid: number | null; pgid_start: number | null };

/** A run is live while its wrapper lives, or while the process group of its command lives: a wrapper that a SIGKILL ends leaves the command running on its share. */
const live = (row: Holder, opts: PermitStoreOpts, starts?: Map<number, number>): boolean => {
  const same = (pid: number, start: number) => !starts || Math.abs((starts.get(pid) ?? -Infinity) - start) <= START_SLACK_S;
  const wrapper = row.state !== "leftover" && opts.alive(row.pid) && same(row.pid, row.pid_start);
  // POSIX gives no pid again while a process group of that id exists, thus a live group whose leader is gone is the group of the run.
  const group = row.pgid !== null && row.pgid_start !== null && opts.aliveGroup(row.pgid) && (!starts?.has(row.pgid) || same(row.pgid, row.pgid_start));
  return wrapper || group;
};

/**
 * Makes the file whole under a temp name inside a directory lock, then renames it into place. Two processes that
 * switch one new file to WAL at the same time deadlock on its lock (SQLITE_BUSY without busy_timeout), and linking
 * then unlinking a draft on macOS APFS can trigger SQLITE_IOERR_VNODE in another process that already opened the file.
 */
const create = (file: string): void => {
  mkdirSync(dirname(file), { recursive: true });
  withLock(file, () => {
    if (existsSync(file)) return;
    const draft = `${file}.${process.pid}.new`;
    try {
      const db = new Database(draft, { create: true });
      try {
        db.exec("PRAGMA journal_mode = WAL");
        db.exec(SCHEMA);
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      } finally {
        db.close();
      }
      renameSync(draft, file);
    } finally {
      for (const path of [draft, `${draft}-wal`, `${draft}-shm`]) rmSync(path, { force: true });
    }
  });
};

/** Upgrades an older ledger in place. Prior ledgers lacked `used_ram` and recorded RSS instead of physical footprint. */
const migrate = (db: Database): void => {
  const version = () => db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  if (version() >= SCHEMA_VERSION) return;
  db.transaction(() => {
    if (version() >= SCHEMA_VERSION) return;
    const cols = db.query<{ name: string }, []>("PRAGMA table_info(permits)").all().map((c) => c.name);
    if (!cols.includes("used_ram")) {
      db.exec("ALTER TABLE permits ADD COLUMN used_ram INTEGER NOT NULL DEFAULT 0 CHECK (used_ram >= 0)");
      db.exec("DELETE FROM footprints");
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }).immediate();
};

// The tables are STRICT, and a CHECK holds each state, thus each row has the types that the generics of `query` name.

/**
 * The permits and the footprint history of one machine, in `permits.db` of the machine folder. Each process opens
 * its own store. Each change runs in a `BEGIN IMMEDIATE` transaction, which takes the write lock of the file at its
 * start: the read, the decision, and the write are one step for each process of the machine. A plain `BEGIN` in
 * WAL mode fails with SQLITE_BUSY_SNAPSHOT when it writes after a read, and the busy timeout does not help it.
 */
export class PermitStore {
  readonly #db: Database;
  readonly #machine: string;
  readonly #opts: PermitStoreOpts;
  #warnedRam = false;
  #guess: { id: number; peak: number } | undefined;

  private constructor(db: Database, machine: string, opts: PermitStoreOpts) {
    this.#db = db;
    this.#machine = machine;
    this.#opts = opts;
  }

  static open(machine: string, opts: PermitStoreOpts = DEFAULT_PERMIT_STORE_OPTS): PermitStore {
    const file = join(machine, "permits.db");
    if (!existsSync(file)) create(file);
    const db = new Database(file, { strict: true });
    // A machine under high parallel load can hold the SQLite write lock for longer than 5 s; a queued run that gives up runs nothing.
    db.exec("PRAGMA busy_timeout = 60000");
    db.exec("PRAGMA synchronous = NORMAL");
    migrate(db);
    return new PermitStore(db, machine, opts);
  }

  /**
   * Puts the run in the queue and admits what fits. The share of the answer is the reservation: at most the budget.
   * `guess`: the share comes from no history, thus `measure` takes back its unused RAM after `GUESS_HOLDS_MS`.
   */
  take(who: string, foot: Footprint, guess = false): { id: number; token: string; state: PermitState; foot: Footprint } {
    const token = randomUUID();
    const start = this.#opts.pidStart();
    return this.#db
      .transaction(() => {
        const now = this.#opts.now();
        const budget = budgetFor(this.#machine);
        const { lastInsertRowid } = this.#db
          .query("INSERT INTO permits (who, ram, cpu, state, pid, pid_start, token, arrived_ms) VALUES ($who, $ram, $cpu, 'waiting', $pid, $start, $token, $now)")
          .run({ who, ram: foot.ram, cpu: foot.cpu, pid: this.#opts.pid, start, token, now });
        const id = Number(lastInsertRowid);
        if (guess) this.#guess = { id, peak: 0 };
        this.#settle(now, budget, this.#available());
        return { ...this.#permit(id, budget), token };
      })
      .immediate();
  }

  /** A run that waits polls this. A permit that is not in the ledger is an error: the ledger took it back from a run that it judged dead. */
  state(id: number): PermitState {
    return this.#db
      .transaction(() => {
        const now = this.#opts.now();
        const budget = budgetFor(this.#machine);
        this.#settle(now, budget, this.#available());
        return this.#permit(id, budget).state;
      })
      .immediate();
  }

  /**
   * Records the process group of the command, so that the permit stays held while the command runs, also after its
   * wrapper ends. The wrapper calls it right after the spawn, thus its clock gives the start of the group leader, and
   * no `ps` delays the write.
   */
  attach(id: number, pgid: number): void {
    this.#db.query("UPDATE permits SET pgid = $pgid, pgid_start = $start WHERE id = $id").run({ id, pgid, start: Math.floor(this.#opts.now() / 1000) });
  }

  /** Records the RAM that the command of the permit uses now, so that the ledger does not count it as a promise and as used RAM. */
  measure(id: number, ram: number): void {
    const guess = this.#guess?.id === id ? this.#guess : undefined;
    if (guess) guess.peak = Math.max(guess.peak, ram);
    this.#db
      .query("UPDATE permits SET used_ram = $ram, ram = CASE WHEN $peak IS NOT NULL AND $now - granted_ms >= $holds THEN $peak ELSE ram END WHERE id = $id")
      .run({ id, ram, peak: guess?.peak ?? null, now: this.#opts.now(), holds: GUESS_HOLDS_MS });
  }

  /**
   * The release admits the runs that fit, in the same transaction: a waiting run sees its grant at its next poll. A
   * command can end and leave processes in its group. Then `leftover` is their measured load: the row keeps only that
   * load, and it goes with the group.
   */
  release(id: number, leftover?: Footprint): void {
    this.#db
      .transaction(() => {
        if (leftover) this.#db.query("UPDATE permits SET state = 'leftover', ram = $ram, used_ram = $ram, cpu = $cpu WHERE id = $id").run({ id, ram: leftover.ram, cpu: leftover.cpu });
        else this.#db.query("DELETE FROM permits WHERE id = $id").run({ id });
        this.#settle(this.#opts.now(), budgetFor(this.#machine), this.#available());
      })
      .immediate();
  }

  /** Only the command of a permit gets its token, thus a held permit with the same token proves that the caller runs under that permit. */
  holds(id: number, token: string): boolean {
    const row = this.#db.query<{ state: PermitState; token: string }, { id: number }>("SELECT state, token FROM permits WHERE id = $id").get({ id });
    return row?.state === "held" && row.token === token;
  }

  /** Takes back the permits of dead runs first, thus the status shows only live runs. */
  status(): PermitStatus {
    return this.#db
      .transaction((): PermitStatus => {
        const now = this.#opts.now();
        const budget = budgetFor(this.#machine);
        const available = this.#available();
        this.#settle(now, budget, available);
        const sums = this.#db
          .query<{ held_ram: number; held_cpu: number; free_ram: number; free_cpu: number; promised_ram: number }, { ram: number; cpu: number }>(
            `SELECT COALESCE(SUM(ram), 0) AS held_ram, COALESCE(SUM(cpu), 0) AS held_cpu, $ram - COALESCE(SUM(ram), 0) AS free_ram, $cpu - COALESCE(SUM(cpu), 0) AS free_cpu, ${PROMISED_RAM} AS promised_ram FROM permits WHERE state <> 'waiting'`,
          )
          .get({ ram: budget.ram, cpu: budget.cpu });
        const holders = this.#db
          .query<{ id: number; who: string; ram: number; cpu: number; pgid: number | null; state: PermitState }, []>("SELECT id, who, ram, cpu, pgid, state FROM permits WHERE state <> 'waiting' ORDER BY id")
          .all();
        const queue = this.#db
          .query<{ who: string; ram: number; cpu: number; waited_ms: number; hungry: number }, { ram: number; cpu: number; now: number; hungry: number }>(
            `SELECT who, MIN(ram, $ram) AS ram, MIN(cpu, $cpu) AS cpu, $now - arrived_ms AS waited_ms,
               (id = (SELECT MIN(id) FROM permits WHERE state = 'waiting') AND $now - arrived_ms >= $hungry) AS hungry
             FROM permits WHERE state = 'waiting' ORDER BY id`,
          )
          .all({ ram: budget.ram, cpu: budget.cpu, now, hungry: HUNGRY_AFTER_MS });
        return {
          budget,
          held: { ram: sums?.held_ram ?? 0, cpu: sums?.held_cpu ?? 0 },
          free: { ram: sums?.free_ram ?? budget.ram, cpu: sums?.free_cpu ?? budget.cpu },
          room: available === undefined ? undefined : available - (sums?.promised_ram ?? 0),
          holders: holders.map((h) => ({ id: h.id, who: h.who, foot: { ram: h.ram, cpu: h.cpu }, group: h.pgid, ended: h.state === "leftover" })),
          queue: queue.map((q) => ({ who: q.who, foot: { ram: q.ram, cpu: q.cpu }, waitedMs: q.waited_ms, hungry: q.hungry === 1 })),
        };
      })
      .immediate();
  }

  /** The schema refuses a share that is not a whole number of 0 or more. */
  record(key: string, foot: Footprint): void {
    this.#db
      .transaction(() => {
        this.#db.query("INSERT INTO footprints (key, ram, cpu) VALUES ($key, $ram, $cpu)").run({ key, ram: foot.ram, cpu: foot.cpu });
        this.#db
          .query("DELETE FROM footprints WHERE key = $key AND id NOT IN (SELECT id FROM footprints WHERE key = $key ORDER BY id DESC LIMIT $runs)")
          .run({ key, runs: REMEMBERED_RUNS });
        this.#db
          .query("DELETE FROM footprints WHERE key IN (SELECT key FROM footprints GROUP BY key ORDER BY MAX(id) DESC LIMIT -1 OFFSET $keys)")
          .run({ keys: REMEMBERED_KEYS });
      })
      .immediate();
  }

  /** The maximum of the last runs of the key, else the fallback. */
  predict(key: string, fallback: Footprint): Footprint {
    const row = this.#db
      .query<{ runs: number; ram: number | null; cpu: number | null }, { key: string }>("SELECT COUNT(*) AS runs, MAX(ram) AS ram, MAX(cpu) AS cpu FROM footprints WHERE key = $key")
      .get({ key });
    return row && row.runs > 0 && row.ram !== null && row.cpu !== null ? { ram: row.ram, cpu: row.cpu } : fallback;
  }

  close(): void {
    this.#db.close();
  }

  /** Takes back the permits of dead runs, then admits the queue. When runs still wait, the start check finds the pids that the system gave again. */
  #settle(now: number, budget: Footprint, available: number | undefined): void {
    this.#remove(this.#dead());
    this.#drain(now, budget, available);
    if (!this.#waiting() || !this.#startCheckDue(now)) return;
    const starts = this.#opts.starts();
    if (!starts) {
      console.error(PS_FAILED);
      return;
    }
    if (this.#remove(this.#dead(starts)) > 0) this.#drain(now, budget, available);
  }

  /** Reads the live RAM inside the transaction: `sysctlbyname` runs in microseconds via FFI, so the reading matches the ledger's `used_ram`. */
  #available(): number | undefined {
    const available = this.#opts.availableRam();
    if (available !== undefined) return available - RAM_RESERVE_MIB;
    // A run that waits reads the machine at each poll.
    if (!this.#warnedRam) console.error(RAM_UNKNOWN);
    this.#warnedRam = true;
    return undefined;
  }

  #dead(starts?: Map<number, number>): number[] {
    return this.#db
      .query<Holder, []>("SELECT id, state, pid, pid_start, pgid, pgid_start FROM permits")
      .all()
      .filter((row) => !live(row, this.#opts, starts))
      .map((row) => row.id);
  }

  #remove(ids: number[]): number {
    if (ids.length === 0) return 0;
    return this.#db.query("DELETE FROM permits WHERE id IN (SELECT value FROM json_each($ids))").run({ ids: JSON.stringify(ids) }).changes;
  }

  #drain(now: number, budget: Footprint, available = Number.MAX_SAFE_INTEGER): void {
    const grant = this.#db.query<{ id: number }, { now: number; ram: number; cpu: number; available: number; hungry: number; small: number }>(GRANT);
    for (;;) if (grant.get({ now, ram: budget.ram, cpu: budget.cpu, available, hungry: HUNGRY_AFTER_MS, small: budget.ram * SMALL_HOLDERS_SHARE }) === null) return;
  }

  #waiting(): boolean {
    return this.#db.query<{ waiting: number }, []>("SELECT EXISTS (SELECT 1 FROM permits WHERE state = 'waiting') AS waiting").get()?.waiting === 1;
  }

  /** Claims the next start check for this process, or answers that a check ran less than `START_CHECK_MS` ago. */
  #startCheckDue(now: number): boolean {
    return (
      this.#db
        .query<{ value: number }, { now: number; every: number }>(
          `INSERT INTO meta (name, value) VALUES ('start_checked_ms', $now)
           ON CONFLICT (name) DO UPDATE SET value = excluded.value WHERE value <= excluded.value - $every
           RETURNING value`,
        )
        .get({ now, every: START_CHECK_MS }) !== null
    );
  }

  #permit(id: number, budget: Footprint): { id: number; state: PermitState; foot: Footprint } {
    const row = this.#db
      .query<{ state: PermitState; ram: number; cpu: number }, { id: number; ram: number; cpu: number }>("SELECT state, MIN(ram, $ram) AS ram, MIN(cpu, $cpu) AS cpu FROM permits WHERE id = $id")
      .get({ id, ram: budget.ram, cpu: budget.cpu });
    if (!row) throw new Error(`the permit ${id} is not in the ledger`);
    return { id, state: row.state, foot: { ram: row.ram, cpu: row.cpu } };
  }
}
