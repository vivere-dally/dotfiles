import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgePush } from "../lib/push-guard.ts";
import { run } from "../lib/state.ts";

const CLI = join(import.meta.dir, "..", "bin", "bell-labs.ts");

const git = (cwd: string, ...args: string[]) => {
  const r = run("git", args, cwd);
  if (!r.ok) throw new Error(`git ${args.join(" ")}: ${r.err}`);
  return r.out;
};

let clone: string;

beforeAll(() => {
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@e" });
  const root = mkdtempSync(join(tmpdir(), "push-guard-"));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "trunk", origin);
  clone = join(root, "clone");
  git(root, "clone", "-q", origin, clone);
  writeFileSync(join(clone, "a"), "a\n");
  git(clone, "add", "a");
  git(clone, "commit", "-q", "-m", "a");
  git(clone, "push", "-q", "-u", "origin", "trunk");
  git(clone, "remote", "set-head", "origin", "trunk");
  git(clone, "switch", "-q", "-c", "fix/12-thing");
  git(clone, "push", "-q", "-u", "origin", "fix/12-thing");
});

const judge = (command: string, cwd = clone) => judgePush(command, cwd).decision;

// Each hook call starts bun. While live lanes load the machine, each start can take more than a second.
setDefaultTimeout(20_000);

describe("a force-push with a lease", () => {
  test("to a lane branch is allowed, in each spelling of the target", () => {
    for (const command of [
      "git push --force-with-lease origin fix/12-thing",
      "git push --force-with-lease=fix/12-thing:0123abc origin fix/12-thing",
      "git push --force-with-lease --force-if-includes -u origin fix/12-thing",
      "git push --force-with-lease origin HEAD",
      "git push --force-with-lease origin HEAD:fix/12-thing",
      "git push --force-with-lease origin refs/heads/fix/12-thing",
      "git push --force-with-lease",
      `git -C ${clone} push --force-with-lease origin fix/12-thing`,
    ]) {
      expect({ command, decision: judge(command) }).toEqual({ command, decision: "allow" });
    }
  });

  test("to the default branch is denied, in each spelling of the target, also when it is not named main", () => {
    for (const command of [
      "git push --force-with-lease origin trunk",
      "git push --force-with-lease origin refs/heads/trunk",
      "git push --force-with-lease origin fix/12-thing:trunk",
      "git push --force-with-lease origin HEAD:refs/heads/trunk",
      "git push --force-with-lease origin main",
      "git push --force-with-lease origin fix/12-thing master",
    ]) {
      expect({ command, decision: judge(command) }).toEqual({ command, decision: "deny" });
    }
  });

  test("of HEAD, or with no target, on the default branch is denied", () => {
    git(clone, "switch", "-q", "trunk");
    try {
      expect(judge("git push --force-with-lease origin HEAD")).toBe("deny");
      expect(judge("git push --force-with-lease")).toBe("deny");
    } finally {
      git(clone, "switch", "-q", "fix/12-thing");
    }
  });

  test("with an output filter at the end gets the same decision as without it", () => {
    for (const filter of [" 2>&1", " | tail -1", " 2>&1 | tail -2", " 2>&1|tail -2", " | head -n 3", " 2>&1 | head -n5"]) {
      expect({ filter, decision: judge(`git push -q --force-with-lease=fix/12-thing:0123abc origin fix/12-thing${filter}`) }).toEqual({ filter, decision: "allow" });
      expect({ filter, decision: judge(`git push --force-with-lease origin trunk${filter}`) }).toEqual({ filter, decision: "deny" });
    }
  });

  test("gives the reason with the branch", () => {
    expect(judgePush("git push --force-with-lease origin trunk", clone).reason).toContain("the default branch trunk");
  });
});

describe("each other push is left to the normal permission flow", () => {
  test("commands that are not one plain lease push get no decision", () => {
    for (const command of [
      "git push origin fix/12-thing",
      "git push --force origin fix/12-thing",
      "git push -f origin fix/12-thing",
      "git push --force-with-lease --force origin fix/12-thing",
      "git push --force-with-lease origin +fix/12-thing",
      "git push --force-with-lease origin :fix/12-thing",
      "git push --force-with-lease --delete origin fix/12-thing",
      "git push --force-with-lease --all origin",
      "git push --force-with-lease --mirror origin",
      "git push --force-with-lease --tags origin",
      "git push --force-with-lease --no-verify origin fix/12-thing",
      "git push --force-with-lease upstream fix/12-thing",
      "git push --force-with-lease git@github.com:o/r.git fix/12-thing",
      "git push --force-with-lease origin refs/tags/v1",
      "git push --force-with-lease origin fix/12-thing && rm -rf /",
      "git push --force-with-lease origin $(git branch --show-current)",
      "git push --force-with-lease origin fix/12-thing; git push origin main",
      'git push --force-with-lease origin "fix/12-thing"',
      "git push --force-with-lease origin fix/12-thing 2>&1 | tail -1 | sh",
      "git push --force-with-lease origin fix/12-thing | tail -1; git push origin main",
      "git push --force-with-lease origin fix/12-thing 2>&1 | grep -v remote",
      "git push --force-with-lease origin fix/12-thing > out.txt",
      "git push --force-with-lease origin fix/12-thing 2>&1 | tail -1 && rm -rf /",
      "git push --force-with-lease origin fix/12-thing | tail",
      "git status",
      "echo git push --force-with-lease origin fix/12-thing",
      "env GIT_SSH_COMMAND=/tmp/x git push --force-with-lease origin fix/12-thing",
      "bell-labs permit -- git push --force-with-lease origin fix/12-thing",
    ]) {
      expect({ command, decision: judge(command) }).toEqual({ command, decision: undefined });
    }
  });

  test("a folder that is not a git repository gets no decision", () => {
    expect(judge("git push --force-with-lease origin fix/12-thing", tmpdir())).toBeUndefined();
  });
});

describe("the guard-push hook command", () => {
  const hook = (command: string, cwd = clone) =>
    Bun.spawnSync(["bun", CLI, "guard-push"], { stdin: new TextEncoder().encode(JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd })) });

  test("prints the PreToolUse decision for an allowed and a denied push", () => {
    const allowed = hook("git push --force-with-lease origin fix/12-thing");
    expect(allowed.exitCode).toBe(0);
    expect(JSON.parse(allowed.stdout.toString()).hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "allow" });
    expect(JSON.parse(hook("git push --force-with-lease origin trunk").stdout.toString()).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  test("prints nothing for each other command, and for input that it cannot read, so that the normal flow decides", () => {
    for (const result of [hook("git push origin fix/12-thing"), hook("ls"), Bun.spawnSync(["bun", CLI, "guard-push"], { stdin: new TextEncoder().encode("not json") })]) {
      expect({ exitCode: result.exitCode, stdout: result.stdout.toString() }).toEqual({ exitCode: 0, stdout: "" });
    }
  });
});
