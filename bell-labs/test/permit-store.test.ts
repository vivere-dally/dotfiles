import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PERMIT_STORE_OPTS, PermitStore, processStarts, REMEMBERED_KEYS, REMEMBERED_RUNS, START_CHECK_MS } from "../lib/permit-store.ts";
import { type Footprint, HUNGRY_AFTER_MS, RAM_RESERVE_MIB, statusMarkdown } from "../lib/permits.ts";
import { writeJson } from "../lib/state.ts";

const f = (ram: number, cpu = ram): Footprint => ({ ram, cpu });

let machine: string;
let now: number;
/** The fake machine: the start of each live process, in seconds, and each live process group. */
let procs: Map<number, number>;
let groups: Set<number>;
let psFails: boolean;
/** The RAM of the fake machine that a new run can take, in MiB. Undefined when the machine gives no reading. */
let availableRam: number | undefined;
const stores: PermitStore[] = [];

beforeEach(() => {
  machine = mkdtempSync(join(tmpdir(), "bell-labs-permit-store-"));
  writeJson(join(machine, "permits.json"), { budget: f(100) });
  now = 1_000_000;
  procs = new Map();
  groups = new Set();
  psFails = false;
  availableRam = 1_000_000;
});

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** The store of one wrapper process. The process lives until the test removes it from `procs`. */
const wrapper = (pid: number): PermitStore => {
  procs.set(pid, 0);
  const store = PermitStore.open(machine, { pid, pidStart: () => 0, now: () => now, alive: (p) => procs.has(p), aliveGroup: (g) => groups.has(g), starts: () => (psFails ? undefined : new Map(procs)), availableRam: () => availableRam });
  stores.push(store);
  return store;
};

const budget = (ram: number, cpu = ram) => writeJson(join(machine, "permits.json"), { budget: f(ram, cpu) });

const captureErrors = (fn: () => void): string[] => {
  const lines: string[] = [];
  const original = console.error;
  console.error = (line: string) => void lines.push(line);
  try {
    fn();
  } finally {
    console.error = original;
  }
  return lines;
};

describe("the ledger", () => {
  test("a run that fits is held at once, held + free = budget, and the release frees it", () => {
    budget(100, 1000);
    const a = wrapper(101);
    const taken = a.take("api-264 api:go test", f(30, 300));
    expect(taken).toEqual({ id: taken.id, token: expect.stringMatching(/^[0-9a-f-]{36}$/), state: "held", foot: f(30, 300) });
    const status = a.status();
    expect([status.budget, status.held, status.free]).toEqual([f(100, 1000), f(30, 300), f(70, 700)]);
    expect(status.holders).toEqual([{ id: taken.id, who: "api-264 api:go test", foot: f(30, 300), group: null, ended: false }]);
    a.release(taken.id);
    expect(a.status().holders).toEqual([]);
  });

  test("a run that does not fit waits, and the release of the holder grants it in the same transaction", () => {
    const a = wrapper(101);
    const b = wrapper(102);
    const held = a.take("a", f(70));
    const waiting = b.take("b", f(50));
    expect(waiting.state).toBe("waiting");
    expect(a.status().queue).toEqual([{ who: "b", foot: f(50), waitedMs: 0, hungry: false }]);
    now += 5_000;
    expect(a.status().queue[0].waitedMs).toBe(5_000);
    a.release(held.id);
    expect(a.status().holders.map((h) => h.who)).toEqual(["b"]);
    expect(b.state(waiting.id)).toBe("held");
  });

  test("each grant debits the free share, so four runs of 30 behind a release admit the first three in the order of arrival", () => {
    const holder = wrapper(100);
    const all = holder.take("all", f(100));
    const runs = [101, 102, 103, 104].map((pid) => wrapper(pid).take(`run-${pid}`, f(30)));
    expect(runs.map((r) => r.state)).toEqual(["waiting", "waiting", "waiting", "waiting"]);
    holder.release(all.id);
    const status = holder.status();
    expect(status.holders.map((h) => h.who)).toEqual(["run-101", "run-102", "run-103"]);
    expect(status.queue.map((q) => q.who)).toEqual(["run-104"]);
    expect(status.held).toEqual(f(90));
  });

  test("a run that fits goes past a larger head, unless the head is hungry", () => {
    const a = wrapper(101);
    const held = a.take("a", f(60));
    expect(wrapper(102).take("big", f(50)).state).toBe("waiting");
    expect(wrapper(103).take("small", f(20)).state).toBe("held");
    now += HUNGRY_AFTER_MS;
    expect(a.status().queue).toEqual([{ who: "big", foot: f(50), waitedMs: HUNGRY_AFTER_MS, hungry: true }]);
    expect(wrapper(104).take("later", f(10)).state).toBe("waiting");
    a.release(held.id);
    expect(a.status().holders.map((h) => h.who)).toEqual(["big", "small", "later"]);
  });

  test("a share above the budget is capped at the budget, so a history above the budget waits for a free budget and runs alone", () => {
    budget(100, 1000);
    const a = wrapper(101);
    const alone = a.take("api:go test", f(200, 2000));
    expect(alone).toMatchObject({ state: "held", foot: f(100, 1000) });
    a.release(alone.id);
    const holder = a.take("holder", f(70, 700));
    const b = wrapper(102);
    const waiting = b.take("api:go test", f(200, 2000));
    expect(waiting).toMatchObject({ state: "waiting", foot: f(100, 1000) });
    a.release(holder.id);
    expect(b.state(waiting.id)).toBe("held");
    expect(a.status().held).toEqual(f(100, 1000));
  });

  test("a higher budget in permits.json admits a waiting run at its next poll, with no restart", () => {
    const a = wrapper(101);
    const b = wrapper(102);
    a.take("a", f(70));
    const waiting = b.take("b", f(50));
    expect(waiting.state).toBe("waiting");
    budget(200);
    expect(b.state(waiting.id)).toBe("held");
  });

  test("a lower budget admits nothing until the holders release, and the waiting run is capped at the new budget", () => {
    const a = wrapper(101);
    const b = wrapper(102);
    const held = a.take("a", f(70));
    const waiting = b.take("b", f(80));
    budget(50);
    const status = a.status();
    expect([status.held, status.free]).toEqual([f(70), f(-20)]);
    expect(status.queue.map((q) => q.foot)).toEqual([f(50)]);
    expect(b.state(waiting.id)).toBe("waiting");
    a.release(held.id);
    expect(b.state(waiting.id)).toBe("held");
    expect(a.status().holders).toEqual([{ id: waiting.id, who: "b", foot: f(50), group: null, ended: false }]);
  });

  test("a permit that the ledger took back is an error at the next poll of its wrapper", () => {
    const a = wrapper(101);
    const b = wrapper(102);
    a.take("a", f(70));
    const waiting = b.take("b", f(50));
    procs.delete(102);
    a.status();
    expect(() => b.state(waiting.id)).toThrow(`the permit ${waiting.id} is not in the ledger`);
  });
});

describe("the RAM that the machine has", () => {
  test("a solo run starts at once when live RAM is tight, and a second concurrent run waits until RAM is there or the holder releases", () => {
    availableRam = RAM_RESERVE_MIB + 40;
    const a = wrapper(101);
    const held = a.take("a", f(50));
    expect(held.state).toBe("held");
    const b = wrapper(102);
    const waiting = b.take("b", f(30));
    expect(waiting.state).toBe("waiting");
    // While `a` holds a permit and promises 50 MiB, live RAM of 80 MiB leaves room for `b`.
    availableRam = RAM_RESERVE_MIB + 80;
    expect(b.state(waiting.id)).toBe("held");
  });

  test("a smaller run can go past a head that waits on live RAM, until the head turns hungry", () => {
    availableRam = RAM_RESERVE_MIB + 60;
    const a = wrapper(101);
    const held = a.take("a", f(20));
    expect(held.state).toBe("held");
    const b = wrapper(102);
    const big = b.take("big", f(50));
    expect(big.state).toBe("waiting");
    const c = wrapper(103);
    expect(c.take("small", f(20)).state).toBe("held");
    now += HUNGRY_AFTER_MS;
    expect(wrapper(104).take("later", f(10)).state).toBe("waiting");
    a.release(held.id);
    // `small` still holds a permit, so `big` still waits until no other permit is held.
    expect(b.state(big.id)).toBe("waiting");
  });

  test("a held run keeps the part of its share that it does not use yet, and the part that it uses counts one time", () => {
    availableRam = RAM_RESERVE_MIB + 80;
    const a = wrapper(101);
    const held = a.take("a", f(50));
    const b = wrapper(102);
    const waiting = b.take("b", f(40));
    expect([held.state, waiting.state, b.status().room]).toEqual(["held", "waiting", 30]);
    // The command of `a` now uses 45 of its 50 MiB, and another program gave 10 MiB back.
    a.measure(held.id, 45);
    availableRam = RAM_RESERVE_MIB + 45;
    expect(b.state(waiting.id)).toBe("held");
  });

  test("a run above its share holds no negative part, so it makes no room for another run", () => {
    availableRam = RAM_RESERVE_MIB + 60;
    const a = wrapper(101);
    const held = a.take("a", f(20));
    a.measure(held.id, 70);
    availableRam = RAM_RESERVE_MIB + 10;
    expect(wrapper(102).take("b", f(30)).state).toBe("waiting");
    expect(a.status().room).toBe(10);
  });

  test("the RAM never comes: runs serialize one at a time with no 60-second gap between them", () => {
    availableRam = 0;
    const a = wrapper(101);
    const head = a.take("head", f(90));
    const b = wrapper(102);
    const next = b.take("next", f(10));
    const c = wrapper(103);
    const third = c.take("third", f(10));
    expect([head.state, next.state, third.state]).toEqual(["held", "waiting", "waiting"]);
    now += HUNGRY_AFTER_MS;
    expect([b.state(next.id), c.state(third.id)]).toEqual(["waiting", "waiting"]);
    a.release(head.id);
    expect([b.state(next.id), c.state(third.id)]).toEqual(["held", "waiting"]);
    b.release(next.id);
    expect(c.state(third.id)).toBe("held");
  });

  test("a head that live RAM stops starts beside holders that together hold at most 5% of the budget, and not beside larger ones", () => {
    availableRam = RAM_RESERVE_MIB + 40;
    const a = wrapper(101);
    const tiny = a.take("tiny", f(5));
    const b = wrapper(102);
    const large = b.take("large", f(90));
    expect([tiny.state, large.state]).toEqual(["held", "held"]);
    b.release(large.id);
    a.release(tiny.id);
    expect(a.take("medium", f(6)).state).toBe("held");
    expect(b.take("large", f(90)).state).toBe("waiting");
  });

  test("the unused part of a guessed share is free after 30 s, and the unused part of a recorded share stays", () => {
    for (const [guess, after] of [[true, "held"], [false, "waiting"]] as const) {
      availableRam = RAM_RESERVE_MIB + 60;
      const a = wrapper(101);
      const first = a.take("first", f(50, 10), guess);
      a.measure(first.id, 5);
      const b = wrapper(102);
      const second = b.take("second", f(60, 10));
      expect(second.state).toBe("waiting");
      now += 30_000;
      a.measure(first.id, 5);
      expect({ guess, state: b.state(second.id) }).toEqual({ guess, state: after });
      b.release(second.id);
      a.release(first.id);
    }
  });

  test("a load that an ended command left does not stop the run that goes alone", () => {
    const a = wrapper(101);
    const ended = a.take("ended", f(50));
    a.attach(ended.id, 500);
    groups.add(500);
    a.release(ended.id, f(5));
    const whole = wrapper(102).take("whole", f(100));
    expect(whole.state).toBe("waiting");
    now += HUNGRY_AFTER_MS;
    expect(a.status().holders.map((h) => h.who)).toEqual(["ended", "whole"]);
  });

  test("a machine that gives no reading leaves the budget as the only limit, and warns one time for each wrapper", () => {
    availableRam = undefined;
    const warnings = captureErrors(() => {
      const a = wrapper(101);
      expect(a.take("a", f(60)).state).toBe("held");
      expect(wrapper(102).take("b", f(60)).state).toBe("waiting");
      expect(a.status().room).toBeUndefined();
    });
    const warning = "bell-labs permit: the machine gave no reading of its RAM, thus only the budget limits a run.";
    expect(warnings).toEqual([warning, warning]);
  });

  test("an older ledger without used_ram migrates in place and clears its old RSS footprints", () => {
    const oldDir = mkdtempSync(join(tmpdir(), "bell-labs-permit-migrate-"));
    writeJson(join(oldDir, "permits.json"), { budget: f(100) });
    const legacy = new Database(join(oldDir, "permits.db"), { create: true });
    legacy.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE permits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        who TEXT NOT NULL,
        ram INTEGER NOT NULL CHECK (ram >= 0),
        cpu INTEGER NOT NULL CHECK (cpu >= 0),
        state TEXT NOT NULL CHECK (state IN ('waiting', 'held', 'leftover')),
        pid INTEGER NOT NULL,
        pid_start INTEGER NOT NULL,
        token TEXT NOT NULL,
        pgid INTEGER,
        pgid_start INTEGER,
        arrived_ms INTEGER NOT NULL,
        granted_ms INTEGER,
        CHECK ((pgid IS NULL) = (pgid_start IS NULL))
      ) STRICT;
      CREATE TABLE footprints (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL,
        ram INTEGER NOT NULL CHECK (ram >= 0),
        cpu INTEGER NOT NULL CHECK (cpu >= 0)
      ) STRICT;
      CREATE TABLE meta (name TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT;
    `);
    procs.set(201, 0);
    legacy.exec("INSERT INTO permits (who, ram, cpu, state, pid, pid_start, token, arrived_ms, granted_ms) VALUES ('live', 40, 40, 'held', 201, 0, 'tok', 0, 0)");
    legacy.exec("INSERT INTO footprints (key, ram, cpu) VALUES ('api:test', 50, 50)");
    legacy.close();

    const migrated = PermitStore.open(oldDir, { pid: 202, pidStart: () => 0, now: () => now, alive: (p) => procs.has(p), aliveGroup: (g) => groups.has(g), starts: () => new Map(procs), availableRam: () => availableRam });
    stores.push(migrated);
    expect(migrated.status().holders.map((h) => h.who)).toEqual(["live"]);
    expect(migrated.predict("api:test", f(25))).toEqual(f(25));
    migrated.measure(1, 30);
    migrated.record("api:test", f(80, 60));

    // Re-opening an already-migrated ledger keeps its new physical-footprint history.
    const reopened = PermitStore.open(oldDir, { pid: 203, pidStart: () => 0, now: () => now, alive: (p) => procs.has(p), aliveGroup: (g) => groups.has(g), starts: () => new Map(procs), availableRam: () => availableRam });
    stores.push(reopened);
    expect(reopened.predict("api:test", f(25))).toEqual(f(80, 60));
  });
});

describe("the liveness of a permit", () => {
  test("a row stays while its wrapper or its command group lives, and leaves at the next transaction of any run when both are dead", () => {
    const a = wrapper(101);
    const held = a.take("a", f(70));
    a.attach(held.id, 500);
    groups.add(500);
    procs.delete(101);
    const b = wrapper(102);
    expect(b.status().holders.map((h) => h.who)).toEqual(["a"]);
    groups.delete(500);
    expect(b.status().holders).toEqual([]);
  });

  test("attach runs no ps before its write, so a wrapper that dies during a ps leaves its share to the group", () => {
    const other = wrapper(102);
    let dying = false;
    procs.set(101, 0);
    const a = PermitStore.open(machine, {
      pid: 101,
      pidStart: () => 0,
      now: () => now,
      alive: (p) => procs.has(p),
      aliveGroup: (g) => groups.has(g),
      starts: () => {
        if (dying) {
          procs.delete(101);
          other.status();
        }
        return new Map(procs);
      },
      availableRam: () => availableRam,
    });
    stores.push(a);
    const held = a.take("a", f(70));
    groups.add(500);
    dying = true;
    a.attach(held.id, 500);
    expect(other.status().holders.map((h) => h.who)).toEqual(["a"]);
  });

  test("a release with a leftover keeps only that load, also while its wrapper lives, until the group ends", () => {
    const a = wrapper(101);
    const held = a.take("a", f(70));
    a.attach(held.id, 500);
    groups.add(500);
    a.release(held.id, f(5));
    const b = wrapper(102);
    expect(b.take("b", f(90)).state).toBe("held");
    expect(b.status().holders).toEqual([
      { id: held.id, who: "a", foot: f(5), group: 500, ended: true },
      { id: held.id + 1, who: "b", foot: f(90), group: null, ended: false },
    ]);
    groups.delete(500);
    expect(b.status().holders.map((h) => h.who)).toEqual(["b"]);
  });

  test("a dead waiting head leaves the queue, so it cannot turn hungry and block the runs behind it", () => {
    wrapper(101).take("holder", f(60));
    expect(wrapper(102).take("head", f(50)).state).toBe("waiting");
    now += HUNGRY_AFTER_MS;
    procs.delete(102);
    expect(wrapper(103).take("small", f(10)).state).toBe("held");
    expect(wrapper(104).status().queue).toEqual([]);
  });

  test("a pid that the system gives again leaves the ledger when a run waits, and the start check runs at most once per START_CHECK_MS", () => {
    wrapper(101).take("a", f(60));
    procs.set(101, 9_000);
    expect(wrapper(102).take("b", f(50)).state).toBe("held");
    wrapper(103).take("c", f(40));
    procs.set(103, 9_000);
    const d = wrapper(104);
    const waiting = d.take("d", f(30));
    expect(waiting.state).toBe("waiting");
    now += START_CHECK_MS - 1;
    expect(d.state(waiting.id)).toBe("waiting");
    now += 1;
    expect(d.state(waiting.id)).toBe("held");
    expect(d.status().holders.map((h) => h.who)).toEqual(["b", "d"]);
  });

  test("the start of the group leader decides for a dead wrapper: a leader with another start is a new group, and a group with no leader is the group of the run", () => {
    const a = wrapper(101);
    const held = a.take("a", f(60));
    procs.set(500, 0);
    a.attach(held.id, 500);
    groups.add(500);
    procs.delete(101);
    procs.delete(500);
    expect(wrapper(102).take("b", f(50)).state).toBe("waiting");
    expect(a.status().holders.map((h) => h.who)).toEqual(["a"]);
    procs.set(500, 9_000);
    now += START_CHECK_MS;
    expect(a.status().holders.map((h) => h.who)).toEqual(["b"]);
  });

  test("a start within two seconds is the same process, because procs on Linux reads a start that moves with the clock", () => {
    wrapper(101).take("a", f(60));
    procs.set(101, 2);
    expect(wrapper(102).take("b", f(50)).state).toBe("waiting");
  });

  test("a failed ps keeps the checks by pid, and warns", () => {
    psFails = true;
    const warnings = captureErrors(() => {
      wrapper(101).take("a", f(70));
      const b = wrapper(102);
      const waiting = b.take("b", f(50));
      expect(waiting.state).toBe("waiting");
      procs.delete(101);
      expect(b.state(waiting.id)).toBe("held");
    });
    expect(warnings).toContain("bell-labs permit: ps failed, thus the ledger checks each permit by its pid only. A pid that the system gives again keeps its permit.");
  });
});

describe("the status", () => {
  test("as Markdown, it shows the budget, each permit, and the queue with its head", () => {
    wrapper(101).take("api-264 api:go test", f(60));
    wrapper(102).take("api-265 api:vitest run", f(50));
    now += HUNGRY_AFTER_MS;
    const a = wrapper(103);
    availableRam = RAM_RESERVE_MIB + 85;
    expect(statusMarkdown(a.status()).split("\n")).toEqual([
      "Budget: 100 MiB, 100% of a core. Held: 60 MiB, 60% of a core. Free: 40 MiB, 40% of a core. The machine has RAM for 25 MiB more.",
      "",
      "| Permit | Who | Reserved | Group |",
      "| --- | --- | --- | --- |",
      "| 1 | api-264 api:go test | 60 MiB, 60% of a core |  |",
      "",
      "| Queue | Who | Reserved | Waited |",
      "| --- | --- | --- | --- |",
      "| head, nothing passes it | api-265 api:vitest run | 50 MiB, 50% of a core | 60 s |",
    ]);
  });
});

describe("the footprint history", () => {
  const rows = (key: string): Footprint[] => {
    const db = new Database(join(machine, "permits.db"), { readonly: true });
    try {
      // The footprints table is STRICT, thus each row has these two integer columns.
      return db.query<Footprint, [string]>("SELECT ram, cpu FROM footprints WHERE key = ? ORDER BY id").all(key);
    } finally {
      db.close();
    }
  };

  test("a command with no runs reserves the fallback, then the maximum of its last runs, and the runs are bounded", () => {
    const store = wrapper(101);
    expect(store.predict("api:go test", f(20, 100))).toEqual(f(20, 100));
    for (const ram of [120, 90, 150, 110]) store.record("api:go test", f(ram, 300));
    store.record("api:vitest run", f(40, 80));
    expect(rows("api:go test").map((foot) => foot.ram)).toEqual([120, 90, 150, 110]);
    expect(store.predict("api:go test", f(20, 100))).toEqual(f(150, 300));
    for (let i = 0; i <= REMEMBERED_RUNS; i++) store.record("api:go test", f(60, 100));
    expect(rows("api:go test")).toEqual(Array.from({ length: REMEMBERED_RUNS }, () => f(60, 100)));
    expect(store.predict("api:go test", f(20, 100))).toEqual(f(60, 100));
    expect(rows("api:vitest run")).toEqual([f(40, 80)]);
  });

  test("the history keeps the most recent keys, because a filtered run has a key of its own", () => {
    const store = wrapper(101);
    for (let i = 0; i < REMEMBERED_KEYS; i++) store.record(`api:vitest run suite-${i}`, f(10));
    store.record("api:vitest run suite-0", f(20));
    store.record("api:vitest run suite-last", f(10));
    const db = new Database(join(machine, "permits.db"), { readonly: true });
    const keys = db.query<{ keys: number }, []>("SELECT COUNT(DISTINCT key) AS keys FROM footprints").get()?.keys;
    db.close();
    expect(keys).toBe(REMEMBERED_KEYS);
    expect(rows("api:vitest run suite-0")).toEqual([f(10), f(20)]);
    expect(rows("api:vitest run suite-1")).toEqual([]);
    expect(rows("api:vitest run suite-last")).toEqual([f(10)]);
  });

  test("the schema refuses a share that is not a whole number of 0 or more, and records nothing", () => {
    const store = wrapper(101);
    expect(() => store.record("api:go test", f(50, Number.NaN))).toThrow("NOT NULL constraint failed: footprints.cpu");
    expect(() => store.record("api:go test", f(-1, 50))).toThrow("CHECK constraint failed: ram >= 0");
    expect(() => store.record("api:go test", f(1.5, 50))).toThrow("cannot store REAL value in INTEGER column footprints.ram");
    expect(() => store.record("api:go test", f(Number.POSITIVE_INFINITY, 50))).toThrow("cannot store REAL value in INTEGER column footprints.ram");
    expect(rows("api:go test")).toEqual([]);
  });
});

describe("with the real machine", () => {
  test("the start of this process is the start that ps reads, and the clock gives the start of a child at its spawn", async () => {
    const child = Bun.spawn(["sleep", "1"]);
    const spawned = Math.floor(Date.now() / 1000);
    const starts = processStarts();
    child.kill();
    await child.exited;
    expect(DEFAULT_PERMIT_STORE_OPTS.pidStart()).toBe(starts?.get(process.pid) ?? Number.NaN);
    expect(Math.abs((starts?.get(child.pid) ?? 0) - spawned)).toBeLessThanOrEqual(2);
  });

  test("processStarts reads the start of this process, the same under another TZ", () => {
    const expected = Math.round((Date.now() - process.uptime() * 1000) / 1000);
    expect(Math.abs((processStarts()?.get(process.pid) ?? 0) - expected)).toBeLessThanOrEqual(2);
    const tz = process.env.TZ;
    process.env.TZ = "Pacific/Auckland";
    try {
      expect(Math.abs((processStarts()?.get(process.pid) ?? 0) - expected)).toBeLessThanOrEqual(2);
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  test("a run that waits keeps its permit when a launcher runs for 3 s before it starts Bun in the same process, as the nvm wrapper of bun can under load", async () => {
    const holder = PermitStore.open(machine, { ...DEFAULT_PERMIT_STORE_OPTS, availableRam: () => 1_000_000 });
    stores.push(holder);
    expect(holder.take("holder", f(100)).state).toBe("held");
    const script = join(machine, "late.ts");
    await Bun.write(
      script,
      `import { DEFAULT_PERMIT_STORE_OPTS, PermitStore } from ${JSON.stringify(join(import.meta.dir, "..", "lib", "permit-store.ts"))};
const store = PermitStore.open(process.env.MACHINE ?? "", { ...DEFAULT_PERMIT_STORE_OPTS, availableRam: () => 1_000_000 });
console.log(store.take("late", { ram: 25, cpu: 25 }).state);
`,
    );
    const late = Bun.spawn(["sh", "-c", 'sleep 3; exec "$0" "$1"', process.execPath, script], { env: { ...process.env, MACHINE: machine }, stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([late.exited, new Response(late.stdout).text(), new Response(late.stderr).text()]);
    expect({ code, out, err }).toEqual({ code: 0, out: "waiting\n", err: "" });
  }, 15_000);

  test("processes that take and release on one new file never hold more than the budget, and none gets SQLITE_BUSY", async () => {
    const script = join(machine, "claim.ts");
    await Bun.write(
      script,
      `import { DEFAULT_PERMIT_STORE_OPTS, PermitStore } from ${JSON.stringify(join(import.meta.dir, "..", "lib", "permit-store.ts"))};
const store = PermitStore.open(process.env.MACHINE ?? "", { ...DEFAULT_PERMIT_STORE_OPTS, availableRam: () => 1_000_000 });
let maxHeld = 0;
let waited = 0;
for (let i = 0; i < 10; i++) {
  const taken = store.take("claim", { ram: 25, cpu: 25 });
  if (taken.state === "waiting") waited++;
  while (store.state(taken.id) === "waiting") await Bun.sleep(2);
  maxHeld = Math.max(maxHeld, store.status().held.ram);
  await Bun.sleep(5);
  store.release(taken.id);
}
store.close();
console.log(JSON.stringify({ maxHeld, waited }));
`,
    );
    const fresh = join(machine, "fresh");
    writeJson(join(fresh, "permits.json"), { budget: f(100) });
    const procs = Array.from({ length: 6 }, () => Bun.spawn([process.execPath, script], { env: { ...process.env, MACHINE: fresh }, stdout: "pipe", stderr: "pipe" }));
    const results = await Promise.all(procs.map(async (p) => ({ code: await p.exited, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() })));
    expect(results.map((r) => [r.code, r.err])).toEqual(Array.from({ length: 6 }, () => [0, ""]));
    // Each child prints one JSON line that the script above writes.
    const counts = results.map((r) => JSON.parse(r.out) as { maxHeld: number; waited: number });
    expect(Math.max(...counts.map((c) => c.maxHeld))).toBeLessThanOrEqual(100);
    expect(counts.some((c) => c.waited > 0)).toBe(true);
  });
});
