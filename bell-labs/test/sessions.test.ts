import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ack, pending, scan, watch } from "../lib/events.ts";
import { claudeArgs, DEFAULT_SESSION_OPTS, peek, type SessionOpts, sessionsMarkdown, spawn, steer, teardown, writeLinusSettings } from "../lib/sessions.ts";
import { init, pathsFor, type Paths, run } from "../lib/state.ts";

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

const opts = (claude: string, isClaude: (cmd: string) => boolean): SessionOpts => ({
  ...DEFAULT_SESSION_OPTS,
  tmux,
  claude,
  isClaude,
  spawnTimeoutMs: 3000,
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
  test("a Ken starts as its agent, with the session settings, in auto mode", () => {
    const args = claudeArgs({ role: "ken", id: "api-264", model: "opus", effort: "high", prompt: "Read your brief" });
    expect(args.slice(0, 2)).toEqual(["--agent", "ken-thompson"]);
    expect(args[3]).toEndWith("bell-labs/settings/session.json");
    expect(args).toContain("auto");
    expect(args.slice(-5)).toEqual(["--model", "opus", "--effort", "high", "Read your brief"]);
  });
});

describe("Linus settings", () => {
  const settingsFile = () => join(paths.home, ".claude", "settings.json");

  test("plain claude in the home folder starts Linus", () => {
    writeLinusSettings(paths);
    const settings = JSON.parse(readFileSync(settingsFile(), "utf8"));
    expect(settings.agent).toBe("linus-torvalds");
    expect(settings.env).toEqual({ BELL_LABS_ROLE: "linus", BELL_LABS_HOME: paths.home, BELL_LABS_ID: "linus-work" });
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
    expect(settings.permissions.allow).toEqual(["Bash(ls *)"]);
    expect(settings.permissions.deny[0]).toBe("Read(./.env)");
    expect(settings.hooks.Stop).toHaveLength(1);
    expect(settings.hooks.SessionStart).toHaveLength(1);
  });
});

describe("spawn", () => {
  test("a session counts only when its pane runs the expected program", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const got = spawn(paths, { role: "ken", id: "api-264", cwd: bin }, opts(claude, (cmd) => cmd === "sleep"));
    expect(got.running).toBe(true);
    expect(got.target).toMatch(/^@\d+$/);
    expect(tmux(["display-message", "-p", "-t", got.target, "#{session_name}:#{window_name}"]).out).toBe("bell-labs-work:api-264");
    expect(sessionsMarkdown(paths, opts(claude, (cmd) => cmd === "sleep"))).toContain("| api-264 | ken | runs Claude |");
  });

  test("the session gets the Bell Labs environment", () => {
    const claude = fakeClaude("claude-env", 'echo "ROLE=$BELL_LABS_ROLE ID=$BELL_LABS_ID HOME=$BELL_LABS_HOME"; exec sleep 300');
    const o = opts(claude, (cmd) => cmd === "sleep");
    spawn(paths, { role: "ken", id: "api-301", cwd: bin }, o);
    expect(peek(paths, "api-301", 20, o)).toContain(`ROLE=ken ID=api-301 HOME=${paths.home}`);
  });

  test("a pane that dies is not counted, and its output comes back", () => {
    const claude = fakeClaude("claude-dies", 'echo "invalid agent: ken-thompson"; exit 1');
    const got = spawn(paths, { role: "ken", id: "api-400", cwd: bin }, opts(claude, (cmd) => cmd === "sleep"));
    expect(got.running).toBe(false);
    expect(got.detail).toContain("invalid agent: ken-thompson");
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
    expect(() => spawn(paths, { role: "ken", id: "api-264", cwd: bin }, o)).toThrow("already exists in bell-labs-work");
  });

  test("Linus is not spawned in tmux", () => {
    expect(() => spawn(paths, { role: "linus", id: "linus", cwd: bin }, opts("x", () => true))).toThrow("terminal of the user");
  });
});

describe("steer, peek, and teardown", () => {
  test("a steered message arrives in the pane, with its lines", () => {
    const claude = fakeClaude("claude-cat", "exec cat");
    const o = opts(claude, (cmd) => cmd === "cat");
    spawn(paths, { role: "ken", id: "api-264", cwd: bin }, o);
    steer(paths, "api-264", "first line\nsecond line", o);
    Bun.sleepSync(300);
    const screen = peek(paths, "api-264", 20, o);
    expect(screen).toContain("first line");
    expect(screen).toContain("second line");
  });

  test("teardown closes the window and forgets the session", () => {
    const claude = fakeClaude("claude-ok", "exec sleep 300");
    const o = opts(claude, (cmd) => cmd === "sleep");
    const got = spawn(paths, { role: "ken", id: "api-264", cwd: bin }, o);
    teardown(paths, "api-264", o);
    expect(tmux(["display-message", "-p", "-t", got.target, "x"]).ok).toBe(false);
    expect(() => steer(paths, "api-264", "hello", o)).toThrow("no session named api-264");
  });
});

describe("events", () => {
  const status = (lane: string, line: string) => {
    mkdirSync(join(paths.state, "lanes", lane), { recursive: true });
    writeFileSync(join(paths.state, "lanes", lane, "status"), `${line}\n`);
  };

  test("a status that needs Linus becomes an event, a working status does not", () => {
    status("api-264", "working: tests next: open the PR");
    status("api-301", "needs-decision: keep the old endpoint?");
    scan(paths);
    expect(pending(paths)).toMatchObject([{ lane: "api-301", status: "needs-decision: keep the old endpoint?" }]);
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

  test("watch returns pending events at once, and they stay until Linus acknowledges them", () => {
    status("api-301", "done: https://github.com/o/r/pull/1 merged");
    const first = watch(paths, { pollMs: 10, timeoutMs: 50, sleep: Bun.sleepSync });
    expect(first).toHaveLength(1);
    expect(watch(paths, { pollMs: 10, timeoutMs: 50, sleep: Bun.sleepSync })).toHaveLength(1);
    expect(ack(paths, first.map((e) => e.id))).toBe(1);
    expect(watch(paths, { pollMs: 10, timeoutMs: 50, sleep: Bun.sleepSync })).toEqual([]);
  });

  test("the status line script records the context use of a session", () => {
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "statusline.ts")], {
      stdin: new TextEncoder().encode(JSON.stringify({ model: { display_name: "Opus" }, context_window: { used_percentage: 81.6 } })),
      env: { ...process.env, BELL_LABS_HOME: paths.home, BELL_LABS_ID: "api-264", BELL_LABS_ROLE: "ken" },
    });
    expect(r.stdout.toString().trim()).toBe("ken api-264 · Opus · ctx 82%");
    expect(readFileSync(join(paths.state, "context", "api-264"), "utf8")).toBe("82\n");
  });
});
