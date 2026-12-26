import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { excludeLocally, readJson, withLock, writeFileAtomic, writeJson, type Paths } from "./state.ts";

export const LINUS_MEMORY = "_linus";
/** Inline budget for `memory/_linus/` inside `bell-labs start`. When exceeded, `owner: user` entries stay inline while `owner: agent` entries collapse to index lines. */
export const LINUS_INLINE_MAX_BYTES = 8192;

export type LinusMemoryMode = "auto" | "user-only" | "index";

export type MemoryOwner = "user" | "agent";
export type MemoryEntry = {
  file: string;
  path: string;
  name: string;
  description?: string;
  owner: MemoryOwner;
  raw: string;
};

export const sharedMemoryDir = (paths: Paths, repo: string): string => join(paths.state, "memory", repo);
export const linusMemoryDir = (paths: Paths): string => sharedMemoryDir(paths, LINUS_MEMORY);

/** Claude Code names the project folder of a path by its characters, with each other character as `-`. */
export const projectFolderName = (path: string): string => path.replace(/[^A-Za-z0-9]/g, "-");

/** Points the auto memory of each Claude Code session in `clonePath` at `dir`. */
export const linkMemory = (clonePath: string, dir: string): void => {
  mkdirSync(dir, { recursive: true });
  const settings = join(clonePath, ".claude", "settings.local.json");
  const value = readJson<Record<string, unknown>>(settings, {});
  value.autoMemoryDirectory = dir;
  writeJson(settings, value);
  excludeLocally(clonePath, ".claude/settings.local.json", ".claude/settings.local.json");
};

const frontmatterField = (text: string, field: string): string | undefined => {
  const block = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  return new RegExp(`^${field}:\\s*(.+)$`, "m").exec(block)?.[1].trim().replace(/^["']|["']$/g, "");
};

const memoryFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "MEMORY.md").sort() : [];

export const readMemoryEntries = (dir: string): MemoryEntry[] =>
  memoryFiles(dir).map((file) => {
    const path = join(dir, file);
    const raw = readFileSync(path, "utf8");
    const name = frontmatterField(raw, "name") ?? file.replace(/\.md$/, "");
    const description = frontmatterField(raw, "description");
    const owner: MemoryOwner = frontmatterField(raw, "owner")?.toLowerCase() === "user" ? "user" : "agent";
    return { file, path, name, description, owner, raw };
  });

/**
 * Rebuilds `MEMORY.md` from all topic files under `dir`.
 * Runs under a directory lock and writes atomically so parallel lanes in one repo never clobber the index.
 */
export const reindexMemory = (dir: string): number => {
  mkdirSync(dir, { recursive: true });
  const index = join(dir, "MEMORY.md");
  return withLock(index, () => {
    const entries = readMemoryEntries(dir);
    const lines = entries.map((e) => {
      const ownerTag = e.owner === "user" ? " [owner: user]" : "";
      return `- [${e.name}](${e.file})${ownerTag}${e.description ? ` — ${e.description}` : ""}`;
    });
    writeFileAtomic(index, lines.length ? `${lines.join("\n")}\n` : "");
    return lines.length;
  });
};

const formatInlineEntry = (e: MemoryEntry): string =>
  `### ${e.name}${e.owner === "user" ? " [owner: user]" : ""} (\`${e.file}\`)\n\n${e.raw.replace(/^---\n[\s\S]*?\n---\n*/, "").trim()}`;

const formatIndexLine = (e: MemoryEntry): string => {
  const ownerTag = e.owner === "user" ? " [owner: user]" : "";
  return `- [${e.name}](${e.file})${ownerTag}${e.description ? ` — ${e.description}` : ""}`;
};

/**
 * Formats `.bell-labs/memory/_linus/` for `bell-labs start`.
 * Inline when total topic bytes <= 8 KB; when over budget, keeps `owner: user` entries inline while collapsing
 * `owner: agent` entries to index lines, falling back to `MEMORY.md` only when `owner: user` alone exceeds 8 KB
 * or when `"index"` mode is requested.
 */
export const linusMemoryStartSection = (paths: Paths, mode: LinusMemoryMode = "auto"): { text: string; warning?: string } => {
  const dir = linusMemoryDir(paths);
  const entries = readMemoryEntries(dir);
  if (entries.length === 0) return { text: "(none)" };
  reindexMemory(dir);
  const totalBytes = entries.reduce((sum, e) => sum + Buffer.byteLength(e.raw, "utf8"), 0);
  const userEntries = entries.filter((e) => e.owner === "user");
  const agentEntries = entries.filter((e) => e.owner !== "user");
  const userBytes = userEntries.reduce((sum, e) => sum + Buffer.byteLength(e.raw, "utf8"), 0);

  if (mode === "auto" && totalBytes <= LINUS_INLINE_MAX_BYTES) {
    return { text: entries.map(formatInlineEntry).join("\n\n") };
  }

  if (mode !== "index" && userEntries.length > 0 && userBytes <= LINUS_INLINE_MAX_BYTES) {
    const parts = [userEntries.map(formatInlineEntry).join("\n\n")];
    if (agentEntries.length > 0) {
      parts.push(`Additional \`owner: agent\` memories in \`${dir}\` (read as needed):\n\n${agentEntries.map(formatIndexLine).join("\n")}`);
    }
    const warning = totalBytes > LINUS_INLINE_MAX_BYTES
      ? `memory/_linus/ uses ${totalBytes} B (limit ${LINUS_INLINE_MAX_BYTES} B): owner: agent entries collapsed to index; prune stale entries or promote global rules to dotfiles`
      : undefined;
    return { text: parts.join("\n\n"), warning };
  }

  const index = readFileSync(join(dir, "MEMORY.md"), "utf8").trim() || "(empty)";
  const warning = totalBytes > LINUS_INLINE_MAX_BYTES
    ? `memory/_linus/ uses ${totalBytes} B (limit ${LINUS_INLINE_MAX_BYTES} B): prune stale entries or promote global rules to dotfiles`
    : undefined;
  return {
    text: `Index of \`${dir}\` (read every \`[owner: user]\` topic file before replying; \`[owner: user]\` entries are immutable without a user card):\n\n${index}`,
    warning,
  };
};

/**
 * Formats `.bell-labs/memory/<repo>/` for Pi and Agy lane prompts (Claude Code reads it via `autoMemoryDirectory`).
 * Always reindexes atomically first so concurrent lanes see a complete `MEMORY.md`.
 */
export const repoMemoryPromptSection = (paths: Paths, repo: string): string => {
  const dir = sharedMemoryDir(paths, repo);
  const count = reindexMemory(dir);
  const index = count > 0 ? readFileSync(join(dir, "MEMORY.md"), "utf8").trim() : "(no entries yet)";
  return [
    "## Shared repo memory",
    "",
    `Shared memory for \`${repo}\` lives in \`${dir}\`. Read relevant topic files before changing code. Save new repo gotchas as topic \`.md\` files with YAML frontmatter (\`name\`, \`description\`, \`owner: agent\`). Never edit or delete an \`owner: user\` file without a user card.`,
    "",
    index,
  ].join("\n");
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
