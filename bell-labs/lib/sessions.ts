import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { FINDING_FORMAT } from "./review.ts";
import { readJson, run, update, writeFileAtomic, writeJson, type Paths, type Result } from "./state.ts";

export type Role = "linus" | "dijkstra" | "ken";
export type Harness = "claude" | "pi";
export const HARNESSES: Harness[] = ["claude", "pi"];

/** Linus runs in the terminal of the user, thus only these roles run in tmux. */
export type SpawnedRole = Exclude<Role, "linus">;
export type SessionRecord = { id: string; role: SpawnedRole; harness: Harness; target: string; cwd: string; spawnedAt: string };
type SessionRegistry = { sessions: SessionRecord[] };

export type SessionOpts = {
  tmux: (args: string[], input?: string) => Result;
  programs: Record<Harness, string>;
  isAgent: (harness: Harness, paneCommand: string) => boolean;
  sleep: (ms: number) => void;
  spawnTimeoutMs: number;
};

export const DEFAULT_SESSION_OPTS: SessionOpts = {
  tmux: (args, input) => run("tmux", args, undefined, input),
  programs: { claude: "claude", pi: "pi" },
  // Claude Code sets the title of its process to its version, thus tmux shows `2.1.330`.
  // Pi runs through Node, thus tmux shows `node`.
  isAgent: (harness, cmd) => (harness === "claude" ? cmd === "claude" || /^\d+\.\d+\.\d+$/.test(cmd) : cmd === "node" || cmd === "pi"),
  sleep: (ms) => Bun.sleepSync(ms),
  spawnTimeoutMs: 20_000,
};

export const SESSION_SETTINGS = join(dirname(import.meta.dir), "settings", "session.json");
export const PROTOCOL = join(dirname(import.meta.dir), "docs", "protocol.md");

/**
 * The prompt of each role. Claude Code adds it to its own system prompt: `--agent` would
 * replace that system prompt, and the role would lose the guidance of Claude Code.
 */
export const ROLE_PROMPTS: Record<Role, string> = {
  linus: join(dirname(import.meta.dir), "prompts", "linus-torvalds.md"),
  dijkstra: join(dirname(import.meta.dir), "prompts", "edsger-dijkstra.md"),
  ken: join(dirname(import.meta.dir), "prompts", "ken-thompson.md"),
};

const THEO =
  "Run `bell-labs review theo --issue <issue> --base <base>`. It writes the diff and the issue into `tmp/`, runs Theo on GLM through Pi, and prints the report (also in `tmp/review-theo.md`).";

/** The lines that each role prompt shares, kept in code so that a command and a prompt use one text. */
const COMMON_TEXT: Record<string, string> = { finding_format: FINDING_FORMAT };

/** The lines of a role prompt that differ between the harnesses. A role prompt names each one as `{{key}}`. */
export const HARNESS_TEXT: Record<Harness, Record<string, string>> = {
  claude: {
    agent_tool: "the Agent tool",
    opsx: "An `opsx:<name>` step is the `/opsx:<name>` command of the repo.",
    next_pass:
      "When the pass is complete, start `bell-labs dijkstra-watch $BELL_LABS_ID` as a background task. It ends when a lane needs you, or when its longest wait runs out, and its end starts your next pass with the reasons.",
    watch_start: 'If no `bell-labs watch` task runs in this session, start it as a background task (section "Events").',
    watch: "`bell-labs watch` waits for a lane state that needs you, prints the pending events, and stops. Run it as a background task, so that its end starts your next turn. Then:",
    watch_again: "Start `bell-labs watch` again.",
    theo: `${THEO} If it fails, give the same task to the \`theo-de-raadt\` agent.`,
  },
  pi: {
    agent_tool: "the `subagent` tool",
    opsx: "An `opsx:<name>` step is an OpenSpec skill of the repo, and Pi does not load it. Read the `SKILL.md` of the matching `openspec-*` skill (for example `.claude/skills/openspec-explore/`, `openspec-ff-change/`, `openspec-sync-specs/`, `openspec-archive-change/`), and obey it.",
    next_pass:
      "When the pass is complete, stop. The `bell-labs` extension runs `bell-labs dijkstra-watch`, and starts your next pass with the reasons when a lane needs you, or when the longest wait runs out.",
    watch_start: "The `bell-labs` extension runs `bell-labs watch` for you, and sends you the pending events as a message.",
    watch: "The `bell-labs` extension runs `bell-labs watch`, and sends you the pending events as a message. Then:",
    watch_again: "The extension starts the watcher again when your turn ends.",
    theo: `${THEO} If it fails, write \`needs-decision:\` with the error.`,
  },
};

export const renderPrompt = (text: string, harness: Harness): string =>
  text.replace(/\{\{([a-z_]+)\}\}/g, (all, key: string) => {
    const value = HARNESS_TEXT[harness][key] ?? COMMON_TEXT[key];
    if (value === undefined) throw new Error(`no ${harness} text for ${all}`);
    return value;
  });

/**
 * Writes the role prompt and the protocol into one file. Claude Code reads only the
 * last `--append-system-prompt-file` of a command line, thus the two cannot be two flags.
 */
export const writeSystemPrompt = (paths: Paths, role: Role, harness: Harness): string => {
  const file = join(paths.state, "prompts", `${role}-${harness}.md`);
  // Another spawn can write the file while a session of the same role reads it at its start.
  writeFileAtomic(file, `${renderPrompt(readFileSync(ROLE_PROMPTS[role], "utf8").trim(), harness)}\n\n${readFileSync(PROTOCOL, "utf8").trim()}\n`);
  return file;
};

const registryFile = (paths: Paths) => join(paths.state, "sessions.json");

export const registeredSessions = (paths: Paths): SessionRecord[] => readJson<SessionRegistry>(registryFile(paths), { sessions: [] }).sessions;

/** The live copy of the dotfiles. Settings that Claude Code reads point here, not at the clone that ran this code. */
const LIVE_BELL_LABS = "$HOME/dotfiles/bell-labs";

/**
 * The layers of the rules of the user that each role gets (`llm-capabilities/render.ts`).
 * Linus talks with the user, thus it keeps the conversation layer. No role gets the
 * consent layer: the protocol gives the rights of each role in advance.
 */
export const RULE_LAYERS: Record<Role, string[]> = { linus: ["craft", "conversation"], dijkstra: ["craft"], ken: ["craft"] };

/**
 * The `claudeMdExcludes` globs that skip the rule files of each layer that `role` does not
 * get. Claude Code matches the real path of a rule file too: a rendered file in the build,
 * or a linked file in the dotfiles. Both are under `llm-capabilities/`, thus a rule file of a
 * repo never matches, also with the same prefix.
 */
export const ruleExcludes = (role: Role): string[] =>
  ["conversation", "consent"].filter((layer) => !RULE_LAYERS[role].includes(layer)).map((layer) => `**/llm-capabilities/**/rules/${layer}-*`);

type ClaudeSettings = {
  env?: Record<string, string>;
  statusLine?: unknown;
  autoCompactEnabled?: boolean;
  claudeMdExcludes?: string[];
  permissions?: { deny?: string[]; [key: string]: unknown };
  hooks?: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]>;
  [key: string]: unknown;
};

/**
 * Makes plain `claude` in the home folder start Linus: writes the Bell Labs environment,
 * the status line, the deny rules, and a SessionStart hook into
 * `<home>/.claude/settings.json`. Each other key of that file stays. Running it again
 * changes nothing. The hook gives Linus its prompt (see `bell-labs start`).
 */
export const writeLinusSettings = (paths: Paths): string => {
  const file = join(paths.home, ".claude", "settings.json");
  const session = readJson<ClaudeSettings>(SESSION_SETTINGS, {});
  const settings = readJson<ClaudeSettings>(file, {});
  const id = `linus-${basename(paths.home)}`;
  settings.env = { ...settings.env, ...sessionEnv(paths, "linus", id) };
  settings.statusLine = session.statusLine;
  settings.autoCompactEnabled = session.autoCompactEnabled;
  settings.claudeMdExcludes = [...new Set([...(settings.claudeMdExcludes ?? []), ...ruleExcludes("linus")])];
  settings.permissions = {
    ...settings.permissions,
    deny: [...new Set([...(settings.permissions?.deny ?? []), ...(session.permissions?.deny ?? [])])],
  };
  const command = `"$HOME/.local/bin/bun" "${LIVE_BELL_LABS}/bin/bell-labs.ts" start --home "${paths.home}"`;
  const start = settings.hooks?.SessionStart ?? [];
  if (!start.some((group) => group.hooks.some((h) => h.command === command))) start.push({ hooks: [{ type: "command", command }] });
  settings.hooks = { ...settings.hooks, SessionStart: start };
  writeJson(file, settings);
  return file;
};
/**
 * The files of the status line command of `session.json`. Without them, no context file
 * updates, and no restart at 80% comes: Claude Code gives no other signal.
 */
export const statusLineWarnings = (home = homedir()): string[] => {
  const command = readJson<ClaudeSettings>(SESSION_SETTINGS, {}).statusLine as { command?: string } | undefined;
  const files = [...(command?.command ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1].replace("$HOME", home));
  return files
    .filter((file) => !existsSync(file))
    .map((file) => `${file} is missing: the status line cannot record the context use, thus no restart at 80% comes`);
};

export const tmuxSession = (paths: Paths): string => `bell-labs-${basename(paths.home).replace(/[^A-Za-z0-9_-]/g, "-")}`;

export const sessionEnv = (paths: Paths, role: Role, id: string): Record<string, string> => ({
  BELL_LABS_ROLE: role,
  BELL_LABS_HOME: paths.home,
  BELL_LABS_ID: id,
});

export type AgentArgs = { role: Role; id: string; harness: Harness; model?: string; effort?: string; prompt?: string };

/** `--disallowedTools` takes each later word as a tool name, thus the prompt comes after `--`. */
export const claudeArgs = (a: AgentArgs, systemPrompt: string): string[] => [
  "--settings", SESSION_SETTINGS,
  "--permission-mode", "auto",
  "--name", a.id,
  "--append-system-prompt-file", systemPrompt,
  ...(a.role === "dijkstra" ? ["--disallowedTools", "Agent"] : []),
  ...(a.model ? ["--model", a.model] : []),
  ...(a.effort ? ["--effort", a.effort] : []),
  ...(a.prompt ? ["--", a.prompt] : []),
];

/** The `bell-labs` Pi extension gives the deny rules and the status line that `--settings` gives Claude Code. */
export const piArgs = (a: AgentArgs, systemPrompt: string): string[] => [
  "--append-system-prompt", systemPrompt,
  "--name", a.id,
  ...(a.role === "dijkstra" ? ["--exclude-tools", "subagent"] : []),
  ...(a.model ? ["--model", a.model] : []),
  ...(a.effort ? ["--thinking", a.effort] : []),
  ...(a.prompt ? ["--", a.prompt] : []),
];

/**
 * Nobody answers a confirmation in a Bell Labs pane, thus the Pi permission gate denies
 * instead of asking. A Ken works in its clone and writes its status into the state folder.
 */
const harnessEnv = (paths: Paths, harness: Harness): Record<string, string> =>
  harness === "pi" ? { PI_GATE_MODE: "unattended", PI_GATE_WRITE_ROOTS: paths.state } : {};

/** The state of each pane of the tmux server, by window id, in one tmux call. No server gives no panes. */
export const paneStates = (opts: SessionOpts): Map<string, { dead: boolean }> => {
  const r = opts.tmux(["list-panes", "-a", "-F", "#{window_id} #{pane_dead}"]);
  const panes = new Map<string, { dead: boolean }>();
  if (r.ok) for (const [target, dead] of r.out.split("\n").map((line) => line.split(" "))) if (target) panes.set(target, { dead: dead === "1" });
  return panes;
};

export const paneState = (target: string, opts: SessionOpts): { exists: boolean; dead: boolean; command: string } => {
  const r = opts.tmux(["display-message", "-p", "-t", target, "#{pane_dead} #{pane_current_command}"]);
  if (!r.ok) return { exists: false, dead: true, command: "" };
  const [dead, ...command] = r.out.split(" ");
  return { exists: true, dead: dead === "1", command: command.join(" ") };
};

export type Spawned = SessionRecord & { running: boolean; detail: string; warnings: string[] };

/**
 * Starts a Claude Code or a Pi session in a tmux window, and counts it only when the
 * pane runs the agent. A window whose agent does not start is removed, and its last
 * output comes back in `detail`.
 */
export const spawn = (paths: Paths, a: AgentArgs & { cwd: string }, opts: SessionOpts = DEFAULT_SESSION_OPTS): Spawned => {
  if (a.role === "linus") throw new Error("Linus runs in the terminal of the user. Run claude or pi in the home folder");
  if (isHalted(paths)) throw new Error("Bell Labs is halted. Run bell-labs resume first");
  const session = tmuxSession(paths);
  const known = registeredSessions(paths).find((s) => s.id === a.id);
  if (known && paneState(known.target, opts).exists) throw new Error(`${a.id} already runs in window ${known.target}`);
  const hasSession = opts.tmux(["has-session", "-t", `=${session}`]).ok;
  const names = hasSession ? opts.tmux(["list-windows", "-t", `=${session}`, "-F", "#{window_name}"]).out.split("\n") : [];
  if (names.includes(a.id)) throw new Error(`a window named ${a.id} already exists in ${session}. Close it or use another id`);

  const env = Object.entries({ ...sessionEnv(paths, a.role, a.id), ...harnessEnv(paths, a.harness) }).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const systemPrompt = writeSystemPrompt(paths, a.role, a.harness);
  const command = [opts.programs[a.harness], ...(a.harness === "pi" ? piArgs(a, systemPrompt) : claudeArgs(a, systemPrompt))];
  // A window id (@N) is unique in the tmux server. A window name is not, thus the id is the target.
  const made = hasSession
    ? opts.tmux(["new-window", "-d", "-P", "-F", "#{window_id}", "-t", `=${session}:`, "-n", a.id, "-c", a.cwd, ...env, "--", ...command])
    : opts.tmux(["new-session", "-d", "-P", "-F", "#{window_id}", "-s", session, "-n", a.id, "-c", a.cwd, ...env, "--", ...command]);
  if (!made.ok) throw new Error(`tmux could not start ${a.id}: ${made.err}`);
  const target = made.out;
  opts.tmux(["set-option", "-w", "-t", target, "remain-on-exit", "on"]);

  const role: SpawnedRole = a.role;
  const record: SessionRecord = { id: a.id, role, harness: a.harness, target, cwd: a.cwd, spawnedAt: new Date().toISOString() };
  // The Pi extension records the context use itself.
  const warnings = a.harness === "claude" ? statusLineWarnings() : [];
  for (let waited = 0; waited <= opts.spawnTimeoutMs; waited += 250) {
    const pane = paneState(target, opts);
    if (pane.exists && !pane.dead && opts.isAgent(a.harness, pane.command)) {
      update<SessionRegistry>(registryFile(paths), { sessions: [] }, (reg) => {
        reg.sessions = [...reg.sessions.filter((s) => s.id !== a.id), record];
      });
      return { ...record, running: true, detail: `runs ${pane.command}`, warnings };
    }
    if (!pane.exists || pane.dead) break;
    opts.sleep(250);
  }
  const output = opts.tmux(["capture-pane", "-p", "-J", "-t", target, "-S", "-30"]).out;
  opts.tmux(["kill-window", "-t", target]);
  return { ...record, running: false, detail: output || `the pane did not start ${a.harness}`, warnings };
};

const find = (paths: Paths, id: string): SessionRecord => {
  const record = registeredSessions(paths).find((s) => s.id === id);
  if (!record) throw new Error(`no session named ${id}`);
  return record;
};

/** Types a message into the pane of a Dijkstra or a Ken, as a bracketed paste, then presses Enter. */
export const steer = (paths: Paths, id: string, message: string, opts: SessionOpts = DEFAULT_SESSION_OPTS): void => {
  const record = find(paths, id);
  const pane = paneState(record.target, opts);
  if (!pane.exists || pane.dead) throw new Error(`${id} does not run. Spawn it again from its files`);
  const buffer = `bell-labs-${id}`;
  const loaded = opts.tmux(["load-buffer", "-b", buffer, "-"], message);
  if (!loaded.ok) throw new Error(`tmux load-buffer failed: ${loaded.err}`);
  opts.tmux(["paste-buffer", "-p", "-d", "-b", buffer, "-t", record.target]);
  opts.sleep(300);
  opts.tmux(["send-keys", "-t", record.target, "Enter"]);
};

export const peek = (paths: Paths, id: string, lines = 80, opts: SessionOpts = DEFAULT_SESSION_OPTS): string => {
  const r = opts.tmux(["capture-pane", "-p", "-J", "-t", find(paths, id).target, "-S", `-${lines}`]);
  if (!r.ok) throw new Error(`tmux capture-pane failed: ${r.err}`);
  return r.out;
};

export const teardown = (paths: Paths, id: string, opts: SessionOpts = DEFAULT_SESSION_OPTS): void => {
  const record = find(paths, id);
  opts.tmux(["kill-window", "-t", record.target]);
  update<SessionRegistry>(registryFile(paths), { sessions: [] }, (reg) => {
    reg.sessions = reg.sessions.filter((s) => s.id !== id);
  });
};

export const sessionsMarkdown = (paths: Paths, opts: SessionOpts = DEFAULT_SESSION_OPTS): string => {
  const rows = registeredSessions(paths).map((s) => {
    const pane = paneState(s.target, opts);
    const state = !pane.exists ? "gone" : pane.dead ? "dead" : opts.isAgent(s.harness, pane.command) ? "runs" : `runs ${pane.command}, not ${s.harness}`;
    return `| ${s.id} | ${s.role} | ${s.harness} | ${state} | ${s.cwd} | ${s.spawnedAt} |`;
  });
  return ["| Session | Role | Harness | State | Folder | Started |", "| --- | --- | --- | --- | --- | --- |", ...rows].join("\n");
};

/** While this file exists, `spawn` refuses, and Dijkstra takes no action. */
export const haltFile = (paths: Paths): string => join(paths.state, "halt");
export const isHalted = (paths: Paths): boolean => existsSync(haltFile(paths));

const HALT_MESSAGE: Record<SpawnedRole, string> = {
  ken: "Bell Labs halts. Finish the step that runs now, write your handover into the report, set the status to `parked: halted by the user`, and stop.",
  dijkstra: "Bell Labs halts. Take no action on your lanes. The watcher starts your next pass when Bell Labs resumes.",
};

/** Stops the work at a clean state: each Ken parks itself, and each Dijkstra stops its passes. */
export const halt = (paths: Paths, opts: SessionOpts = DEFAULT_SESSION_OPTS): { steered: string[]; failed: string[] } => {
  writeFileSync(haltFile(paths), `halted at ${new Date().toISOString()}\n`);
  const steered: string[] = [];
  const failed: string[] = [];
  for (const s of registeredSessions(paths)) {
    try {
      steer(paths, s.id, HALT_MESSAGE[s.role], opts);
      steered.push(s.id);
    } catch (error) {
      failed.push(`${s.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { steered, failed };
};

/** Stops each pane at once. The lanes keep their files, and Linus restarts them after `resume`. */
export const kill = (paths: Paths, opts: SessionOpts = DEFAULT_SESSION_OPTS): { killed: string[] } => {
  writeFileSync(haltFile(paths), `killed at ${new Date().toISOString()}\n`);
  const killed = registeredSessions(paths).map((s) => {
    opts.tmux(["kill-window", "-t", s.target]);
    return s.id;
  });
  writeJson(registryFile(paths), { sessions: [] });
  return { killed };
};

export const resume = (paths: Paths): { resumed: boolean } => {
  const halted = isHalted(paths);
  rmSync(haltFile(paths), { force: true });
  return { resumed: halted };
};
