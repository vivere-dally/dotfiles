import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import registerBellLabs, { type BellLabsOpts, deniedBy, denyMatchers, detectSession, eventsMessage, passMessage, type Pi, UNCHANGED_RETRY_MS } from "../pi/bell-labs.ts";
import { CLAUDE_AGENTS, PI_AGENTS, PI_FRONT_MATTER, piAgent } from "../lib/pi-agents.ts";
import { HARNESSES, renderPrompt, ROLE_PROMPTS, SESSION_SETTINGS } from "../lib/sessions.ts";

const RULES = (JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")) as { permissions: { deny: string[] } }).permissions.deny;

describe("deny rules in Pi", () => {
  const matchers = denyMatchers(RULES);

  test.each([
    "git push origin main",
    "git push origin HEAD:main",
    "git push -u origin feat/x:main",
    "cd api && git push origin main",
    "GIT_TRACE=1 git push origin main",
    "echo $(git push origin main)",
    "gh pr merge 12 --rebase --admin",
  ])("denies %p", (command) => {
    expect(deniedBy(command, matchers)).toBeDefined();
  });

  test.each(["git push origin feat/264-api", "git push --force-with-lease origin feat/264-api", "gh pr merge 12 --rebase --match-head-commit abc"])(
    "lets %p run",
    (command) => {
      expect(deniedBy(command, matchers)).toBeUndefined();
    },
  );
});

describe("the role prompts", () => {
  test("each role prompt renders for each harness, with no placeholder left", () => {
    for (const harness of HARNESSES) {
      for (const file of Object.values(ROLE_PROMPTS)) {
        expect(renderPrompt(readFileSync(file, "utf8"), harness)).not.toContain("{{");
      }
    }
  });

  test("a placeholder with no text stops the render", () => {
    expect(() => renderPrompt("{{nothing}}", "pi")).toThrow("no pi text for {{nothing}}");
  });
});

describe("the Pi subagents", () => {
  test("each Pi file is the Claude Code prompt with Pi front matter, and the committed files are current", () => {
    for (const name of Object.keys(PI_FRONT_MATTER)) {
      const claude = readFileSync(join(CLAUDE_AGENTS, `${name}.md`), "utf8");
      const pi = piAgent(name, claude);
      expect(pi).toContain("systemPromptMode: append");
      expect(pi.slice(pi.indexOf("-->") + 4).trim()).toBe(claude.slice(claude.indexOf("\n---\n") + 5).trim());
      expect(readFileSync(join(PI_AGENTS, `${name}.md`), "utf8")).toBe(pi);
    }
  });

});

type Handlers = Record<string, ((event: unknown, ctx: unknown) => unknown)[]>;

/** A clone on the lane branch `fix/1`, whose origin has `main` as its default branch. */
const laneClone = (root: string): string => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@e" };
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const origin = join(root, "origin.git");
  const clone = join(root, "clone");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, clone);
  writeFileSync(join(clone, "a"), "a\n");
  git(clone, "add", "a");
  git(clone, "commit", "-q", "-m", "a");
  git(clone, "push", "-q", "origin", "main");
  git(clone, "remote", "set-head", "origin", "main");
  git(clone, "switch", "-q", "-c", "fix/1");
  return clone;
};

const fakePi = () => {
  const handlers: Handlers = {};
  const sent: { text: string; options?: unknown }[] = [];
  const pi: Pi = {
    on: (event, handler) => void (handlers[event] ??= []).push(handler as never),
    sendUserMessage: (text, options) => void sent.push({ text, options }),
  };
  const emit = (event: string, payload: unknown = {}, ctx: unknown = undefined) => handlers[event]?.map((h) => h(payload, ctx));
  return { pi, sent, emit };
};

describe("the bell-labs Pi extension", () => {
  let home: string;
  let saved: NodeJS.ProcessEnv;
  let timers: { fn: () => void; ms: number; cancelled: boolean }[];
  let watches: { args: string[]; done: (result: unknown) => void; failed: (error: Error) => void; stopped: boolean }[];
  let notes: string[];
  let cli: string[][];
  let usage: number | null;

  const opts: BellLabsOpts = {
    cli: (args) => {
      cli.push(args);
      return "# Linus Torvalds\nstart text";
    },
    watch: (args, done, failed) => {
      // Each test gives a watcher the result type of its command.
      const w = { args, done: done as (result: unknown) => void, failed, stopped: false };
      watches.push(w);
      return () => void (w.stopped = true);
    },
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cancelled: false };
      timers.push(timer);
      return () => void (timer.cancelled = true);
    },
    denyRules: () => RULES,
    agentDir: () => join(home, "agent"),
  };
  const ctx = (cwd: string, hasUI = true) => ({
    cwd,
    hasUI,
    getContextUsage: () => ({ percent: usage }),
    ui: { setStatus: () => {}, notify: (message: string) => void notes.push(message) },
  });

  beforeEach(() => {
    saved = { ...process.env };
    for (const key of ["BELL_LABS_ROLE", "BELL_LABS_HOME", "BELL_LABS_ID", "PI_SUBAGENT_CHILD"]) delete process.env[key];
    home = mkdtempSync(join(tmpdir(), "bell-labs-pi-"));
    timers = [];
    watches = [];
    cli = [];
    notes = [];
    usage = 42.4;
  });
  afterEach(() => {
    process.env = saved;
  });

  test("a Pi outside a Bell Labs home is not a session, and gets no deny rules", async () => {
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    expect(detectSession(process.env, home)).toBeUndefined();
    expect(await Promise.all(emit("tool_call", { toolName: "bash", input: { command: "git push origin main" } }, ctx(home)) ?? [])).toEqual([undefined]);
    expect(cli).toEqual([]);
  });

  test("Linus gets the start text in its system prompt, and each new event set as one message", () => {
    mkdirSync(join(home, ".bell-labs"));
    const { pi, sent, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    expect(cli).toEqual([["start", "--home", home, "--harness", "pi"]]);
    const options = { sections: {} as Record<string, string> };
    emit("before_agent_start", { systemPromptOptions: options });
    expect(options.sections["bell-labs"]).toStartWith("# Linus Torvalds");
    expect(watches[0].args).toEqual(["watch", "--home", home]);

    const events = [{ id: "e1", lane: "api-264", status: "waiting-merge: https://github.com/o/r/pull/7" }];
    watches[0].done(events);
    expect(sent).toEqual([{ text: eventsMessage(events), options: undefined }]);
    emit("agent_start");
    emit("agent_settled", {}, ctx(home));
    expect(watches).toHaveLength(2);
    watches[1].done(events);
    expect(sent).toHaveLength(1);
    expect(timers.at(-1)?.ms).toBe(UNCHANGED_RETRY_MS);
  });

  test("a Linus on Pi gives start the provider of its model, and writes the models of the registry for the ladder", () => {
    mkdirSync(join(home, ".bell-labs"));
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    const model = { provider: "zai", id: "glm-5.4", name: "GLM-5.4", api: "openai-completions", baseUrl: "https://x", input: ["text"], reasoning: true, cost: { input: 0, output: 0 }, thinkingLevelMap: { low: "low", high: "high" }, contextWindow: 1, maxTokens: 1 };
    emit("session_start", {}, { ...ctx(home), model: { provider: "zai", id: "glm-5.4" }, modelRegistry: { getAvailable: () => [model] } });
    expect(cli).toEqual([["start", "--home", home, "--harness", "pi", "--provider", "zai"]]);
    const saved = JSON.parse(readFileSync(join(home, ".bell-labs", "pi-models.json"), "utf8"));
    expect(saved.models).toEqual([{ provider: "zai", id: "glm-5.4", reasoning: true, cost: { input: 0, output: 0 }, thinkingLevelMap: { low: "low", high: "high" } }]);
    expect(typeof saved.writtenAt).toBe("string");
  });

  test("a Linus on Pi without a model writes no model file, and start names no provider", () => {
    mkdirSync(join(home, ".bell-labs"));
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, { ...ctx(home), modelRegistry: { getAvailable: () => [] } });
    expect(cli).toEqual([["start", "--home", home, "--harness", "pi"]]);
    expect(existsSync(join(home, ".bell-labs", "pi-models.json"))).toBe(false);
  });

  test("a watcher that cannot run becomes a note for the user, not a crash of Pi", () => {
    mkdirSync(join(home, ".bell-labs"));
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    watches[0].failed(new Error("spawn bun ENOENT"));
    expect(notes).toEqual(["Bell Labs watcher stopped: spawn bun ENOENT. Run bell-labs watch by hand."]);
  });

  test("Dijkstra gets its next pass when its watcher ends, unless a message comes first", () => {
    Object.assign(process.env, { BELL_LABS_ROLE: "dijkstra", BELL_LABS_HOME: home, BELL_LABS_ID: "dijkstra-1" });
    const { pi, sent, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    expect(watches).toEqual([]);
    emit("agent_start");
    emit("agent_settled", {}, ctx(home));
    expect(watches.map((w) => w.args)).toEqual([["dijkstra-watch", "dijkstra-1", "--home", home]]);
    emit("agent_start");
    expect(watches[0].stopped).toBe(true);
    emit("agent_settled", {}, ctx(home));
    const reasons = ["api-264: waiting-verify: https://github.com/o/r/pull/7"];
    watches[1].done(reasons);
    expect(sent).toEqual([{ text: passMessage(reasons), options: undefined }]);
    expect(timers).toEqual([]);
  });

  test("a Ken records its context use, and its bash calls obey the deny rules", async () => {
    Object.assign(process.env, { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: home, BELL_LABS_ID: "api-264" });
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    emit("turn_end", {}, ctx(home));
    expect(readFileSync(join(home, ".bell-labs", "context", "api-264"), "utf8")).toBe("42\n");
    expect(await Promise.all(emit("tool_call", { toolName: "bash", input: { command: "git push origin main" } }, ctx(home)) ?? [])).toEqual([
      { block: true, reason: "Bell Labs denies this command (Bash(git push * main))" },
    ]);
  });

  test("a subagent child, and each process that it starts, gets the deny rules but is not the session", async () => {
    Object.assign(process.env, { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: home, BELL_LABS_ID: "api-264", PI_SUBAGENT_CHILD: "1" });
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    emit("turn_end", {}, ctx(home));
    expect(() => readFileSync(join(home, ".bell-labs", "context", "api-264"))).toThrow("ENOENT");
    expect((await Promise.all(emit("tool_call", { toolName: "bash", input: { command: "git push origin main" } }, ctx(home)) ?? []))[0]).toMatchObject({ block: true });
  });

  test("a lease push to the default branch is blocked, and one to a lane branch is not", async () => {
    Object.assign(process.env, { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: home, BELL_LABS_ID: "api-264" });
    const clone = laneClone(home);
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    const call = async (command: string) => (await Promise.all(emit("tool_call", { toolName: "bash", input: { command } }, ctx(clone)) ?? []))[0];
    expect(await call("git push --force-with-lease origin refs/heads/main")).toMatchObject({ block: true, reason: expect.stringContaining("the default branch main") });
    expect(await call("git push --force-with-lease origin HEAD")).toBeUndefined();
  });

  test("a watcher that ends while a run is busy still starts the next pass, after that run", () => {
    Object.assign(process.env, { BELL_LABS_ROLE: "dijkstra", BELL_LABS_HOME: home, BELL_LABS_ID: "dijkstra-1" });
    const { pi, sent, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    emit("agent_start");
    emit("agent_settled", {}, ctx(home));
    emit("agent_start");
    // The watcher stopped on its own a moment before the run started, thus its result still comes.
    const reasons = ["api-264: the pane stopped"];
    watches[0].done(reasons);
    expect(sent).toEqual([{ text: passMessage(reasons), options: { deliverAs: "followUp" } }]);
  });

    test("a session cancels automatic compaction, and keeps /compact", () => {
    Object.assign(process.env, { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: home, BELL_LABS_ID: "api-264" });
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home));
    expect(emit("session_before_compact", { reason: "threshold" })).toEqual([{ cancel: true }]);
    expect(emit("session_before_compact", { reason: "overflow" })).toEqual([{ cancel: true }]);
    expect(emit("session_before_compact", { reason: "manual" })).toEqual([undefined]);
  });

  test("a Pi outside a session, and a subagent child, keep automatic compaction", () => {
    const outside = fakePi();
    registerBellLabs(outside.pi, opts);
    outside.emit("session_start", {}, ctx(home));
    expect(outside.emit("session_before_compact", { reason: "threshold" })).toEqual([undefined]);
    Object.assign(process.env, { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: home, BELL_LABS_ID: "api-264", PI_SUBAGENT_CHILD: "1" });
    const child = fakePi();
    registerBellLabs(child.pi, opts);
    child.emit("session_start", {}, ctx(home));
    expect(child.emit("session_before_compact", { reason: "threshold" })).toEqual([undefined]);
  });

  test("pi -p in the environment of a session gets the deny rules, but records no context and starts no watcher", async () => {
    mkdirSync(join(home, ".bell-labs"));
    Object.assign(process.env, { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: home, BELL_LABS_ID: "api-264" });
    const { pi, emit } = fakePi();
    registerBellLabs(pi, opts);
    emit("session_start", {}, ctx(home, false));
    emit("turn_end", {}, ctx(home, false));
    emit("agent_settled", {}, ctx(home, false));
    expect(() => readFileSync(join(home, ".bell-labs", "context", "api-264"))).toThrow("ENOENT");
    expect(timers).toEqual([]);
    expect(watches).toEqual([]);
    expect((await Promise.all(emit("tool_call", { toolName: "bash", input: { command: "gh pr merge 1 --admin" } }, ctx(home)) ?? []))[0]).toMatchObject({ block: true });
  });
});
