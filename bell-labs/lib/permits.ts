import { existsSync, readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { basename, join, sep } from "node:path";
import { unwrap } from "../../llm-capabilities/ste/shell.ts";
import { list } from "./clones.ts";
import { git, type Paths } from "./state.ts";

/** A footprint is a share of the machine: RAM in MiB, and CPU in percent of one core, as `ps` reports it. */
export type Footprint = { ram: number; cpu: number };

export const add = (a: Footprint, b: Footprint): Footprint => ({ ram: a.ram + b.ram, cpu: a.cpu + b.cpu });
export const fmt = (f: Footprint): string => `${f.ram} MiB, ${f.cpu}% of a core`;

/** The one check of a footprint: `budgetFor` passes the file of the user through it. */
export const isFootprint = (value: unknown): value is Footprint =>
  typeof value === "object" && value !== null && "ram" in value && "cpu" in value && Number.isFinite(value.ram) && Number.isFinite(value.cpu);

/** A head of the queue that waited this long keeps the smaller runs behind it. */
export const HUNGRY_AFTER_MS = 60_000;

const MiB = 2 ** 20;

/** The rest of the machine is for the agents, the editor, and the system. The ledger also reads the RAM that they really leave. */
export const BUDGET_SHARE = 0.8;

/** The RAM that the ledger gives to no run: the programs outside the permits grow between two readings of the machine. */
export const RAM_RESERVE_MIB = 1024;

export const machineBudget = (): Footprint => ({ ram: Math.round((totalmem() * BUDGET_SHARE) / MiB), cpu: Math.round(cpus().length * 100 * BUDGET_SHARE) });

/** `permits.json` is written by the user, thus each field is checked here. The ledger stores whole numbers. */
export const budgetFor = (machine: string): Footprint => {
  const file = join(machine, "permits.json");
  if (!existsSync(file)) return machineBudget();
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  const budget = typeof parsed === "object" && parsed !== null && "budget" in parsed ? parsed.budget : undefined;
  if (!isFootprint(budget) || !Number.isInteger(budget.ram) || !Number.isInteger(budget.cpu) || budget.ram <= 0 || budget.cpu <= 0) {
    throw new Error(`${file} must hold { "budget": { "ram": <MiB>, "cpu": <percent of one core> } }, both whole numbers above 0`);
  }
  return budget;
};

/** A command with no history reserves this guess. Most commands peak below it, and the first run of a larger one passes its share one time. */
export const defaultFootprint = (budget: Footprint): Footprint => ({ ram: Math.round(budget.ram / 8), cpu: Math.round(budget.cpu / 4) });

/** A guessed share holds its unused RAM for this long. Then the command keeps only its peak so far, because a guess that is too high stops the queue for the whole run. */
export const GUESS_HOLDS_MS = 30_000;

/** Holders that together have at most this share of the RAM budget do not stop a head that waits only for live RAM. */
export const SMALL_HOLDERS_SHARE = 0.05;

/** The commands whose first path is the program that runs, not its input. */
const INTERPRETERS = new Set(["bash", "sh", "zsh", "python", "python3", "node", "bun", "bun run"]);

/** The short options of an interpreter that take no value and give no program. The letters left out do one of these in some interpreter, for example `-c` and `-m`. */
const PLAIN_OPTION = /^-[^-cemop]+$/;

/**
 * The words of the command inside `env` keep `go test` apart from `go build`, and `npm run test:unit` from `npm run test:e2e`.
 * They end at a short option, `--`, or a path. A long option such as `--silent` names no other command, thus the key skips it.
 * The name of a script stays in the key, because two scripts of one interpreter have nothing in common.
 */
export const permitKey = (repo: string, argv: string[]): string => {
  const command = unwrap(argv);
  const words: string[] = [];
  for (const word of command) {
    if (word.startsWith("--") && word !== "--") continue;
    const interpreter = INTERPRETERS.has(words.join(" "));
    if (interpreter && PLAIN_OPTION.test(word)) continue;
    if (word.includes("/") || word.includes(".") || word.startsWith("-")) {
      if (interpreter && !word.startsWith("-")) words.push(basename(word));
      break;
    }
    words.push(word);
  }
  return `${repo}:${words.join(" ") || command[0] || argv[0]}`;
};

/** The repo of a folder: the clone that holds it, else the name of the folder of its git root. */
export const repoFor = (paths: Paths, cwd: string): string => {
  const clone = list(paths).find((c) => cwd === c.path || cwd.startsWith(c.path + sep));
  if (clone) return clone.repo;
  const top = git(cwd, "rev-parse", "--show-toplevel");
  return basename(top.ok ? top.out : cwd);
};

export type PermitStatus = {
  budget: Footprint;
  held: Footprint;
  free: Footprint;
  /** The RAM of the machine that a new run can take, in MiB: not the reserve, and not the part of a held share that its command does not use yet. Undefined with no reading. */
  room: number | undefined;
  holders: { id: number; who: string; foot: Footprint; group: number | null; ended: boolean }[];
  queue: { who: string; foot: Footprint; waitedMs: number; hungry: boolean }[];
};

export const statusMarkdown = (status: PermitStatus): string =>
  [
    `Budget: ${fmt(status.budget)}. Held: ${fmt(status.held)}. Free: ${fmt(status.free)}.${status.room === undefined ? "" : ` The machine has RAM for ${Math.max(0, status.room)} MiB more.`}`,
    "",
    "| Permit | Who | Reserved | Group |",
    "| --- | --- | --- | --- |",
    ...status.holders.map((h) => `| ${h.id} | ${h.who} | ${fmt(h.foot)} | ${h.group ?? ""}${h.ended ? ", the command ended" : ""} |`),
    ...(status.queue.length
      ? ["", "| Queue | Who | Reserved | Waited |", "| --- | --- | --- | --- |", ...status.queue.map((q) => `| ${q.hungry ? "head, nothing passes it" : "waiting"} | ${q.who} | ${fmt(q.foot)} | ${Math.round(q.waitedMs / 1000)} s |`)]
      : []),
  ].join("\n");
