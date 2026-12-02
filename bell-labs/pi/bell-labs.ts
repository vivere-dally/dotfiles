/**
 * Bell Labs in Pi. Claude Code gets these from the SessionStart hook, the status line,
 * the deny rules of `settings/session.json`, and its background tasks:
 *
 * - Linus (a Pi that starts in a folder with `.bell-labs/`): the start text in the
 *   system prompt, and the watcher, whose events arrive as a message.
 * - Dijkstra: the watcher of its lanes, whose end starts the next pass as a message.
 * - Each session: the context use in `context/<id>`, and the deny rules.
 * - Each session, its subagents and `pi -p` included: only the rule layers of its role.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PiCatalogEntry } from "../lib/rungs.ts";

type Role = "linus" | "dijkstra" | "ken";
export type BellLabsSession = { role: Role; home: string; id: string };
type LaneEvent = { id: string; lane: string; status: string };

type Context = {
  cwd: string;
  hasUI: boolean;
  getContextUsage(): { percent: number | null } | undefined;
  ui: { setStatus(key: string, text: string | undefined): void; notify(message: string, level?: string): void };
  /** The model that the session runs on. */
  model?: { provider: string; id: string };
  /** The registry of Pi: each model that Pi can run, with the fields of its catalog. */
  modelRegistry?: { getAvailable(): PiCatalogEntry[] };
};
type BeforeAgentStart = { systemPromptOptions?: { sections?: Record<string, string>; contextFiles?: { path: string; content: string }[] } };
type ToolCall = { toolName: string; input?: Record<string, unknown> };
type Handler = (event: never, ctx: Context) => unknown;
export type Pi = {
  on(event: string, handler: Handler): void;
  sendUserMessage(text: string, options?: { deliverAs: "followUp" }): void;
};

export type BellLabsOpts = {
  /** Runs `bell-labs <args>` and returns its standard output. */
  cli: (args: string[]) => string;
  /** Runs `bell-labs <args>` (a watcher) and calls back with its JSON output, or with the error. Returns a stop function. */
  watch: <T>(args: string[], done: (result: T) => void, failed: (error: Error) => void) => () => void;
  setTimer: (fn: () => void, ms: number) => () => void;
  denyRules: () => string[];
  /** The agent folder of Pi, which holds the joined rules of the user (`AGENTS.md`). */
  agentDir: () => string;
};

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
  watch: <T>(args: string[], done: (result: T) => void, failed: (error: Error) => void) => {
    const [bun, script] = CLI();
    const child = spawn(bun, [script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    // Without this handler, a spawn error stops the whole Pi process.
    child.on("error", failed);
    child.on("close", (code, signal) => {
      // The CLI is the only writer of this output, and each watcher prints the JSON of its result.
      if (code === 0) done(JSON.parse(out || "[]") as T);
      else if (!signal) failed(new Error(err.trim() || `bell-labs ${args[0]} exited with ${code}`));
    });
    return () => child.kill();
  },
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  denyRules: () => (JSON.parse(readFileSync(join(BELL_LABS(), "settings", "session.json"), "utf8")) as { permissions?: { deny?: string[] } }).permissions?.deny ?? [],
  agentDir: () => resolve(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent")),
};

/** A spawned session has the environment of `bell-labs spawn`. A Pi that starts in a Bell Labs home is Linus. */
export const detectSession = (env: Record<string, string | undefined>, cwd: string): BellLabsSession | undefined => {
  const { BELL_LABS_ROLE: role, BELL_LABS_HOME: home, BELL_LABS_ID: id } = env;
  if ((role === "dijkstra" || role === "ken") && home && id) return { role, home, id };
  if (existsSync(join(cwd, ".bell-labs"))) return { role: "linus", home: cwd, id: `linus-${basename(cwd)}` };
  return undefined;
};

/** The models that Pi can run, as its registry gives them. `bell-labs` builds the ladder of a provider from this file. */
export const writePiModels = (home: string, models: PiCatalogEntry[]): string | undefined => {
  if (models.length === 0) return undefined;
  const file = join(home, ".bell-labs", "pi-models.json");
  mkdirSync(dirname(file), { recursive: true });
  const kept = models.map(({ provider, id, reasoning, cost, thinkingLevelMap }) => ({ provider, id, reasoning, cost, thinkingLevelMap }));
  writeFileSync(file, `${JSON.stringify({ writtenAt: new Date().toISOString(), models: kept }, null, 2)}\n`);
  return file;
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

// Pi loads this file through a link in its extensions folder, thus a module of Bell Labs is found from the real path.
const pushGuardPath = join(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "lib", "push-guard.ts");
let pushGuard: Promise<typeof import("../lib/push-guard.ts")> | undefined;
const loadPushGuard = () => (pushGuard ??= import(pathToFileURL(pushGuardPath).href));

export const passMessage = (reasons: string[]): string => ["Start your next pass. The watcher says:", ...reasons.map((r) => `- ${r}`)].join("\n");

/** The layers of the rules of the user that each role gets: the same as `RULE_LAYERS` of `lib/sessions.ts`. */
export const PI_RULE_LAYERS: Record<Role, string[]> = { linus: ["craft", "conversation"], dijkstra: ["craft"], ken: ["craft"] };

/**
 * Keeps the given layers of a context file. `llm-capabilities/render.ts` writes a marker
 * before each layer of the joined rules file. A file with no marker stays as it is.
 */
export const keepLayers = (content: string, layers: string[]): string =>
  content
    .split(/^(?=<!-- rule layer: [a-z]+ -->$)/m)
    .filter((part) => {
      const layer = /^<!-- rule layer: ([a-z]+) -->/.exec(part)?.[1];
      return layer === undefined || layers.includes(layer);
    })
    .join("");

export const eventsMessage = (events: LaneEvent[]): string =>
  [
    "Bell Labs events:",
    ...events.map((e) => `- ${e.id}: ${e.lane} ${e.status}`),
    "Act on each event, then run `bell-labs events ack <id>...`.",
  ].join("\n");

export default function registerBellLabs(pi: Pi, opts: BellLabsOpts = DEFAULT_BELL_LABS_OPTS) {
  let session: BellLabsSession | undefined;
  // `pi -p` (Theo, for example) and a subagent child inherit the environment of the session
  // that runs them. They get the deny rules, but they are not that session. A process that a
  // child starts inherits PI_SUBAGENT_CHILD too.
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

  const failed = (command: string) => (error: Error) => {
    stopWatch = undefined;
    notify(`Bell Labs watcher stopped: ${error.message}. Run bell-labs ${command} by hand.`);
  };

  const runWatch = () => {
    if (!session) return;
    stopWatch = opts.watch<LaneEvent[]>(["watch", "--home", session.home], (events) => {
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
    }, failed("watch"));
  };

  const runPassWatch = () => {
    if (!session) return;
    stopWatch = opts.watch<string[]>(["dijkstra-watch", session.id, "--home", session.home], (reasons) => {
      stopWatch = undefined;
      // The watcher kept its look, thus these reasons do not come again: a busy run gets them as a follow-up.
      send(passMessage(reasons));
    }, failed(`dijkstra-watch ${session.id}`));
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
    interactive = ctx.hasUI && process.env.PI_SUBAGENT_CHILD !== "1";
    if (!interactive) return;
    notify = (message) => ctx.ui.notify(message, "error");
    if (session.role === "linus") {
      Object.assign(process.env, { BELL_LABS_ROLE: "linus", BELL_LABS_HOME: session.home, BELL_LABS_ID: session.id });
      try {
        writePiModels(session.home, ctx.modelRegistry?.getAvailable() ?? []);
        // The provider of the session model names the provider of each Pi spawn; `start` records it.
        startText = opts.cli(["start", "--home", session.home, "--harness", "pi", ...(ctx.model ? ["--provider", ctx.model.provider] : [])]);
      } catch (error) {
        ctx.ui.notify(`Bell Labs start failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
      runWatch();
    }
  });

  pi.on("before_agent_start", (event: never) => {
    const options = (event as BeforeAgentStart).systemPromptOptions;
    // A subagent and `pi -p` inherit the role of their session, thus they get its layers too.
    // Only the rules of the user have layers. A file of a repo stays as it is.
    const userRules = (file: { path: string }) => resolve(dirname(file.path)) === opts.agentDir();
    if (session) for (const file of (options?.contextFiles ?? []).filter(userRules)) file.content = keepLayers(file.content, PI_RULE_LAYERS[session.role]);
    // The same text at each run keeps the prompt cache.
    if (interactive && session?.role === "linus" && startText && options?.sections) options.sections["bell-labs"] = startText;
  });

  pi.on("agent_start", () => {
    busy = true;
    // A message came before the watcher ended: the pass that it starts replaces the watcher.
    if (interactive && session?.role === "dijkstra") {
      stopWatch?.();
      stopWatch = undefined;
    }
  });

  pi.on("turn_end", (_event: never, ctx: Context) => recordContext(ctx));

  pi.on("agent_settled", (_event: never, ctx: Context) => {
    busy = false;
    recordContext(ctx);
    if (!interactive) return;
    if (session?.role === "dijkstra" && !stopWatch) runPassWatch();
    if (session?.role === "linus" && restartWatch && !stopWatch) {
      restartWatch = false;
      runWatch();
    }
  });

  pi.on("tool_call", async (event: never, ctx: Context) => {
    const call = event as ToolCall;
    if (!session || call.toolName !== "bash" || typeof call.input?.command !== "string") return undefined;
    const rule = deniedBy(call.input.command, matchers);
    if (rule) return { block: true, reason: `Bell Labs denies this command (${rule})` };
    // The permission gate of Pi lets a lease push run, thus only the deny of the push guard applies here.
    if (!call.input.command.includes("--force-with-lease")) return undefined;
    const push = (await loadPushGuard()).judgePush(call.input.command, ctx.cwd);
    return push.decision === "deny" ? { block: true, reason: push.reason } : undefined;
  });

  // A session restarts from its files at 80% of its context, and a summary would hide that
  // point. `/compact` of the user stays.
  pi.on("session_before_compact", (event: never) =>
    interactive && (event as { reason: string }).reason !== "manual" ? { cancel: true } : undefined,
  );

  pi.on("session_shutdown", () => {
    stopWatch?.();
    cancelTimer?.();
  });
}
