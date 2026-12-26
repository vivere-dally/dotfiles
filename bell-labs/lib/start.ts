import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { distillStatus } from "./distill.ts";
import { pending } from "./events.ts";
import { goalsStartSummary } from "./goals.ts";
import { checkInvariants } from "./invariants.ts";
import { linusMemoryStartSection } from "./memory.ts";
import type { Harness } from "./rungs.ts";
import { AGY_SANDBOX, PROTOCOL, renderRole, sessionsMarkdown } from "./sessions.ts";
import type { Paths } from "./state.ts";

/** agy keeps about 49 KB of a SessionStart systemMessage; degrade optional sections in tiers before that cap. */
export const AGY_START_MAX_BYTES = 46_000;

const section = (title: string, file: string): string =>
  `## ${title}\n\n${existsSync(file) ? readFileSync(file, "utf8").trim() || "(empty)" : "(missing)"}`;

export type StartOpts = {
  cleaned: boolean;
  warnings: string[];
  sessionsTable?: string;
};

/**
 * Builds the `bell-labs start` text for Linus.
 * Always injects `memory/_linus/`, compact active goals, invariant/distill warnings, pending events, and sessions.
 * On agy, degrades in tiers to stay under 46 KB: omit `cards.md`, then `handover.md`, then inline `memory/_linus/`,
 * keeping active goals, events, and sessions intact.
 */
export const buildStartText = (paths: Paths, harness: Harness, opts: StartOpts): string => {
  const linusPrompt = harness === "agy" ? renderRole("linus", harness).replaceAll("$BELL_LABS_HOME", paths.home) : renderRole("linus", harness);
  const handoverFile = join(paths.state, "handover.md");
  const cardsFile = join(paths.state, "cards.md");
  const events = pending(paths);
  const invariants = checkInvariants(paths);
  const distill = distillStatus(paths);
  const goals = goalsStartSummary(paths);
  const sessions = opts.sessionsTable ?? sessionsMarkdown(paths);

  const assemble = (memory: string, handover: string, cards: string, extraWarnings: string[]) => {
    const allWarnings = [...opts.warnings, ...invariants.warnings, ...(distill.due ? [`distillation is due: ${distill.reasons.join("; ")}. Run bell-labs distill prepare`] : []), ...extraWarnings];
    return [
      "# Bell Labs start",
      `Home: ${paths.home}. ${opts.cleaned ? "The weekly cleanup deleted tmp/." : "The weekly cleanup of tmp/ is not due."}`,
      ...(allWarnings.length ? [`## Warnings for the user\n\n${allWarnings.map((w) => `- ${w}`).join("\n")}`] : []),
      linusPrompt,
      readFileSync(PROTOCOL, "utf8").trim(),
      ...(harness === "agy" ? [AGY_SANDBOX] : []),
      `## Linus memory\n\n${memory}`,
      `## Active goals\n\n${goals}`,
      handover,
      cards,
      `## Pending events\n\n${events.length ? events.map((e) => `- ${e.id}: ${e.lane} ${e.status}`).join("\n") : "(none)"}`,
      `## Sessions\n\n${sessions}`,
    ].join("\n\n");
  };

  const memFull = linusMemoryStartSection(paths, false);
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

  const memIndex = linusMemoryStartSection(paths, true);
  return assemble(memIndex.text, omittedHandover, omittedCards, memIndex.warning ? [memIndex.warning] : memWarnings);
};
