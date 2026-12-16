import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyHookAnswer } from "../lib/agy-hook.ts";
import { AGY_AGENTS, AGY_FRONT_MATTER, agySubagent, CLAUDE_AGENTS } from "../lib/pi-agents.ts";
import { AGY_HOOKS, AGY_SETTINGS, SESSION_SETTINGS } from "../lib/sessions.ts";
import { run } from "../lib/state.ts";

const CLI = join(import.meta.dir, "..", "bin", "bell-labs.ts");
const DENY = (JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")) as { permissions: { deny: string[] } }).permissions.deny;

const git = (cwd: string, ...args: string[]) => {
  const r = run("git", args, cwd);
  if (!r.ok) throw new Error(`git ${args.join(" ")}: ${r.err}`);
  return r.out;
};

let clone: string;
let home: string;

beforeAll(() => {
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@e" });
  const root = mkdtempSync(join(tmpdir(), "bell-labs-agy-"));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  clone = join(root, "clone");
  git(root, "clone", "-q", origin, clone);
  writeFileSync(join(clone, "a"), "a\n");
  git(clone, "add", "a");
  git(clone, "commit", "-q", "-m", "a");
  git(clone, "push", "-q", "-u", "origin", "main");
  git(clone, "remote", "set-head", "origin", "main");
  git(clone, "switch", "-q", "-c", "fix/12-thing");
  home = join(root, "home");
  mkdirSync(join(home, ".bell-labs"), { recursive: true });
  writeFileSync(join(home, ".bell-labs", "clones.json"), '{"clones":[]}\n');
});

const KEN = { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: "/h", BELL_LABS_ID: "api-264" };
const pre = (command: string, cwd = clone) => ({ hookEventName: "PreToolUse", cwd, toolCall: { name: "run_command", args: { CommandLine: command, WaitMsBeforeAsync: 500 } } });

describe("the agy hook of a Bell Labs session", () => {
  test("denies each command that a deny rule of the session settings names, with the rule", () => {
    for (const command of ["git push origin main", "cd api && git push origin HEAD:main", "gh pr merge 12 --rebase --admin"]) {
      const answer = agyHookAnswer(pre(command), KEN, DENY);
      expect({ command, decision: answer.decision }).toEqual({ command, decision: "deny" });
      expect(answer.reason).toStartWith("Bell Labs denies this command (Bash(");
    }
  });

  test("denies a force-push with a lease to the default branch, and lets one to a lane branch run", () => {
    // The deny rules see only the plain form, thus `-C` leaves the push to the push guard.
    expect(agyHookAnswer(pre("git -C . push --force-with-lease origin HEAD:main"), KEN, DENY)).toEqual({ decision: "deny", reason: expect.stringContaining("no force-push to") });
    expect(agyHookAnswer(pre("git push --force-with-lease origin fix/12-thing"), KEN, DENY)).toEqual({});
  });

  test("a Linus in its home gets the deny rules with no environment, also when toolCall.args.Cwd points into a clone", () => {
    expect(agyHookAnswer(pre("git push origin main", home), {}, DENY).decision).toBe("deny");
    expect(
      agyHookAnswer({ hookEventName: "PreToolUse", cwd: home, toolCall: { name: "run_command", args: { CommandLine: "git push origin main", Cwd: clone } } }, {}, DENY).decision,
    ).toBe("deny");
    expect(
      agyHookAnswer(
        { hookEventName: "PreToolUse", cwd: home, toolCall: { name: "run_command", args: { CommandLine: "git -C . push --force-with-lease origin HEAD:main", Cwd: clone } } },
        {},
        DENY,
      ),
    ).toEqual({ decision: "deny", reason: expect.stringContaining("no force-push to") });
  });

  test("a read-only review run denies BypassSandbox while keeping sandboxed commands allowed", () => {
    const reviewEnv = { BELL_LABS_ROLE: "review", BELL_LABS_HOME: "/h" };
    expect(
      agyHookAnswer({ hookEventName: "PreToolUse", cwd: clone, toolCall: { name: "run_command", args: { CommandLine: "git status", BypassSandbox: true } } }, reviewEnv, DENY),
    ).toEqual({ decision: "deny", reason: "Bell Labs denies BypassSandbox in a read-only review" });
    expect(
      agyHookAnswer({ hookEventName: "PreToolUse", cwd: clone, toolCall: { name: "run_command", args: { CommandLine: "git status", BypassSandbox: false } } }, reviewEnv, DENY),
    ).toEqual({});
  });

  test("a folder with only machine state (.bell-labs/permits.db) is not detected as a Bell Labs home", () => {
    const user = mkdtempSync(join(tmpdir(), "bell-labs-machine-only-"));
    mkdirSync(join(user, ".bell-labs"), { recursive: true });
    writeFileSync(join(user, ".bell-labs", "permits.db"), "");
    expect(agyHookAnswer(pre("git push origin main", user), {}, DENY)).toEqual({});
  });

  test("answers {} for each other command, a session that is not Bell Labs, and each other tool or event, because agy rejects each other key", () => {
    expect(agyHookAnswer(pre("bun test"), KEN, DENY)).toEqual({});
    expect(agyHookAnswer(pre("git push origin main"), {}, DENY)).toEqual({});
    expect(agyHookAnswer({ hookEventName: "PreToolUse", cwd: clone, toolCall: { name: "write_file", args: { Path: "/x" } } }, KEN, DENY)).toEqual({});
    expect(agyHookAnswer({ hookEventName: "Stop", cwd: clone }, KEN, DENY)).toEqual({});
  });

  test("the hook command denies through agy, and answers {} for input that it cannot read", () => {
    const hook = (stdin: string) =>
      Bun.spawnSync(["bun", CLI, "agy-hook"], { stdin: new TextEncoder().encode(stdin), env: { ...process.env, ...KEN } });
    const denied = hook(JSON.stringify(pre("git push origin main")));
    expect(denied.exitCode).toBe(0);
    expect(JSON.parse(denied.stdout.toString())).toEqual({ decision: "deny", reason: "Bell Labs denies this command (Bash(git push * main))" });
    for (const r of [hook(JSON.stringify(pre("ls"))), hook("not json")]) expect({ exitCode: r.exitCode, stdout: r.stdout.toString().trim() }).toEqual({ exitCode: 0, stdout: "{}" });
  });
});

describe("the agy files that scripts/llm-capabilities.sh merges", () => {
  test("the hooks group runs the agy hook before each run_command", () => {
    const hooks = JSON.parse(readFileSync(AGY_HOOKS, "utf8")) as Record<string, Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]>>;
    expect(Object.keys(hooks)).toEqual(["bell-labs"]);
    const [group] = hooks["bell-labs"].PreToolUse;
    expect(group.matcher).toBe("run_command");
    expect(group.hooks[0].command).toEndWith('bell-labs/bin/bell-labs.ts" agy-hook');
  });

  test("the status line runs below the built-in one, because agy uses one status line for each session of the user", () => {
    const settings = JSON.parse(readFileSync(AGY_SETTINGS, "utf8")) as { statusLine: { type: string; command: string; stack_with_default: boolean } };
    expect(settings.statusLine).toEqual({ type: "command", command: expect.stringContaining("bell-labs/bin/statusline.ts"), stack_with_default: true });
  });

  test("each agy subagent file is the Claude Code prompt with agy front matter, and the committed files are current", () => {
    for (const name of Object.keys(AGY_FRONT_MATTER)) {
      const claude = readFileSync(join(CLAUDE_AGENTS, `${name}.md`), "utf8");
      const agy = agySubagent(name, claude);
      expect(agy).toStartWith(`---\nname: ${name}\n`);
      expect(agy).toContain("\nsubagent: true\nmainAgent: false\ntools:\n  - read_file\n");
      expect(agy).not.toContain("model:");
      expect(agy.slice(agy.indexOf("-->") + 4).trim()).toBe(claude.slice(claude.indexOf("\n---\n") + 5).trim());
      expect(readFileSync(join(AGY_AGENTS, `${name}.md`), "utf8")).toBe(agy);
    }
  });
});
