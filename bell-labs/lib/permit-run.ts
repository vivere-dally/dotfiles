import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { processRam } from "./host-memory.ts";
import type { PermitStore } from "./permit-store.ts";
import { add, fmt, type Footprint } from "./permits.ts";
import { run, type Paths } from "./state.ts";

export type PermitRunOpts = { sampleMs: number; firstSampleMs: number; pollMs: number; timeoutMs: number; killGraceMs: number; ps: (pgid: number) => Footprint | undefined };

export type PermitRun = { store: PermitStore; who: string; foot: Footprint; guess?: boolean; onFootprint: (measured: Footprint) => void };

/** The time limit of a command under a permit, when the caller gives none. A test that hangs then frees its share and its lane. */
export const PERMIT_TIMEOUT_S = 1800;

const grantFile = (paths: Paths, lane: string) => join(paths.state, "grants", lane);

/** Linus records the answer of the user: the lane can run one command for at most this time. A new grant replaces the last one. */
export const grantRun = (paths: Paths, lane: string, seconds: number): void => {
  mkdirSync(join(paths.state, "grants"), { recursive: true });
  writeFileSync(grantFile(paths, lane), `${seconds}\n`);
};

/**
 * Spends the grant of the lane on one run of `seconds`. A grant for a shorter time stays. The rename claims the grant, thus two
 * runs at the same time cannot both spend it.
 */
export const spendGrant = (paths: Paths, lane: string, seconds: number): boolean => {
  const file = grantFile(paths, lane);
  if (!existsSync(file) || Number(readFileSync(file, "utf8").trim()) < seconds) return false;
  const claimed = `${file}.${process.pid}`;
  try {
    renameSync(file, claimed);
  } catch {
    return false;
  }
  rmSync(claimed);
  return true;
};

/** The exit of a command that its time limit ended, as GNU timeout gives. */
export const TIMEOUT_EXIT = 124;

/**
 * Sums the RAM and the CPU of each process of the run: the process group of the command, and each descendant of a
 * process of that group, also one in a new group, for example under `setsid` or a shell with job control. The RSS
 * stands in for a process with no footprint. A container runs in the VM of its engine, thus no sample holds its load.
 */
export const sampleRun = (pgid: number): Footprint | undefined => {
  // A locale with a decimal comma makes ps print "3,2", thus ps runs in the C locale.
  const r = run("ps", ["-axo", "pid=,ppid=,pgid=,rss=,pcpu="], undefined, undefined, { ...process.env, LC_ALL: "C" });
  const rows: { pid: number; ppid: number; pgid: number; rss: number; cpu: number }[] = [];
  for (const line of r.out.split("\n")) {
    const [pid, ppid, group, rss, cpu] = line.trim().split(/\s+/).map(Number);
    if ([pid, ppid, group, rss, cpu].every(Number.isFinite)) rows.push({ pid, ppid, pgid: group, rss: rss / 1024, cpu });
  }
  const children = new Map<number, typeof rows>();
  for (const row of rows) {
    const siblings = children.get(row.ppid);
    if (siblings) siblings.push(row);
    else children.set(row.ppid, [row]);
  }
  const queue = rows.filter((row) => row.pgid === pgid);
  const seen = new Set<number>();
  let foot: Footprint | undefined;
  for (let row = queue.pop(); row; row = queue.pop()) {
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    foot = add(foot ?? { ram: 0, cpu: 0 }, { ram: processRam(row.pid) ?? row.rss, cpu: row.cpu });
    queue.push(...(children.get(row.pid) ?? []));
  }
  return foot && { ram: Math.round(foot.ram), cpu: Math.round(foot.cpu) };
};

export const DEFAULT_PERMIT_RUN_OPTS: PermitRunOpts = { sampleMs: 1_000, firstSampleMs: 100, pollMs: 500, timeoutMs: PERMIT_TIMEOUT_S * 1000, killGraceMs: 10_000, ps: sampleRun };

/** The command of a permit gets `<id>:<token>` of the permit in this variable, so that a permit inside it can prove that it runs under that permit. */
export const OUTER_PERMIT = "BELL_LABS_PERMIT";

const exitOf = (code: number | null, signal: NodeJS.Signals | null): number => code ?? (signal ? 128 + constants.signals[signal] : 1);

/**
 * A permit inside a permit, for example a recipe that wraps its own test command, runs its command under the outer
 * permit. The outer sampler measures it as a descendant of the outer command. A second permit would wait for a share
 * that the outer run holds, and the outer run waits for the command.
 */
export const runInOuterPermit = (argv: string[]): Promise<number> =>
  new Promise((ok, fail) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: "inherit" });
    child.once("error", fail);
    child.once("exit", (code, signal) => ok(exitOf(code, signal)));
  });

/**
 * Runs a command under a permit: takes the reservation, polls the ledger until the permit is held, starts
 * the command in its own process group, samples the group while it runs, and gives its peak RAM and its average
 * CPU to `onFootprint` when at least one sample came. RAM that is not there makes the machine swap, thus the peak
 * counts. CPU that is not there only makes runs slower, and a peak of one second would keep other runs out for
 * the whole run. A run that ends before its first sample keeps the default
 * reservation. A wrapper that dies leaves its row, and the next transaction of any run takes it back.
 */
export const runWithPermit = async (argv: string[], permit: PermitRun, opts: PermitRunOpts = DEFAULT_PERMIT_RUN_OPTS): Promise<number> => {
  const { store } = permit;
  const taken = store.take(permit.who, permit.foot, permit.guess);
  let leftover: Footprint | undefined;
  try {
    // The line names the share that the ledger reserves, which is at most the budget, not the prediction.
    if (taken.state === "waiting") console.error(`bell-labs permit: ${permit.who} waits for ${fmt(taken.foot)}. bell-labs permit status shows the queue.`);
    while (store.state(taken.id) === "waiting") await Bun.sleep(opts.pollMs);
    const ran = await runHeld(argv, permit, taken.id, taken.token, opts);
    leftover = ran.leftover;
    return ran.code;
  } finally {
    try {
      store.release(taken.id, leftover);
    } catch (error) {
      // The exit of the command is the result of the run. The row of a wrapper that ends goes at a later transaction of the ledger.
      console.error(`bell-labs permit: the release failed, and the ledger takes the permit back when this process ends: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
};

/** The exit of the command, and the load of the processes that it left in its group, if any. */
const runHeld = async (argv: string[], permit: PermitRun, id: number, token: string, opts: PermitRunOpts): Promise<{ code: number; leftover?: Footprint }> => {
  // The command runs in a new process group, thus one `ps` of the machine gives its whole tree, and a signal to the wrapper reaches the tree and only the tree.
  const child: ChildProcess = spawn(argv[0], argv.slice(1), { detached: true, stdio: "inherit", env: { ...process.env, [OUTER_PERMIT]: `${id}:${token}` } });
  const exited = new Promise<number>((ok, fail) => {
    child.once("error", fail);
    child.once("exit", (code, signal) => ok(exitOf(code, signal)));
  });

  let samples = 0;
  let peakRam = 0;
  let cpuSum = 0;
  let sampler: NodeJS.Timeout | undefined;
  let firstSample: NodeJS.Timeout | undefined;
  let limit: NodeJS.Timeout | undefined;
  let kill: NodeJS.Timeout | undefined;
  let timedOut = false;
  const pgid = child.pid;
  if (pgid !== undefined) {
    permit.store.attach(id, pgid);
    const sample = () => {
      const foot = opts.ps(pgid);
      if (!foot) return;
      samples++;
      peakRam = Math.max(peakRam, foot.ram);
      cpuSum += foot.cpu;
      try {
        permit.store.measure(id, foot.ram);
      } catch {
        // A busy ledger must not end the wrapper of a command that runs. The next sample writes again.
      }
    };
    firstSample = setTimeout(sample, opts.firstSampleMs);
    sampler = setInterval(sample, opts.sampleMs);
  }

  // A signal to the wrapper goes to the group of the command, else Ctrl-C would end the wrapper and leave the command running under its permit.
  const forward = (signal: NodeJS.Signals) => {
    if (pgid === undefined) return;
    try {
      process.kill(-pgid, signal);
    } catch {
      // The group ended before the signal came.
    }
  };
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  process.on("SIGHUP", forward);
  limit = setTimeout(() => {
    timedOut = true;
    console.error(`bell-labs permit: the command ran for ${opts.timeoutMs / 1000} s, its time limit, thus it gets SIGTERM, and SIGKILL after ${opts.killGraceMs / 1000} s.`);
    forward("SIGTERM");
    kill = setTimeout(() => forward("SIGKILL"), opts.killGraceMs);
  }, opts.timeoutMs);
  try {
    const code = await exited;
    // The wrapper waits for the leader only. A process of the group that ignores SIGTERM still gets the SIGKILL.
    if (timedOut) {
      if (kill !== undefined) clearTimeout(kill);
      forward("SIGKILL");
    }
    return { code: timedOut ? TIMEOUT_EXIT : code, leftover: pgid === undefined ? undefined : opts.ps(pgid) };
  } finally {
    clearTimeout(limit);
    if (kill !== undefined) clearTimeout(kill);
    if (sampler !== undefined) clearInterval(sampler);
    if (firstSample !== undefined) clearTimeout(firstSample);
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
    process.off("SIGHUP", forward);
    if (samples > 0) permit.onFootprint({ ram: peakRam, cpu: Math.round(cpuSum / samples) });
  }
};
