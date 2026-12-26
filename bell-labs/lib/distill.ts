import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listGoals } from "./goals.ts";
import { sealInvariants } from "./invariants.ts";
import { readMemoryEntries, linusMemoryDir } from "./memory.ts";
import { readJson, writeJson, type Paths } from "./state.ts";

export const DISTILL_FILE = "distill.json";
export const DISTILL_CARD_THRESHOLD = 100;
export const DISTILL_BYTES_THRESHOLD = 40_960;

export type DistillState = { lastCard: number; lastAt: string | null };

export type DistillStatus = {
  lastCard: number;
  highestCard: number;
  cardsSinceDistill: number;
  decisionsBytes: number;
  hasLegacyDirectives: boolean;
  due: boolean;
  reasons: string[];
};

const stateFile = (paths: Paths): string => join(paths.state, DISTILL_FILE);
const decisionsFile = (paths: Paths): string => join(paths.state, "DECISIONS.md");
const directivesFile = (paths: Paths): string => join(paths.state, "DIRECTIVES.md");
const cardsFile = (paths: Paths): string => join(paths.state, "cards.md");

/** Highest monotonic card id (`C<n>`) seen across `cards.md`, `DECISIONS.md`, and `distill.json`. */
export const highestCardId = (paths: Paths): number => {
  const saved = readJson<DistillState>(stateFile(paths), { lastCard: 0, lastAt: null }).lastCard ?? 0;
  let max = saved;
  for (const file of [cardsFile(paths), decisionsFile(paths)]) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\bC(\d+)\b/g)) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
};

export const decisionsBytes = (paths: Paths): number => (existsSync(decisionsFile(paths)) ? statSync(decisionsFile(paths)).size : 0);

/** Reports whether the current decision window reached 100 cards or 40 KB since the last distillation. */
export const distillStatus = (paths: Paths): DistillStatus => {
  const saved = readJson<DistillState>(stateFile(paths), { lastCard: 0, lastAt: null });
  const lastCard = saved.lastCard ?? 0;
  const highestCard = highestCardId(paths);
  const cardsSinceDistill = Math.max(0, highestCard - lastCard);
  const bytes = decisionsBytes(paths);
  const hasLegacyDirectives = existsSync(directivesFile(paths)) && statSync(directivesFile(paths)).size > 0;
  const reasons: string[] = [];
  if (cardsSinceDistill >= DISTILL_CARD_THRESHOLD) {
    reasons.push(`${cardsSinceDistill} cards since C${lastCard} (threshold ${DISTILL_CARD_THRESHOLD})`);
  }
  if (bytes >= DISTILL_BYTES_THRESHOLD) {
    reasons.push(`DECISIONS.md is ${(bytes / 1024).toFixed(1)} KB (threshold ${Math.round(DISTILL_BYTES_THRESHOLD / 1024)} KB)`);
  }
  return {
    lastCard,
    highestCard,
    cardsSinceDistill,
    decisionsBytes: bytes,
    hasLegacyDirectives,
    due: reasons.length > 0,
    reasons,
  };
};

export type DistillPrep = {
  fromCard: number;
  toCard: number;
  decisionsFile: string;
  decisionsBytes: number;
  legacyDirectivesFile: string | null;
  cardsFile: string;
  activeGoals: string[];
  linusMemories: string[];
  instructions: string;
};

/** Returns the exact inputs for a read-only distillation subagent (also usable on demand for cold-start migration). */
export const prepareDistill = (paths: Paths): DistillPrep => {
  const st = distillStatus(paths);
  const fromCard = st.lastCard + 1;
  const toCard = Math.max(st.highestCard, st.lastCard);
  return {
    fromCard,
    toCard,
    decisionsFile: decisionsFile(paths),
    decisionsBytes: st.decisionsBytes,
    legacyDirectivesFile: st.hasLegacyDirectives ? directivesFile(paths) : null,
    cardsFile: cardsFile(paths),
    activeGoals: listGoals(paths).map((g) => g.path),
    linusMemories: readMemoryEntries(linusMemoryDir(paths)).map((e) => e.path),
    instructions: [
      `Classify each entry in DECISIONS.md${st.hasLegacyDirectives ? " and legacy DIRECTIVES.md" : ""} into:`,
      "1. Drop (mundane one-off answers, expired pauses, merged PR approvals).",
      "2. Promote to .bell-labs/goals/<slug>.md (vision or milestone shifts).",
      "3. Promote to .bell-labs/memory/<repo>/ (repo quirks or repo-level invariants).",
      "4. Promote to .bell-labs/memory/_linus/ (standing home-level rules for Linus, owner: user).",
      "5. Propose for dotfiles (cross-home rules).",
      "6. Prune (stale owner: agent memories or completed goals).",
      "Present one approval card to the user. After approval, apply promotions and run `bell-labs distill commit --seal`.",
    ].join("\n"),
  };
};

export type DistillCommitResult = {
  archivedDecisions: string | null;
  archivedDirectives: string | null;
  lastCard: number;
  sealedInvariants?: number;
};

/**
 * Archives the current `DECISIONS.md` (and legacy `DIRECTIVES.md` if present) into `.bell-labs/archive/`,
 * resets live `DECISIONS.md` to `# Decisions\n` plus any open-lane decisions, and updates `distill.json`.
 */
export const commitDistill = (paths: Paths, opts: { keepFile?: string; seal?: boolean; now?: Date } = {}): DistillCommitResult => {
  const now = opts.now ?? new Date();
  const st = distillStatus(paths);
  const archiveDir = join(paths.state, "archive");
  mkdirSync(archiveDir, { recursive: true });
  const pad = (n: number) => String(n).padStart(3, "0");
  const from = st.lastCard + 1;
  const to = Math.max(st.highestCard, st.lastCard);
  const stamp = now.toISOString().slice(0, 10);

  let archivedDecisions: string | null = null;
  const dec = decisionsFile(paths);
  if (existsSync(dec) && readFileSync(dec, "utf8").trim() !== "# Decisions") {
    const dest = join(archiveDir, to >= from ? `decisions-C${pad(from)}-C${pad(to)}.md` : `decisions-${stamp}.md`);
    writeFileSync(dest, readFileSync(dec, "utf8"));
    archivedDecisions = dest;
  }

  let archivedDirectives: string | null = null;
  const dir = directivesFile(paths);
  if (existsSync(dir)) {
    const dest = join(archiveDir, `directives-legacy-${stamp}.md`);
    writeFileSync(dest, readFileSync(dir, "utf8"));
    rmSync(dir, { force: true });
    archivedDirectives = dest;
  }

  const kept = opts.keepFile && existsSync(opts.keepFile) ? readFileSync(opts.keepFile, "utf8").trim() : "";
  writeFileSync(dec, kept ? `# Decisions\n\n${kept}\n` : "# Decisions\n");
  writeJson(stateFile(paths), { lastCard: to, lastAt: now.toISOString() } satisfies DistillState);

  const sealed = opts.seal ? sealInvariants(paths, now).count : undefined;
  return { archivedDecisions, archivedDirectives, lastCard: to, ...(sealed !== undefined ? { sealedInvariants: sealed } : {}) };
};
