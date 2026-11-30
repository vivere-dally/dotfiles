import { readFileSync, writeFileSync } from "node:fs";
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
  // Theo gets no shell: Ken writes the diff and the issue into files for it.
  "theo-de-raadt": { tools: "read, grep, find, ls", model: "zai/glm-5.3", thinking: "high", acceptanceRole: "read-only" },
  "richard-hipp": WRITER,
  "michael-stonebraker": WRITER,
};

/** pi-subagents replaces the base prompt of Pi by default, and the agent would lose the guidance of Pi. */
const SHARED = { systemPromptMode: "append", inheritProjectContext: "true", inheritGlobalContext: "true", defaultContext: "fresh" };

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
    claudeText.slice(front[0].length).trimStart(),
  ].join("\n");
};

export const writePiAgents = (from = CLAUDE_AGENTS, to = PI_AGENTS): string[] =>
  Object.keys(PI_FRONT_MATTER).map((name) => {
    const file = join(to, `${name}.md`);
    writeFileSync(file, piAgent(name, readFileSync(join(from, `${name}.md`), "utf8")));
    return file;
  });
