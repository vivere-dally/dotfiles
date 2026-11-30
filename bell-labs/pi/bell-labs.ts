/**
 * Bell Labs in Pi. Claude Code gets these from the SessionStart hook, the status line,
 * the deny rules of `settings/session.json`, and its background tasks:
 *
 * - Linus (a Pi that starts in a folder with `.bell-labs/`): the start text in the
 *   system prompt, and the watcher, whose events arrive as a message.
 * - Dijkstra: a message that starts the next pass 5 minutes after a pass ends.
 * - Each session: the context use in `context/<id>`, and the deny rules.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Role = "linus" | "dijkstra" | "ken";
export type BellLabsSession = { role: Role; home: string; id: string };
type LaneEvent = { id: string; lane: string; status: string };

type Context = {
  cwd: string;
  hasUI: boolean;
  getContextUsage(): { percent: number | null } | undefined;
  ui: { setStatus(key: string, text: string | undefined): void; notify(message: string, level?: string): void };
};
type BeforeAgentStart = { systemPromptOptions?: { sections?: Record<string, string> } };
type ToolCall = { toolName: string; input?: Record<string, unknown> };
type Handler = (event: never, ctx: Context) => unknown;
export type Pi = {
  on(event: string, handler: Handler): void;
  sendUserMessage(text: string, options?: { deliverAs: "followUp" }): void;
};

export type BellLabsOpts = {
  /** Runs `bell-labs <args>` and returns its standard output. */
  cli: (args: string[]) => string;
  /** Runs `bell-labs watch` and calls back with its events, or with the error. Returns a stop function. */
  watch: (home: string, done: (events: LaneEvent[]) => void, failed: (error: Error) => void) => () => void;
  setTimer: (fn: () => void, ms: number) => () => void;
  denyRules: () => string[];
};

export const PASS_INTERVAL_MS = 5 * 60 * 1000;
/** A watcher that returns the same unacknowledged events waits this long before it runs again. */
export const UNCHANGED_RETRY_MS = 60 * 1000;

/** The link in `~/.pi/agent/extensions/` resolves to `bell-labs/pi/`, next to the CLI and the settings. */
const BELL_LABS = () => dirname(dirname(realpathSync(fileURLToPath(import.meta.url))));
// The same command as the SessionStart hook of Claude Code: it does not depend on PATH.
const CLI = () => [join(homedir(), ".local", "bin", "bun"), join(BELL_LABS(), "bin", "bell-labs.ts")];

export const DEFAULT_BELL_LABS_OPTS: BellLabsOpts = {
  cli: (args) => {
    const [bun, script] = CLI();
    const r = spawnSync(bun, [script, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`bell-labs ${args[0]}: ${r.stderr || r.error?.message || "failed"}`);
    return r.stdout;
  },
  watch: (home, done, failed) => {
    const [bun, script] = CLI();
    const child = spawn(bun, [script, "watch", "--home", home], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    // Without this handler, a spawn error stops the whole Pi process.
    child.on("error", failed);
    child.on("close", (code, signal) => {
      if (code === 0) done(JSON.parse(out || "[]") as LaneEvent[]);
      else if (!signal) failed(new Error(err.trim() || `bell-labs watch exited with ${code}`));
    });
    return () => child.kill();
  },
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  denyRules: () => (JSON.parse(readFileSync(join(BELL_LABS(), "settings", "session.json"), "utf8")) as { permissions?: { deny?: string[] } }).permissions?.deny ?? [],
};

/** A spawned session has the environment of `bell-labs spawn`. A Pi that starts in a Bell Labs home is Linus. */
export const detectSession = (env: Record<string, string | undefined>, cwd: string): BellLabsSession | undefined => {
  const { BELL_LABS_ROLE: role, BELL_LABS_HOME: home, BELL_LABS_ID: id } = env;
  if ((role === "dijkstra" || role === "ken") && home && id) return { role, home, id };
  if (existsSync(join(cwd, ".bell-labs"))) return { role: "linus", home: cwd, id: `linus-${basename(cwd)}` };
  return undefined;
};

const escapeRegExp = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** Turns the `Bash(<pattern>)` deny rules of Claude Code into expressions. `*` matches any text. */
export const denyMatchers = (rules: string[]): { rule: string; re: RegExp }[] =>
  rules.flatMap((rule) => {
    const pattern = /^Bash\((.*)\)$/.exec(rule)?.[1];
    return pattern ? [{ rule, re: new RegExp(`^${pattern.split("*").map(escapeRegExp).join(".*")}$`) }] : [];
  });

/**
 * Like Claude Code, a rule matches each simple command of a compound command, a
 * subshell, or a command substitution, also after environment assignments.
 */
export const deniedBy = (command: string, matchers: { rule: string; re: RegExp }[]): string | undefined => {
  const parts = command
    .split(/&&|\|\||[;|\n()`]|\$\(/)
    .map((part) => part.trim().replace(/^(?:\w+=\S*\s+)+/, ""))
    .filter(Boolean);
  return matchers.find((m) => parts.some((part) => m.re.test(part)))?.rule;
};

export const eventsMessage = (events: LaneEvent[]): string =>
  [
    "Bell Labs events:",
    ...events.map((e) => `- ${e.id}: ${e.lane} ${e.status}`),
    "Act on each event, then run `bell-labs events ack <id>...`.",
  ].join("\n");

export default function registerBellLabs(pi: Pi, opts: BellLabsOpts = DEFAULT_BELL_LABS_OPTS) {
  // A subagent child inherits the environment of its parent, but it is not the session.
  if (process.env.PI_SUBAGENT_CHILD === "1") return;
  let session: BellLabsSession | undefined;
  // `pi -p` (Theo, for example) inherits the environment of the session that runs it.
  // It gets the deny rules, but it is not that session.
  let interactive = false;
  let startText = "";
  let busy = false;
  let stopWatch: (() => void) | undefined;
  let cancelTimer: (() => void) | undefined;
  let lastDelivered = "";
  let restartWatch = false;
  let matchers: { rule: string; re: RegExp }[] = [];

  const send = (text: string) => pi.sendUserMessage(text, busy ? { deliverAs: "followUp" } : undefined);

  let notify: (message: string) => void = () => {};

  const runWatch = () => {
    if (!session) return;
    const failed = (error: Error) => {
      stopWatch = undefined;
      notify(`Bell Labs watcher stopped: ${error.message}. Run bell-labs watch by hand.`);
    };
    stopWatch = opts.watch(session.home, (events) => {
      stopWatch = undefined;
      const key = events.map((e) => e.id).join(" ");
      if (events.length && key !== lastDelivered) {
        lastDelivered = key;
        restartWatch = true;
        send(eventsMessage(events));
      } else {
        // Linus did not acknowledge these events yet. A second message would repeat them.
        cancelTimer = opts.setTimer(runWatch, UNCHANGED_RETRY_MS);
      }
    }, failed);
  };

  const recordContext = (ctx: Context) => {
    const percent = session && interactive ? ctx.getContextUsage()?.percent : undefined;
    if (!session || percent == null) return;
    const dir = join(session.home, ".bell-labs", "context");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, session.id), `${Math.round(percent)}\n`);
    ctx.ui.setStatus("bell-labs", `${session.role} ${session.id} · ctx ${Math.round(percent)}%`);
  };

  pi.on("session_start", (_event: never, ctx: Context) => {
    session = detectSession(process.env, ctx.cwd);
    if (!session) return;
    try {
      matchers = denyMatchers(opts.denyRules());
    } catch (error) {
      ctx.ui.notify(`Bell Labs has no deny rules: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
    interactive = ctx.hasUI;
    if (!interactive) return;
    notify = (message) => ctx.ui.notify(message, "error");
    if (session.role === "linus") {
      Object.assign(process.env, { BELL_LABS_ROLE: "linus", BELL_LABS_HOME: session.home, BELL_LABS_ID: session.id });
      try {
        startText = opts.cli(["start", "--home", session.home, "--harness", "pi"]);
      } catch (error) {
        ctx.ui.notify(`Bell Labs start failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
      runWatch();
    }
  });

  pi.on("before_agent_start", (event: never) => {
    const options = (event as BeforeAgentStart).systemPromptOptions;
    // The same text at each run keeps the prompt cache.
    if (interactive && session?.role === "linus" && startText && options?.sections) options.sections["bell-labs"] = startText;
  });

  pi.on("agent_start", () => {
    busy = true;
    if (interactive && session?.role === "dijkstra") cancelTimer?.();
  });

  pi.on("turn_end", (_event: never, ctx: Context) => recordContext(ctx));

  pi.on("agent_settled", (_event: never, ctx: Context) => {
    busy = false;
    recordContext(ctx);
    if (!interactive) return;
    const halted = () => existsSync(join(session?.home ?? "", ".bell-labs", "halt"));
    if (session?.role === "dijkstra") cancelTimer = opts.setTimer(() => !busy && !halted() && send("Start your next pass."), PASS_INTERVAL_MS);
    if (session?.role === "linus" && restartWatch && !stopWatch) {
      restartWatch = false;
      runWatch();
    }
  });

  pi.on("tool_call", (event: never) => {
    const call = event as ToolCall;
    if (!session || call.toolName !== "bash" || typeof call.input?.command !== "string") return undefined;
    const rule = deniedBy(call.input.command, matchers);
    return rule ? { block: true, reason: `Bell Labs denies this command (${rule})` } : undefined;
  });

  pi.on("session_shutdown", () => {
    stopWatch?.();
    cancelTimer?.();
  });
}
