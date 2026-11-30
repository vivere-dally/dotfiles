import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { git, readJson, writeJson, type Paths } from "./state.ts";

export const sharedMemoryDir = (paths: Paths, repo: string): string => join(paths.state, "memory", repo);

/** Claude Code names the project folder of a path by its characters, with each other character as `-`. */
export const projectFolderName = (path: string): string => path.replace(/[^A-Za-z0-9]/g, "-");

/** Points the auto memory of each Claude Code session in `clonePath` at `dir`. */
export const linkMemory = (clonePath: string, dir: string): void => {
  mkdirSync(dir, { recursive: true });
  const settings = join(clonePath, ".claude", "settings.local.json");
  const value = readJson<Record<string, unknown>>(settings, {});
  value.autoMemoryDirectory = dir;
  writeJson(settings, value);
  if (!git(clonePath, "check-ignore", "-q", ".claude/settings.local.json").ok) {
    const exclude = join(clonePath, ".git", "info", "exclude");
    const body = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    writeFileSync(exclude, `${body}${body.endsWith("\n") || body === "" ? "" : "\n"}.claude/settings.local.json\n`);
  }
};

const frontmatterField = (text: string, field: string): string | undefined => {
  const block = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  return new RegExp(`^${field}:\\s*(.+)$`, "m").exec(block)?.[1].trim().replace(/^["']|["']$/g, "");
};

const memoryFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "MEMORY.md").sort() : [];

export const reindexMemory = (dir: string): number => {
  const lines = memoryFiles(dir).map((file) => {
    const text = readFileSync(join(dir, file), "utf8");
    const name = frontmatterField(text, "name") ?? file.replace(/\.md$/, "");
    const description = frontmatterField(text, "description");
    return `- [${name}](${file})${description ? ` — ${description}` : ""}`;
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "MEMORY.md"), lines.length ? `${lines.join("\n")}\n` : "");
  return lines.length;
};

export type GatherReport = { sources: string[]; copied: string[]; duplicates: string[]; conflicts: string[] };

/**
 * Copies the memory files of each existing clone of `repo` into its shared folder.
 * A file with the same name and other content is kept as `<name>.from-<source>.md`,
 * for Linus to merge or to show as a card.
 */
export const gatherMemory = (paths: Paths, repo: string, projectsRoot = join(homedir(), ".claude", "projects")): GatherReport => {
  const prefix = projectFolderName(join(paths.home, repo));
  const clonePattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+|-[a-z]+-stark(-\\d+)?)?$`);
  const sources = (existsSync(projectsRoot) ? readdirSync(projectsRoot) : [])
    .filter((d) => clonePattern.test(d) && existsSync(join(projectsRoot, d, "memory")))
    .sort();
  const target = sharedMemoryDir(paths, repo);
  mkdirSync(target, { recursive: true });
  const report: GatherReport = { sources, copied: [], duplicates: [], conflicts: [] };
  for (const source of sources) {
    const dir = join(projectsRoot, source, "memory");
    for (const file of memoryFiles(dir)) {
      const from = join(dir, file);
      const to = join(target, file);
      if (!existsSync(to)) {
        copyFileSync(from, to);
        report.copied.push(file);
      } else if (readFileSync(to, "utf8") === readFileSync(from, "utf8")) {
        report.duplicates.push(file);
      } else {
        const suffix = source.slice(prefix.length).replace(/^-/, "") || "base";
        const alt = file.replace(/\.md$/, `.from-${suffix}.md`);
        copyFileSync(from, join(target, alt));
        report.conflicts.push(alt);
      }
    }
  }
  reindexMemory(target);
  return report;
};
