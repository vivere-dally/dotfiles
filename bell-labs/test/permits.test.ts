import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { cpus, totalmem, tmpdir } from "node:os";
import { join } from "node:path";
import { budgetFor, BUDGET_SHARE, defaultFootprint, ensurePermitServer, type FootprintHistory, Ledger, machineBudget, permitAlive, permitKey, PermitQueue, predictFootprint, readFootprints, recordFootprint, REMEMBERED_KEYS, repoFor, withinBudget } from "../lib/permits.ts";
import { servePermits, type PermitServer } from "../lib/permit-server.ts";
import { git, init, pathsFor, writeJson, type Paths } from "../lib/state.ts";

const f = (ram: number, cpu = ram) => ({ ram, cpu });

let paths: Paths;
let machine: string;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "bell-labs-permits-"));
  paths = pathsFor(join(root, "work"), join(root, "machine"));
  init(paths);
  machine = paths.machine;
});

describe("Ledger", () => {
  test("held + free = budget, and free stays at 0 or more, across takes and releases", () => {
    const ledger = new Ledger(f(100));
    const ids = [ledger.take("a", f(30)), ledger.take("b", f(50)), ledger.take("c", f(20))];
    expect([ledger.held, ledger.free]).toEqual([f(100), f(0)]);
    ledger.release(ids[1]);
    expect([ledger.held, ledger.free]).toEqual([f(50), f(50)]);
    ledger.release(ids[0]);
    ledger.release(ids[2]);
    expect([ledger.held, ledger.free]).toEqual([f(0), f(100)]);
  });

  test("a permit that does not fit is refused by name, and the book does not change", () => {
    const ledger = new Ledger(f(80));
    ledger.take("a", f(50));
    expect(() => ledger.take("b", f(40))).toThrow("b needs 40 MiB, 40% of a core but only 30 MiB, 30% of a core is free");
    expect(ledger.held).toEqual(f(50));
  });

  test("the close of the connection is the release, and a second release is an error", () => {
    const ledger = new Ledger(f(80));
    const id = ledger.take("a", f(10));
    ledger.release(id);
    expect(() => ledger.release(id)).toThrow(`permit ${id} is not held`);
  });
});

describe("PermitQueue", () => {
  const push = (queue: PermitQueue<null>, who: string, foot: number, arrived = 0) => queue.push({ who, foot: f(foot), arrived, value: null });

  test("admits in arrival order when each run fits", () => {
    const ledger = new Ledger(f(80));
    const queue = new PermitQueue<null>();
    push(queue, "b", 10, 2);
    push(queue, "a", 10, 1);
    push(queue, "c", 10, 3);
    expect(queue.drain(10, ledger, 60_000).map((w) => [w.who, w.waited])).toEqual([
      ["b", 8],
      ["a", 9],
      ["c", 7],
    ]);
    expect(queue.items()).toHaveLength(0);
    expect(ledger.held).toEqual(f(30));
  });

  test("each grant debits the ledger, so a queue of runs of 25% on a budget of 80% admits three and not four", () => {
    const ledger = new Ledger(f(80));
    const queue = new PermitQueue<null>();
    for (const who of ["a", "b", "c", "d"]) push(queue, who, 25);
    expect(queue.drain(0, ledger, 60_000).map((w) => w.who)).toEqual(["a", "b", "c"]);
    expect(queue.items().map((w) => w.who)).toEqual(["d"]);
    expect(ledger.held).toEqual(f(75));
  });

  test("a run that fits goes past a head that does not fit, until the head is hungry", () => {
    const ledger = new Ledger(f(80));
    ledger.take("x", f(50));
    const queue = new PermitQueue<null>();
    push(queue, "big", 50, 0);
    push(queue, "small", 10, 1);
    expect(queue.drain(10, ledger, 60_000).map((w) => w.who)).toEqual(["small"]);
    expect(queue.head?.who).toBe("big");
    push(queue, "later", 10, 30);
    expect(queue.drain(60_000, ledger, 60_000)).toEqual([]);
    expect(queue.items().map((w) => w.who)).toEqual(["big", "later"]);
    ledger.release(1);
    ledger.release(2);
    expect(queue.drain(60_000, ledger, 60_000).map((w) => w.who)).toEqual(["big", "later"]);
  });

  test("remove takes a waiting run out of the queue", () => {
    const queue = new PermitQueue<null>();
    push(queue, "a", 10);
    push(queue, "b", 10);
    queue.remove((w) => w.who === "a");
    expect(queue.items().map((w) => w.who)).toEqual(["b"]);
  });
});

describe("the budget", () => {
  test("the budget of the machine is 80% of its RAM and of its cores", () => {
    expect(machineBudget()).toEqual({ ram: Math.round((totalmem() * BUDGET_SHARE) / 2 ** 20), cpu: Math.round(cpus().length * 100 * BUDGET_SHARE) });
  });

  test("permits.json sets the budget, a file of another shape names the file, and no file gives the budget of the machine", () => {
    writeJson(join(machine, "permits.json"), { budget: { ram: 4096, cpu: 400 } });
    expect(budgetFor(machine)).toEqual(f(4096, 400));
    writeJson(join(machine, "permits.json"), { budget: { ram: -1, cpu: 400 } });
    expect(() => budgetFor(machine)).toThrow(`${join(machine, "permits.json")} must hold { "budget": { "ram": <MiB>, "cpu": <percent of one core> } }, both above 0`);
    writeJson(join(machine, "permits.json"), {});
    expect(() => budgetFor(machine)).toThrow("both above 0");
    writeJson(join(machine, "permits.json"), { budget: { ram: 4096, cpu: 400 } });
    expect(budgetFor(machine)).toEqual(f(4096, 400));
  });

  test("a command with no history reserves a quarter of the budget", () => {
    expect(defaultFootprint(f(80, 400))).toEqual(f(20, 100));
  });
});

describe("the footprint history", () => {
  test("the key of a command is the repo, then its words up to the first option or path", () => {
    expect([
      permitKey("api", ["go", "test", "./..."]),
      permitKey("api", ["vitest", "run", "packages/foo"]),
      permitKey("api", ["just", "test"]),
      permitKey("api", ["just", "test", "e2e"]),
      permitKey("api", ["pytest", "tests/x.py"]),
      permitKey("api", ["npm", "test", "--", "-g", "x"]),
      permitKey("api", ["npm", "run", "test:unit"]),
      permitKey("api", ["npm", "run", "test:e2e"]),
      permitKey("api", ["uv", "run", "pytest", "tests/x.py"]),
      permitKey("api", ["./scripts/test.sh"]),
      permitKey("api", ["bun", "test", "--coverage"]),
    ]).toEqual([
      "api:go test",
      "api:vitest run",
      "api:just test",
      "api:just test e2e",
      "api:pytest",
      "api:npm test",
      "api:npm run test:unit",
      "api:npm run test:e2e",
      "api:uv run pytest",
      "api:./scripts/test.sh",
      "api:bun test",
    ]);
  });

  test("a run of another shape in the history takes no part in the prediction", () => {
    // A bad measure wrote these shapes into the file.
    const history = { "api:go test": [null, { ram: 120, cpu: 300 }, { ram: 50, cpu: NaN }], "api:vitest run": 5, "api:pytest": [null] } as unknown as FootprintHistory;
    expect(predictFootprint(history, "api:go test", { ram: 20, cpu: 100 })).toEqual({ ram: 120, cpu: 300 });
    expect(predictFootprint(history, "api:vitest run", { ram: 20, cpu: 100 })).toEqual({ ram: 20, cpu: 100 });
    expect(predictFootprint(history, "api:pytest", { ram: 20, cpu: 100 })).toEqual({ ram: 20, cpu: 100 });
    expect(() => recordFootprint(join(machine, "footprints.json"), "api:go test", { ram: 50, cpu: NaN })).toThrow("the peak of api:go test is not a footprint");
    expect(readFootprints(join(machine, "footprints.json"))).toEqual({});
  });

  test("a reservation is at most the budget", () => {
    expect(withinBudget({ ram: 5000, cpu: 50 }, { ram: 1000, cpu: 960 })).toEqual({ ram: 1000, cpu: 50 });
    expect(withinBudget({ ram: 10, cpu: 20 }, { ram: 1000, cpu: 960 })).toEqual({ ram: 10, cpu: 20 });
  });

  test("the file keeps the most recent keys, because a filtered run has a key of its own", () => {
    const file = join(machine, "footprints.json");
    for (let i = 0; i < REMEMBERED_KEYS; i++) recordFootprint(file, `api:vitest run suite-${i}`, f(10));
    recordFootprint(file, "api:vitest run suite-0", f(20));
    recordFootprint(file, "api:vitest run suite-last", f(10));
    const history = readFootprints(file);
    const keys = Object.keys(history);
    expect(keys).toHaveLength(REMEMBERED_KEYS);
    expect(keys).toContain("api:vitest run suite-0");
    expect(keys).not.toContain("api:vitest run suite-1");
    expect(keys[keys.length - 1]).toBe("api:vitest run suite-last");
    expect(history["api:vitest run suite-0"]).toEqual([f(10), f(20)]);
  });

  test("a command with no runs reserves the default, then the maximum of its last runs, and the runs are bounded", () => {
    const file = join(machine, "footprints.json");
    expect(predictFootprint(readFootprints(file), "api:go test", f(20, 100))).toEqual(f(20, 100));
    for (const ram of [120, 90, 150, 110]) recordFootprint(file, "api:go test", f(ram, 300));
    recordFootprint(file, "api:vitest run", f(40, 80));
    const history = readFootprints(file);
    expect(history["api:go test"].map((foot) => foot.ram)).toEqual([120, 90, 150, 110]);
    expect(predictFootprint(history, "api:go test", f(20, 100))).toEqual(f(150, 300));
    for (let i = 0; i < 11; i++) recordFootprint(file, "api:go test", f(60, 100));
    const bounded = readFootprints(file)["api:go test"];
    expect(bounded).toHaveLength(10);
    expect(bounded.every((foot) => foot.ram === 60)).toBe(true);
    expect(readFootprints(file)["api:vitest run"]).toEqual([f(40, 80)]);
  });

  test("the repo of a folder is the repo of its clone, else the name of the folder of its git root", () => {
    writeJson(join(paths.state, "clones.json"), { clones: [{ name: "api-eddard-stark", repo: "api", path: join(paths.home, "api-eddard-stark"), lease: null }] });
    expect(repoFor(paths, join(paths.home, "api-eddard-stark", "pkg"))).toBe("api");
    mkdirSync(join(paths.home, "pkg"));
    git(paths.home, "init", "-q");
    expect(repoFor(paths, join(paths.home, "pkg"))).toBe("work");
    expect(repoFor(paths, "/no/such/folder")).toBe("folder");
  });
});

describe("ensurePermitServer", () => {
  let server: PermitServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });
  const serve = (path: string) => servePermits(path, f(100), { log: () => {}, now: () => 0 }).then((s) => (server = s));

  test("a server that answers is left alone", async () => {
    const path = join(machine, "permits.sock");
    await serve(path);
    const started: string[] = [];
    await ensurePermitServer(path, (p) => void started.push(p));
    expect(started).toEqual([]);
  });

  test("a missing server is started once, and the socket is polled until it answers", async () => {
    const path = join(machine, "permits.sock");
    const started: string[] = [];
    await ensurePermitServer(path, async (p) => {
      started.push(p);
      await serve(p);
    });
    expect(started).toEqual([path]);
    expect(await permitAlive(path)).toBe(true);
  })

  test("a server that does not come throws after the wait", async () => {
    await expect(ensurePermitServer(join(machine, "nowhere.sock"), () => {}, 300)).rejects.toThrow("the permit server did not start on");
  });
});
