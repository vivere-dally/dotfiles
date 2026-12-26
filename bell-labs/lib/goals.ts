import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { unsealInvariant } from "./invariants.ts";
import type { Paths } from "./state.ts";

export const GOAL_SLUG = /^[a-z0-9][a-z0-9-]*$/;

export type Goal = {
  slug: string;
  path: string;
  title: string;
  vision: string;
  buildingBlocks: string;
  outOfScope: string;
  currentPosition: string;
  nextMilestone: string;
  text: string;
};

export type BriefGoal = { kind: "goal"; slug: string; milestone?: string } | { kind: "standalone"; reason: string };
export type ResolvedLaneGoal = { kind: "goal"; goal: Goal; milestone?: string } | { kind: "standalone"; reason: string };

export const goalsDir = (paths: Paths): string => join(paths.state, "goals");
export const archivedGoalsDir = (paths: Paths): string => join(paths.state, "archive", "goals");
export const goalPath = (paths: Paths, slug: string): string => join(goalsDir(paths), `${slug}.md`);
export const archivedGoalPath = (paths: Paths, slug: string): string => join(archivedGoalsDir(paths), `${slug}.md`);

/** Extracts the body under a level-2 Markdown heading (`## <heading>`), up to the next `## ` heading. */
export const extractSection = (markdown: string, heading: string): string => {
  const escaped = heading.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^## ${escaped}\\s*$`, "m").exec(markdown);
  if (!match) return "";
  const after = markdown.slice(match.index + match[0].length).replace(/^\r?\n/, "");
  const next = after.search(/^## /m);
  return (next >= 0 ? after.slice(0, next) : after).trim();
};

const firstOpenMilestone = (buildingBlocks: string): string => {
  const unchecked = buildingBlocks
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^- \[ \]/.test(l));
  if (unchecked) return unchecked.replace(/^- \[ \]\s*/, "").trim();
  const bullet = buildingBlocks
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^[-*]\s+/.test(l));
  return bullet ? bullet.replace(/^[-*]\s+/, "").trim() : "(none)";
};

const parseGoal = (slug: string, path: string, text: string): Goal => {
  const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() || slug;
  const vision = extractSection(text, "Vision");
  const buildingBlocks = extractSection(text, "Building blocks");
  const outOfScope = extractSection(text, "Out of scope");
  const currentPosition = extractSection(text, "Current position");
  return {
    slug,
    path,
    title,
    vision,
    buildingBlocks,
    outOfScope,
    currentPosition,
    nextMilestone: firstOpenMilestone(buildingBlocks),
    text,
  };
};

export const listGoals = (paths: Paths): Goal[] => {
  const dir = goalsDir(paths);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const slug = f.replace(/\.md$/, "");
      const path = join(dir, f);
      return parseGoal(slug, path, readFileSync(path, "utf8"));
    });
};

export const readGoal = (paths: Paths, slug: string): Goal => {
  if (!GOAL_SLUG.test(slug)) throw new Error(`invalid goal slug "${slug}": use lowercase letters, digits, and hyphens`);
  const path = goalPath(paths, slug);
  if (existsSync(path)) return parseGoal(slug, path, readFileSync(path, "utf8"));
  if (existsSync(archivedGoalPath(paths, slug))) {
    throw new Error(`goal "${slug}" is archived in .bell-labs/archive/goals/${slug}.md, not an active goal`);
  }
  const active = listGoals(paths).map((g) => g.slug);
  const available = active.length ? ` Active goals: ${active.join(", ")}.` : "";
  throw new Error(`no active goal "${slug}" in .bell-labs/goals/.${available}`);
};

export const archiveGoal = (paths: Paths, slug: string): { slug: string; from: string; to: string } => {
  const goal = readGoal(paths, slug);
  const dir = archivedGoalsDir(paths);
  mkdirSync(dir, { recursive: true });
  const to = archivedGoalPath(paths, slug);
  renameSync(goal.path, to);
  unsealInvariant(paths, `goal/${slug}#vision`);
  return { slug, from: goal.path, to };
};

/**
 * Parses the `- Goal: ...` line of a lane `brief.md`.
 * Accepted forms:
 * - `- Goal: <slug>, milestone <name>` (or `- Goal: <slug>`)
 * - `- Goal: standalone (<reason>)` (or `- Goal: standalone: <reason>`)
 */
export const parseBriefGoal = (briefText: string, lane: string): BriefGoal => {
  const raw = /^-\s*Goal:\s*(.+)$/m.exec(briefText)?.[1]?.trim();
  if (!raw) {
    throw new Error(`brief.md of ${lane} has no Goal: line. Add "- Goal: <slug>, milestone <name>" or "- Goal: standalone (<reason>)"`);
  }
  const standalone = /^standalone(?:\s*\(([^)]+)\)|\s*[:—-]\s*(.+))?$/i.exec(raw);
  if (standalone) {
    const reason = (standalone[1] ?? standalone[2] ?? "").trim();
    if (!reason) throw new Error(`brief.md of ${lane} uses "Goal: standalone" without a reason. Write "- Goal: standalone (<reason>)"`);
    return { kind: "standalone", reason };
  }
  const goalMatch = /^([a-z0-9][a-z0-9-]*)(?:,\s*milestone\s+(.+))?$/i.exec(raw);
  if (!goalMatch) {
    throw new Error(`brief.md of ${lane} has invalid Goal: "${raw}". Write "- Goal: <slug>, milestone <name>" or "- Goal: standalone (<reason>)"`);
  }
  return { kind: "goal", slug: goalMatch[1].toLowerCase(), milestone: goalMatch[2]?.trim() };
};

/**
 * Validates the goal declared in `lanes/<lane>/brief.md`.
 * If `brief.md` exists, its `Goal:` line is mandatory and any referenced goal slug must exist in `.bell-labs/goals/`.
 * If `brief.md` is absent while active goals exist, spawn refuses so no lane bypasses goal tracking.
 */
export const resolveLaneGoal = (paths: Paths, lane: string): ResolvedLaneGoal | undefined => {
  const brief = join(paths.state, "lanes", lane, "brief.md");
  if (!existsSync(brief)) {
    const active = listGoals(paths);
    if (active.length > 0) {
      throw new Error(`no brief.md for ${lane} while active goals exist (${active.map((g) => g.slug).join(", ")}). Write brief.md with a Goal: line first`);
    }
    return undefined;
  }
  const parsed = parseBriefGoal(readFileSync(brief, "utf8"), lane);
  if (parsed.kind === "standalone") return parsed;
  const goal = readGoal(paths, parsed.slug);
  return { kind: "goal", goal, milestone: parsed.milestone };
};

/** The `## Goal vision` section auto-injected into a Ken or Hipp system prompt when linked to an active goal. */
export const goalVisionPrompt = (resolved: ResolvedLaneGoal | undefined): string | undefined => {
  if (!resolved || resolved.kind !== "goal") return undefined;
  const { goal, milestone } = resolved;
  const vision = goal.vision || "(No ## Vision section found in goal file.)";
  return [
    `## Goal vision (${goal.slug})`,
    "",
    `This lane contributes to goal \`${goal.slug}\` (${goal.title})${milestone ? `, milestone: ${milestone}` : ""}. Obey every user invariant below; do not weaken or bypass them.`,
    "",
    vision,
    ...(goal.outOfScope ? ["", "### Out of scope for this goal", "", goal.outOfScope] : []),
  ].join("\n");
};

/** Compact summary of all active goals for `bell-labs start`: vision, current position, and next milestone only. */
export const goalsStartSummary = (paths: Paths): string => {
  const goals = listGoals(paths);
  if (goals.length === 0) return "(none)";
  return goals
    .map((g) =>
      [
        `### ${g.slug} — ${g.title}`,
        `**Vision:** ${g.vision ? g.vision.replace(/\s*\n\s*/g, " ") : "(missing)"}`,
        `**Current position:** ${g.currentPosition ? g.currentPosition.replace(/\s*\n\s*/g, " ") : "(not set)"}`,
        `**Next milestone:** ${g.nextMilestone}`,
      ].join("\n"),
    )
    .join("\n\n");
};

export const goalsMarkdown = (paths: Paths): string => {
  const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
  const rows = listGoals(paths).map((g) => `| ${g.slug} | ${cell(g.title)} | ${cell(g.currentPosition || "-")} | ${cell(g.nextMilestone)} |`);
  return ["| Slug | Title | Current position | Next milestone |", "| --- | --- | --- | --- |", ...rows].join("\n");
};
