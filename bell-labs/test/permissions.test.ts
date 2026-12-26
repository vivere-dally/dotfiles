import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import registerPermissionGate, { type PermissionGateEventName, type PermissionGateHandler } from "../../llm-capabilities/adapters/pi/permission-gate.ts";
import { deniedBy, denyMatchers } from "../pi/bell-labs.ts";
import { agyHookAnswer } from "../lib/agy-hook.ts";
import { AGY_SETTINGS, SESSION_SETTINGS, writeLinusSettings } from "../lib/sessions.ts";
import { init, pathsFor } from "../lib/state.ts";

const ROOT = join(import.meta.dir, "..");
const SUBCOMMANDS = new Set(["acquire", "release", "ack", "check", "theo", "codex", "agent", "status", "list", "show", "archive", "seal", "prepare", "commit", "reindex"]);
/** `bell-labs permit -- <command>` runs a command under a permit. No allow rule may cover it: auto mode would skip its classifier for each wrapped command, and the wrapper takes any command. */
const WRAPPER = "permit";

/** Each `bell-labs <command>` that a role prompt, a protocol document, or a harness line of a prompt tells a role to run. */
const protocolCommands = (): string[] => {
  const files = [...readdirSync(join(ROOT, "prompts")).map((f) => join(ROOT, "prompts", f)), ...readdirSync(join(ROOT, "docs")).map((f) => join(ROOT, "docs", f)), join(ROOT, "lib", "sessions.ts")];
  const commands = new Set<string>();
  for (const file of files) {
    for (const [, command, sub] of readFileSync(file, "utf8").matchAll(/`bell-labs ([a-z][a-z-]*)(?: ([a-z]+))?/g)) {
      commands.add(sub && SUBCOMMANDS.has(sub) ? `${command} ${sub}` : command);
    }
  }
  return [...commands].sort();
};

/** The command line that a role runs, with the arguments of a real call. */
const example = (command: string): string => `bell-labs ${command} api-264 --lines 40`;

/** Claude Code matches `Bash(<prefix> *)` on a word boundary, and `Bash(<command>)` on the full command. */
const allowedBy = (rules: string[], line: string): boolean =>
  rules.some((rule) => {
    const body = rule.match(/^Bash\((.*)\)$/)?.[1];
    if (!body) return false;
    return body.endsWith(" *") ? line === body.slice(0, -2) || line.startsWith(body.slice(0, -1)) : line === body;
  });

const allowRules = (): string[] => (JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")) as { permissions: { allow?: string[] } }).permissions.allow ?? [];

describe("the protocol commands in Claude Code", () => {
  test("the documents name the commands that each role runs", () => {
    expect(protocolCommands()).toEqual(expect.arrayContaining(["watch", "dijkstra-watch", "review theo", "review agent", "verify", "land", "models", "revert", "spawn", "findings check", "clone acquire", "permit", "permit status"]));
  });

  test("an allow rule of the session settings covers each command, with and without arguments, so auto mode does not ask its classifier", () => {
    const rules = allowRules();
    for (const command of protocolCommands().filter((c) => c !== WRAPPER)) {
      expect({ command, bare: allowedBy(rules, `bell-labs ${command}`), withArgs: allowedBy(rules, example(command)) }).toEqual({ command, bare: true, withArgs: true });
    }
  });

  test("no allow rule covers the permit wrapper, so auto mode judges each wrapped command", () => {
    const rules = allowRules();
    for (const line of ["bell-labs permit", "bell-labs permit -- rm -rf /", "bell-labs permit -- sh -c 'rm -rf ~'", "bell-labs permit -- gh pr merge 5 --admin"]) {
      expect({ line, allowed: allowedBy(rules, line) }).toEqual({ line, allowed: false });
    }
  });

  test("no allow rule covers a grant of a longer run, so auto mode judges each grant", () => {
    expect(allowedBy(allowRules(), "bell-labs permit grant api-264 7200")).toBe(false);
  });

  test("no allow rule covers every bell-labs command, because auto mode drops a broad rule", () => {
    expect(allowRules().some((rule) => /^Bash\(bell-labs \*?\)$/.test(rule))).toBe(false);
    expect(allowedBy(allowRules(), "bell-labs init")).toBe(false);
  });

  test("Linus gets the same allow rules, next to the rules of the user", () => {
    const root = mkdtempSync(join(tmpdir(), "bell-labs-permissions-"));
    mkdirSync(join(root, "work"));
    const paths = pathsFor(join(root, "work"), join(root, "machine"));
    init(paths);
    const settings = JSON.parse(readFileSync(writeLinusSettings(paths), "utf8"));
    expect(settings.permissions.allow).toEqual(allowRules());
    writeLinusSettings(paths);
    expect(JSON.parse(readFileSync(join(paths.home, ".claude", "settings.json"), "utf8")).permissions.allow).toEqual(allowRules());
  });
});

describe("the push guard hook", () => {
  type Hooks = Record<string, { matcher?: string; hooks: { command: string; if?: string }[] }[]>;
  const guard = (hooks: Hooks | undefined) => (hooks?.PreToolUse ?? []).flatMap((group) => group.hooks.filter((h) => h.command.endsWith(" guard-push")).map((h) => ({ ...h, matcher: group.matcher })));

  test("each Ken and Dijkstra runs the push guard before each git command", () => {
    const hooks = (JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")) as { hooks: Hooks }).hooks;
    expect(guard(hooks).map((h) => h.if)).toEqual(["Bash(git *)"]);
  });

  test("Linus gets the push guard next to its own hooks", () => {
    const root = mkdtempSync(join(tmpdir(), "bell-labs-guard-"));
    mkdirSync(join(root, "work"));
    const paths = pathsFor(join(root, "work"), join(root, "machine"));
    init(paths);
    mkdirSync(join(paths.home, ".claude"), { recursive: true });
    writeFileSync(join(paths.home, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "mine" }] }] } }));
    writeLinusSettings(paths);
    writeLinusSettings(paths);
    const hooks = (JSON.parse(readFileSync(join(paths.home, ".claude", "settings.json"), "utf8")) as { hooks: Hooks }).hooks;
    expect(guard(hooks)).toHaveLength(1);
    expect(hooks.PreToolUse[0].hooks[0].command).toBe("mine");
    expect(hooks.SessionStart).toHaveLength(1);
  });
});

describe("the protocol commands in Pi", () => {
  const gate = (): PermissionGateHandler => {
    const handlers = new Map<PermissionGateEventName, PermissionGateHandler>();
    registerPermissionGate({ on: (event, handler) => handlers.set(event, handler), registerCommand: () => {} });
    const handler = handlers.get("tool_call");
    if (!handler) throw new Error("the permission gate registered no tool_call handler");
    return handler;
  };
  // No UI: a command that the gate wants to confirm is blocked, as in a Bell Labs pane.
  const ctx = { cwd: tmpdir(), hasUI: false, ui: { confirm: async () => false } };

  for (const mode of ["strict", "unattended"]) {
    test(`the permission gate lets each command run in ${mode} mode`, async () => {
      process.env.PI_GATE_MODE = mode;
      try {
        const toolCall = gate();
        for (const command of protocolCommands()) {
          expect({ command, decision: await toolCall({ toolName: "bash", input: { command: example(command) } }, ctx) }).toEqual({ command, decision: undefined });
        }
      } finally {
        delete process.env.PI_GATE_MODE;
      }
    });
  }

  test("the permission gate judges the command inside the permit wrapper as it judges the bare command", async () => {
    process.env.PI_GATE_MODE = "unattended";
    try {
      const toolCall = gate();
      const judge = (command: string) => toolCall({ toolName: "bash", input: { command } }, ctx);
      for (const bare of ["git push --force origin main", "rm -rf /", "git reset --hard", "touch /etc/bell-labs-gate"]) {
        const decision = await judge(bare);
        expect({ bare, block: decision?.block }).toEqual({ bare, block: true });
        for (const wrapped of [`bell-labs permit -- ${bare}`, `bell-labs permit --repo api -- ${bare}`]) {
          expect({ wrapped, decision: await judge(wrapped) }).toEqual({ wrapped, decision });
        }
        // An option of `env` with a value must not hide the command from the gate.
        for (const wrapped of [`env -u CLAUDECODE ${bare}`, `bell-labs permit -- env -u CLAUDECODE -C /tmp ${bare}`, `env -S '${bare}'`]) {
          expect({ wrapped, block: (await judge(wrapped))?.block }).toEqual({ wrapped, block: true });
        }
      }
      expect(await judge("bell-labs permit --repo api -- bun test")).toBeUndefined();
    } finally {
      delete process.env.PI_GATE_MODE;
    }
  });

  test("the deny rules of the Bell Labs extension block no command", () => {
    const matchers = denyMatchers((JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")) as { permissions: { deny: string[] } }).permissions.deny);
    for (const command of protocolCommands()) expect({ command, denied: deniedBy(example(command), matchers) }).toEqual({ command, denied: undefined });
  });
});

describe("the protocol commands in agy", () => {
  const agyAllowRules = (): string[] => (JSON.parse(readFileSync(AGY_SETTINGS, "utf8")) as { permissions?: { allow?: string[] } }).permissions?.allow ?? [];
  /** agy matches `command(<prefix>)` on a word prefix boundary. */
  const agyAllowedBy = (rules: string[], line: string): boolean =>
    rules.some((rule) => {
      const prefix = rule.match(/^command\((.*)\)$/)?.[1];
      return prefix !== undefined && (line === prefix || line.startsWith(`${prefix} `));
    });

  test("the agy hook of a Bell Labs session denies no command of the protocol", () => {
    const deny = (JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")) as { permissions: { deny: string[] } }).permissions.deny;
    const env = { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: "/h", BELL_LABS_ID: "api-264" };
    for (const command of protocolCommands()) {
      const answer = agyHookAnswer({ hookEventName: "PreToolUse", cwd: tmpdir(), toolCall: { name: "run_command", args: { CommandLine: example(command) } } }, env, { denyRules: deny, startText: () => "" });
      expect({ command, answer }).toEqual({ command, answer: {} });
    }
  });

  test("an allow rule of agy-settings.json covers each safe protocol command, with and without arguments", () => {
    const rules = agyAllowRules();
    for (const command of protocolCommands().filter((c) => c !== WRAPPER)) {
      expect({ command, bare: agyAllowedBy(rules, `bell-labs ${command}`), withArgs: agyAllowedBy(rules, example(command)) }).toEqual({ command, bare: true, withArgs: true });
    }
  });

  test("no agy allow rule covers the permit wrapper, a permit grant, init, or a broad bell-labs prefix", () => {
    const rules = agyAllowRules();
    expect(rules.some((rule) => /^command\(bell-labs\)$/.test(rule))).toBe(false);
    for (const line of ["bell-labs permit", "bell-labs permit -- rm -rf /", "bell-labs permit grant api-264 7200", "bell-labs init"]) {
      expect({ line, allowed: agyAllowedBy(rules, line) }).toEqual({ line, allowed: false });
    }
  });
});
