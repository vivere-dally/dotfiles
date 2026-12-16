import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import registerBellLabs, { type BellLabsOpts, PI_RULE_LAYERS, type Pi } from "../pi/bell-labs.ts";
import { RULE_LAYERS, ruleExcludes, SESSION_SETTINGS, writeLinusSettings } from "../lib/sessions.ts";
import { pathsFor } from "../lib/state.ts";

const CAPABILITIES = join(dirname(dirname(import.meta.dir)), "llm-capabilities");

// One sentence of each layer, from the rule sources.
const CRAFT = "# Code comments";
const CONVERSATION = "## The shape of a reply";
const CONSENT = "Only a message from the user gives consent.";
const PI_CONSENT = "Ask the user before you change a file outside the active project";

let out: string;
let claudeRules: string[];
let piRules: string;

beforeAll(() => {
  // The same build as scripts/llm-capabilities.sh, into a temporary folder.
  out = mkdtempSync(join(tmpdir(), "bell-labs-layers-"));
  symlinkSync(CAPABILITIES, join(out, "src"));
  const r = spawnSync("bun", [join(CAPABILITIES, "render.ts"), out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`render.ts failed: ${r.stderr}`);
  claudeRules = readdirSync(join(out, "claude", "rules"));
  piRules = readFileSync(join(out, "pi", "AGENTS.md"), "utf8");
});

describe("the rule layers", () => {
  test("Claude Code gets flat rule files whose prefix names the layer, and the other harnesses one file in layers", () => {
    expect(claudeRules.filter((f) => lstatSync(join(out, "claude", "rules", f)).isDirectory())).toEqual([]);
    expect(claudeRules.filter((f) => f.startsWith("consent-")).length).toBeGreaterThan(0);
    expect(claudeRules.filter((f) => f.startsWith("conversation-")).length).toBeGreaterThan(0);
    for (const harness of ["codex", "opencode", "pi"]) {
      const text = readFileSync(join(out, harness, "AGENTS.md"), "utf8");
      const at = (layer: string) => text.indexOf(`<!-- rule layer: ${layer} -->`);
      expect(at("craft")).toBeGreaterThan(0);
      expect(at("conversation")).toBeGreaterThan(at("craft"));
      expect(at("consent")).toBeGreaterThan(at("conversation"));
    }
    expect(piRules.indexOf(PI_CONSENT)).toBeGreaterThan(piRules.indexOf("<!-- rule layer: consent -->"));
  });

  test("a Ken and a Dijkstra skip each conversation and consent rule file of Claude Code, and Linus only the consent files", () => {
    // Claude Code matches the real path of a rule file: a rendered file in the build, or a linked file in the dotfiles.
    const realPath = (f: string) =>
      f.endsWith(".md") && lstatSync(join(out, "claude", "rules", f)).isSymbolicLink()
        ? `/Users/someone/dotfiles/llm-capabilities/rules/${f}`
        : `/Users/someone/.local/share/llm-capabilities/claude/rules/${f}`;
    const skipped = (globs: string[]) => claudeRules.filter((f) => globs.some((g) => new Bun.Glob(g).match(realPath(f)))).sort();
    const session = JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")) as { claudeMdExcludes: string[] };
    expect(session.claudeMdExcludes).toEqual(ruleExcludes("ken"));
    expect(ruleExcludes("dijkstra")).toEqual(ruleExcludes("ken"));
    expect(skipped(session.claudeMdExcludes)).toEqual(claudeRules.filter((f) => /^(conversation|consent)-/.test(f)).sort());
    expect(skipped(ruleExcludes("linus"))).toEqual(claudeRules.filter((f) => f.startsWith("consent-")).sort());
  });

  test("the rules of a repo stay, also when their names have the prefix of a layer", () => {
    const repoRule = "/Users/someone/repos/api/.claude/rules/consent-migrations.md";
    expect(ruleExcludes("ken").some((g) => new Bun.Glob(g).match(repoRule))).toBe(false);
  });

  test("the Linus settings add the consent excludes, and keep those of the user", () => {
    const home = mkdtempSync(join(tmpdir(), "bell-labs-linus-"));
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ claudeMdExcludes: ["**/other/CLAUDE.md"] }));
    writeLinusSettings(pathsFor(home, join(home, "machine")));
    writeLinusSettings(pathsFor(home, join(home, "machine")));
    const settings = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
    expect(settings.claudeMdExcludes).toEqual(["**/other/CLAUDE.md", ...ruleExcludes("linus")]);
  });

  test("the Pi extension and the sessions give each role the same layers", () => {
    expect(PI_RULE_LAYERS).toEqual(RULE_LAYERS);
  });
});

describe("the rules in the prompt of a Pi session", () => {
  let saved: NodeJS.ProcessEnv;
  let home: string;

  const opts: BellLabsOpts = {
    cli: () => "# Linus Torvalds\n",
    watch: () => () => {},
    setTimer: () => () => {},
    denyRules: () => [],
    agentDir: () => "/Users/someone/.pi/agent",
  };
  // A repo file that holds a line like a layer marker is not a rules file of the user.
  const REPO_RULES = "# The rules of the repo\n<!-- rule layer: consent -->\nAsk the team before a migration.\n";

  /** The context files of one run of a Pi that starts in `cwd`, after the extension changed them. */
  const contextFor = (cwd: string, hasUI = true) => {
    const handlers: Record<string, ((event: unknown, ctx: unknown) => unknown)[]> = {};
    const pi: Pi = { on: (event, handler) => void (handlers[event] ??= []).push(handler as never), sendUserMessage: () => {} };
    registerBellLabs(pi, opts);
    const ctx = { cwd, hasUI, getContextUsage: () => undefined, ui: { setStatus: () => {}, notify: () => {} } };
    for (const h of handlers.session_start ?? []) h({}, ctx);
    const contextFiles = [
      { path: "/Users/someone/.pi/agent/AGENTS.md", content: piRules },
      { path: join(cwd, "AGENTS.md"), content: REPO_RULES },
    ];
    for (const h of handlers.before_agent_start ?? []) h({ systemPromptOptions: { sections: {}, contextFiles } }, ctx);
    return { rules: contextFiles[0].content, repo: contextFiles[1].content };
  };

  beforeEach(() => {
    saved = { ...process.env };
    for (const key of ["BELL_LABS_ROLE", "BELL_LABS_HOME", "BELL_LABS_ID", "PI_SUBAGENT_CHILD"]) delete process.env[key];
    home = mkdtempSync(join(tmpdir(), "bell-labs-pi-rules-"));
  });
  afterEach(() => {
    process.env = saved;
  });

  test("a plain Pi gets each layer", () => {
    const { rules } = contextFor(home);
    for (const text of [CRAFT, CONVERSATION, CONSENT, PI_CONSENT]) expect(rules).toContain(text);
  });

  test("a Ken, its subagents, and pi -p in its environment get the craft layer only, and the rules of the repo", () => {
    Object.assign(process.env, { BELL_LABS_ROLE: "ken", BELL_LABS_HOME: home, BELL_LABS_ID: "api-264" });
    const runs = [contextFor(home), contextFor(home, false)];
    process.env.PI_SUBAGENT_CHILD = "1";
    runs.push(contextFor(home));
    for (const { rules, repo } of runs) {
      expect(rules).toContain(CRAFT);
      for (const text of [CONVERSATION, CONSENT, PI_CONSENT]) expect(rules).not.toContain(text);
      expect(repo).toBe(REPO_RULES);
    }
  });

  test("Linus keeps the conversation layer, and gets no consent layer", () => {
    mkdirSync(join(home, ".bell-labs"));
    writeFileSync(join(home, ".bell-labs", "clones.json"), '{"clones":[]}\n');
    const { rules } = contextFor(home);
    expect(rules).toContain(CRAFT);
    expect(rules).toContain(CONVERSATION);
    for (const text of [CONSENT, PI_CONSENT]) expect(rules).not.toContain(text);
  });
});
