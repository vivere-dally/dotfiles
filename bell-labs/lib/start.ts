import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { distillStatus } from "./distill.ts";
import { pending } from "./events.ts";
import { goalsMarkdown, goalsStartSummary, listGoals } from "./goals.ts";
import { checkInvariants } from "./invariants.ts";
import { linusMemoryStartSection } from "./memory.ts";
import type { Harness } from "./rungs.ts";
import { AGY_SANDBOX, PROTOCOL, renderRole, sessionsMarkdown } from "./sessions.ts";
import { writeFileAtomic, type Paths } from "./state.ts";

/** agy keeps about 49 KB of a SessionStart systemMessage; degrade optional sections in tiers before that cap. */
export const AGY_START_MAX_BYTES = 46_000;

/** Claude Code spills any SessionStart hook stdout over 10,000 chars to a temp file and shows only the first 2,000 chars. */
export const CLAUDE_START_MAX_CHARS = 9_500;

const TRUNCATION_NOTICE = "If your harness truncated this output to a file, read that file completely before replying.";

const section = (title: string, file: string): string =>
  `## ${title}\n\n${existsSync(file) ? readFileSync(file, "utf8").trim() || "(empty)" : "(missing)"}`;

export type StartOpts = {
  cleaned: boolean;
  warnings: string[];
  sessionsTable?: string;
};

const compactGoalsSection = (paths: Paths): string => {
  const goals = listGoals(paths);
  if (goals.length === 0) return "(none)";
  const files = goals.map((g) => `- ${g.slug}: ${g.path}`).join("\n");
  return `${goalsMarkdown(paths)}\n\nRead each goal file before planning or spawning:\n${files}`;
};

/**
 * Builds the `bell-labs start` text for Linus.
 * Always injects `memory/_linus/`, active goals, invariant/distill warnings, pending events, and sessions.
 * On Claude Code, stays under 9,500 chars (below Claude's 10,000-char SessionStart spill limit) by putting a boot
 * header with read paths at byte 0 and degrading goals/agent-memories before ever dropping `owner: user` memories.
 * On agy, degrades in tiers to stay under 46 KB: omit `cards.md`, then `handover.md`, then `owner: agent` memory, then inline memory.
 */
export const buildStartText = (paths: Paths, harness: Harness, opts: StartOpts): string => {
  const linusPrompt = harness === "agy" ? renderRole("linus", harness).replaceAll("$BELL_LABS_HOME", paths.home) : renderRole("linus", harness);
  const handoverFile = join(paths.state, "handover.md");
  const cardsFile = join(paths.state, "cards.md");
  const events = pending(paths);
  const invariants = checkInvariants(paths);
  const distill = distillStatus(paths);
  const goalsFull = goalsStartSummary(paths);
  const sessions = opts.sessionsTable ?? sessionsMarkdown(paths);
  const cleanupLine = `Home: ${paths.home}. ${opts.cleaned ? "The weekly cleanup deleted tmp/." : "The weekly cleanup of tmp/ is not due."}`;
  const eventsText = events.length ? events.map((e) => `- ${e.id}: ${e.lane} ${e.status}`).join("\n") : "(none)";

  const warningsSection = (extraWarnings: string[]): string[] => {
    const allWarnings = [
      ...opts.warnings,
      ...invariants.warnings,
      ...(distill.due ? [`distillation is due: ${distill.reasons.join("; ")}. Run bell-labs distill prepare`] : []),
      ...extraWarnings,
    ];
    return allWarnings.length ? [`## Warnings for the user\n\n${allWarnings.map((w) => `- ${w}`).join("\n")}`] : [];
  };

  if (harness === "claude") {
    const promptFile = join(paths.state, "prompts", "linus-claude.md");
    writeFileAtomic(promptFile, `${linusPrompt}\n`);
    const bootHeader = [
      "# Bell Labs start",
      cleanupLine,
      `You are Linus Torvalds of Bell Labs. Obey every warning, \`owner: user\` memory, and active goal below. ${TRUNCATION_NOTICE}`,
      [
        "Read on startup before replying:",
        `- Linus prompt: ${promptFile}`,
        `- Protocol: ${PROTOCOL}`,
        `- Handover: ${handoverFile}`,
        `- Open cards: ${cardsFile}`,
      ].join("\n"),
    ].join("\n\n");

    const assembleClaude = (goals: string, memory: string, extraWarnings: string[]) =>
      [
        bootHeader,
        ...warningsSection(extraWarnings),
        `## Active goals\n\n${goals}`,
        `## Linus memory\n\n${memory}`,
        `## Pending events\n\n${eventsText}`,
        `## Sessions\n\n${sessions}`,
      ].join("\n\n");

    const memAuto = linusMemoryStartSection(paths, "auto");
    const autoWarn = memAuto.warning ? [memAuto.warning] : [];
    const tier1 = assembleClaude(goalsFull, memAuto.text, autoWarn);
    if (tier1.length <= CLAUDE_START_MAX_CHARS) return tier1;

    const goalsCompact = compactGoalsSection(paths);
    const tier2 = assembleClaude(goalsCompact, memAuto.text, autoWarn);
    if (tier2.length <= CLAUDE_START_MAX_CHARS) return tier2;

    const memUser = linusMemoryStartSection(paths, "user-only");
    const userWarn = memUser.warning ? [memUser.warning] : autoWarn;
    const tier3 = assembleClaude(goalsCompact, memUser.text, userWarn);
    if (tier3.length <= CLAUDE_START_MAX_CHARS) return tier3;

    const memIndex = linusMemoryStartSection(paths, "index");
    return assembleClaude(goalsCompact, memIndex.text, memIndex.warning ? [memIndex.warning] : userWarn);
  }

  const assemble = (memory: string, handover: string, cards: string, extraWarnings: string[]) =>
    [
      "# Bell Labs start",
      `${cleanupLine} ${TRUNCATION_NOTICE}`,
      ...warningsSection(extraWarnings),
      linusPrompt,
      readFileSync(PROTOCOL, "utf8").trim(),
      ...(harness === "agy" ? [AGY_SANDBOX] : []),
      `## Linus memory\n\n${memory}`,
      `## Active goals\n\n${goalsFull}`,
      handover,
      cards,
      `## Pending events\n\n${eventsText}`,
      `## Sessions\n\n${sessions}`,
    ].join("\n\n");

  const memFull = linusMemoryStartSection(paths, "auto");
  const memWarnings = memFull.warning ? [memFull.warning] : [];
  const fullHandover = section("Handover", handoverFile);
  const fullCards = section("Open cards", cardsFile);
  const omittedCards = `## Open cards\n\n(Omitted to stay under the agy 49 KB SessionStart limit. Read ${cardsFile}.)`;
  const omittedHandover = `## Handover\n\n(Omitted to stay under the agy 49 KB SessionStart limit. Read ${handoverFile}.)`;

  const tier1 = assemble(memFull.text, fullHandover, fullCards, memWarnings);
  if (harness !== "agy" || Buffer.byteLength(tier1, "utf8") <= AGY_START_MAX_BYTES) return tier1;

  const tier2 = assemble(memFull.text, fullHandover, omittedCards, memWarnings);
  if (Buffer.byteLength(tier2, "utf8") <= AGY_START_MAX_BYTES) return tier2;

  const tier3 = assemble(memFull.text, omittedHandover, omittedCards, memWarnings);
  if (Buffer.byteLength(tier3, "utf8") <= AGY_START_MAX_BYTES) return tier3;

  const memUser = linusMemoryStartSection(paths, "user-only");
  const tier4 = assemble(memUser.text, omittedHandover, omittedCards, memUser.warning ? [memUser.warning] : memWarnings);
  if (Buffer.byteLength(tier4, "utf8") <= AGY_START_MAX_BYTES) return tier4;

  const memIndex = linusMemoryStartSection(paths, "index");
  return assemble(memIndex.text, omittedHandover, omittedCards, memIndex.warning ? [memIndex.warning] : memWarnings);
};
