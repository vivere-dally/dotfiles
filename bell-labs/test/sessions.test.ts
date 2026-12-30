import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { diskUse, measureNext } from "../lib/clone-size.ts";
import { ack, dijkstraWatch, keepAwake, pending, scan, watch } from "../lib/events.ts";
import { DIFFICULTIES, recordLinus } from "../lib/rungs.ts";
import { agyArgs, agyMainAgent, agyRuleExcludes, claudeArgs, DEFAULT_SESSION_OPTS, haltFile, harnessAncestor, isHalted, kill, paneState, peek, resume, piArgs, SESSION_SETTINGS, type SessionOpts, statusLineWarnings, sessionsMarkdown, spawn, steer, teardown, wrap, writeLinusSettings, writeSystemPrompt, registeredSessions } from "../lib/sessions.ts";
import { init, pathsFor, type Paths, run } from "../lib/state.ts";

// Most tests here start bun, tmux, or a shell several times. While live lanes load the machine, each start can take more than a second.
setDefaultTimeout(20_000);

const socket = `bell-labs-test-${process.pid}`;
const tmux: SessionOpts["tmux"] = (args, input) => run("tmux", ["-L", socket, "-f", "/dev/null", ...args], undefined, input);

afterAll(() => {
  run("tmux", ["-L", socket, "kill-server"]);
});

let paths: Paths;
let bin: string;

const fakeClaude = (name: string, body: string): string => {
  const file = join(bin, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

const opts = (program: string, isAgent: (cmd: string) => boolean): SessionOpts => ({
  ...DEFAULT_SESSION_OPTS,
  tmux,
  current: () => "tmux",
  claudeConfig: join(paths.home, "claude.json"),
  programs: { claude: program, pi: program, agy: program },
  isAgent: (_harness, cmd) => isAgent(cmd),
  spawnTimeoutMs: 3000,
  agyAgents: join(paths.home, "agy-agents"),
  agyGuardError: () => undefined,
  agyWarnings: () => [],
});

beforeEach(() => {
  run("tmux", ["-L", socket, "kill-server"]);
  const root = mkdtempSync(join(tmpdir(), "bell-labs-sessions-"));
  mkdirSync(join(root, "work"));
  paths = pathsFor(join(root, "work"), join(root, "machine"));
  init(paths);
  bin = join(root, "bin");
  mkdirSync(bin);
});

describe("claude arguments", () => {
  test("a Ken keeps the system prompt of Claude Code and gets its own prompt added, with the session settings, in auto mode", () => {
    const args = claudeArgs({ role: "ken", id: "api-264", model: "opus", effort: "high", prompt: "Read your brief" }, "/state/prompts/ken.md");
    expect(args).not.toContain("--agent");
    expect(args[1]).toEndWith("bell-labs/settings/session.json");
    expect(args).toContain("auto");
    expect(args[args.indexOf("--append-system-prompt-file") + 1]).toBe("/state/prompts/ken.md");
    expect(args).not.toContain("--disallowedTools");
    expect(args.slice(-6)).toEqual(["--model", "opus", "--effort", "high", "--", "/color green"]);
    expect(args).not.toContain("Read your brief");
  });

  test("a Dijkstra gets no Agent tool, and the tool list does not take the prompt", () => {
    const args = claudeArgs({ role: "dijkstra", id: "dijkstra-1", model: "sonnet", effort: "high", prompt: "Start your pass" }, "/state/prompts/dijkstra.md");
    expect(args.slice(args.indexOf("--disallowedTools"))).toEqual(["--disallowedTools", "Agent", "--model", "sonnet", "--effort", "high", "--", "/color purple"]);
  });

  test("a Pi Ken gets its prompt added to the prompt of Pi, its thinking level, and the prompt after --", () => {
    const args = piArgs({ role: "ken", id: "api-264", model: "zai/glm-5.3", effort: "high", prompt: "Read your brief" }, "/state/prompts/ken-pi.md");
    expect(args).toEqual(["--append-system-prompt", "/state/prompts/ken-pi.md", "--name", "api-264", "--model", "zai/glm-5.3", "--thinking", "high", "--", "Read your brief"]);
    expect(piArgs({ role: "dijkstra", id: "dijkstra-1", model: "zai/glm-5.3", effort: "high" }, "/p")).toContain("--exclude-tools");
  });

  test("the system prompt file holds the role prompt, then the protocol", () => {
    const text = readFileSync(writeSystemPrompt(paths, "ken", "claude", "api-264"), "utf8");
    expect(text).toStartWith("# Ken Thompson\n");
    expect(text.indexOf("# Bell Labs protocol")).toBeGreaterThan(text.indexOf("## The lane"));
    expect(text).toContain("Run an agent with the Agent tool.");
    expect(readFileSync(writeSystemPrompt(paths, "ken", "pi", "api-264"), "utf8")).toContain("`.claude/skills/openspec-explore/`");
    expect(text.indexOf("## Your build")).toBeLessThan(text.indexOf("## The lane"));
    expect(text).toContain("Read `$HOME/dotfiles/bell-labs/docs/testing-philosophy.md` before your first test.");
    expect(text).not.toContain("richard-hipp");
    const hipp = readFileSync(writeSystemPrompt(paths, "hipp", "claude", "api-pass"), "utf8");
    expect(hipp).toStartWith("# D. Richard Hipp\n");
    expect(hipp.indexOf("## The lane")).toBeGreaterThan(hipp.indexOf("## Your build"));
    expect(hipp).not.toContain("# Ken Thompson");
    const pi = readFileSync(writeSystemPrompt(paths, "dijkstra", "pi", "dijkstra-1"), "utf8");
    expect(pi).toStartWith("# Edsger W. Dijkstra\n");
    expect(pi).toContain("The `bell-labs` extension runs `bell-labs dijkstra-watch`");
  });

  test("a new system prompt file replaces the old file whole, so a session that reads it at its start never gets a part", () => {
    const file = writeSystemPrompt(paths, "ken", "claude", "api-264");
    writeFileSync(file, "old prompt\n");
    const fd = openSync(file, "r");
    try {
      writeSystemPrompt(paths, "ken", "claude", "api-264");
      expect(readFileSync(fd, "utf8")).toBe("old prompt\n");
    } finally {
      closeSync(fd);
    }
    expect(readFileSync(file, "utf8")).toStartWith("# Ken Thompson\n");
  });

  test("each session starts with auto-compaction off, so that the restart at 40% comes first", () => {
    expect(JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")).autoCompactEnabled).toBe(false);
    writeLinusSettings(paths);
    expect(JSON.parse(readFileSync(join(paths.home, ".claude", "settings.json"), "utf8")).autoCompactEnabled).toBe(false);
  });
});

describe("the status line", () => {
  test("a missing file of the status line command is a warning", () => {
    const home = join(paths.home, "user");
    const warnings = statusLineWarnings(home);
    expect(warnings).toEqual([
      `${home}/.local/bin/bun is missing: the status line cannot record the context use, thus no restart at 40% comes`,
      `${home}/dotfiles/bell-labs/bin/statusline.ts is missing: the status line cannot record the context use, thus no restart at 40% comes`,
    ]);
    for (const file of [join(home, ".local", "bin", "bun"), join(home, "dotfiles", "bell-labs", "bin", "statusline.ts")]) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "");
    }
    expect(statusLineWarnings(home)).toEqual([]);
  });
});

describe("Linus settings", () => {
  const settingsFile = () => join(paths.home, ".claude", "settings.json");

  test("plain claude in the home folder starts Linus, through the start hook and not an agent", () => {
    writeLinusSettings(paths);
    const settings = JSON.parse(readFileSync(settingsFile(), "utf8"));
    expect(settings.agent).toBeUndefined();
    // A Dijkstra starts in the home folder and loads this file, whose env wins over the env of its pane. A role or an id here would make it Linus.
    expect(settings.env).toEqual({ BELL_LABS_HOME: paths.home });
    expect(settings.statusLine.command).toContain("bell-labs/bin/statusline.ts");
    expect(settings.permissions.deny).toContain("Bash(gh pr merge *--admin*)");
    expect(settings.hooks.SessionStart[0].hooks[0].command).toContain(`bell-labs.ts" start --home "${paths.home}"`);
  });

  test("the keys of the user stay, and a second run changes nothing", () => {
    mkdirSync(join(paths.home, ".claude"), { recursive: true });
    writeFileSync(
      settingsFile(),
      JSON.stringify({ model: "opus", permissions: { allow: ["Bash(ls *)"], deny: ["Read(./.env)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "x" }] }] } }),
    );
    writeLinusSettings(paths);
    const once = readFileSync(settingsFile(), "utf8");
    writeLinusSettings(paths);
    expect(readFileSync(settingsFile(), "utf8")).toBe(once);
    const settings = JSON.parse(once);
    expect(settings.model).toBe("opus");
    expect(settings.permissions.allow[0]).toBe("Bash(ls *)");
    expect(settings.permissions.allow).toContain("Bash(bell-labs watch *)");
    expect(settings.permissions.deny[0]).toBe("Read(./.env)");
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.SessionStart).toHaveLength(1);
  });

  test("init also makes plain agy in the home folder skip the consent rules, as for Claude Code", () => {
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "bell-labs.ts"), "init", "--home", paths.home], {
      env: { ...process.env, BELL_LABS_HOME: "", HOME: dirname(paths.home) },
    });
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(join(paths.home, ".agents", "rules.json"), "utf8"))).toEqual({ exclude: agyRuleExcludes("linus") });
  });

  test("the start text stays under Claude's 10 KB cap with prompt and protocol read paths, and inlines both on Pi", () => {
    const env = { ...process.env, BELL_LABS_HOME: "", HOME: dirname(paths.home) };
    const script = join(import.meta.dir, "..", "bin", "bell-labs.ts");
    // The machine folder comes from HOME, thus HOME stays in the temporary folder of the test.
    const claude = Bun.spawnSync(["bun", script, "start", "--home", paths.home], { env });
    const claudeText = claude.stdout.toString();
    expect(claude.exitCode).toBe(0);
    expect(claudeText.length).toBeLessThanOrEqual(9_500);
    expect(claudeText).toContain("linus-claude.md");
    expect(claudeText).toContain("protocol.md");
    expect(readFileSync(join(paths.state, "prompts", "linus-claude.md"), "utf8")).toContain("# Linus Torvalds\n");

    const pi = Bun.spawnSync(["bun", script, "start", "--home", paths.home, "--harness", "pi"], { env });
    const piText = pi.stdout.toString();
    expect(pi.exitCode).toBe(0);
    expect(piText).toContain("# Linus Torvalds\n");
    expect(piText.indexOf("# Bell Labs protocol")).toBeGreaterThan(piText.indexOf("# Linus Torvalds"));
  });
});

describe("spawn", () => {
  test("the pane runs claude with the combined prompt file of the role", () => {
    const claude = fakeClaude("claude-args", 'echo "ARGS $*"; exec sleep 300');
    const o = opts(claude, (cmd) => cmd === "sleep");
    spawn(paths, { role: "ken", id: "api-502", difficulty: "medium", cwd: bin }, o);
    expect(peek(paths, "api-502", 20, o)).toContain(`--append-system-prompt-file ${join(paths.state, "prompts", "api-502-claude.md")}`);
  });

  test("a Pi pane runs pi with the Pi prompt file, and the permission gate denies instead of asking, except in the state folder", () => {
    const pi = fakeClaude("pi-args", 'echo "ARGS $* GATE=$PI_GATE_MODE ROOTS=$PI_GATE_WRITE_ROOTS"; exec sleep 300');
    const o: SessionOpts = { ...opts(pi, (cmd) => cmd === "sleep"), programs: { claude: "false", pi } };
    const got = spawn(paths, { role: "ken", id: "api-503", profile: "glm", difficulty: "easy", cwd: bin }, o);
    expect(got).toMatchObject({ running: true, harness: "pi" });
    const out = peek(paths, "api-503", 20, o);
    expect(out).toContain(`--append-system-prompt ${join(paths.state, "prompts", "api-503-pi.md")}`);
    expect(out).toContain(`GATE=unattended ROOTS=${paths.state}`);
  });

  test("a Claude Code session starts in a trusted folder: spawn trusts the repository root of the folder, and keeps each other key", () => {
    const repo = join(bin, "clone-1");
    mkdirSync(join(repo, "src"), { recursive: true });
    run("git", ["init", "-q", repo]);
    const config = join(paths.home, "claude.json");
    writeFileSync(config, JSON.stringify({ theme: "dark", projects: { "/other": { hasTrustDialogAccepted: false, allowedTools: [] } } }));
    const claude = fakeClaude("claude-trust", "exec sleep 300");
    spawn(paths, { role: "ken", id: "api-505", difficulty: "medium", cwd: join(repo, "src") }, opts(claude, (cmd) => cmd === "sleep"));
    const saved = JSON.parse(readFileSync(config, "utf8"));
    expect(saved.projects[realpathSync(repo)]).toEqual({ hasTrustDialogAccepted: true });
    expect(saved.projects["/other"]).toEqual({ hasTrustDialogAccepted: false, allowedTools: [] });
    expect(saved.theme).toBe("dark");
  });

  test("a Pi session leaves the trust of Claude Code as it is", () => {
    const config = join(paths.home, "claude.json");
    const pi = fakeClaude("pi-trust", "exec sleep 300");
    spawn(paths, { role: "ken", id: "api-506", profile: "glm", difficulty: "easy", cwd: bin }, { ...opts(pi, (cmd) => cmd === "sleep"), programs: { claude: "false", pi } });
    expect(existsSync(config)).toBe(false);
  });

  test("a Claude Code pane gets the color of its role first, then its prompt as the first message", () => {
    // Claude Code prints this line when it runs the /color command of its launch input.
    const claude = fakeClaude("claude-color", 'for last; do :; done; echo "Session color set to: ${last#/color }"; exec cat');
    const o = opts(claude, (cmd) => cmd === "cat");
    expect(spawn(paths, { role: "ken", id: "api-504", difficulty: "medium", cwd: bin, prompt: "Read your brief" }, o)).toMatchObject({ running: true, warnings: [] });
    Bun.sleepSync(300);
    const out = peek(paths, "api-504", 20, o);
    expect(out).toContain("Session color set to: green");
    expect(out.indexOf("Read your brief")).toBeGreaterThan(out.indexOf("Session color set to"));
  });

  test("a prompt still goes in when the color line does not come, with a warning", () => {
    const claude = fakeClaude("claude-nocolor", "exec cat");
    const o = { ...opts(claude, (cmd) => cmd === "cat"), spawnTimeoutMs: 1500 };
    const got = spawn(paths, { role: "dijkstra", id: "dijkstra-9", cwd: bin, prompt: "Start your pass" }, o);
    expect(got.warnings).toContain("dijkstra-9 did not confirm its color within 1500 ms, thus the prompt went in without it");
    Bun.sleepSync(300);
    expect(peek(paths, "dijkstra-9", 20, o)).toContain("Start your pass");
  });

  test("a session counts only when its pane runs the expected program", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const got = spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, opts(claude, (cmd) => cmd === "sleep"));
    expect(got.running).toBe(true);
    expect(got.target).toMatch(/^@\d+$/);
    expect(tmux(["display-message", "-p", "-t", got.target, "#{session_name}:#{window_name}"]).out).toBe("bell-labs-work:api-264");
    expect(sessionsMarkdown(paths, opts(claude, (cmd) => cmd === "sleep"))).toContain("| api-264 | ken | claude | claude | runs |");
  });

  test("the session gets the Bell Labs environment", () => {
    const claude = fakeClaude("claude-env", 'echo "ROLE=$BELL_LABS_ROLE ID=$BELL_LABS_ID HOME=$BELL_LABS_HOME"; exec sleep 300');
    const o = opts(claude, (cmd) => cmd === "sleep");
    spawn(paths, { role: "ken", id: "api-301", difficulty: "medium", cwd: bin }, o);
    expect(peek(paths, "api-301", 20, o)).toContain(`ROLE=ken ID=api-301 HOME=${paths.home}`);
  });

  test("a pane that dies is not counted, and its output comes back", () => {
    const claude = fakeClaude("claude-dies", 'echo "error: unknown option"; exit 1');
    const got = spawn(paths, { role: "ken", id: "api-400", difficulty: "medium", cwd: bin }, opts(claude, (cmd) => cmd === "sleep"));
    expect(got.running).toBe(false);
    expect(got.detail).toContain("error: unknown option");
    expect(() => peek(paths, "api-400", 20, opts(claude, () => true))).toThrow("no session named api-400");
  });

  test("a second spawn of a live session is refused", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const o = opts(claude, (cmd) => cmd === "sleep");
    spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: bin }, o);
    expect(() => spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: bin }, o)).toThrow("already runs");
  });

  test("a window with the same name is refused, even when the registry does not know it", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const o = opts(claude, (cmd) => cmd === "sleep");
    tmux(["new-session", "-d", "-s", "bell-labs-work", "-n", "api-264", "sleep", "300"]);
    expect(() => spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, o)).toThrow("already exists in bell-labs-work");
  });

  test("Linus is not spawned in tmux", () => {
    expect(() => spawn(paths, { role: "linus", id: "linus", cwd: bin }, opts("x", () => true))).toThrow("terminal of the user");
  });
});

describe("spawn on a profile", () => {
  const echo = (name: string): string => fakeClaude(name, 'echo "ARGS $*"; exec sleep 300');
  const echoing = (name: string): SessionOpts => opts(echo(name), (cmd) => cmd === "sleep");
  const piEchoing = (name: string): SessionOpts => {
    const pi = echo(name);
    return { ...opts(pi, (cmd) => cmd === "sleep"), programs: { claude: "false", pi } };
  };
  const promptOf = (id: string, harness = "claude"): string => readFileSync(join(paths.state, "prompts", `${id}-${harness}.md`), "utf8");

  test("a Ken starts on the rung of its difficulty, and its prompt names the model of its reviewers", () => {
    const o = echoing("claude-rung");
    const got = spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "easy" }, o);
    expect(got).toMatchObject({ running: true, detail: "runs sleep on sonnet:high", profile: "claude", harness: "claude", difficulty: "easy", model: "sonnet", effort: "high", reviewer: "opus:medium" });
    expect(peek(paths, "api-264", 20, o)).toContain("--model sonnet --effort high");
    expect(promptOf("api-264")).toEndWith(
      "Pass that model and that effort to each of them. Stonebraker runs on your model.\n",
    );
    expect(promptOf("api-264")).toContain("Linus judged this lane `easy`. You run on `sonnet` at `high`. Your reviewers `ken-thompson-review` and `michael-stonebraker-review` run on `opus` at `medium`, so that the review sees what you miss.");
    expect(sessionsMarkdown(paths, o)).toContain("| api-264 | ken | claude | claude | runs | sonnet:high |");
  });

  test("a raise starts higher on the ladder, and the prompt says so", () => {
    const o = echoing("claude-raise");
    const got = spawn(paths, { role: "ken", id: "api-301", cwd: bin, difficulty: "hard", raise: 1 }, o);
    expect(got).toMatchObject({ model: "opus", effort: "xhigh", raise: 1, reviewer: "opus:xhigh" });
    expect(promptOf("api-301")).toContain("Linus judged this lane `hard`, and raised it 1 rung.");
    // A second Ken has its own prompt file: the rung of one lane never reaches the prompt of another.
    spawn(paths, { role: "ken", id: "api-302", cwd: bin, difficulty: "easy" }, echoing("claude-second"));
    expect(promptOf("api-302")).toContain("You run on `sonnet` at `high`");
    expect(promptOf("api-301")).toContain("You run on `opus` at `xhigh`");
  });

  test("a raise past the top rung makes a card, and no session", () => {
    const o = echoing("claude-top");
    expect(() => spawn(paths, { role: "ken", id: "api-400", cwd: bin, difficulty: "extreme", raise: 2 }, o)).toThrow(
      "opus:xhigh is the top rung. Make a card with the open findings",
    );
    expect(() => peek(paths, "api-400", 20, o)).toThrow("no session named api-400");
  });

  test("a Dijkstra runs on the dijkstra rung of its profile, with no rung section, no difficulty, and no reviewer", () => {
    const got = spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: bin }, echoing("claude-dijkstra"));
    expect(got).toMatchObject({ profile: "claude", model: "sonnet", effort: "medium", detail: "runs sleep on sonnet:medium" });
    expect(got.difficulty).toBeUndefined();
    expect(got.reviewer).toBeUndefined();
    expect(promptOf("dijkstra-1")).not.toContain("## Your rung");
    const pi = piEchoing("pi-dijkstra");
    expect(spawn(paths, { role: "dijkstra", id: "dijkstra-2", profile: "glm", cwd: bin }, pi)).toMatchObject({ harness: "pi", model: "zai/glm-5.3-flash", effort: "high" });
    expect(peek(paths, "dijkstra-2", 20, pi)).toContain("--model zai/glm-5.3-flash --thinking high");
  });

  test("a Hipp lane starts on the rung of its difficulty, with the Hipp prompt, and its teardown adds its outcome", () => {
    const o = echoing("claude-hipp");
    const got = spawn(paths, { role: "hipp", id: "api-pass", cwd: bin, difficulty: "medium" }, o);
    expect(got).toMatchObject({ running: true, role: "hipp", model: "opus", effort: "medium", reviewer: "opus:xhigh" });
    expect(promptOf("api-pass")).toStartWith("# D. Richard Hipp\n");
    expect(promptOf("api-pass")).toContain("## Your rung");
    expect(sessionsMarkdown(paths, o)).toContain("| api-pass | hipp | claude | claude | runs | opus:medium |");
    expect(() => spawn(paths, { role: "hipp", id: "api-pass-2", cwd: bin }, o)).toThrow(`spawn api-pass-2 takes --difficulty <${DIFFICULTIES.join("|")}>`);
    teardown(paths, "api-pass", o);
    expect(readFileSync(join(paths.state, "outcomes.md"), "utf8")).toContain(" | api-pass | claude | medium | 0 | opus:medium | opus:xhigh | - | - |\n");
  });

  test("a Ken needs a difficulty, and a Dijkstra takes none", () => {
    const o = echoing("claude-none");
    expect(() => spawn(paths, { role: "ken", id: "api-264", cwd: bin }, o)).toThrow(`spawn api-264 takes --difficulty <${DIFFICULTIES.join("|")}>`);
    expect(() => spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: bin, difficulty: "hard" }, o)).toThrow("spawn dijkstra-1 takes no --difficulty and no --raise: a Dijkstra runs on the dijkstra rung of its profile");
    expect(() => spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: bin, raise: 1 }, o)).toThrow("spawn dijkstra-1 takes no --difficulty and no --raise");
  });

  test("kill removes the prompt file of each session and writes no outcome: the lanes continue after the resume", () => {
    const o = echoing("claude-kill");
    spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "medium" }, o);
    expect(kill(paths, o).killed).toEqual(["api-264"]);
    expect(existsSync(join(paths.state, "prompts", "api-264-claude.md"))).toBe(false);
    expect(existsSync(join(paths.state, "outcomes.md"))).toBe(false);
  });

  const parkLane = (id: string, line = "parked: halted by the user") => {
    mkdirSync(join(paths.state, "lanes", id), { recursive: true });
    writeFileSync(join(paths.state, "lanes", id, "status"), `${line}\n`);
  };

  test("wrap halts, waits until each Ken parks, then closes each Ken and Dijkstra with their outcomes", () => {
    const o = echoing("claude-wrap");
    spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: bin }, o);
    spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "medium" }, o);
    spawn(paths, { role: "ken", id: "api-301", cwd: bin, difficulty: "easy" }, o);
    spawn(paths, { role: "hipp", id: "api-pass", cwd: bin, difficulty: "medium" }, o);
    parkLane("api-264", "done: https://github.com/o/r/pull/7 merged");
    let polls = 0;
    const sleep = () => {
      if (++polls === 3) parkLane("api-301");
      if (polls === 4) parkLane("api-pass");
    };
    expect(wrap(paths, { pollMs: 1000, timeoutMs: 60_000, sleep }, o)).toEqual({ closed: ["dijkstra-1", "api-264", "api-301", "api-pass"], open: [] });
    expect(polls).toBe(4);
    expect(registeredSessions(paths)).toEqual([]);
    expect(isHalted(paths)).toBe(true);
    expect(readFileSync(join(paths.state, "outcomes.md"), "utf8")).toContain("| api-301 | claude | easy | 0 | sonnet:high | opus:medium | - | parked: halted by the user |\n");
  });

  test("wrap leaves a Ken that does not park in time open, with each Dijkstra", () => {
    const o = echoing("claude-wrap-late");
    spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: bin }, o);
    spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "medium" }, o);
    spawn(paths, { role: "ken", id: "api-301", cwd: bin, difficulty: "easy" }, o);
    parkLane("api-264");
    expect(wrap(paths, { pollMs: 1000, timeoutMs: 5000, sleep: () => {} }, o)).toEqual({ closed: ["api-264"], open: ["api-301"] });
    expect(registeredSessions(paths).map((s) => s.id)).toEqual(["dijkstra-1", "api-301"]);
  });

  test("the harness of a Linus is its nearest ancestor process that runs claude, pi, or agy", () => {
    const tree: Record<number, { ppid: number; args: string }> = {
      400: { ppid: 300, args: "bun /home/bell-labs/bin/bell-labs.ts wrap" },
      300: { ppid: 200, args: "/bin/zsh -c bell-labs wrap" },
      200: { ppid: 100, args: "claude" },
      100: { ppid: 1, args: "-zsh" },
      40: { ppid: 30, args: "bun bell-labs.ts wrap" },
      30: { ppid: 20, args: "/bin/bash -c bell-labs wrap" },
      20: { ppid: 1, args: "pi " },
      9: { ppid: 1, args: "/bin/zsh" },
      7: { ppid: 6, args: "bun bell-labs.ts wrap" },
      6: { ppid: 5, args: "/bin/zsh -c bell-labs wrap" },
      5: { ppid: 1, args: "/Users/u/.local/bin/agy" },
    };
    const ps = (pid: number) => tree[pid];
    expect(harnessAncestor(400, ps)).toBe(200);
    expect(harnessAncestor(40, ps)).toBe(20);
    expect(harnessAncestor(7, ps)).toBe(5);
    expect(harnessAncestor(9, ps)).toBeUndefined();
  });

  test("bell-labs wrap runs for Linus only", () => {
    const script = join(import.meta.dir, "..", "bin", "bell-labs.ts");
    const env = { ...process.env, BELL_LABS_ROLE: "ken", BELL_LABS_HOME: paths.home, HOME: dirname(paths.home) };
    const r = Bun.spawnSync(["bun", script, "wrap"], { env });
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("only Linus runs wrap, not a ken");
    expect(isHalted(paths)).toBe(false);
  });

  test("the profile defaults to the default of the harness that start recorded for Linus, and the profile gives the harness", () => {
    recordLinus(paths, "pi");
    const o = piEchoing("pi-rung");
    const got = spawn(paths, { role: "ken", id: "api-503", cwd: bin, difficulty: "extreme" }, o);
    expect(got).toMatchObject({ profile: "glm", harness: "pi", model: "zai/glm-5.4", effort: "max", reviewer: "zai/glm-5.4:max" });
    expect(peek(paths, "api-503", 20, o)).toContain("--model zai/glm-5.4 --thinking max");
    expect(promptOf("api-503", "pi")).toContain("## Your rung");
    expect(promptOf("api-503", "pi")).toContain('Pass `model: "zai/glm-5.4:max"` to the `subagent` call of each of them.');
    teardown(paths, "api-503", o);
    expect(readFileSync(join(paths.state, "outcomes.md"), "utf8")).toContain(" | api-503 | glm | extreme | 0 | zai/glm-5.4:max | zai/glm-5.4:max | - | - |\n");
  });

  test("a models.json in the state folder gives the profiles of the instance, and a profile that it does not hold stops the spawn", () => {
    const own = join(paths.state, "models.json");
    writeFileSync(own, JSON.stringify({ default: { claude: "cheap" }, profiles: { cheap: { harness: "claude", rungs: [{ ken: "haiku:high", review: "sonnet:high" }], difficulty: { easy: 0, medium: 0, hard: 0, extreme: 0 }, dijkstra: "haiku:medium" } } }));
    const o = echoing("claude-own");
    expect(spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "hard" }, o)).toMatchObject({ profile: "cheap", model: "haiku", effort: "high", reviewer: "sonnet:high" });
    expect(() => spawn(paths, { role: "ken", id: "api-301", cwd: bin, profile: "claude", difficulty: "easy" }, o)).toThrow(`${own} has no profile claude. It has cheap`);
  });

  test("the status-line warnings come with the harness of the profile", () => {
    let asked = 0;
    const claude = fakeClaude("claude-warnings", "exec sleep 300");
    const o: SessionOpts = { ...opts(claude, (cmd) => cmd === "sleep"), statusLineWarnings: () => (asked++, ["a file of the status line is missing"]) };
    const got = spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, o);
    expect(asked).toBe(1);
    expect(got.warnings).toEqual(["a file of the status line is missing"]);
    spawn(paths, { role: "ken", id: "api-503", profile: "glm", difficulty: "easy", cwd: bin }, { ...o, programs: { claude: "false", pi: claude } });
    expect(asked).toBe(1);
  });

  test("the sessions table has as many delimiter cells as headers", () => {
    const text = sessionsMarkdown(paths);
    const [header, delimiter] = text.split("\n");
    const cells = (line: string) => line.split("|").filter((c) => c.trim() !== "").length;
    expect(cells(delimiter)).toBe(cells(header));
  });

  test("spawn with replace tears down an existing session and starts the new rung atomically, and keeps the session when validation fails", () => {
    const o = echoing("claude-replace");
    const first = spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "medium" }, o);
    expect(first).toMatchObject({ running: true, model: "opus", effort: "medium", raise: 0 });
    const raised = spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "medium", raise: 1, replace: true }, o);
    expect(raised).toMatchObject({ running: true, model: "opus", effort: "high", raise: 1 });
    expect(peek(paths, "api-264", 20, o)).toContain("--effort high");
    expect(readFileSync(join(paths.state, "outcomes.md"), "utf8")).toContain("| api-264 | claude | medium | 0 | opus:medium |");
    expect(() => spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "extreme", raise: 1, replace: true }, o)).toThrow();
    expect(registeredSessions(paths).find((s) => s.id === "api-264")?.spawnedAt).toBe(raised.spawnedAt);
    const fresh = spawn(paths, { role: "ken", id: "api-265", cwd: bin, difficulty: "easy", replace: true }, o);
    expect(fresh).toMatchObject({ running: true, id: "api-265" });
  });

  test("the teardown of a Ken removes its prompt file and adds its outcome: the profile, the rung, the review rounds, and the last status", () => {
    const o = echoing("claude-outcome");
    spawn(paths, { role: "ken", id: "api-264", cwd: bin, difficulty: "medium" }, o);
    mkdirSync(join(paths.state, "lanes", "api-264"), { recursive: true });
    writeFileSync(join(paths.state, "lanes", "api-264", "status"), "done: https://github.com/o/r/pull/7 merged\n");
    writeFileSync(join(paths.state, "lanes", "api-264", "report.md"), "## Proof\n\nReview rounds: 2, failed: 1\n");
    teardown(paths, "api-264", o);
    expect(existsSync(join(paths.state, "prompts", "api-264-claude.md"))).toBe(false);
    const outcomes = readFileSync(join(paths.state, "outcomes.md"), "utf8");
    expect(outcomes).toStartWith("# Outcomes\n\n| Date | Lane | Profile | Difficulty | Raise | Rung | Reviewer | Review rounds | Status |\n");
    expect(outcomes).toMatch(/\| \d{4}-\d{2}-\d{2}T[^|]+ \| api-264 \| claude \| medium \| 0 \| opus:medium \| opus:xhigh \| Review rounds: 2, failed: 1 \| done: https:\/\/github\.com\/o\/r\/pull\/7 merged \|\n$/);
  });

  test("the teardown of a Dijkstra adds no outcome, and a Ken with no status gets a dash", () => {
    const o = echoing("claude-outcome-2");
    spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: bin }, o);
    teardown(paths, "dijkstra-1", o);
    expect(existsSync(join(paths.state, "outcomes.md"))).toBe(false);
    spawn(paths, { role: "ken", id: "api-301", cwd: bin, difficulty: "hard", raise: 1 }, o);
    teardown(paths, "api-301", o);
    const outcomes = readFileSync(join(paths.state, "outcomes.md"), "utf8");
    expect(outcomes).toContain(" | api-301 | claude | hard | 1 | opus:xhigh | opus:xhigh | - | - |\n");
    expect(outcomes.match(/\| Date \|/g)).toHaveLength(1);
    spawn(paths, { role: "ken", id: "api-302", cwd: bin, difficulty: "easy" }, o);
    mkdirSync(join(paths.state, "lanes", "api-302"), { recursive: true });
    writeFileSync(join(paths.state, "lanes", "api-302", "status"), "needs-decision: keep A | drop B?\n");
    teardown(paths, "api-302", o);
    expect(readFileSync(join(paths.state, "outcomes.md"), "utf8")).toEndWith("| sonnet:high | opus:medium | - | needs-decision: keep A \\| drop B? |\n");
  });

  test("bell-labs start records the harness, and bell-labs models shows the profile of that harness and names its file", () => {
    const script = join(import.meta.dir, "..", "bin", "bell-labs.ts");
    const env = { ...process.env, BELL_LABS_ROLE: undefined, BELL_LABS_HOME: "", HOME: dirname(paths.home) };
    const started = Bun.spawnSync(["bun", script, "start", "--home", paths.home, "--harness", "pi"], { env });
    expect(started.exitCode).toBe(0);
    expect(readFileSync(join(paths.state, "harness"), "utf8")).toBe("pi\n");
    const recorded = Bun.spawnSync(["bun", script, "models", "--home", paths.home], { env });
    expect(recorded.exitCode).toBe(0);
    expect(recorded.stdout.toString()).toStartWith("Profile `glm` on the harness `pi`, from `");
    expect(recorded.stdout.toString()).toContain("bell-labs/settings/models.json`.");
    const table = Bun.spawnSync(["bun", script, "models", "--home", paths.home, "--profile", "claude"], { env });
    expect(table.exitCode).toBe(0);
    expect(table.stdout.toString()).toContain("| 3 | opus | medium | medium | opus:xhigh |");
    const unknown = Bun.spawnSync(["bun", script, "models", "--home", paths.home, "--profile", "kimi"], { env });
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr.toString()).toContain("has no profile kimi. It has claude, glm");
  });

  test("bell-labs spawn takes a lane role or a Dijkstra only", () => {
    const script = join(import.meta.dir, "..", "bin", "bell-labs.ts");
    const env = { ...process.env, BELL_LABS_ROLE: undefined, BELL_LABS_HOME: "", HOME: dirname(paths.home) };
    const role = Bun.spawnSync(["bun", script, "spawn", "linus", "api-264", "--cwd", bin, "--difficulty", "easy"], { env });
    expect(role.exitCode).toBe(1);
    expect(role.stderr.toString()).toContain("spawn takes ken, hipp, or dijkstra, not linus");
  });

  test("bell-labs spawn refuses a bad difficulty, --harness, and --model before it opens a pane", () => {
    const script = join(import.meta.dir, "..", "bin", "bell-labs.ts");
    const env = { ...process.env, BELL_LABS_ROLE: undefined, BELL_LABS_HOME: "", HOME: dirname(paths.home) };
    const bad = Bun.spawnSync(["bun", script, "spawn", "ken", "api-264", "--cwd", bin, "--difficulty", "nope"], { env });
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr.toString()).toContain("--difficulty takes easy, medium, hard, or extreme, not nope");
    // A halted home makes a spawn that gets past the flags stop before it opens a pane.
    const haltedHome = join(paths.home, "h-home");
    mkdirSync(join(haltedHome, ".bell-labs"), { recursive: true });
    writeFileSync(join(haltedHome, ".bell-labs", "halt"), "");
    const harnessed = Bun.spawnSync(["bun", script, "spawn", "ken", "api-264", "--home", haltedHome, "--cwd", bin, "--difficulty", "easy", "--harness", "pi"], { env });
    expect(harnessed.exitCode).toBe(1);
    expect(harnessed.stderr.toString()).toContain("spawn takes no --harness. It takes --home, --cwd, --profile, --difficulty, --raise, --prompt");
    const modeled = Bun.spawnSync(["bun", script, "spawn", "ken", "api-264", "--home", haltedHome, "--cwd", bin, "--difficulty", "easy", "--model", "opus"], { env });
    expect(modeled.exitCode).toBe(1);
    expect(modeled.stderr.toString()).toContain("spawn takes no --model.");
  });

  test("bell-labs start of a Dijkstra on Claude Code records nothing and gives no start text", () => {
    const script = join(import.meta.dir, "..", "bin", "bell-labs.ts");
    const env = { ...process.env, BELL_LABS_ROLE: undefined, BELL_LABS_HOME: "", HOME: dirname(paths.home) };
    // The SessionStart hook of the home folder fires for a Dijkstra that starts there on Claude Code. A session with a role records nothing and gets no start text.
    const dijkstraHome = join(paths.home, "d-home");
    mkdirSync(dijkstraHome);
    const hooked = Bun.spawnSync(["bun", script, "start", "--home", dijkstraHome], { env: { ...env, BELL_LABS_ROLE: "dijkstra" } });
    expect(hooked.exitCode).toBe(0);
    expect(hooked.stdout.toString().trim()).toBe("");
    expect(existsSync(join(dijkstraHome, ".bell-labs", "harness"))).toBe(false);
  });

  test("bell-labs events scans and prints pending events as JSON", () => {
    const script = join(import.meta.dir, "..", "bin", "bell-labs.ts");
    const env = { ...process.env, BELL_LABS_ROLE: undefined, BELL_LABS_HOME: "", HOME: dirname(paths.home) };
    mkdirSync(join(paths.state, "lanes", "api-264"), { recursive: true });
    writeFileSync(join(paths.state, "lanes", "api-264", "status"), "needs-decision: pick an option\n");
    const listed = Bun.spawnSync(["bun", script, "events", "--home", paths.home], { env });
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout.toString())).toMatchObject([{ lane: "api-264", status: "needs-decision: pick an option" }]);
    const acked = Bun.spawnSync(["bun", script, "events", "ack", "--all", "--home", paths.home], { env });
    expect(acked.exitCode).toBe(0);
    const empty = Bun.spawnSync(["bun", script, "events", "--home", paths.home], { env });
    expect(empty.exitCode).toBe(0);
    expect(JSON.parse(empty.stdout.toString())).toEqual([]);
  });

  test("bell-labs start gives the start text to a Linus whose environment names its role", () => {
    const script = join(import.meta.dir, "..", "bin", "bell-labs.ts");
    const env = { ...process.env, BELL_LABS_ROLE: "linus", BELL_LABS_HOME: "", HOME: dirname(paths.home) };
    const started = Bun.spawnSync(["bun", script, "start", "--home", paths.home, "--harness", "pi"], { env });
    expect(started.exitCode).toBe(0);
    expect(started.stdout.toString()).toContain("# Bell Labs start");
    expect(readFileSync(join(paths.state, "harness"), "utf8")).toBe("pi\n");
  });
});

describe("spawn on an agy profile", () => {
  const echoAgy = (name: string): SessionOpts => {
    const agy = fakeClaude(name, 'echo "ARGS $*"; exec sleep 300');
    return { ...opts(agy, (cmd) => cmd === "sleep"), programs: { claude: "false", pi: "false", agy } };
  };
  const agentFile = (id: string) => join(paths.home, "agy-agents", `bl-work-${id}.md`);
  const repo = (): string => {
    const dir = join(bin, "clone-agy");
    mkdirSync(dir, { recursive: true });
    run("git", ["init", "-q", dir]);
    return dir;
  };

  test("the launch names the agent of the session, the rung, no permission prompt, the state folder, hardened unattended settings, and the prompt as the first turn", () => {
    const args = agyArgs({ role: "ken", id: "api-264", model: "gemini-4-hydrogen", effort: "high", prompt: "Read your brief" }, "bl-work-api-264", ["/c/api", "/h/.bell-labs"], "/h/.bell-labs");
    expect(args).toEqual([
      "--agent", "bl-work-api-264",
      "--model", "gemini-4-hydrogen",
      "--effort", "high",
      "--dangerously-skip-permissions",
      "--add-dir", "/h/.bell-labs",
      "--settings", JSON.stringify({ trustedWorkspaces: ["/c/api", "/h/.bell-labs"], artifactReviewPolicy: "always-proceed", allowNonWorkspaceAccess: true, permissions: { ask: [] } }),
      "-i", "Read your brief",
    ]);
    const dijkstraArgs = agyArgs({ role: "dijkstra", id: "d", model: "m", effort: "e" }, "a", ["/h/.bell-labs"]);
    expect(dijkstraArgs).not.toContain("-i");
    expect(dijkstraArgs).not.toContain("--add-dir");
  });

  test("the agent file is a main agent with an explicit tool list without ask_question, and a Dijkstra gets no subagent tools", () => {
    const ken = agyMainAgent("bl-work-api-264", "ken", "# Ken Thompson\n\nbody");
    expect(ken).toStartWith("---\nname: bl-work-api-264\ndescription: The Bell Labs ken session bl-work-api-264.\nmainAgent: true\nsubagent: false\ntools:\n  - read_file\n");
    expect(ken).toContain("  - run_command\n");
    expect(ken).toContain("  - invoke_subagent\n");
    expect(ken).not.toContain("ask_question");
    expect(ken).toEndWith("---\n# Ken Thompson\n\nbody\n");
    const dijkstra = agyMainAgent("bl-work-dijkstra-1", "dijkstra", "x");
    expect(dijkstra).toContain("  - run_command\n");
    expect(dijkstra).not.toContain("invoke_subagent");
    expect(dijkstra).not.toContain("define_subagent");
    expect(dijkstra).not.toContain("ask_question");
  });

  test("a Ken starts as its own agy agent on the rung of its difficulty, and its prompt names the reviewer command", () => {
    const o = echoAgy("agy-rung");
    const clone = repo();
    const got = spawn(paths, { role: "ken", id: "api-264", cwd: clone, profile: "gemini", difficulty: "medium", prompt: "Read your brief" }, o);
    expect(got).toMatchObject({ running: true, harness: "agy", profile: "gemini", model: "gemini-helium", effort: "medium", reviewer: "gemini-helium:xhigh" });
    const screen = peek(paths, "api-264", 20, o).replace(/\n/g, "");
    expect(screen).toContain(`--agent bl-work-api-264 --model gemini-helium --effort medium --dangerously-skip-permissions --add-dir ${paths.state} --settings`);
    expect(screen).toContain(`"trustedWorkspaces":["${clone}"`);
    expect(screen).toContain("-i Read your brief");
    const agent = readFileSync(agentFile("api-264"), "utf8");
    expect(agent).toContain("\n# Ken Thompson\n");
    expect(agent).toContain("bell-labs review agent");
    expect(agent).toContain("\n## The sandbox of agy\n");
    expect(agent).toContain("`BypassSandbox` true, and `WaitMsBeforeAsync` 500");
    expect(agent).toContain("Your reviewers `ken-thompson-review` and `michael-stonebraker-review` run on `gemini-helium` at `xhigh`");
    expect(agent).not.toContain("{{");
    teardown(paths, "api-264", o);
    expect(existsSync(agentFile("api-264"))).toBe(false);
  });

  test("an agy session sets AGY_CLI_AUTO_COMPACT_OVERRIDE=90% so auto-compaction does not race the 40% restart, and teardown clears stale context", () => {
    const agy = fakeClaude("agy-compact-env", 'echo "COMPACT=$AGY_CLI_AUTO_COMPACT_OVERRIDE"; exec sleep 300');
    const o: SessionOpts = { ...opts(agy, (cmd) => cmd === "sleep"), programs: { claude: "false", pi: "false", agy } };
    const clone = repo();
    mkdirSync(join(paths.state, "context"), { recursive: true });
    writeFileSync(join(paths.state, "context", "api-269"), "43\n");
    spawn(paths, { role: "ken", id: "api-269", cwd: clone, profile: "gemini", difficulty: "easy" }, o);
    expect(existsSync(join(paths.state, "context", "api-269"))).toBe(false);
    expect(peek(paths, "api-269", 20, o)).toContain("COMPACT=90%");
    writeFileSync(join(paths.state, "context", "api-269"), "41\n");
    teardown(paths, "api-269", o);
    expect(existsSync(join(paths.state, "context", "api-269"))).toBe(false);
  });

  test("the clone hides the consent and conversation rules of the user from a Ken, and git ignores the rules file", () => {
    const clone = repo();
    spawn(paths, { role: "ken", id: "api-265", cwd: clone, profile: "gemini", difficulty: "easy" }, echoAgy("agy-rules"));
    const rules = JSON.parse(readFileSync(join(clone, ".agents", "rules.json"), "utf8"));
    expect(rules).toEqual({ exclude: agyRuleExcludes("ken") });
    expect(agyRuleExcludes("ken")).toEqual(expect.arrayContaining(["consent-git.md", "consent-engineering.md", "conversation-communication.md"]));
    expect(agyRuleExcludes("ken").every((f) => /^(consent|conversation)-[a-z-]+\.md$/.test(f))).toBe(true);
    expect(agyRuleExcludes("linus").every((f) => f.startsWith("consent-"))).toBe(true);
    expect(run("git", ["-C", clone, "status", "--porcelain"]).out).toBe("");
  });

  test("a Dijkstra spawned in the home runs in .bell-labs/ so it drops conversation rules without modifying the home rules of Linus", () => {
    mkdirSync(join(paths.home, ".agents"), { recursive: true });
    writeFileSync(join(paths.home, ".agents", "rules.json"), JSON.stringify({ entries: [{ path: "my-rules" }], exclude: ["user-rule.md", ...agyRuleExcludes("linus")] }));
    const got = spawn(paths, { role: "dijkstra", id: "dijkstra-1", cwd: paths.home, profile: "gemini" }, echoAgy("agy-dijkstra"));
    expect(got.cwd).toBe(paths.state);
    expect(JSON.parse(readFileSync(join(paths.state, ".agents", "rules.json"), "utf8"))).toEqual({ exclude: agyRuleExcludes("dijkstra") });
    expect(JSON.parse(readFileSync(join(paths.home, ".agents", "rules.json"), "utf8"))).toEqual({
      entries: [{ path: "my-rules" }],
      exclude: ["user-rule.md", ...agyRuleExcludes("linus")],
    });
    expect(readFileSync(agentFile("dijkstra-1"), "utf8")).not.toContain("invoke_subagent");
  });

  test("writeAgyRules preserves user-owned keys and exclusions in an untracked .agents/rules.json", () => {
    const clone = repo();
    mkdirSync(join(clone, ".agents"), { recursive: true });
    writeFileSync(join(clone, ".agents", "rules.json"), JSON.stringify({ entries: [{ path: "local-rules" }], exclude: ["custom.md", "consent-git.md"] }));
    spawn(paths, { role: "ken", id: "api-265b", cwd: clone, profile: "gemini", difficulty: "easy" }, echoAgy("agy-preserve"));
    const rules = JSON.parse(readFileSync(join(clone, ".agents", "rules.json"), "utf8"));
    expect(rules).toEqual({ entries: [{ path: "local-rules" }], exclude: ["custom.md", ...agyRuleExcludes("ken")] });
  });

  test("spawn refuses to start an unattended agy session when the guard hook is absent, and still starts with a status-line warning alone", () => {
    const clone = repo();
    const noGuard: SessionOpts = { ...echoAgy("agy-noguard"), agyGuardError: () => "hooks.json missing agy-hook" };
    expect(() => spawn(paths, { role: "ken", id: "api-268", cwd: clone, profile: "gemini", difficulty: "easy" }, noGuard)).toThrow("hooks.json missing agy-hook");
    expect(existsSync(agentFile("api-268"))).toBe(false);
    expect(registeredSessions(paths).find((s) => s.id === "api-268")).toBeUndefined();
    const warnOnly: SessionOpts = { ...echoAgy("agy-warn"), agyWarnings: () => ["status line missing"] };
    const got = spawn(paths, { role: "ken", id: "api-269", cwd: clone, profile: "gemini", difficulty: "easy" }, warnOnly);
    expect(got.running).toBe(true);
    expect(got.warnings).toContain("status line missing");
  });

  test("steer on agy verifies a new USER_INPUT step in the transcript and retries Enter once if the paste was not submitted", () => {
    const o = echoAgy("agy-steer");
    const clone = repo();
    spawn(paths, { role: "ken", id: "api-270", cwd: clone, profile: "gemini", difficulty: "easy" }, o);
    const transcript = join(paths.home, "transcript_full.jsonl");
    writeFileSync(transcript, '{"step_index":0,"type":"USER_INPUT","content":"init"}\n');
    mkdirSync(join(paths.state, "transcript"), { recursive: true });
    writeFileSync(join(paths.state, "transcript", "api-270"), `${transcript}\n`);
    let enters = 0;
    const fakeTmux = (args: string[], input?: string) => {
      if (args[0] === "send-keys" && args.at(-1) === "Enter") {
        enters++;
        if (enters === 2) writeFileSync(transcript, '{"step_index":0,"type":"USER_INPUT","content":"init"}\n{"step_index":1,"type":"USER_INPUT","content":"nudge"}\n');
      }
      return tmux(args, input);
    };
    steer(paths, "api-270", "nudge", { ...o, tmux: fakeTmux, sleep: () => {} });
    expect(enters).toBe(2);
  });

  test("a rules file that the repo tracks stays as it is, with a warning", () => {
    const clone = repo();
    mkdirSync(join(clone, ".agents"));
    writeFileSync(join(clone, ".agents", "rules.json"), '{"entries":[]}\n');
    run("git", ["-C", clone, "add", ".agents/rules.json"]);
    const got = spawn(paths, { role: "ken", id: "api-266", cwd: clone, profile: "gemini", difficulty: "easy" }, echoAgy("agy-tracked"));
    expect(readFileSync(join(clone, ".agents", "rules.json"), "utf8")).toBe('{"entries":[]}\n');
    expect(got.warnings).toContain(`${join(clone, ".agents", "rules.json")} is a file of the repo, thus the session keeps each rule layer of the user`);
  });

  test("kill removes the agent file of each session", () => {
    const o = echoAgy("agy-kill");
    spawn(paths, { role: "ken", id: "api-267", cwd: repo(), profile: "gemini", difficulty: "easy" }, o);
    kill(paths, o);
    expect(existsSync(agentFile("api-267"))).toBe(false);
  });

  test("tmux shows agy as the command of its pane", () => {
    expect(DEFAULT_SESSION_OPTS.isAgent("agy", "agy")).toBe(true);
    expect(DEFAULT_SESSION_OPTS.isAgent("agy", "node")).toBe(false);
  });
});

describe("steer, peek, and teardown", () => {
  test("a steered message arrives in the pane, with its lines", () => {
    const claude = fakeClaude("claude-cat", "exec cat");
    const o = opts(claude, (cmd) => cmd === "cat");
    spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, o);
    steer(paths, "api-264", "first line\nsecond line", o);
    Bun.sleepSync(300);
    const screen = peek(paths, "api-264", 20, o);
    expect(screen).toContain("first line");
    expect(screen).toContain("second line");
  });

  test("teardown closes the window and forgets the session", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const o = opts(claude, (cmd) => cmd === "sleep");
    const got = spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, o);
    teardown(paths, "api-264", o);
    // While its server runs, tmux answers display-message with success for a window that is gone. list-panes fails.
    expect(tmux(["list-panes", "-t", got.target]).ok).toBe(false);
    expect(() => steer(paths, "api-264", "hello", o)).toThrow("no session named api-264");
  });

  test("a lane whose tmux window was closed starts again while another lane keeps the tmux server alive, and a lane that runs does not", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const o = opts(claude, (cmd) => cmd === "sleep");
    const closed = spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, o);
    const other = spawn(paths, { role: "ken", id: "api-301", difficulty: "medium", cwd: bin }, o);
    tmux(["kill-window", "-t", closed.target]);
    expect(paneState(closed, o)).toEqual({ exists: false, dead: true, command: "" });
    expect(paneState(other, o)).toEqual({ exists: true, dead: false, command: "sleep" });
    expect(spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, o)).toMatchObject({ running: true });
    expect(() => spawn(paths, { role: "ken", id: "api-301", difficulty: "medium", cwd: bin }, o)).toThrow("api-301 already runs in window");
  });

  test("the state of a tmux window that the user split is the state of its active pane", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const o = opts(claude, (cmd) => cmd === "sleep");
    const got = spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, o);
    tmux(["split-window", "-d", "-b", "-t", got.target, "--", "cat"]);
    expect(paneState(got, o)).toEqual({ exists: true, dead: false, command: "sleep" });
  });
});

const status = (lane: string, line: string): string => {
  const file = join(paths.state, "lanes", lane, "status");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${line}\n`);
  return file;
};

const context = (id: string, used: number) => {
  mkdirSync(join(paths.state, "context"), { recursive: true });
  writeFileSync(join(paths.state, "context", id), `${used}\n`);
};

describe("events", () => {

  test("a status that needs Linus becomes an event, a working status does not", () => {
    status("api-264", "working: tests next: open the PR");
    status("api-301", "needs-decision: keep the old endpoint?");
    scan(paths);
    expect(pending(paths)).toMatchObject([{ lane: "api-301", status: "needs-decision: keep the old endpoint?" }]);
  });

  test("a proof waits for Dijkstra without an event, and the checked proof wakes Linus", () => {
    status("api-264", "waiting-verify: https://github.com/o/r/pull/7");
    scan(paths);
    expect(pending(paths)).toEqual([]);
    status("api-264", "waiting-merge: https://github.com/o/r/pull/7");
    scan(paths);
    expect(pending(paths)).toMatchObject([{ lane: "api-264", status: "waiting-merge: https://github.com/o/r/pull/7" }]);
  });

  test("a proof that waits only for the approval of a person wakes Linus one time", () => {
    status("api-264", "waiting-approval: https://github.com/o/r/pull/7");
    scan(paths);
    scan(paths);
    expect(pending(paths)).toMatchObject([{ lane: "api-264", status: "waiting-approval: https://github.com/o/r/pull/7" }]);
  });

  test("the same status gives one event, a new status gives a new one", () => {
    status("api-301", "needs-decision: keep the old endpoint?");
    scan(paths, new Date("2026-11-30T10:00:00Z"));
    scan(paths, new Date("2026-11-30T10:00:05Z"));
    expect(pending(paths)).toHaveLength(1);
    status("api-301", "waiting-merge: https://github.com/o/r/pull/1");
    scan(paths, new Date("2026-11-30T10:01:00Z"));
    expect(pending(paths).map((e) => e.status)).toEqual(["needs-decision: keep the old endpoint?", "waiting-merge: https://github.com/o/r/pull/1"]);
  });

  test("a Dijkstra at 40% of its context wakes Linus one time, and again after a restart", () => {
    writeFileSync(join(paths.state, "sessions.json"), JSON.stringify({ sessions: [{ id: "dijkstra-1", role: "dijkstra", mux: "tmux", target: "@1", cwd: paths.home, spawnedAt: "" }, { id: "api-264", role: "ken", mux: "tmux", target: "@2", cwd: paths.home, spawnedAt: "" }] }));
    context("dijkstra-1", 39);
    context("api-264", 95);
    scan(paths, new Date("2026-11-30T10:00:00Z"));
    expect(pending(paths)).toEqual([]);
    context("dijkstra-1", 43);
    scan(paths, new Date("2026-11-30T10:00:05Z"));
    context("dijkstra-1", 46);
    scan(paths, new Date("2026-11-30T10:00:10Z"));
    expect(pending(paths)).toMatchObject([{ lane: "dijkstra-1", status: "context: 43%" }]);
    context("dijkstra-1", 4);
    scan(paths, new Date("2026-11-30T10:00:15Z"));
    context("dijkstra-1", 41);
    scan(paths, new Date("2026-11-30T10:00:20Z"));
    expect(pending(paths).map((e) => e.status)).toEqual(["context: 43%", "context: 41%"]);
  });

  test("watch returns pending events at once, and they stay until Linus acknowledges them", () => {
    status("api-301", "done: https://github.com/o/r/pull/1 merged");
    const first = watch(paths, { pollMs: 10, timeoutMs: 50, sleep: Bun.sleepSync });
    expect(first).toHaveLength(1);
    expect(watch(paths, { pollMs: 10, timeoutMs: 50, sleep: Bun.sleepSync })).toHaveLength(1);
    expect(ack(paths, first.map((e) => e.id))).toBe(1);
    expect(watch(paths, { pollMs: 10, timeoutMs: 50, sleep: Bun.sleepSync })).toEqual([]);
  });

  describe("the size of a leased clone", () => {
    const T0 = Date.parse("2026-12-22T10:00:00Z");
    const MIN = 60_000;
    const lease = (...clones: [name: string, lane: string | null][]) =>
      writeFileSync(join(paths.state, "clones.json"), JSON.stringify({ clones: clones.map(([name, lane]) => ({ name, repo: "api", path: join(paths.home, name), lease: lane && { lane, since: "" } })) }));
    const sizeAt = (minute: number, gib: number | undefined) => {
      measureNext(paths, T0 + minute * MIN, () => gib);
      scan(paths, new Date(T0 + minute * MIN));
    };
    const disk = () => pending(paths).filter((e) => e.status.startsWith("disk:")).map((e) => `${e.lane} ${e.status}`);

    test("a clone at the limit wakes Linus one time, and again when its size doubles", () => {
      lease(["api-eddard-stark", "api-264"]);
      sizeAt(0, 29);
      expect(disk()).toEqual([]);
      sizeAt(10, 30);
      sizeAt(20, 59);
      expect(disk()).toEqual(["api-264 disk: api-eddard-stark uses 30 GiB, and the limit is 30 GiB"]);
      sizeAt(30, 76);
      expect(disk().at(-1)).toBe("api-264 disk: api-eddard-stark uses 76 GiB, and the limit is 30 GiB");
    });

    test("a size that moves around the limit gives one event, and a clone that was cleaned can give the next one", () => {
      lease(["api-eddard-stark", "api-264"]);
      for (const [minute, gib] of [[0, 31], [10, 28], [20, 32]]) sizeAt(minute, gib);
      expect(disk()).toHaveLength(1);
      sizeAt(30, 4);
      sizeAt(40, 33);
      expect(disk()).toHaveLength(2);
    });

    test("one clone is measured each minute, the one with the oldest size first, and each clone again after 10 minutes", () => {
      lease(["a", "api-1"], ["free", null], ["b", "api-2"]);
      const measured: string[] = [];
      for (const minute of [0, 0.5, 1, 2, 9, 10, 11]) measureNext(paths, T0 + minute * MIN, (path) => (measured.push(`${minute} ${path.split("/").at(-1)}`), 1));
      expect(measured).toEqual(["0 a", "1 b", "10 a", "11 b"]);
    });

    test("a new lane in the clone starts with no size, and a size that du cannot give is no event", () => {
      lease(["api-eddard-stark", "api-264"]);
      sizeAt(0, 40);
      lease(["api-eddard-stark", "api-301"]);
      scan(paths, new Date(T0 + MIN));
      expect(disk()).toHaveLength(1);
      sizeAt(2, undefined);
      expect(disk()).toHaveLength(1);
      sizeAt(12, 40);
      expect(disk().at(-1)).toStartWith("api-301 disk:");
    });

    test("a status and a size of one lane in the same scan give two events", () => {
      lease(["api-eddard-stark", "api-264"]);
      status("api-264", "needs-decision: keep the old endpoint?");
      sizeAt(0, 40);
      expect(pending(paths).map((e) => e.status.split(":")[0]).sort()).toEqual(["disk", "needs-decision"]);
    });

    test("watch measures with du, and wakes Linus for a clone over the limit", () => {
      const clone = join(paths.home, "api-eddard-stark");
      mkdirSync(clone, { recursive: true });
      writeFileSync(join(clone, "big.bin"), Buffer.alloc(3 << 20, 1));
      expect(diskUse(clone)).toBeCloseTo(3 / 1024, 3);
      expect(diskUse(join(paths.home, "missing"))).toBeUndefined();
      lease(["api-eddard-stark", "api-264"]);
      const events = watch(paths, { pollMs: 10, timeoutMs: 50, sleep: Bun.sleepSync, measure: () => 31 });
      expect(events.map((e) => e.status)).toEqual(["disk: api-eddard-stark uses 31 GiB, and the limit is 30 GiB"]);
    });
  });

  test("the status line script records the context use of a session", () => {
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "statusline.ts")], {
      stdin: new TextEncoder().encode(JSON.stringify({ model: { display_name: "Opus" }, context_window: { used_percentage: 81.6 }, transcript_path: "/p/4f1c.jsonl" })),
      env: { ...process.env, BELL_LABS_HOME: paths.home, BELL_LABS_ID: "api-264", BELL_LABS_ROLE: "ken" },
    });
    expect(r.stdout.toString().trim()).toBe("ken api-264 · Opus · ctx 82%");
    expect(readFileSync(join(paths.state, "context", "api-264"), "utf8")).toBe("82\n");
    expect(readFileSync(join(paths.state, "transcript", "api-264"), "utf8")).toBe("/p/4f1c.jsonl\n");
  });

  test("the status line of an agy session records the use of the raw window, and the real transcript of the conversation", () => {
    const user = join(paths.home, "user");
    const payload = { conversation_id: "c0nv", transcript_path: "/wrong/transcript.jsonl", model: { display_name: "Gemini 4 Carbon (High)" }, context_window: { total_input_tokens: 419_431, context_window_size: 1_048_576, used_percentage: 81.9 } };
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "statusline.ts")], {
      stdin: new TextEncoder().encode(JSON.stringify(payload)),
      env: { ...process.env, HOME: user, BELL_LABS_HOME: paths.home, BELL_LABS_ID: "api-264", BELL_LABS_ROLE: "ken" },
    });
    expect(r.stdout.toString().trim()).toBe("ken api-264 · Gemini 4 Carbon (High) · ctx 40%");
    expect(readFileSync(join(paths.state, "context", "api-264"), "utf8")).toBe("40\n");
    expect(readFileSync(join(paths.state, "transcript", "api-264"), "utf8")).toBe(`${join(user, ".gemini", "antigravity-cli", "brain", "c0nv", ".system_generated", "logs", "transcript_full.jsonl")}\n`);
  });

  test("when an agy conversation compacts itself, the status line keeps its peak context and resets on a new conversation", () => {
    const user = join(paths.home, "user");
    const runStatus = (conversation_id: string, total_input_tokens: number) =>
      Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "statusline.ts")], {
        stdin: new TextEncoder().encode(
          JSON.stringify({ conversation_id, model: { display_name: "Gemini 4 Neon (High)" }, context_window: { total_input_tokens, context_window_size: 1_048_576 } }),
        ),
        env: { ...process.env, HOME: user, BELL_LABS_HOME: paths.home, BELL_LABS_ID: "api-270", BELL_LABS_ROLE: "ken" },
      });
    runStatus("conv-a", 450_888);
    expect(readFileSync(join(paths.state, "context", "api-270"), "utf8")).toBe("43\n");
    runStatus("conv-a", 41_943);
    expect(readFileSync(join(paths.state, "context", "api-270"), "utf8")).toBe("43\n");
    runStatus("conv-b", 41_943);
    expect(readFileSync(join(paths.state, "context", "api-270"), "utf8")).toBe("4\n");
  });

  test("before the first turn, an agy session records nothing, and an agy session outside Bell Labs adds no text to the built-in line", () => {
    const empty = { conversation_id: "", context_window: { total_input_tokens: 0, context_window_size: 0 } };
    const before = Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "statusline.ts")], {
      stdin: new TextEncoder().encode(JSON.stringify(empty)),
      env: { ...process.env, BELL_LABS_HOME: paths.home, BELL_LABS_ID: "api-265", BELL_LABS_ROLE: "ken" },
    });
    expect(before.exitCode).toBe(0);
    expect(existsSync(join(paths.state, "context", "api-265"))).toBe(false);
    expect(existsSync(join(paths.state, "transcript", "api-265"))).toBe(false);
    const plain = Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "statusline.ts")], {
      stdin: new TextEncoder().encode(JSON.stringify({ ...empty, conversation_id: "x", context_window: { total_input_tokens: 10, context_window_size: 100 } })),
      env: { ...process.env, BELL_LABS_HOME: undefined, BELL_LABS_ID: undefined, BELL_LABS_ROLE: undefined },
      cwd: bin,
    });
    expect(plain.stdout.toString()).toBe("");
  });

  test("the status line of a Linus on Claude Code names it from its home, because the home settings name no role and no id", () => {
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "statusline.ts")], {
      stdin: new TextEncoder().encode(JSON.stringify({ model: { display_name: "Opus" }, context_window: { used_percentage: 40 } })),
      env: { ...process.env, BELL_LABS_HOME: paths.home, BELL_LABS_ID: undefined, BELL_LABS_ROLE: undefined },
    });
    expect(r.stdout.toString().trim()).toBe("linus linus-work · Opus · ctx 40%");
    expect(readFileSync(join(paths.state, "context", "linus-work"), "utf8")).toBe("40\n");
  });
});

describe("the watcher of a Dijkstra", () => {
  const lanes = (...ids: string[]) => {
    mkdirSync(join(paths.state, "dijkstra", "dijkstra-1"), { recursive: true });
    writeFileSync(join(paths.state, "dijkstra", "dijkstra-1", "lanes"), ids.map((id) => `${id}\n`).join(""));
  };

  // The clock of verify moves only when a test moves it.
  let clock: number;
  let verifications: string[];
  let proofGaps: string[] | Error;
  let awake: number;
  beforeEach(() => {
    clock = 0;
    verifications = [];
    proofGaps = [];
    awake = 0;
  });

  // Each sleep counts one poll of 1 s, thus a wait takes no real time.
  const passWatch = (
    session: SessionOpts = { ...DEFAULT_SESSION_OPTS, tmux, current: () => "tmux", claudeConfig: join(paths.home, "claude.json") },
    onPoll: (poll: number) => void = () => {},
    approvalWaitMs?: number,
  ) => {
    let polls = 0;
    const reasons = dijkstraWatch(paths, "dijkstra-1", {
      pollMs: 1000,
      sleep: () => {
        if (++polls > 1000) throw new Error("the watcher did not return after 1000 polls");
        onPoll(polls);
      },
      waitMs: { working: 3000, waiting: 9000, idle: 18000, user: Number.POSITIVE_INFINITY },
      ...(approvalWaitMs !== undefined ? { approvalWaitMs } : {}),
      session,
      verify: (_paths, lane) => {
        verifications.push(lane);
        if (proofGaps instanceof Error) throw proofGaps;
        return { gaps: proofGaps };
      },
      now: () => clock,
      stallMs: 20 * 60_000,
      keepAwake: () => void awake++,
    });
    return { reasons, polls };
  };

  describe("a working lane with no progress", () => {
    const start = new Date("2026-12-07T00:23:00Z").getTime();
    const minutes = (n: number) => new Date(start + n * 60_000);
    let transcript: string;

    beforeEach(() => {
      lanes("api-264");
      const file = status("api-264", "working: tests next: open the PR");
      utimesSync(file, minutes(0), minutes(0));
      transcript = join(paths.home, "projects", "lane", "4f1c.jsonl");
      mkdirSync(join(dirname(transcript), "4f1c", "subagents"), { recursive: true });
      writeFileSync(transcript, "{}\n");
      utimesSync(transcript, minutes(0), minutes(0));
      mkdirSync(join(paths.state, "transcript"), { recursive: true });
      writeFileSync(join(paths.state, "transcript", "api-264"), `${transcript}\n`);
      clock = minutes(1).getTime();
      passWatch();
    });

    test("ends the wait one time after 20 minutes with no write to its status, its transcript, or a transcript of its subagents", () => {
      clock = minutes(19).getTime();
      expect(passWatch().reasons).toEqual(["no lane needed you for 3 s"]);
      clock = minutes(20).getTime();
      expect(passWatch()).toEqual({ reasons: ["api-264: no progress for 20 min"], polls: 0 });
      clock = minutes(40).getTime();
      expect(passWatch().reasons).toEqual(["no lane needed you for 3 s"]);
    });

    test("a write of a subagent transcript is progress, and a new stall after it ends the wait again", () => {
      const hipp = join(dirname(transcript), "4f1c", "subagents", "agent-a1.jsonl");
      writeFileSync(hipp, "{}\n");
      utimesSync(hipp, minutes(15), minutes(15));
      clock = minutes(34).getTime();
      expect(passWatch().reasons).toEqual(["no lane needed you for 3 s"]);
      clock = minutes(35).getTime();
      expect(passWatch().reasons).toEqual(["api-264: no progress for 20 min"]);
      utimesSync(transcript, minutes(36), minutes(36));
      clock = minutes(37).getTime();
      expect(passWatch().reasons).toEqual(["no lane needed you for 3 s"]);
      clock = minutes(56).getTime();
      expect(passWatch().reasons).toEqual(["api-264: no progress for 20 min"]);
    });

    test("a write of the transcript of an agy subagent is progress", () => {
      const brain = join(paths.home, "brain");
      const own = join(brain, "c1", ".system_generated", "logs", "transcript_full.jsonl");
      const sub = join(brain, "s1", ".system_generated", "logs", "transcript_full.jsonl");
      for (const file of [own, sub]) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "{}\n");
      }
      mkdirSync(join(brain, "c1", ".system_generated", "subagents"));
      writeFileSync(join(brain, "c1", ".system_generated", "subagents", "s1.json"), "{}\n");
      utimesSync(own, minutes(0), minutes(0));
      utimesSync(sub, minutes(15), minutes(15));
      writeFileSync(join(paths.state, "transcript", "api-264"), `${own}\n`);
      clock = minutes(34).getTime();
      expect(passWatch().reasons).toEqual(["no lane needed you for 3 s"]);
      clock = minutes(35).getTime();
      expect(passWatch().reasons).toEqual(["api-264: no progress for 20 min"]);
    });

    test("a lane that waits, or a lane with no recorded transcript, is not judged", () => {
      status("api-264", "waiting-ci: https://github.com/o/r/actions/runs/1");
      utimesSync(join(paths.state, "lanes", "api-264", "status"), minutes(0), minutes(0));
      clock = minutes(60).getTime();
      expect(passWatch().reasons).toEqual(["no lane needed you for 9 s"]);
      status("api-264", "working: tests next: open the PR");
      utimesSync(join(paths.state, "lanes", "api-264", "status"), minutes(0), minutes(0));
      writeFileSync(join(paths.state, "transcript", "api-264"), `${join(paths.home, "gone.jsonl")}\n`);
      expect(passWatch().reasons).toEqual(["no lane needed you for 3 s"]);
    });
  });

  test("the watcher keeps the Mac awake while a lane works, and not while each lane waits on a person", () => {
    lanes("api-264");
    status("api-264", "waiting-user: C32");
    passWatch(undefined, (poll) => poll === 5 && status("api-264", "working: tests next: open the PR"));
    expect(awake).toBeGreaterThan(0);
    awake = 0;
    status("api-264", "waiting-merge: https://github.com/o/r/pull/7");
    passWatch(undefined, (poll) => poll === 5 && status("api-264", "working: tests next: open the PR"));
    expect(awake).toBe(1);
  });

  test("keepAwake holds one assertion for 10 minutes, and takes a new one when less than 5 minutes are left", () => {
    const holds: number[] = [];
    const hold = (seconds: number) => void holds.push(seconds);
    keepAwake(paths, "dijkstra-1", 0, hold);
    keepAwake(paths, "dijkstra-1", 5 * 60_000 - 1, hold);
    expect(holds).toEqual([600]);
    keepAwake(paths, "dijkstra-1", 5 * 60_000, hold);
    expect(holds).toEqual([600, 600]);
  });

  test("a working lane gets the short wait, a lane that waits a longer one, and an empty list the longest", () => {
    lanes("api-264");
    status("api-264", "working: tests next: open the PR");
    expect(passWatch()).toEqual({ reasons: ["no lane needed you for 3 s"], polls: 3 });
    status("api-264", "waiting-ci: https://github.com/o/r/actions/runs/1");
    expect(passWatch()).toEqual({ reasons: ["no lane needed you for 9 s"], polls: 9 });
    lanes();
    expect(passWatch()).toEqual({ reasons: ["your lane list changed"], polls: 0 });
    expect(passWatch()).toEqual({ reasons: ["no lane needed you for 18 s"], polls: 18 });
  });

  test("lanes that wait only on the user or Linus get no timed pass, and a lane that starts to work ends the wait", () => {
    lanes("api-264", "api-301", "web-12", "web-13");
    status("api-264", "waiting-merge: https://github.com/o/r/pull/7");
    status("api-301", "needs-decision: fix the setters here, or in a follow-up issue?");
    status("web-12", "waiting-user: C32");
    status("web-13", "parked: no progress on the failing tests");
    const work = () => status("api-264", "working: the requested changes next: push");
    expect(passWatch(undefined, (poll) => poll === 50 && work())).toEqual({ reasons: ["no lane needed you for 3 s"], polls: 50 });
  });

  test("when every lane in the list is parked or done, the watcher uses the idle timer so Dijkstra tears down", () => {
    lanes("api-264", "web-13");
    status("api-264", "done: https://github.com/o/r/pull/7 merged");
    status("web-13", "parked: halted by the user");
    expect(passWatch()).toEqual({ reasons: ["no lane needed you for 18 s"], polls: 18 });
  });

  test("a lane at waiting-approval polls on approvalWaitMs, faster than waiting-verify", () => {
    lanes("api-264");
    status("api-264", "waiting-approval: https://github.com/o/r/pull/7");
    const work = () => status("api-264", "working: the requested changes next: push");
    const r = passWatch(undefined, (poll) => {
      clock = poll * 1000;
      if (poll === 10) work();
    }, 3000);
    expect(r).toEqual({ reasons: ["no lane needed you for 3 s"], polls: 10 });
    // Polls at t=0, 3s, 6s, 9s = 4 verifications in 10s (against 2 at 9s waiting interval).
    expect(verifications).toEqual(["api-264", "api-264", "api-264", "api-264"]);
  });

  test("a proof that holds goes to Linus with no pass of Dijkstra", () => {
    lanes("api-264");
    status("api-264", "working: tests next: open the PR");
    passWatch();
    const proof = "waiting-verify: https://github.com/o/r/pull/7";
    status("api-264", proof);
    // The real verify writes waiting-merge when the proof holds.
    const holds = () => status("api-264", "waiting-merge: https://github.com/o/r/pull/7");
    const work = () => status("api-264", "working: the requested changes next: push");
    const r = passWatch(undefined, (poll) => (poll === 1 && holds()) || (poll === 30 && work()));
    expect(verifications).toEqual(["api-264"]);
    expect(r).toEqual({ reasons: ["no lane needed you for 3 s"], polls: 30 });
  });

  test("a gap of the proof wakes Dijkstra one time, until the Ken writes the proof again", () => {
    lanes("api-264");
    status("api-264", "working: tests next: open the PR");
    passWatch();
    const proof = "waiting-verify: https://github.com/o/r/pull/7";
    const file = status("api-264", proof);
    proofGaps = ["the check test is fail"];
    expect(passWatch()).toEqual({ reasons: ["api-264: the proof has gaps: the check test is fail"], polls: 0 });
    expect(passWatch().reasons).toEqual(["no lane needed you for 9 s"]);
    expect(verifications).toEqual(["api-264"]);
    status("api-264", proof);
    utimesSync(file, new Date("2030-01-01T00:00:00Z"), new Date("2030-01-01T00:00:00Z"));
    expect(passWatch().polls).toBe(0);
    expect(verifications).toEqual(["api-264", "api-264"]);
  });

  test("a proof that waits for an approval is verified again after the wait of a waiting lane, with no pass in between", () => {
    lanes("api-264");
    status("api-264", "waiting-verify: https://github.com/o/r/pull/7");
    passWatch();
    expect(verifications).toEqual(["api-264"]);
    clock = 8999;
    passWatch();
    expect(verifications).toEqual(["api-264"]);
    clock = 9000;
    passWatch();
    expect(verifications).toEqual(["api-264", "api-264"]);
  });

  test("a lane at waiting-approval gets no timed pass, and its proof is verified again after the wait of a waiting lane", () => {
    lanes("api-264");
    status("api-264", "waiting-approval: https://github.com/o/r/pull/7");
    const work = () => status("api-264", "working: the requested changes next: push");
    const r = passWatch(undefined, (poll) => {
      clock = poll * 1000;
      if (poll === 20) work();
    });
    expect(r).toEqual({ reasons: ["no lane needed you for 3 s"], polls: 20 });
    expect(verifications).toEqual(["api-264", "api-264", "api-264"]);
  });

  test("a verify that fails wakes Dijkstra with the error", () => {
    lanes("api-264");
    status("api-264", "waiting-verify: https://github.com/o/r/pull/7");
    proofGaps = new Error("gh pr view: HTTP 502");
    expect(passWatch().reasons).toEqual(["api-264: bell-labs verify failed: gh pr view: HTTP 502"]);
  });

  test("a pane that stops ends the wait", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const o = opts(claude, (cmd) => cmd === "sleep");
    const ken = spawn(paths, { role: "ken", id: "api-264", difficulty: "medium", cwd: bin }, o);
    lanes("api-264");
    status("api-264", "working: tests next: open the PR");
    expect(passWatch(o).polls).toBe(3);
    tmux(["kill-window", "-t", ken.target]);
    expect(passWatch(o)).toEqual({ reasons: ["api-264: the pane stopped"], polls: 0 });
  });

  test("a look at the panes is one tmux call, whatever the count of lanes", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const o = opts(claude, (cmd) => cmd === "sleep");
    for (const id of ["api-264", "api-301", "web-12"]) spawn(paths, { role: "ken", id, difficulty: "medium", cwd: bin }, o);
    lanes("api-264", "api-301", "web-12");
    let calls = 0;
    const counted: SessionOpts = { ...o, tmux: (args, input) => (calls++, o.tmux(args, input)) };
    // One look before the first poll, and one look for each poll and the last: each look is one call.
    const { polls } = passWatch(counted);
    expect(calls).toBe(polls + 2);
  });

    test("a lane at 40% of its context ends the wait one time", () => {
    lanes("api-264");
    status("api-264", "working: tests next: open the PR");
    context("api-264", 39);
    passWatch();
    context("api-264", 43);
    expect(passWatch()).toEqual({ reasons: ["api-264: context 43%"], polls: 0 });
    expect(passWatch().reasons).toEqual(["no lane needed you for 3 s"]);
  });

  test("while Bell Labs is halted, the wait ends only at the resume", () => {
    lanes("api-264");
    status("api-264", "working: tests next: open the PR");
    writeFileSync(haltFile(paths), "halted\n");
    expect(passWatch(undefined, (poll) => poll === 20 && resume(paths))).toEqual({ reasons: ["Bell Labs resumed"], polls: 20 });
  });

  test("the watcher records its pid while it waits, and the time of its end after", () => {
    lanes("api-264");
    status("api-264", "working: tests next: open the PR");
    const file = join(paths.state, "dijkstra", "dijkstra-1", "watcher");
    let during: unknown;
    passWatch(undefined, (poll) => poll === 1 && (during = JSON.parse(readFileSync(file, "utf8"))));
    expect(during).toMatchObject({ pid: process.pid });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ pid: null, at: expect.any(Number) });
  });

  describe("a Dijkstra with no watcher", () => {
    const spawnedAt = new Date("2026-12-07T19:00:00Z");
    const minutes = (n: number) => new Date(spawnedAt.getTime() + n * 60_000);
    const watcher = (record: { pid: number | null; at: number }) => writeFileSync(join(paths.state, "dijkstra", "dijkstra-1", "watcher"), JSON.stringify(record));
    const watcherEvents = () => pending(paths).filter((e) => e.status.startsWith("dijkstra:"));
    // A process that ended: its pid names no live process.
    const deadPid = () => Bun.spawnSync(["true"]).pid;

    beforeEach(() => {
      writeFileSync(
        join(paths.state, "sessions.json"),
        JSON.stringify({ sessions: [{ id: "dijkstra-1", role: "dijkstra", profile: "claude", harness: "claude", mux: "tmux", target: "@1", cwd: paths.home, spawnedAt: spawnedAt.toISOString(), model: "sonnet", effort: "high" }] }),
      );
      lanes("api-264");
      status("api-264", "working: tests next: open the PR");
    });

    test("wakes Linus one time when a lane works and no watcher ran for 10 minutes", () => {
      scan(paths, minutes(9));
      expect(watcherEvents()).toEqual([]);
      scan(paths, minutes(10));
      expect(watcherEvents()).toMatchObject([{ lane: "dijkstra-1", status: "dijkstra: no watcher runs while a lane needs dijkstra-1" }]);
      scan(paths, minutes(30));
      expect(watcherEvents()).toHaveLength(1);
    });

    test("a lane at waiting-approval needs the watcher, because only the watcher sees the approval", () => {
      status("api-264", "waiting-approval: https://github.com/o/r/pull/7");
      scan(paths, minutes(10));
      expect(watcherEvents()).toHaveLength(1);
    });

    test("with no record, the last look of the watcher counts as its end", () => {
      const look = join(paths.state, "dijkstra", "dijkstra-1", "watch.json");
      writeFileSync(look, "{}");
      utimesSync(look, minutes(25), minutes(25));
      scan(paths, minutes(30));
      expect(watcherEvents()).toEqual([]);
      scan(paths, minutes(35));
      expect(watcherEvents()).toHaveLength(1);
    });

    test("is not an event while its watcher lives, in the grace after the watcher ended, or while each lane waits on the user", () => {
      watcher({ pid: process.pid, at: spawnedAt.getTime() });
      scan(paths, minutes(60));
      watcher({ pid: null, at: minutes(55).getTime() });
      scan(paths, minutes(60));
      watcher({ pid: deadPid(), at: minutes(5).getTime() });
      status("api-264", "waiting-merge: https://github.com/o/r/pull/7");
      scan(paths, minutes(60));
      expect(watcherEvents()).toEqual([]);
      status("api-264", "working: the requested changes next: push");
      scan(paths, minutes(61));
      expect(watcherEvents()).toHaveLength(1);
    });
  });
});
