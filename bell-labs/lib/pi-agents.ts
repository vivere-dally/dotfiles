import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const REPO = dirname(dirname(import.meta.dir));
export const CLAUDE_AGENTS = join(REPO, "claude", ".claude", "agents");
/** `scripts/llm-capabilities.sh` links each file of this folder into `~/.pi/agent/agents/`. */
export const PI_AGENTS = join(REPO, "llm-capabilities", "pi", "agents");

const READER = { tools: "read, grep, find, ls, bash", excludeTools: "subagent", acceptanceRole: "read-only" };
const WRITER = { tools: "read, grep, find, ls, bash, edit, write", excludeTools: "subagent", acceptanceRole: "writer" };

/**
 * The pi-subagents front matter of each Bell Labs subagent. The Claude Code agent file
 * holds the prompt, thus one file holds each prompt for both harnesses.
 */
export const PI_FRONT_MATTER: Record<string, Record<string, string>> = {
  "ken-thompson-review": READER,
  "michael-stonebraker-review": READER,
  "michael-stonebraker": WRITER,
};

/** pi-subagents replaces the base prompt of Pi by default, and the agent would lose the guidance of Pi. */
const SHARED = { systemPromptMode: "append", inheritProjectContext: "true", inheritGlobalContext: "true", defaultContext: "fresh" };

/** The prompt of a Claude Code agent file, without its front matter. */
export const agentBody = (text: string): string => text.replace(/^---\n[\s\S]*?\n---\n/, "").trimStart();

export const piAgent = (name: string, claudeText: string): string => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(claudeText);
  if (!front) throw new Error(`${name}: the Claude Code agent file has no front matter`);
  const description = /^description: (.*)$/m.exec(front[1])?.[1];
  if (!description) throw new Error(`${name}: the Claude Code agent file has no description`);
  const fields = Object.entries({ ...PI_FRONT_MATTER[name], ...SHARED }).map(([k, v]) => `${k}: ${v}`);
  return [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    ...fields,
    "---",
    `<!-- Generated from claude/.claude/agents/${name}.md by \`bell-labs pi-agents\`. Edit that file, then run the command. -->`,
    "",
    agentBody(claudeText),
  ].join("\n");
};

export const writePiAgents = (from = CLAUDE_AGENTS, to = PI_AGENTS): string[] =>
  Object.keys(PI_FRONT_MATTER).map((name) => {
    const file = join(to, `${name}.md`);
    writeFileSync(file, piAgent(name, readFileSync(join(from, `${name}.md`), "utf8")));
    return file;
  });

/** `scripts/llm-capabilities.sh` copies each file of this folder into `~/.gemini/config/agents/`. */
export const AGY_AGENTS = join(REPO, "llm-capabilities", "agy", "agents");

/**
 * The agy tools of each Bell Labs subagent that runs as an agy subagent. The reviewers run as print runs
 * (`bell-labs review agent`), because an agy subagent takes a model tier and no effort. agy gives an agent
 * with no `tools` list only a small read-only set, and the list must be YAML.
 */
export const AGY_FRONT_MATTER: Record<string, string[]> = {
  "michael-stonebraker": ["read_file", "write_file", "edit_file", "run_command", "manage_task", "search_web"],
};

/** The agy subagent file of a Claude Code agent. With no `model`, agy runs it on the model of the session. */
export const agySubagent = (name: string, claudeText: string): string => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(claudeText);
  const description = front && /^description: (.*)$/m.exec(front[1])?.[1];
  if (!description) throw new Error(`${name}: the Claude Code agent file has no description`);
  return [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    "subagent: true",
    "mainAgent: false",
    "tools:",
    ...AGY_FRONT_MATTER[name].map((tool) => `  - ${tool}`),
    "---",
    `<!-- Generated from claude/.claude/agents/${name}.md by \`bell-labs agy-agents\`. Edit that file, then run the command. -->`,
    "",
    agentBody(claudeText),
  ].join("\n");
};

export const writeAgyAgents = (from = CLAUDE_AGENTS, to = AGY_AGENTS): string[] =>
  Object.keys(AGY_FRONT_MATTER).map((name) => {
    mkdirSync(to, { recursive: true });
    const file = join(to, `${name}.md`);
    writeFileSync(file, agySubagent(name, readFileSync(join(from, `${name}.md`), "utf8")));
    return file;
  });
