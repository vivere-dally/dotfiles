import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { goalVisionPrompt, resolveLaneGoal } from "./goals.ts";
import { reindexMemory, repoMemoryPromptSection, sharedMemoryDir } from "./memory.ts";
import { detectMux, type Mux, type MuxKind, type PaneLook, type Runner, rexMux, tmuxMux } from "./mux.ts";
import { FINDING_FORMAT } from "./review.ts";
import { chooseRung, type Choice, DEFAULT_RUNGS_OPTS, DIFFICULTIES, type Difficulty, type Harness, loadModels, profileFor, type Rung, rungName, type RungsOpts } from "./rungs.ts";
import { excludeLocally, readJson, run, update, writeFileAtomic, writeJson, type Paths } from "./state.ts";

export type Role = "linus" | "dijkstra" | "ken" | "hipp";

/** A lane role owns one lane from the issue to the merge: Ken builds a change, Hipp improves the tests of a repo. */
export type LaneRole = "ken" | "hipp";
export const LANE_ROLES: readonly LaneRole[] = ["ken", "hipp"];
export const isLaneRole = (role: string): role is LaneRole => (LANE_ROLES as readonly string[]).includes(role);

/** Linus runs in the terminal of the user, thus only these roles run in tmux or Rex. */
export type SpawnedRole = Exclude<Role, "linus">;
export type SessionRecord = { id: string; role: SpawnedRole; profile: string; harness: Harness; mux: MuxKind; target: string; cwd: string; spawnedAt: string; model: string; effort: string; difficulty?: Difficulty; raise?: number; reviewer?: string };
type SessionRegistry = { sessions: SessionRecord[] };

export type SessionOpts = {
  tmux: Runner;
  rex: Runner;
  /** The file where Claude Code keeps the trust of each folder. */
  claudeConfig: string;
  /** The multiplexer that gets a new session. Each later call uses the multiplexer of the record. */
  current: () => MuxKind;
  programs: Record<Harness, string>;
  isAgent: (harness: Harness, paneCommand: string) => boolean;
  sleep: (ms: number) => void;
  spawnTimeoutMs: number;
  rungs: RungsOpts;
  /** The warnings about the files of the status line. */
  statusLineWarnings: () => string[];
  /** The folder where agy finds an agent by its name. A spawn writes the agent of each agy session there. */
  agyAgents: string;
  /** Non-empty error when the global agy guard hook is missing: an unattended agy launch refuses to start without it. */
  agyGuardError: () => string | undefined;
  /** The warnings about the status line that agy must have from `scripts/llm-capabilities.sh`. */
  agyWarnings: () => string[];
};

export const DEFAULT_SESSION_OPTS: SessionOpts = {
  tmux: (args, input) => run("tmux", args, undefined, input),
  rex: (args, input) => run("rex", args, undefined, input),
  current: () => detectMux(process.env),
  claudeConfig: join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), ".claude.json"),
  programs: { claude: "claude", pi: "pi", agy: "agy" },
  // Claude Code sets the title of its process to its version, thus tmux shows `2.1.330`.
  // Rex shows the name of the executable, which is also a version for the native install.
  // Pi runs through Node, thus both show `node`. agy shows `agy`.
  isAgent: (harness, cmd) =>
    harness === "claude" ? cmd === "claude" || /^\d+\.\d+\.\d+$/.test(cmd) : harness === "agy" ? cmd === "agy" : cmd === "node" || cmd === "pi",
  sleep: (ms) => Bun.sleepSync(ms),
  spawnTimeoutMs: 20_000,
  rungs: DEFAULT_RUNGS_OPTS,
  statusLineWarnings: () => statusLineWarnings(),
  agyAgents: join(homedir(), ".gemini", "config", "agents"),
  agyGuardError: () => agyGuardError(),
  agyWarnings: () => agyStatusLineWarnings(),
};

export const SESSION_SETTINGS = join(dirname(import.meta.dir), "settings", "session.json");
/** `scripts/llm-capabilities.sh` merges these into the global hooks and settings of agy, which agy rewrites itself. */
export const AGY_HOOKS = join(dirname(import.meta.dir), "settings", "agy-hooks.json");
export const AGY_SETTINGS = join(dirname(import.meta.dir), "settings", "agy-settings.json");
export const PROTOCOL = join(dirname(import.meta.dir), "docs", "protocol.md");

/**
 * The prompt of each role. Claude Code adds it to its own system prompt: `--agent` would
 * replace that system prompt, and the role would lose the guidance of Claude Code.
 */
const prompt = (name: string) => join(dirname(import.meta.dir), "prompts", `${name}.md`);

/** The prompt files of each role, in order. Each lane role adds the lane procedure that Ken and Hipp share. */
export const ROLE_PROMPTS: Record<Role, string[]> = {
  linus: [prompt("linus-torvalds")],
  dijkstra: [prompt("edsger-dijkstra")],
  ken: [prompt("ken-thompson"), prompt("lane")],
  hipp: [prompt("richard-hipp"), prompt("lane")],
};

export const renderRole = (role: Role, harness: Harness): string =>
  ROLE_PROMPTS[role].map((file) => renderPrompt(readFileSync(file, "utf8").trim(), harness)).join("\n\n");

const THEO =
  "Run `bell-labs review theo --issue <issue> --base <base>`. It writes the diff and the issue into `tmp/`, runs Theo on GLM through Pi, and prints the report (also in `tmp/review-theo.md`). A run takes 10 to 25 minutes, and stops at 25 minutes.";

const CODEX =
  "When `bell-labs panel` names `codex`, run `bell-labs review codex --issue <issue> --base <base>` at the same time as the other reviewers. It runs Codex read-only on the same files as Theo, and prints the report (also in `tmp/review-codex.md`). It stops at 25 minutes.";

/** The lines that each role prompt shares, kept in code so that a command and a prompt use one text. */
const COMMON_TEXT: Record<string, string> = { finding_format: FINDING_FORMAT };

const AGENT_REVIEWERS = 'run them as agents, each on the model and the effort of the section "Your rung" of your prompt.';

/** agy starts a new turn when a background command ends, and the user can type while it runs. */
const AGY_BACKGROUND = "with the `run_command` tool, `BypassSandbox` true, and `WaitMsBeforeAsync` 500, so that it runs in the background and its end wakes you. Never add `&`: then its end wakes nobody";

/**
 * An admin policy of the account of the user makes agy run each command in its sandbox. There, the shell cannot
 * start `bell-labs` from `~/.local/bin`, and a command that leaves the sandbox needs `BypassSandbox`.
 */
export const AGY_SANDBOX = [
  "## The sandbox of agy",
  "",
  "agy runs each `run_command` in a sandbox. The sandbox blocks each `bell-labs` command. It can also block a command that writes outside your workspace or uses the network, for example `gh`, `git fetch`, and `git push`. Run such a command with `BypassSandbox` set to true. The Bell Labs hook still judges each command.",
].join("\n");

/** The OpenSpec skills of a repo are in `.claude/skills/`, and only Claude Code loads them. */
const OPSX_SKILL_FILES =
  "An `opsx:<name>` step is an OpenSpec skill of the repo, and {{harness}} does not load it. Read the `SKILL.md` of the matching `openspec-*` skill (for example `.claude/skills/openspec-explore/`, `openspec-ff-change/`, `openspec-sync-specs/`, `openspec-archive-change/`), and obey it.";

/** The lines of a role prompt that differ between the harnesses. A role prompt names each one as `{{key}}`. */
export const HARNESS_TEXT: Record<Harness, Record<string, string>> = {
  claude: {
    agent_tool: "the Agent tool",
    reviewers: AGENT_REVIEWERS,
    opsx: "An `opsx:<name>` step is the `/opsx:<name>` command of the repo.",
    next_pass:
      "When the pass is complete, start `bell-labs dijkstra-watch $BELL_LABS_ID` as a background task. It ends when a lane needs you, or when its longest wait runs out, and its end starts your next pass with the reasons. Start it only as that background task. A watcher that a command starts with `&` wakes nobody, and Linus gets a `dijkstra:` event after 10 minutes.",
    watch_start: 'If no `bell-labs watch` task runs in this session, start it as a background task (section "Events").',
    watch: "`bell-labs watch` waits for a lane state that needs you, prints the pending events, and stops. Run it as a background task, so that its end starts your next turn. Then:",
    watch_again: "Start `bell-labs watch` again.",
    theo: `${THEO} Run it as a background task. If it fails, give the same task to the \`theo-de-raadt\` agent.`,
    codex: `${CODEX} Run it as a background task. If it fails, write \`needs-decision:\` with the error.`,
  },
  pi: {
    agent_tool: "the `subagent` tool",
    reviewers: AGENT_REVIEWERS,
    opsx: OPSX_SKILL_FILES.replace("{{harness}}", "Pi"),
    next_pass:
      "When the pass is complete, stop. The `bell-labs` extension runs `bell-labs dijkstra-watch`, and starts your next pass with the reasons when a lane needs you, or when the longest wait runs out.",
    watch_start: "The `bell-labs` extension runs `bell-labs watch` for you, and sends you the pending events as a message.",
    watch: "The `bell-labs` extension runs `bell-labs watch`, and sends you the pending events as a message. Then:",
    watch_again: "The extension starts the watcher again when your turn ends.",
    theo: `${THEO} Give the bash tool a timeout of 1800 seconds. If it fails, write \`needs-decision:\` with the error.`,
    codex: `${CODEX} Give the bash tool a timeout of 1800 seconds. If it fails, write \`needs-decision:\` with the error.`,
  },
  agy: {
    agent_tool: "the `invoke_subagent` tool",
    reviewers: `run each of them with \`bell-labs review agent <name> --issue <issue> --base <base>\`, ${AGY_BACKGROUND}. Run them at the same time as the other reviewers. The command runs the agent read-only on the reviewer rung of the section "Your rung" of your prompt, on the same files as Theo, and prints the report (also in \`tmp/review-<name>.md\`). It stops at 25 minutes. If it fails, write \`needs-decision:\` with the error.`,
    opsx: OPSX_SKILL_FILES.replace("{{harness}}", "agy"),
    next_pass: `When the pass is complete, run \`bell-labs dijkstra-watch $BELL_LABS_ID\` ${AGY_BACKGROUND}, and Linus gets a \`dijkstra:\` event after 10 minutes. Then end your turn. The watcher ends when a lane needs you, or when its longest wait runs out, and its end starts your next pass with the reasons.`,
    watch_start: 'If no `bell-labs watch` command runs in the background of this session, start it (section "Events").',
    watch: `\`bell-labs watch\` waits for a lane state that needs you, prints the pending events, and stops. Run it ${AGY_BACKGROUND}. Then:`,
    watch_again: "Start `bell-labs watch` again in the background, as above.",
    theo: `${THEO} Run it ${AGY_BACKGROUND}. If it fails, write \`needs-decision:\` with the error.`,
    codex: `${CODEX} Run it ${AGY_BACKGROUND}. If it fails, write \`needs-decision:\` with the error.`,
  },
};

export const renderPrompt = (text: string, harness: Harness): string =>
  text.replace(/\{\{([a-z_]+)\}\}/g, (all, key: string) => {
    const value = HARNESS_TEXT[harness][key] ?? COMMON_TEXT[key];
    if (value === undefined) throw new Error(`no ${harness} text for ${all}`);
    return value;
  });

/** The rung of a Ken goes into its prompt at the spawn. Ken passes the model of the reviewers to each of them. */
const rungSection = (choice: Choice, harness: Harness): string =>
  [
    "## Your rung",
    "",
    `Linus judged this lane \`${choice.difficulty}\`${choice.raise ? `, and raised it ${choice.raise} rung${choice.raise > 1 ? "s" : ""}` : ""}. You run on \`${choice.rung.model}\` at \`${choice.rung.effort}\`. Your reviewers \`ken-thompson-review\` and \`michael-stonebraker-review\` run on \`${choice.reviewer.model}\` at \`${choice.reviewer.effort}\`, so that the review sees what you miss. ${REVIEWER_RUNG[harness](choice.reviewer)} Stonebraker runs on your model.`,
  ].join("\n");

/** The text of the rung that tells a lane agent how its reviewers get their model. */
const REVIEWER_RUNG: Record<Harness, (reviewer: Rung) => string> = {
  claude: () => "Pass that model and that effort to each of them.",
  // The `subagent` tool of Pi ignores `thinking` at a launch, and reads the thinking from the suffix of `model`.
  pi: (reviewer) => `Pass \`model: "${rungName(reviewer)}"\` to the \`subagent\` call of each of them.`,
  // An agy subagent takes a model tier and no effort, thus the reviewers run as print runs.
  agy: () => "`bell-labs review agent` runs each of them on that rung. Give the `michael-stonebraker` agent the model `inherit`.",
};

/**
 * Writes the role prompt, the protocol, and the rung of the session into one file for that session.
 * Claude Code reads only the last `--append-system-prompt-file` of a command line, thus the parts
 * cannot be separate flags. One file per session keeps the rung of a Ken out of the prompt of another Ken.
 */
export const writeSystemPrompt = (paths: Paths, role: Role, harness: Harness, id: string, rung?: Choice, extraSections: string[] = []): string => {
  const file = join(paths.state, "prompts", `${id}-${harness}.md`);
  // A respawn of the same session id replaces the file. The atomic write keeps a reader from getting a part of it.
  const text = [
    renderRole(role, harness),
    readFileSync(PROTOCOL, "utf8").trim(),
    ...(harness === "agy" ? [AGY_SANDBOX] : []),
    ...(rung ? [rungSection(rung, harness)] : []),
    ...extraSections.filter(Boolean),
  ].join("\n\n");
  writeFileAtomic(file, `${text}\n`);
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
export const RULE_LAYERS: Record<Role, string[]> = { linus: ["craft", "conversation"], dijkstra: ["craft"], ken: ["craft"], hipp: ["craft"] };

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
  permissions?: { allow?: string[]; deny?: string[]; [key: string]: unknown };
  hooks?: Record<string, { matcher?: string; hooks: { type: string; command: string; if?: string }[] }[]>;
  [key: string]: unknown;
};

/**
 * Makes plain `claude` in the home folder start Linus: writes the Bell Labs environment,
 * the status line, the allow and deny rules, the hooks of the session settings, and a SessionStart hook into
 * `<home>/.claude/settings.json`. Each other key of that file stays. Running it again
 * changes nothing. The hook gives Linus its prompt (see `bell-labs start`).
 */
export const writeLinusSettings = (paths: Paths): string => {
  const file = join(paths.home, ".claude", "settings.json");
  const session = readJson<ClaudeSettings>(SESSION_SETTINGS, {});
  const settings = readJson<ClaudeSettings>(file, {});
  settings.env = { ...settings.env, BELL_LABS_HOME: paths.home };
  settings.statusLine = session.statusLine;
  settings.autoCompactEnabled = session.autoCompactEnabled;
  settings.claudeMdExcludes = [...new Set([...(settings.claudeMdExcludes ?? []), ...ruleExcludes("linus")])];
  settings.permissions = {
    ...settings.permissions,
    allow: [...new Set([...(settings.permissions?.allow ?? []), ...(session.permissions?.allow ?? [])])],
    deny: [...new Set([...(settings.permissions?.deny ?? []), ...(session.permissions?.deny ?? [])])],
  };
  const command = `"$HOME/.local/bin/bun" "${LIVE_BELL_LABS}/bin/bell-labs.ts" start --home "${paths.home}"`;
  const hooks = { ...session.hooks, SessionStart: [{ hooks: [{ type: "command", command }] }] };
  settings.hooks = { ...settings.hooks };
  for (const [event, groups] of Object.entries(hooks)) {
    const have = settings.hooks[event] ?? [];
    const known = new Set(have.flatMap((group) => group.hooks.map((h) => h.command)));
    settings.hooks[event] = [...have, ...groups.filter((group) => !group.hooks.some((h) => known.has(h.command)))];
  }
  writeJson(file, settings);
  return file;
};
/** The source of each rule file of the user, as `scripts/llm-capabilities.sh` builds it for agy. */
const RULE_SOURCES = join(dirname(dirname(import.meta.dir)), "llm-capabilities", "rules");

/**
 * The names of the global rule files of agy that `role` does not get. agy has no exclude flag, but a
 * workspace `.agents/rules.json` with `exclude` hides a global rule by its file name. A rendered rule
 * keeps the name of its source, without `.template`.
 */
export const agyRuleExcludes = (role: Role): string[] => {
  const skipped = ["conversation", "consent"].filter((layer) => !RULE_LAYERS[role].includes(layer));
  return readdirSync(RULE_SOURCES)
    .filter((file) => skipped.some((layer) => file.startsWith(`${layer}-`)))
    .map((file) => file.replace(/\.template\.md$/, ".md"))
    .sort();
};

/** The repository root of `folder`, else the folder: the unit of trust of Claude Code and of agy. */
const repoRoot = (folder: string): string => {
  const top = run("git", ["-C", folder, "rev-parse", "--show-toplevel"]);
  return top.ok ? top.out : realpathSync(folder);
};

/**
 * Writes `.agents/rules.json` of the workspace of an agy session, and makes git ignore it. A rules
 * file that the repo tracks stays as it is: a change would go into the commits of the lane.
 * Preserves user-owned keys and exclusions in an existing untracked file.
 */
export const writeAgyRules = (folder: string, role: Role): string[] => {
  const file = join(folder, ".agents", "rules.json");
  const top = run("git", ["-C", folder, "rev-parse", "--show-toplevel"]);
  if (top.ok && run("git", ["-C", folder, "ls-files", "--error-unmatch", file]).ok) return [`${file} is a file of the repo, thus the session keeps each rule layer of the user`];
  const raw = readJson<unknown>(file, {});
  const existing = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const prevExclude = Array.isArray(existing.exclude) ? existing.exclude.filter((item): item is string => typeof item === "string") : [];
  const managed = new Set(agyRuleExcludes("ken"));
  const userExcludes = prevExclude.filter((item) => !managed.has(item));
  writeJson(file, { ...existing, exclude: [...userExcludes, ...agyRuleExcludes(role)] });
  if (top.ok) excludeLocally(top.out, file, `/${relative(top.out, join(realpathSync(folder), ".agents", "rules.json"))}`);
  return [];
};

/**
 * The files of the status line command of `session.json`. Without them, no context file
 * updates, and no restart at 40% comes: Claude Code gives no other signal.
 */
export const statusLineWarnings = (home = homedir()): string[] => {
  const command = readJson<ClaudeSettings>(SESSION_SETTINGS, {}).statusLine as { command?: string } | undefined;
  const files = [...(command?.command ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1].replace("$HOME", home));
  return files
    .filter((file) => !existsSync(file))
    .map((file) => `${file} is missing: the status line cannot record the context use, thus no restart at 40% comes`);
};

/**
 * Without the global Bell Labs hook, no deny rule and no push guard applies to an unattended agy session
 * that runs with `--dangerously-skip-permissions`. `spawn` refuses to start when this returns an error.
 */
export const agyGuardError = (home = homedir()): string | undefined => {
  const hooks = join(home, ".gemini", "config", "hooks.json");
  return existsSync(hooks) && readFileSync(hooks, "utf8").includes(" agy-hook")
    ? undefined
    : `${hooks} does not run bell-labs agy-hook: refusing to start an unattended agy session with no deny rules or push guard. Run scripts/llm-capabilities.sh`;
};

/** Status line warning for agy: kept separate from the fatal guard check, matching Claude Code. */
export const agyStatusLineWarnings = (home = homedir()): string[] => {
  const settings = join(home, ".gemini", "antigravity-cli", "settings.json");
  return existsSync(settings) && readFileSync(settings, "utf8").includes("bell-labs/bin/statusline.ts")
    ? []
    : [`${settings} has no Bell Labs status line: the session cannot record the context use, thus no restart at 40% comes. Run scripts/llm-capabilities.sh`];
};

/** Combined agy setup warnings shown to interactive Linus on start. */
export const agyWarnings = (home = homedir()): string[] => {
  const guard = agyGuardError(home);
  return [...(guard ? [guard] : []), ...agyStatusLineWarnings(home)];
};

export const muxSession = (paths: Paths): string => `bell-labs-${basename(paths.home).replace(/[^A-Za-z0-9_-]/g, "-")}`;

export const sessionEnv = (paths: Paths, role: Role, id: string): Record<string, string> => ({
  BELL_LABS_ROLE: role,
  BELL_LABS_HOME: paths.home,
  BELL_LABS_ID: id,
});

/** A Ken takes a difficulty, and its profile resolves the rung. A Dijkstra runs on the `dijkstra` rung of its profile. */
export type AgentArgs = { role: Role; id: string; profile?: string; difficulty?: Difficulty; raise?: number; prompt?: string; replace?: boolean };

/** What the command line of a harness gets: the session, and the rung that it runs on. */
export type LaunchArgs = Pick<AgentArgs, "role" | "id" | "prompt"> & Rung;

/** The color of the prompt bar of each spawned role in Claude Code. Linus keeps the color of Claude. */
export const ROLE_COLORS: Record<SpawnedRole, string> = { dijkstra: "purple", ken: "green", hipp: "yellow" };

/** The line that Claude Code prints when it runs the `/color` command of its launch input. */
const COLOR_SET = "Session color set to";

/**
 * Claude Code has no setting for the color of a session, only the `/color` command. Thus the
 * launch input is `/color`, and `spawn` types the prompt in after it. `--disallowedTools` takes
 * each later word as a tool name, thus the launch input comes after `--`.
 */
export const claudeArgs = (a: LaunchArgs, systemPrompt: string): string[] => [
  "--settings", SESSION_SETTINGS,
  "--permission-mode", "auto",
  "--name", a.id,
  "--append-system-prompt-file", systemPrompt,
  ...(a.role === "dijkstra" ? ["--disallowedTools", "Agent"] : []),
  "--model", a.model,
  "--effort", a.effort,
  ...(a.role === "linus" ? [] : ["--", `/color ${ROLE_COLORS[a.role]}`]),
];

/** The name of the agy agent of a session: agy finds an agent by name in one folder for all homes. */
export const agyAgentName = (paths: Paths, id: string): string => `bl-${basename(paths.home)}-${id}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");

/**
 * The tools of an agy session. agy gives an agent with no `tools` list only a small read-only set, and a
 * tool name that agy does not know can make the agent hang, thus the list is explicit and fixed.
 * `ask_question` is omitted: nobody answers an interactive TUI prompt in a headless Bell Labs pane.
 */
const AGY_TOOLS = ["read_file", "write_file", "edit_file", "run_command", "manage_task", "search_web", "update_steps", "define_subagent", "invoke_subagent", "manage_subagents", "send_message", "schedule"];
/** A Dijkstra repairs nothing itself, thus it starts no subagent. */
const NO_SUBAGENTS = new Set(["define_subagent", "invoke_subagent"]);

/**
 * The custom main agent of an agy session. Its body becomes the system prompt of agy, which keeps its own
 * sections after it. A SessionStart message would come after the first user message, with a cap of about 49 KB.
 */
export const agyMainAgent = (name: string, role: SpawnedRole, prompt: string): string =>
  [
    "---",
    `name: ${name}`,
    `description: The Bell Labs ${role} session ${name}.`,
    "mainAgent: true",
    "subagent: false",
    "tools:",
    ...AGY_TOOLS.filter((tool) => role !== "dijkstra" || !NO_SUBAGENTS.has(tool)).map((tool) => `  - ${tool}`),
    "---",
    prompt.trimEnd(),
    "",
  ].join("\n");

/**
 * Nobody answers a permission prompt in a Bell Labs pane, thus agy approves each tool, and the global
 * Bell Labs hook of agy (`agy-hook`) denies what the deny rules name. A Ken writes its status outside its
 * clone, thus the state folder is a part of the workspace, where the sandbox lets the shell write. `--settings`
 * holds for this session only: it trusts the workspace, turns off artifact review and user `ask` rules that
 * would pause an unattended pane, allows non-workspace file access, and changes no file of the user.
 */
export const agyArgs = (a: LaunchArgs, agent: string, trusted: string[], state?: string): string[] => [
  "--agent", agent,
  "--model", a.model,
  "--effort", a.effort,
  "--dangerously-skip-permissions",
  ...(state ? ["--add-dir", state] : []),
  "--settings", JSON.stringify({ trustedWorkspaces: trusted, artifactReviewPolicy: "always-proceed", allowNonWorkspaceAccess: true, permissions: { ask: [] } }),
  ...(a.prompt ? ["-i", a.prompt] : []),
];

const agyAgentFile = (paths: Paths, id: string, opts: SessionOpts): string => join(opts.agyAgents, `${agyAgentName(paths, id)}.md`);

/** The `bell-labs` Pi extension gives the deny rules and the status line that `--settings` gives Claude Code. */
export const piArgs = (a: LaunchArgs, systemPrompt: string): string[] => [
  "--append-system-prompt", systemPrompt,
  "--name", a.id,
  ...(a.role === "dijkstra" ? ["--exclude-tools", "subagent"] : []),
  "--model", a.model,
  "--thinking", a.effort,
  ...(a.prompt ? ["--", a.prompt] : []),
];

/**
 * Nobody answers a confirmation in a Bell Labs pane, thus the Pi permission gate denies
 * instead of asking. A Ken works in its clone and writes its status into the state folder.
 * agy has no switch to turn auto-compaction off, and its ~512K default ceiling sits too close
 * to Bell Labs' 40% (~419K) restart mark, so push compaction to 90% so the restart comes first.
 */
const harnessEnv = (paths: Paths, harness: Harness): Record<string, string> =>
  harness === "pi"
    ? { PI_GATE_MODE: "unattended", PI_GATE_WRITE_ROOTS: paths.state }
    : harness === "agy"
      ? { AGY_CLI_AUTO_COMPACT_OVERRIDE: "90%" }
      : {};

const clearSessionTrace = (paths: Paths, id: string): void => {
  rmSync(join(paths.state, "context", id), { force: true });
  rmSync(join(paths.state, "transcript", id), { force: true });
};

export const muxOf = (kind: MuxKind, opts: SessionOpts): Mux => (kind === "rex" ? rexMux(opts.rex) : tmuxMux(opts.tmux));

/** The state of the pane of each record, by target. A pane that is gone is missing from the map. */
export const paneStates = (records: SessionRecord[], opts: SessionOpts): Map<string, { dead: boolean }> => {
  const panes = new Map<string, { dead: boolean }>();
  for (const kind of ["tmux", "rex"] as const) {
    const targets = records.filter((r) => r.mux === kind).map((r) => r.target);
    if (targets.length > 0) for (const [target, pane] of muxOf(kind, opts).looks(targets)) panes.set(target, pane);
  }
  return panes;
};

export const paneState = (record: Pick<SessionRecord, "mux" | "target">, opts: SessionOpts): PaneLook => muxOf(record.mux, opts).look(record.target);

/**
 * Marks the repository root of `folder` as trusted, as the trust dialog does. Claude Code asks
 * again for each git repository, also under a trusted parent, thus each clone needs its own entry.
 * The permissions docs give `projects["<root>"].hasTrustDialogAccepted` as the way to trust a
 * folder by hand. A running Claude Code also writes this file, thus a write at the same moment
 * can drop the entry, and the dialog then comes one time.
 */
export const trustFolder = (folder: string, configFile: string): void => {
  const root = repoRoot(folder);
  const config = readJson<{ projects?: Record<string, Record<string, unknown>> }>(configFile, {});
  if (config.projects?.[root]?.hasTrustDialogAccepted === true) return;
  config.projects = { ...config.projects, [root]: { ...config.projects?.[root], hasTrustDialogAccepted: true } };
  writeFileAtomic(configFile, `${JSON.stringify(config, null, 2)}\n`, 0o600);
};

export type Spawned = SessionRecord & { running: boolean; detail: string; warnings: string[] };

/**
 * Starts a Claude Code or a Pi session in a window of tmux or Rex, and counts it only when the
 * pane runs the agent. A window whose agent does not start is removed, and its last
 * output comes back in `detail`.
 */
export const spawn = (paths: Paths, a: AgentArgs & { cwd: string }, opts: SessionOpts = DEFAULT_SESSION_OPTS): Spawned => {
  if (a.role === "linus") throw new Error("Linus runs in the terminal of the user. Run claude, pi, or agy in the home folder");
  if (isHalted(paths)) throw new Error("Bell Labs is halted. Run bell-labs resume first");
  const profile = profileFor(loadModels(paths, opts.rungs), paths, a.profile);
  const harness = profile.harness;
  if (a.role === "dijkstra" && (a.difficulty !== undefined || a.raise)) throw new Error(`spawn ${a.id} takes no --difficulty and no --raise: a Dijkstra runs on the dijkstra rung of its profile`);
  if (isLaneRole(a.role) && a.difficulty === undefined) throw new Error(`spawn ${a.id} takes --difficulty <${DIFFICULTIES.join("|")}>`);
  const choice = isLaneRole(a.role) && a.difficulty ? chooseRung(profile, a.difficulty, a.raise ?? 0) : undefined;
  const { model, effort } = choice?.rung ?? profile.dijkstra;
  if (harness === "agy") {
    const guard = opts.agyGuardError();
    if (guard) throw new Error(guard);
  }
  const extraSections: string[] = [];
  if (isLaneRole(a.role)) {
    const laneGoal = resolveLaneGoal(paths, a.id);
    const vision = goalVisionPrompt(laneGoal);
    if (vision) extraSections.push(vision);
    const clones = readJson<{ clones: { repo: string; path: string }[] }>(join(paths.state, "clones.json"), { clones: [] }).clones;
    const realCwd = existsSync(a.cwd) ? realpathSync(a.cwd) : a.cwd;
    const clone = clones.find((c) => existsSync(c.path) && realpathSync(c.path) === realCwd);
    if (clone) {
      if (harness === "claude") reindexMemory(sharedMemoryDir(paths, clone.repo));
      else extraSections.push(repoMemoryPromptSection(paths, clone.repo));
    }
  }
  const session = muxSession(paths);
  const kind = opts.current();
  const mux = muxOf(kind, opts);
  const known = registeredSessions(paths).find((s) => s.id === a.id);
  if (a.replace && known) teardown(paths, a.id, opts);
  else if (known && paneState(known, opts).exists) throw new Error(`${a.id} already runs in window ${known.target}`);
  const names = mux.windowNames(session);
  if (names?.includes(a.id)) throw new Error(`a window named ${a.id} already exists in ${session}. Close it or use another id`);
  clearSessionTrace(paths, a.id);
  const env = { ...sessionEnv(paths, a.role, a.id), ...harnessEnv(paths, harness) };
  const systemPrompt = writeSystemPrompt(paths, a.role, harness, a.id, isLaneRole(a.role) ? choice : undefined, extraSections);
  if (harness === "claude") trustFolder(a.cwd, opts.claudeConfig);
  // The Pi extension records the context use itself.
  const warnings = harness === "claude" ? opts.statusLineWarnings() : harness === "agy" ? opts.agyWarnings() : [];
  const launch: LaunchArgs = { role: a.role, id: a.id, prompt: a.prompt, model, effort };
  const role: SpawnedRole = a.role;
  let workDir = a.cwd;
  let args: string[];
  if (harness === "agy") {
    const agent = agyAgentName(paths, a.id);
    writeFileAtomic(agyAgentFile(paths, a.id, opts), agyMainAgent(agent, role, readFileSync(systemPrompt, "utf8")));
    // A Dijkstra spawned in the home runs in `.bell-labs/` so its `.agents/rules.json` excludes
    // `conversation-*` rules without touching the home rules file that Linus uses.
    const dijkstraInHome = role === "dijkstra" && realpathSync(a.cwd) === realpathSync(paths.home);
    if (dijkstraInHome) {
      workDir = paths.state;
      mkdirSync(workDir, { recursive: true });
    }
    warnings.push(...writeAgyRules(workDir, role));
    const extraState = dijkstraInHome ? undefined : paths.state;
    const trusted = [...new Set([workDir, repoRoot(workDir), ...(extraState ? [extraState] : [paths.home])])];
    args = agyArgs(launch, agent, trusted, extraState);
  } else args = harness === "pi" ? piArgs(launch, systemPrompt) : claudeArgs(launch, systemPrompt);
  const made = mux.open(session, names !== undefined, { name: a.id, cwd: workDir, env, command: [opts.programs[harness], ...args] });
  if (!made.ok) throw new Error(`${kind} could not start ${a.id}: ${made.err}`);
  const target = made.out;

  const record: SessionRecord = {
    id: a.id, role, profile: profile.name, harness, mux: kind, target, cwd: workDir, spawnedAt: new Date().toISOString(), model, effort,
    ...(choice ? { difficulty: choice.difficulty, raise: choice.raise, reviewer: rungName(choice.reviewer) } : {}),
  };
  for (let waited = 0; waited <= opts.spawnTimeoutMs; waited += 250) {
    const pane = mux.look(target);
    if (pane.exists && !pane.dead && opts.isAgent(harness, pane.command)) {
      update<SessionRegistry>(registryFile(paths), { sessions: [] }, (reg) => {
        reg.sessions = [...reg.sessions.filter((s) => s.id !== a.id), record];
      });
      if (harness === "claude" && a.prompt) {
        if (!waitForColor(mux, target, opts)) warnings.push(`${a.id} did not confirm its color within ${opts.spawnTimeoutMs} ms, thus the prompt went in without it`);
        const typed = mux.paste(target, a.prompt, opts.sleep);
        if (!typed.ok) warnings.push(`${kind} could not type the prompt into ${a.id}: ${typed.err}`);
      }
      return { ...record, running: true, detail: `runs ${pane.command} on ${rungName({ model, effort })}`, warnings };
    }
    if (!pane.exists || pane.dead) break;
    opts.sleep(250);
  }
  const output = mux.capture(target, 30).out;
  mux.close(target);
  if (harness === "agy") rmSync(agyAgentFile(paths, a.id, opts), { force: true });
  return { ...record, running: false, detail: output || `the pane did not start ${harness}`, warnings };
};

/** Claude Code takes input only after it ran its launch input, thus a prompt typed earlier can be lost. */
const waitForColor = (mux: Mux, target: string, opts: SessionOpts): boolean => {
  for (let waited = 0; waited <= opts.spawnTimeoutMs; waited += 250) {
    if (mux.capture(target, 50).out.includes(COLOR_SET)) return true;
    opts.sleep(250);
  }
  return false;
};

const find = (paths: Paths, id: string): SessionRecord => {
  const record = registeredSessions(paths).find((s) => s.id === id);
  if (!record) throw new Error(`no session named ${id}`);
  return record;
};

const agyUserInputCount = (paths: Paths, id: string): number | undefined => {
  const record = join(paths.state, "transcript", id);
  if (!existsSync(record)) return undefined;
  const file = readFileSync(record, "utf8").trim();
  if (!file || !existsSync(file)) return undefined;
  return (readFileSync(file, "utf8").match(/"type"\s*:\s*"USER_INPUT"/g) ?? []).length;
};

/** Types a message into the pane of a Dijkstra or a Ken, as a bracketed paste, then presses Enter. */
export const steer = (paths: Paths, id: string, message: string, opts: SessionOpts = DEFAULT_SESSION_OPTS): void => {
  const record = find(paths, id);
  const pane = paneState(record, opts);
  if (!pane.exists || pane.dead) throw new Error(`${id} does not run. Spawn it again from its files`);
  const mux = muxOf(record.mux, opts);
  const before = record.harness === "agy" ? agyUserInputCount(paths, id) : undefined;
  const pasted = mux.paste(record.target, message, opts.sleep);
  if (!pasted.ok) throw new Error(`${record.mux} could not type into ${id}: ${pasted.err}`);
  if (before === undefined) return;
  // agy can drop the Enter after a bracketed paste, leaving the draft in the prompt box.
  // Confirm a new USER_INPUT step appeared in the transcript, and send one retry Enter if not.
  const arrived = () => (agyUserInputCount(paths, id) ?? before) > before;
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let waited = 0; waited < 750; waited += 250) {
      if (arrived()) return;
      opts.sleep(250);
    }
    if (arrived()) return;
    if (attempt === 0) mux.enter(record.target);
  }
};

export const peek = (paths: Paths, id: string, lines = 80, opts: SessionOpts = DEFAULT_SESSION_OPTS): string => {
  const record = find(paths, id);
  const r = muxOf(record.mux, opts).capture(record.target, lines);
  if (!r.ok) throw new Error(`${record.mux} could not capture ${id}: ${r.err}`);
  return r.out;
};

export const teardown = (paths: Paths, id: string, opts: SessionOpts = DEFAULT_SESSION_OPTS): void => {
  const record = find(paths, id);
  muxOf(record.mux, opts).close(record.target);
  update<SessionRegistry>(registryFile(paths), { sessions: [] }, (reg) => {
    reg.sessions = reg.sessions.filter((s) => s.id !== id);
  });
  rmSync(join(paths.state, "prompts", `${id}-${record.harness}.md`), { force: true });
  if (record.harness === "agy") rmSync(agyAgentFile(paths, id, opts), { force: true });
  clearSessionTrace(paths, id);
  if (isLaneRole(record.role)) appendOutcome(paths, record);
};

const OUTCOMES_HEADER = "| Date | Lane | Profile | Difficulty | Raise | Rung | Reviewer | Review rounds | Status |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n";

/** The text of one cell of a Markdown table: a pipe or a new line in it would end the cell. */
const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

/**
 * Each Ken that stops adds a row to `outcomes.md`: the rung that it ran on, the rounds of its review,
 * and its last status. The registry forgets the session at the teardown, and these rows are the data
 * for a later calibration of the anchors of the ladder.
 */
const appendOutcome = (paths: Paths, record: SessionRecord): void => {
  const lane = join(paths.state, "lanes", record.id);
  const text = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8") : "");
  const rounds = /Review rounds: (\d+), failed: (\d+)/.exec(text(join(lane, "report.md")))?.[0] ?? "-";
  const row = `| ${new Date().toISOString()} | ${record.id} | ${record.profile} | ${record.difficulty ?? "-"} | ${record.raise ?? 0} | ${rungName(record)} | ${record.reviewer ?? "-"} | ${rounds} | ${cell(text(join(lane, "status")).trim() || "-")} |`;
  const file = join(paths.state, "outcomes.md");
  try {
    // The exclusive create lets only the first teardown of two that run at the same moment write the header, so that the second does not cut the row of the first.
    writeFileSync(file, `# Outcomes\n\n${OUTCOMES_HEADER}`, { flag: "wx" });
  } catch (error) {
    // A failed exclusive create is a file error of Node, which carries `code`.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  appendFileSync(file, `${row}\n`);
};

export const sessionsMarkdown = (paths: Paths, opts: SessionOpts = DEFAULT_SESSION_OPTS): string => {
  const rows = registeredSessions(paths).map((s) => {
    const pane = paneState(s, opts);
    const state = !pane.exists ? "gone" : pane.dead ? "dead" : opts.isAgent(s.harness, pane.command) ? "runs" : `runs ${pane.command}, not ${s.harness}`;
    return `| ${s.id} | ${s.role} | ${s.profile} | ${s.harness} | ${state} | ${rungName(s)} | ${s.cwd} | ${s.spawnedAt} |`;
  });
  return ["| Session | Role | Profile | Harness | State | Rung | Folder | Started |", "| --- | --- | --- | --- | --- | --- | --- | --- |", ...rows].join("\n");
};

/** While this file exists, `spawn` refuses, and Dijkstra takes no action. */
export const haltFile = (paths: Paths): string => join(paths.state, "halt");
export const isHalted = (paths: Paths): boolean => existsSync(haltFile(paths));

const LANE_HALT = "Bell Labs halts. Finish the step that runs now, write your handover into the report, set the status to `parked: halted by the user`, and stop.";
const HALT_MESSAGE: Record<SpawnedRole, string> = {
  ken: LANE_HALT,
  hipp: LANE_HALT,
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
    muxOf(s.mux, opts).close(s.target);
    rmSync(join(paths.state, "prompts", `${s.id}-${s.harness}.md`), { force: true });
    if (s.harness === "agy") rmSync(agyAgentFile(paths, s.id, opts), { force: true });
    clearSessionTrace(paths, s.id);
    return s.id;
  });
  writeJson(registryFile(paths), { sessions: [] });
  return { killed };
};

export type WrapOpts = { pollMs: number; timeoutMs: number; sleep: (ms: number) => void };
export const DEFAULT_WRAP_OPTS: WrapOpts = { pollMs: 2000, timeoutMs: 5 * 60_000, sleep: (ms) => Bun.sleepSync(ms) };

const PARKED = ["parked:", "done:"];
const laneStatus = (paths: Paths, id: string): string => {
  const file = join(paths.state, "lanes", id, "status");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n")[0].trim() : "";
};

/**
 * Ends the day: halts, waits until each Ken parks, then closes each Ken and Dijkstra. A Ken that does not park in
 * time stays open, and so does each Dijkstra, so that the lane keeps its supervisor. The halt file stays.
 */
export const wrap = (paths: Paths, wrapOpts: WrapOpts = DEFAULT_WRAP_OPTS, opts: SessionOpts = DEFAULT_SESSION_OPTS): { closed: string[]; open: string[] } => {
  halt(paths, opts);
  const unparked = () =>
    registeredSessions(paths)
      .filter((s) => isLaneRole(s.role) && !PARKED.some((p) => laneStatus(paths, s.id).startsWith(p)))
      .map((s) => s.id);
  for (let waited = 0; unparked().length > 0 && waited < wrapOpts.timeoutMs; waited += wrapOpts.pollMs) wrapOpts.sleep(wrapOpts.pollMs);
  const open = unparked();
  const closed = registeredSessions(paths)
    .filter((s) => !open.includes(s.id) && (isLaneRole(s.role) || open.length === 0))
    .map((s) => s.id);
  for (const id of closed) teardown(paths, id, opts);
  return { closed, open };
};

/** The nearest ancestor of `pid` that runs `claude`, `pi`, or `agy`: the harness of the session whose tool runs this process. Pi sets the title of its process to `pi`. */
export const harnessAncestor = (pid: number, ps: (pid: number) => { ppid: number; args: string } | undefined): number | undefined => {
  for (let at = ps(pid); at && at.ppid > 1; ) {
    const parent = ps(at.ppid);
    if (parent && ["claude", "pi", "agy"].includes(basename(parent.args.trim().split(/\s+/)[0] ?? ""))) return at.ppid;
    at = parent;
  }
  return undefined;
};

export const psRow = (pid: number): { ppid: number; args: string } | undefined => {
  const r = run("ps", ["-o", "ppid=,args=", "-p", String(pid)]);
  const m = /^\s*(\d+)\s+(.*)$/.exec(r.out);
  return r.ok && m ? { ppid: Number(m[1]), args: m[2] } : undefined;
};

export const resume = (paths: Paths): { resumed: boolean } => {
  const halted = isHalted(paths);
  rmSync(haltFile(paths), { force: true });
  return { resumed: halted };
};
