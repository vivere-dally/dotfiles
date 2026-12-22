import { spawn, spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PERMIT_RUN_OPTS, PERMIT_TIMEOUT_S, runWithPermit, sampleRun } from "../lib/permit-run.ts";
import { DEFAULT_PERMIT_STORE_OPTS, PermitStore } from "../lib/permit-store.ts";
import { type Footprint, RAM_RESERVE_MIB, statusMarkdown } from "../lib/permits.ts";
import { init, pathsFor, run, writeJson, type Paths } from "../lib/state.ts";

const CLI = join(import.meta.dir, "..", "bin", "bell-labs.ts");

let paths: Paths;
let store: PermitStore;
const opened: PermitStore[] = [];

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "bell-labs-permit-run-"));
  paths = pathsFor(join(root, "work"), join(root, "machine"));
  init(paths);
  writeJson(join(paths.machine, "permits.json"), { budget: { ram: 1000, cpu: 1000 } });
  store = open();
});

afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

const open = (): PermitStore => {
  const s = PermitStore.open(paths.machine, { ...DEFAULT_PERMIT_STORE_OPTS, availableRam: () => 1_000_000 });
  opened.push(s);
  return s;
};

/** Starts its command in a new session and process group, as `setsid` does. macOS has no setsid command. */
const writeApart = (): string => {
  const file = join(paths.home, "apart.ts");
  writeFileSync(
    file,
    `import { spawn } from "node:child_process";
const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { detached: true, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
`,
  );
  return file;
};

/** Waits on the condition itself, with a deadline. */
const until = async (condition: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 250; i++) {
    if (condition()) return;
    await Bun.sleep(20);
  }
  throw new Error(`${what} did not come`);
};

describe("a command under a permit", () => {
  test("the exit of the command is the exit of the wrapper, the sampler reads the group of the command, and the record gets the peak RAM and the average CPU", async () => {
    const peaks: Footprint[] = [];
    const feet = [undefined, { ram: 12, cpu: 3 }, { ram: 40, cpu: 1 }, { ram: 30, cpu: 9 }];
    const code = await runWithPermit(["sh", "-c", "sleep 0.15; exit 3"], { store, who: "api:sh", foot: { ram: 10, cpu: 1 }, onFootprint: (peak) => peaks.push(peak) }, { ...DEFAULT_PERMIT_RUN_OPTS, sampleMs: 20, firstSampleMs: 20, ps: () => feet.shift() });
    expect([code, peaks]).toEqual([3, [{ ram: 40, cpu: 4 }]]);
    expect(store.status().holders).toEqual([]);
  });

  test("a command that ends before its first sample records no footprint, so it keeps the default reservation", async () => {
    const peaks: Footprint[] = [];
    const code = await runWithPermit(["sh", "-c", "exit 0"], { store, who: "api:sh", foot: { ram: 10, cpu: 1 }, onFootprint: (peak) => peaks.push(peak) }, { ...DEFAULT_PERMIT_RUN_OPTS, sampleMs: 60_000, firstSampleMs: 60_000, ps: () => ({ ram: 99, cpu: 99 }) });
    expect([code, peaks]).toEqual([0, []]);
  });

  test("the first sample comes at its own delay", async () => {
    const peaks: Footprint[] = [];
    const code = await runWithPermit(["sh", "-c", "sleep 0.12"], { store, who: "api:sh", foot: { ram: 10, cpu: 1 }, onFootprint: (peak) => peaks.push(peak) }, { ...DEFAULT_PERMIT_RUN_OPTS, sampleMs: 60_000, firstSampleMs: 20, ps: () => ({ ram: 7, cpu: 2 }) });
    expect([code, peaks]).toEqual([0, [{ ram: 7, cpu: 2 }]]);
  });

  test("sampleRun sums the RAM and the CPU of each process of a group, from the real ps, also under a locale with a decimal comma", async () => {
    const pgid = Number(run("ps", ["-o", "pgid=", "-p", String(process.pid)]).out);
    process.env.LC_ALL = "de_DE.UTF-8";
    try {
      const own = sampleRun(pgid);
      expect(own?.ram).toBeGreaterThan(0);
      expect(Number.isFinite(own?.ram)).toBe(true);
      expect(Number.isFinite(own?.cpu)).toBe(true);
    } finally {
      delete process.env.LC_ALL;
    }
    expect(sampleRun(-1)).toBeUndefined();
    let peak: Footprint | undefined;
    // The script reads the buffer at its end, else Bun frees the buffer before the first sample.
    const code = await runWithPermit([process.execPath, "-e", "const b = Buffer.alloc(96 << 20); b.fill(1); await Bun.sleep(700); process.exitCode = b[0] - 1"], { store, who: "api:bun -e", foot: { ram: 400, cpu: 100 }, onFootprint: (foot) => (peak = foot) }, { ...DEFAULT_PERMIT_RUN_OPTS, sampleMs: 150, firstSampleMs: 150 });
    expect(code).toBe(0);
    expect(peak?.ram).toBeGreaterThanOrEqual(48);
    expect(peak?.cpu).toBeGreaterThanOrEqual(0);
  });

  test("each sample goes into the ledger, so the share that the command uses is not counted again as a promise", async () => {
    const tight = PermitStore.open(paths.machine, { ...DEFAULT_PERMIT_STORE_OPTS, availableRam: () => RAM_RESERVE_MIB + 500 });
    opened.push(tight);
    const running = runWithPermit(["sh", "-c", "sleep 0.5"], { store: tight, who: "api:sh", foot: { ram: 400, cpu: 1 }, onFootprint: () => {} }, { ...DEFAULT_PERMIT_RUN_OPTS, sampleMs: 20, firstSampleMs: 20, ps: () => ({ ram: 350, cpu: 1 }) });
    await until(() => tight.status().room === 450, "the sample in the ledger");
    expect(await running).toBe(0);
  });

  test.skipIf(process.platform !== "darwin")("sampleRun leaves out the pages of a file, which macOS takes back at no cost, though the RSS counts them", () => {
    const file = join(paths.home, "mapped");
    writeFileSync(file, Buffer.alloc(256 << 20, 1));
    const script = "const m = Bun.mmap(process.argv[1]); let n = 0; for (let i = 0; i < m.length; i += 4096) n += m[i]; console.log(n); await Bun.sleep(20_000)";
    const child = spawn(process.execPath, ["-e", script, file], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    return new Promise<void>((ok, fail) => {
      child.once("error", fail);
      child.once("exit", (code) => fail(new Error(`the child ended with ${code} before it read the file`)));
      child.stdout.once("data", () => {
        try {
          const pid = child.pid ?? -1;
          expect(Number(run("ps", ["-o", "rss=", "-p", String(pid)]).out) / 1024).toBeGreaterThan(256);
          expect(sampleRun(pid)?.ram).toBeLessThan(200);
          ok();
        } catch (error) {
          fail(error);
        } finally {
          child.kill("SIGKILL");
          rmSync(file, { force: true });
        }
      });
    });
  });

  test("an error before the run ends it before the command starts, and leaves no row in the ledger", async () => {
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: -1, cpu: 400 } });
    const marker = join(paths.home, "ran");
    const peaks: Footprint[] = [];
    await expect(runWithPermit(["sh", "-c", `touch ${marker}`], { store, who: "api:sh", foot: { ram: 10, cpu: 1 }, onFootprint: (peak) => peaks.push(peak) })).rejects.toThrow("both whole numbers above 0");
    expect([existsSync(marker), peaks]).toEqual([false, []]);
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 1000, cpu: 1000 } });
    expect(store.status()).toMatchObject({ holders: [], queue: [] });
  });

  test("the wait line names the share that the ledger reserves, not the prediction, and the release of the holder starts the run", async () => {
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 100, cpu: 100 } });
    const holder = open();
    const held = holder.take("api-265 api:go test", { ram: 70, cpu: 70 });
    expect(held.state).toBe("held");
    const lines: string[] = [];
    const original = console.error;
    console.error = (line: string) => void lines.push(line);
    try {
      const running = runWithPermit(["sh", "-c", "exit 0"], { store, who: "api:sh", foot: { ram: 5000, cpu: 5000 }, onFootprint: () => {} }, { ...DEFAULT_PERMIT_RUN_OPTS, pollMs: 20 });
      expect(lines).toEqual(["bell-labs permit: api:sh waits for 100 MiB, 100% of a core. bell-labs permit status shows the queue."]);
      expect(store.status().queue.map((q) => q.who)).toEqual(["api:sh"]);
      holder.release(held.id);
      expect(await running).toBe(0);
    } finally {
      console.error = original;
    }
    expect(store.status()).toMatchObject({ holders: [], queue: [] });
  });

  test("a command that a signal ends exits with 128 and the signal, and the permit is free again", async () => {
    const code = await runWithPermit(["sh", "-c", "kill -TERM $$"], { store, who: "api:sh", foot: { ram: 10, cpu: 1 }, onFootprint: () => {} });
    expect(code).toBe(143);
    expect(store.status().holders).toEqual([]);
  });

  test("a command that runs past its time limit gets SIGTERM, then SIGKILL to its group, exits 124, and the permit is free again", async () => {
    const pids = join(paths.home, "pids");
    const errors: string[] = [];
    const error = console.error;
    console.error = (line: string) => void errors.push(line);
    const began = Date.now();
    try {
      // An ignored signal stays ignored in each child, thus only the SIGKILL ends this group.
      const code = await runWithPermit(["sh", "-c", `trap '' TERM; sleep 30 & echo $! > ${pids}; wait`], { store, who: "api:sh", foot: { ram: 10, cpu: 1 }, onFootprint: () => {} }, { ...DEFAULT_PERMIT_RUN_OPTS, timeoutMs: 200, killGraceMs: 200 });
      expect(code).toBe(124);
    } finally {
      console.error = error;
    }
    expect(Date.now() - began).toBeLessThan(5000);
    expect(errors).toEqual(["bell-labs permit: the command ran for 0.2 s, its time limit, thus it gets SIGTERM, and SIGKILL after 0.2 s."]);
    expect(spawnSync("kill", ["-0", readFileSync(pids, "utf8").trim()]).status).not.toBe(0);
    expect(store.status().holders).toEqual([]);
  });

  test("permit takes --timeout in seconds, and a run with no --timeout has 30 minutes", () => {
    const ran = spawnSync(process.execPath, [CLI, "--home", paths.home, "--machine", paths.machine, "permit", "--timeout", "1", "--", "sleep", "30"], { encoding: "utf8", cwd: paths.home });
    expect([ran.status, ran.stderr]).toEqual([124, "bell-labs permit: the command ran for 1 s, its time limit, thus it gets SIGTERM, and SIGKILL after 10 s.\n"]);
    expect(PERMIT_TIMEOUT_S).toBe(1800);
  });

  test("the sampler counts a descendant of the command that runs in a new process group", async () => {
    let peak: Footprint | undefined;
    const alloc = "const b = Buffer.alloc(256 << 20); b.fill(1); await Bun.sleep(700); process.exitCode = b[0] - 1";
    const code = await runWithPermit([process.execPath, writeApart(), process.execPath, "-e", alloc], { store, who: "api:bun", foot: { ram: 400, cpu: 100 }, onFootprint: (foot) => (peak = foot) }, { ...DEFAULT_PERMIT_RUN_OPTS, sampleMs: 150, firstSampleMs: 150 });
    expect(code).toBe(0);
    expect(peak?.ram).toBeGreaterThanOrEqual(200);
  });

  test("a ledger error at the release keeps the exit of the command, and warns", async () => {
    const file = join(paths.machine, "permits.json");
    const lines: string[] = [];
    const original = console.error;
    console.error = (line: string) => void lines.push(line);
    try {
      const code = await runWithPermit(["sh", "-c", `printf '{"budget":{"ram":-1,"cpu":1}}' > ${file}; exit 3`], { store, who: "api:sh", foot: { ram: 10, cpu: 1 }, onFootprint: () => {} });
      expect(code).toBe(3);
    } finally {
      console.error = original;
    }
    expect(lines).toEqual([expect.stringMatching(/^bell-labs permit: the release failed, and the ledger takes the permit back when this process ends: .* both whole numbers above 0$/)]);
  });

  test("a command that leaves a process in its group keeps only the load of that process, and the status shows the group", async () => {
    const code = await runWithPermit(["sh", "-c", "sleep 1 & exit 0"], { store, who: "api:sh", foot: { ram: 400, cpu: 100 }, onFootprint: () => {} }, { ...DEFAULT_PERMIT_RUN_OPTS, sampleMs: 60_000, firstSampleMs: 60_000 });
    expect(code).toBe(0);
    const status = store.status();
    expect(status.holders).toHaveLength(1);
    expect(status.holders[0].foot.ram).toBeLessThan(400);
    expect(statusMarkdown(status)).toContain(`| ${status.holders[0].group}, the command ended |`);
    await until(() => store.status().holders.length === 0, "the end of the group");
  });

  test("a command that does not exist fails the run, records no footprint, and the permit is free again", async () => {
    const peaks: Footprint[] = [];
    await expect(runWithPermit(["no-such-command-bell-labs"], { store, who: "api:no-such", foot: { ram: 10, cpu: 1 }, onFootprint: (peak) => peaks.push(peak) })).rejects.toThrow("no-such-command-bell-labs");
    expect(peaks).toEqual([]);
    expect(store.status().holders).toEqual([]);
  });
});

describe("the CLI", () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, "--home", paths.home, "--machine", paths.machine, ...args], { encoding: "utf8", cwd: paths.home });
  const cliApart = (...args: string[]) => Bun.spawn([process.execPath, CLI, "--home", paths.home, "--machine", paths.machine, ...args], { cwd: paths.home, stdout: "pipe", stderr: "pipe" });

  test("--key names the history of a command whose words name no command, such as the script of a commit hook", () => {
    const ran = cli("permit", "--repo", "api", "--key", "pre-commit", "--", "sh", "-e", "-c", "sleep 0.2");
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    expect(store.predict("api:pre-commit", { ram: -1, cpu: -1 }).ram).toBeGreaterThanOrEqual(0);
    expect(store.predict("api:sh", { ram: -1, cpu: -1 })).toEqual({ ram: -1, cpu: -1 });
  });

  test("permit records the peak of the command under the key of the repo in permits.db, status shows it, and no server starts", () => {
    const ran = cli("permit", "--repo", "api", "--", "sh", "-c", "sleep 0.15; echo out; echo err >&2; exit 0");
    expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, "out\n", "err\n"]);
    expect(store.predict("api:sh", { ram: -1, cpu: -1 }).ram).toBeGreaterThanOrEqual(0);
    const status = cli("permit", "status");
    expect([status.status, status.stdout.split("\n")[0]]).toEqual([0, expect.stringMatching(/^Budget: 1000 MiB, 1000% of a core\. Held: 0 MiB, 0% of a core\. Free: 1000 MiB, 1000% of a core\. The machine has RAM for \d+ MiB more\.$/)]);
    expect(existsSync(join(paths.machine, "permits.sock"))).toBe(false);
  });

  test("a command with no history gives back its unused share after 30 s, and a command with a history keeps its share", async () => {
    // The clock of the CLI runs 100 times faster, thus the second sample, after 1 s, comes after the 30 s of a guess.
    const clock = join(paths.home, "clock.ts");
    writeFileSync(clock, "const real = Date.now; const start = real(); Date.now = () => start + (real() - start) * 100;\n");
    const shares = async (key: string): Promise<number[]> => {
      const child = Bun.spawn([process.execPath, "--preload", clock, CLI, "--home", paths.home, "--machine", paths.machine, "permit", "--repo", "api", "--key", key, "--", "sleep", "2"], { cwd: paths.home, stdout: "pipe", stderr: "pipe" });
      const seen = new Set<number>();
      while (child.exitCode === null) {
        for (const holder of store.status().holders) seen.add(holder.foot.ram);
        await Bun.sleep(20);
      }
      expect([child.exitCode, await new Response(child.stderr).text()]).toEqual([0, ""]);
      return [...seen];
    };
    store.record("api:known", { ram: 125, cpu: 1 });
    expect(await shares("known")).toEqual([125]);
    const guessed = await shares("new");
    expect(guessed[0]).toBe(125);
    expect(guessed.at(-1)).toBeLessThan(50);
  }, 15_000);

  test("a history above the budget reserves the whole budget, runs alone, and its measure corrects the record", () => {
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 100, cpu: 100 } });
    store.record("api:sh", { ram: 5000, cpu: 5000 });
    const marker = join(paths.home, "ran");
    const ran = cli("permit", "--repo", "api", "--", "sh", "-c", `sleep 0.2; touch ${marker}; exit 0`);
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    expect(existsSync(marker)).toBe(true);
    expect(store.predict("api:sh", { ram: 0, cpu: 0 })).toEqual({ ram: 5000, cpu: 5000 });
    const db = new Database(join(paths.machine, "permits.db"), { readonly: true });
    // The footprints table is STRICT, thus each row has these two integer columns.
    const runs = db.query<Footprint, []>("SELECT ram, cpu FROM footprints WHERE key = 'api:sh' ORDER BY id").all();
    db.close();
    expect(runs).toHaveLength(2);
    expect(runs[1].ram).toBeLessThan(5000);
  });

  test("a change of permits.json applies at the next poll of a waiting run, with no stop", async () => {
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 100, cpu: 100 } });
    store.record("api:sh", { ram: 50, cpu: 50 });
    const holder = open();
    holder.take("api-265 api:go test", { ram: 70, cpu: 70 });
    const marker = join(paths.home, "ran");
    const child = cliApart("permit", "--repo", "api", "--", "sh", "-c", `touch ${marker}`);
    await until(() => store.status().queue.length === 1, "the wait of the run");
    expect(existsSync(marker)).toBe(false);
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 200, cpu: 200 } });
    expect(await child.exited).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  test("a SIGKILL of the wrapper keeps the share while the command group runs, and the ledger takes it back when the group ends", async () => {
    const marker = join(paths.home, "done");
    const child = cliApart("permit", "--repo", "api", "--", "sh", "-c", `sleep 0.8; touch ${marker}`);
    const db = new Database(join(paths.machine, "permits.db"), { readonly: true });
    try {
      await until(() => db.query<{ attached: number }, []>("SELECT COUNT(*) AS attached FROM permits WHERE pgid IS NOT NULL").get()?.attached === 1, "the process group of the command");
    } finally {
      db.close();
    }
    child.kill("SIGKILL");
    await child.exited;
    expect(store.status().holders.map((h) => h.who)).toEqual(["api:sh"]);
    await until(() => existsSync(marker), "the end of the command");
    await until(() => store.status().holders.length === 0, "the release of the share");
  });

  test("the wrapper reads its own flags and words only before --, so the wrapped command keeps them", () => {
    const user = join(paths.home, "user");
    const other = join(paths.home, "other");
    const bin = join(paths.home, "bin");
    mkdirSync(user);
    mkdirSync(bin);
    writeFileSync(join(bin, "status"), "#!/bin/sh\nsleep 0.2\necho ran \"$@\"\n", { mode: 0o755 });
    const ran = spawnSync(process.execPath, [CLI, "--home", paths.home, "permit", "--", "status", "--machine", other, "--repo", "owner/name", "--harness", "nope"], {
      encoding: "utf8",
      cwd: paths.home,
      env: { ...process.env, HOME: user, PATH: `${bin}:${process.env.PATH}` },
    });
    expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, `ran --machine ${other} --repo owner/name --harness nope\n`, ""]);
    expect(existsSync(other)).toBe(false);
    const own = PermitStore.open(join(user, ".bell-labs"));
    opened.push(own);
    expect(own.predict("work:status", { ram: -1, cpu: -1 }).ram).toBeGreaterThanOrEqual(0);
  });

  test("a permit inside a permit runs its command under the outer permit, so the inner run cannot wait for a share that the outer run holds", async () => {
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 100, cpu: 100 } });
    store.record("api:sh", { ram: 5000, cpu: 5000 });
    const marker = join(paths.home, "inner");
    const inner = [process.execPath, CLI, "--home", paths.home, "--machine", paths.machine, "permit", "--repo", "api", "--", "sh", "-c", `touch ${marker}`];
    const outer = cliApart("permit", "--repo", "api", "--", ...inner);
    const end = await Promise.race([outer.exited, Bun.sleep(5_000).then(() => "still waiting after 5 s")]);
    if (end !== 0) outer.kill("SIGKILL");
    expect([end, existsSync(marker)]).toEqual([0, true]);
  });

  test("a permit variable that names no held permit, or has a wrong token, takes a normal permit, so a test suite under a permit still reaches its own ledger", () => {
    const holder = open();
    const held = holder.take("api-265 api:go test", { ram: 10, cpu: 10 });
    for (const variable of ["999", String(held.id), `${held.id}:not-the-token`]) {
      const ran = spawnSync(process.execPath, [CLI, "--home", paths.home, "--machine", paths.machine, "permit", "--repo", "api", "--", "sh", "-c", "sleep 0.2"], {
        encoding: "utf8",
        cwd: paths.home,
        env: { ...process.env, BELL_LABS_PERMIT: variable },
      });
      expect({ variable, status: ran.status, stderr: ran.stderr }).toEqual({ variable, status: 0, stderr: "" });
    }
    const db = new Database(join(paths.machine, "permits.db"), { readonly: true });
    // The footprints table is STRICT, thus the count is an integer.
    const runs = db.query<{ runs: number }, []>("SELECT COUNT(*) AS runs FROM footprints WHERE key = 'api:sh'").get()?.runs;
    db.close();
    expect(runs).toBe(3);
  });

  test("a permit inside a permit that runs in a new process group, as under setsid, still runs under the outer permit", async () => {
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 100, cpu: 100 } });
    store.record("api:sh", { ram: 5000, cpu: 5000 });
    const marker = join(paths.home, "inner-apart");
    const inner = [process.execPath, CLI, "--home", paths.home, "--machine", paths.machine, "permit", "--repo", "api", "--", "sh", "-c", `touch ${marker}`];
    const outer = cliApart("permit", "--repo", "api", "--", process.execPath, writeApart(), ...inner);
    try {
      const end = await Promise.race([outer.exited, Bun.sleep(5_000).then(() => "still waiting after 5 s")]);
      expect([end, existsSync(marker)]).toEqual([0, true]);
    } finally {
      outer.kill("SIGKILL");
      // A failed run leaves the inner wrapper in its own session, where it waits for ever.
      run("pkill", ["-f", marker]);
    }
  });

  describe("a run longer than the default limit", () => {
    const as = (role: string | undefined, ...args: string[]) =>
      spawnSync(process.execPath, [CLI, "--home", paths.home, "--machine", paths.machine, ...args], {
        encoding: "utf8",
        cwd: paths.home,
        env: { ...process.env, BELL_LABS_ROLE: role, BELL_LABS_ID: role ? "api-264" : undefined },
      });
    const longRun = (role: string | undefined, seconds: string) => {
      const r = as(role, "permit", "--repo", "api", "--timeout", seconds, "--", "sh", "-c", "echo ran");
      return [r.status, r.stdout, r.stderr];
    };
    const refusal = "bell-labs permit: a run longer than 1800 s needs a grant of the user for one run. Write `needs-decision: run <command> for <seconds> s`, with the evidence that the command works, and Linus asks the user.\n";

    test("a lane with no grant is refused, and its command does not run", () => {
      for (const role of ["ken", "hipp"]) {
        expect({ role, run: longRun(role, "7200") }).toEqual({ role, run: [1, "", refusal] });
      }
    });

    test("a grant of Linus covers one run of at most its time, and the run spends it", () => {
      expect(as(undefined, "permit", "grant", "api-264", "3600").status).toBe(0);
      expect(longRun("ken", "7200")).toEqual([1, "", refusal]);
      expect(longRun("ken", "3600")).toEqual([0, "ran\n", ""]);
      expect(longRun("ken", "3600")).toEqual([1, "", refusal]);
      expect(as("linus", "permit", "grant", "api-264", "7200").status).toBe(0);
      expect(longRun("ken", "7200")).toEqual([0, "ran\n", ""]);
    });

    test("only Linus grants, and a grant takes a number of seconds above the default limit", () => {
      for (const role of ["ken", "hipp", "dijkstra"]) {
        const refused = as(role, "permit", "grant", "api-264", "7200");
        expect({ role, status: refused.status, stderr: refused.stderr }).toEqual({ role, status: 1, stderr: "bell-labs permit grant: only Linus grants a longer run, after the answer of the user on a card.\n" });
      }
      for (const seconds of ["1800", "two", "-5"]) {
        const refused = as(undefined, "permit", "grant", "api-264", seconds);
        expect({ seconds, status: refused.status, stderr: refused.stderr.split("\n")[0] }).toEqual({ seconds, status: 1, stderr: "bell-labs permit grant takes <lane> <seconds>, with seconds above 1800" });
      }
      expect(longRun("ken", "7200")).toEqual([1, "", refusal]);
    });

    test("a person at a terminal needs no grant", () => {
      expect(longRun(undefined, "7200")).toEqual([0, "ran\n", ""]);
    });
  });

  test("permit refuses git and gh, so that their deny rules see each such command", () => {
    for (const command of [["git", "status"], ["/usr/bin/git", "status"], ["env", "GIT_TRACE=1", "git", "status"], ["gh", "pr", "merge", "5", "--admin"]]) {
      const refused = cli("permit", "--repo", "api", "--", ...command);
      expect({ command, status: refused.status, stderr: refused.stderr.split("\n")[0] }).toEqual({ command, status: 1, stderr: "bell-labs permit runs no git or gh command: a test needs neither, and their deny rules must see the command." });
    }
  });

  test("permit stop and permit-server are not commands, permit with no command is a usage error, and permit status works with no permits.db", () => {
    for (const args of [["permit"], ["permit", "stop"]]) {
      const refused = cli(...args);
      expect([refused.status, refused.stderr.split("\n")[0]]).toEqual([1, "permit takes -- <command>"]);
    }
    const server = cli("permit-server");
    expect([server.status, server.stderr]).toEqual([1, expect.stringContaining("permit status")]);
    expect(server.stderr).not.toContain("permit-server");
    const empty = join(paths.home, "empty-machine");
    const status = spawnSync(process.execPath, [CLI, "--home", paths.home, "--machine", empty, "permit", "status"], { encoding: "utf8", cwd: paths.home });
    expect([status.status, status.stdout.startsWith("Budget: ")]).toEqual([0, true]);
    expect(existsSync(join(empty, "permits.db"))).toBe(true);
  });
});
