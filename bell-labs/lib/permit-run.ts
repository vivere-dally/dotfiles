import { constants } from "node:os";
import { spawn, type ChildProcess } from "node:child_process";
import { PermitClient, add, fmt, maxOf, type Footprint, type PermitReply } from "./permits.ts";
import { run } from "./state.ts";

export type PermitRunOpts = { sampleMs: number; ps: (pgid: number) => Footprint | undefined };

/** The exit of a run that the server refused. The command did not run. */
export const REFUSED_EXIT = 2;

/** A short command ends before its first full second, thus the first sample comes early. */
const FIRST_SAMPLE_MS = 100;

export type PermitRun = { socket: string; who: string; foot: Footprint; onPeak: (peak: Footprint) => void };

/** Sums the RSS and the CPU of each process of the group. A shared page counts once per process, which errs on the side of the budget. */
export const sampleGroup = (pgid: number): Footprint | undefined => {
  // A locale with a decimal comma makes ps print "3,2", thus ps runs in the C locale.
  const r = run("ps", ["-axo", "pgid=,rss=,pcpu="], undefined, undefined, { ...process.env, LC_ALL: "C" });
  let foot: Footprint | undefined;
  for (const row of r.out.split("\n")) {
    const [group, rss, cpu] = row.trim().split(/\s+/);
    const ram = Number(rss) / 1024;
    const core = Number(cpu);
    if (group !== String(pgid) || !Number.isFinite(ram) || !Number.isFinite(core)) continue;
    foot = add(foot ?? { ram: 0, cpu: 0 }, { ram, cpu: core });
  }
  return foot && { ram: Math.round(foot.ram), cpu: Math.round(foot.cpu) };
};

export const DEFAULT_PERMIT_RUN_OPTS: PermitRunOpts = { sampleMs: 1_000, ps: sampleGroup };

/**
 * Runs a command under a permit: takes the reservation, starts the command in its own process group,
 * samples the group while it runs, and gives the measured peak to `onPeak` when at least one sample
 * came. A run that ends before its first sample keeps the default reservation. Each answer of the
 * server other than `ok` ends the run before the command starts.
 */
export const runWithPermit = async (argv: string[], permit: PermitRun, opts: PermitRunOpts = DEFAULT_PERMIT_RUN_OPTS): Promise<number> => {
  const client = await PermitClient.open(permit.socket);
  const first = await client.take(permit.who, permit.foot);
  if (first.op === "wait") console.error(`bell-labs permit: ${permit.who} waits for ${fmt(permit.foot)}. bell-labs permit status shows the queue.`);
  const reply: PermitReply = first.op === "wait" ? await client.granted() : first;
  if (reply.op !== "ok") {
    client.close();
    if (reply.op === "refused") {
      console.error(`bell-labs permit refused ${argv.join(" ")}: ${reply.reason}`);
      return REFUSED_EXIT;
    }
    throw new Error(`bell-labs permit got no permit for ${permit.who}: ${reply.reason}`);
  }

  // The command runs in a new process group, thus one `ps` of the machine gives its whole tree, and a signal to the wrapper reaches the tree and only the tree.
  const child: ChildProcess = spawn(argv[0], argv.slice(1), { detached: true, stdio: "inherit" });
  const exited = new Promise<number>((ok, fail) => {
    child.once("error", fail);
    child.once("exit", (code, signal) => ok(code ?? (signal ? 128 + constants.signals[signal] : 1)));
  });

  let peak: Footprint | undefined;
  let sampler: NodeJS.Timeout | undefined;
  let firstSample: NodeJS.Timeout | undefined;
  const pgid = child.pid;
  if (pgid !== undefined) {
    const sample = () => {
      const foot = opts.ps(pgid);
      if (foot) peak = peak ? maxOf(peak, foot) : foot;
    };
    firstSample = setTimeout(sample, Math.min(FIRST_SAMPLE_MS, opts.sampleMs));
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
    if (firstSample !== undefined) clearTimeout(firstSample);
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
    process.off("SIGHUP", forward);
    client.close();
    if (peak) permit.onPeak(peak);
  }
};
