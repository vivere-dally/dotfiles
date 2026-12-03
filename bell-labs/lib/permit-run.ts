import { constants } from "node:os";
import { spawn, type ChildProcess } from "node:child_process";
import { PermitClient, add, fmt, type Footprint } from "./permits.ts";
import { run } from "./state.ts";

export type PermitRunOpts = { sampleMs: number; ps: (pgid: number) => Footprint | undefined };

/** The exit of a run whose predicted peak can never fit in the budget. The command did not run. */
export const REFUSED_EXIT = 2;

/** The command runs in a new process group, thus one `ps` of the machine gives its whole tree, and a signal to the wrapper reaches the tree and only the tree. */
export type PermitRun = { socket: string; who: string; foot: Footprint; onPeak: (peak: Footprint) => void };

/** Sums the RSS and the CPU of each process of the group. A shared page counts once per process, which errs on the side of the budget. */
export const sampleGroup = (pgid: number): Footprint | undefined => {
  const r = run("ps", ["-axo", "pgid=,rss=,pcpu="]);
  let foot: Footprint | undefined;
  for (const row of r.out.split("\n")) {
    const [group, rss, cpu] = row.trim().split(/\s+/);
    if (group !== String(pgid) || rss === undefined || cpu === undefined) continue;
    foot = add(foot ?? { ram: 0, cpu: 0 }, { ram: Number(rss) / 1024, cpu: Number(cpu) });
  }
  return foot && { ram: Math.round(foot.ram), cpu: Math.round(foot.cpu) };
};

export const DEFAULT_PERMIT_RUN_OPTS: PermitRunOpts = { sampleMs: 1_000, ps: sampleGroup };

/**
 * Runs a command under a permit: takes the reservation, starts the command in its own process group,
 * samples the group while it runs, and gives the measured peak to `onPeak` when the command ends, for
 * any end. The close of the connection is the release of the permit.
 */
export const runWithPermit = async (argv: string[], permit: PermitRun, opts: PermitRunOpts = DEFAULT_PERMIT_RUN_OPTS): Promise<number> => {
  const client = await PermitClient.open(permit.socket);
  const first = await client.take(permit.who, permit.foot);
  if (first.op === "wait") console.error(`bell-labs permit: ${permit.who} waits for ${fmt(permit.foot)}. bell-labs permit status shows the queue.`);
  const answer = first.op === "wait" ? await client.granted() : first;
  if (answer.op === "refused") {
    client.close();
    console.error(`bell-labs permit refused ${argv.join(" ")}: ${answer.reason}`);
    return REFUSED_EXIT;
  }

  const child: ChildProcess = spawn(argv[0], argv.slice(1), { detached: true, stdio: "inherit" });
  const exited = new Promise<number>((ok, fail) => {
    child.once("error", fail);
    child.once("exit", (code, signal) => ok(code ?? (signal ? 128 + constants.signals[signal] : 1)));
  });

  let peak: Footprint = { ram: 0, cpu: 0 };
  let sampler: ReturnType<typeof setInterval> | undefined;
  const pgid = child.pid;
  if (pgid !== undefined) {
    const sample = () => {
      const foot = opts.ps(pgid);
      if (foot) peak = { ram: Math.max(peak.ram, foot.ram), cpu: Math.max(peak.cpu, foot.cpu) };
    };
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
  try {
    return await exited;
  } finally {
    if (sampler !== undefined) clearInterval(sampler);
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
    process.off("SIGHUP", forward);
    client.close();
    permit.onPeak(peak);
  }
};
