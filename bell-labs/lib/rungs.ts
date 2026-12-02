import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Harness } from "./sessions.ts";
import { type Paths, readJson, run } from "./state.ts";

/**
 * The difficulty of a lane is the one judgment of Linus about the model: it reads the issue and names
 * a level. The rung of a level depends on the harness and on the provider, thus `bell-labs` resolves
 * it when a lane starts, from what the harness knows at that moment.
 */
export type Difficulty = "easy" | "medium" | "hard" | "extreme";
export const DIFFICULTIES: Difficulty[] = ["easy", "medium", "hard", "extreme"];
/** The list is the type, thus the membership check is the type check. */
export const isDifficulty = (value: string): value is Difficulty => DIFFICULTIES.some((d) => d === value);

/** The effort levels of Claude Code and the thinking levels of Pi, from the lowest to the highest. */
export const LEVELS = ["low", "medium", "high", "xhigh", "max"];

/**
 * The levels of the ladder. A Ken at `low` stops early and skips checks, and nobody steers it.
 * `max` enters the ladder only where a model has no `xhigh` (`ladderLevelsOf`): there it is what `xhigh`
 * is on Claude. On Claude itself it stays off, and the user keeps it for an order.
 */
const LADDER_LEVELS = ["medium", "high", "xhigh"];

/** The level at which the weakest model of a scale starts. Below it, a cheap model skips checks that nobody corrects. */
const ENTRY_LEVEL = "high";

/**
 * The rungs between an author and its reviewer. Two rungs keep the review on the model of the author
 * when that model has the levels, and two levels of effort are what lets a same-model review see what
 * the author missed.
 */
const REVIEWER_STEPS = 2;

export type Rung = { model: string; effort: string };
export const rungName = (rung: Rung): string => `${rung.model}:${rung.effort}`;

/** One model of a scale, with the levels that it accepts, from the lowest to the highest. */
export type ScaleEntry = { model: string; levels: string[] };

/** The models that a Ken runs on and the models that only its reviewers run on, each from the lowest to the highest capability. */
export type Scale = { kens: ScaleEntry[]; reviewers: ScaleEntry[]; dropped: { model: string; reason: string }[] };

/**
 * The aliases of Claude Code. The alias selects the newest model of its tier. A Ken runs on `sonnet` and
 * `opus`: the lightest tier skips too much for a lane that nobody steers, and the strongest tier costs
 * two times `opus` for each token, thus it reviews only.
 */
export const CLAUDE_SCALE: Scale = {
  kens: ["sonnet", "opus"].map((model) => ({ model, levels: LEVELS })),
  reviewers: [{ model: "fable", levels: LEVELS }],
  dropped: [{ model: "haiku", reason: "a Ken does not run on the lightest tier" }],
};

/** One model that Pi can run, with the fields of the catalog of Pi that the scale needs. */
export type PiModel = {
  provider: string;
  id: string;
  reasoning: boolean;
  /** The levels that the model accepts. Absent when the catalog gives no map: Pi then offers `low`, `medium`, and `high`. */
  levels?: string[];
  /** The price of one million tokens. Absent when the catalog gives none. */
  cost?: { input: number; output: number };
};

/** A model as the registry of Pi gives it. The extension of Bell Labs writes these into `pi-models.json`. */
export type PiCatalogEntry = {
  provider: string;
  id: string;
  reasoning: boolean;
  cost?: { input: number; output: number };
  /** Maps each level to the value that the provider takes. `null` marks a level that the model does not accept. */
  thinkingLevelMap?: Record<string, string | null>;
};

export const PI_MODELS_FILE = "pi-models.json";

export type RungsOpts = {
  /** The models that Pi can run now, for one provider. */
  piModels: (paths: Paths, provider: string) => PiModel[];
};

export const DEFAULT_RUNGS_OPTS: RungsOpts = { piModels: piModels };

type Variant = "light" | "base" | "heavy";
const VARIANT_ORDER: Record<Variant, number> = { light: 0, base: 1, heavy: 2 };
const LIGHT = /-(flash|mini|nano|lite|small|air)$/;
const HEAVY = /-(pro|ultra|heavy|large)$/;
const SPEED = /-(highspeed|turbo|fast)$/;
const CLAUDE_ID = /^claude-(?:(\d+)-(\d+)-)?(haiku|sonnet|opus|fable)(?:-(.*))?$/;
/** The role of each tier of Claude on a scale, in the order of the tiers. */
const CLAUDE_TIERS: { tier: string; role: "lightest" | "ken" | "reviewer" }[] = [
  { tier: "haiku", role: "lightest" },
  { tier: "sonnet", role: "ken" },
  { tier: "opus", role: "ken" },
  { tier: "fable", role: "reviewer" },
];

type Version = [number, number];
const NO_VERSION: Version = [0, 0];
const compareVersion = (a: Version, b: Version): number => a[0] - b[0] || a[1] - b[1];
const sameVersion = (a: Version, b: Version): boolean => compareVersion(a, b) === 0;

/**
 * The first version in an ID, for example `5.3` in `glm-5.3-flash` and `4.5` in `claude-opus-4-5-20251101`.
 * A minor has one or two digits: a longer number after the major is a date (`claude-sonnet-4-20250514`),
 * and a date does not make a model newer than `4.5`.
 */
const versionOf = (id: string): Version => {
  const m = /(\d+)(?:[.-](\d{1,2}(?!\d)))?/.exec(id);
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : NO_VERSION;
};

const variantOf = (id: string): Variant => (LIGHT.test(id) ? "light" : HEAVY.test(id) ? "heavy" : "base");

const claudeTierOf = (id: string): { tier: string; version: Version } | undefined => {
  const m = CLAUDE_ID.exec(id);
  if (!m) return undefined;
  return { tier: m[3], version: m[1] ? [Number(m[1]), Number(m[2])] : versionOf(m[4] ?? "") };
};

const name = (m: PiModel): string => `${m.provider}/${m.id}`;
const entry = (m: PiModel): ScaleEntry => ({ model: name(m), levels: m.levels ?? ["low", "medium", "high"] });
const byCapability = (a: { version: Version; m: PiModel }, b: { version: Version; m: PiModel }): number =>
  compareVersion(a.version, b.version) || price(a.m) - price(b.m) || a.m.id.localeCompare(b.m.id);

/** The price of a model for one million tokens, input and output together. The catalog of Pi gives no price to a model that a subscription includes, and that model then costs the user nothing more. */
const price = (m: PiModel): number => (m.cost?.input ?? 0) + (m.cost?.output ?? 0);

type Keyed = { m: PiModel; version: Version; variant: Variant; speed: boolean };

/**
 * The scale of the models of one provider that are not Claude: the light variants, then the base models,
 * then the heavy variants, and in each the weaker model first. Within a variant, a model leaves the scale
 * when a newer model of the same variant costs no more: the provider keeps its old models for compatibility,
 * and a Ken on an old generation wastes rounds.
 */
const genericScale = (models: PiModel[]): Scale => {
  const dropped: Scale["dropped"] = [];
  const thinking: Keyed[] = [];
  for (const m of models) {
    if (m.reasoning) thinking.push({ m, version: versionOf(m.id), variant: variantOf(m.id), speed: SPEED.test(m.id) });
    else dropped.push({ model: name(m), reason: "it does not think" });
  }
  // A speed variant has the capability of its base model, thus the base model takes its place.
  const withBase: Keyed[] = [];
  for (const k of thinking) {
    const base = thinking.find((o) => !o.speed && o.variant === k.variant && sameVersion(o.version, k.version));
    if (k.speed && base) dropped.push({ model: name(k.m), reason: `a speed variant of ${name(base.m)}` });
    else withBase.push(k);
  }
  const kept: Keyed[] = [];
  for (const k of withBase) {
    const dominators = withBase.filter((o) => o !== k && o.variant === k.variant && compareVersion(o.version, k.version) > 0 && price(o.m) <= price(k.m)).sort((a, b) => byCapability(b, a));
    if (dominators[0]) dropped.push({ model: name(k.m), reason: `${name(dominators[0].m)} is newer and costs no more` });
    else kept.push(k);
  }
  kept.sort((a, b) => VARIANT_ORDER[a.variant] - VARIANT_ORDER[b.variant] || byCapability(a, b));
  return { kens: kept.map((k) => entry(k.m)), reviewers: [], dropped };
};

/** The scale of the Claude models of one provider, for example `cliproxy-anthropic`: each tier with its newest model, in the role of the tier. */
const claudeScale = (models: PiModel[]): Scale => {
  const dropped: Scale["dropped"] = [];
  const tierOf = (id: string): { tier: string; version: Version } => {
    const parsed = claudeTierOf(id);
    // `piScale` sends a list here only when each ID is a Claude ID, thus this cannot fail.
    if (!parsed) throw new Error(`${id} is not a Claude model`);
    return parsed;
  };
  const newest = new Map<string, { m: PiModel; version: Version }>();
  const thinking: PiModel[] = [];
  for (const m of models) {
    if (!m.reasoning) dropped.push({ model: name(m), reason: "it does not think" });
    else thinking.push(m);
  }
  for (const m of thinking) {
    const { tier, version } = tierOf(m.id);
    const known = newest.get(tier);
    if (!known || compareVersion(version, known.version) > 0) newest.set(tier, { m, version });
  }
  const ofRole = (role: "ken" | "reviewer"): ScaleEntry[] =>
    CLAUDE_TIERS.flatMap((t) => {
      const kept = t.role === role ? newest.get(t.tier) : undefined;
      return kept ? [entry(kept.m)] : [];
    });
  for (const m of thinking) {
    const kept = newest.get(tierOf(m.id).tier);
    const role = CLAUDE_TIERS.find((t) => t.tier === tierOf(m.id).tier)?.role;
    if (kept && kept.m === m && role === "lightest") dropped.push({ model: name(m), reason: "a Ken does not run on the lightest tier" });
    else if (kept && kept.m !== m) dropped.push({ model: name(m), reason: `an older version than ${name(kept.m)}` });
  }
  return { kens: ofRole("ken"), reviewers: ofRole("reviewer"), dropped };
};

/** The scale of the models of a Pi provider, from the lowest to the highest capability. */
export const piScale = (models: PiModel[]): Scale => (models.length > 0 && models.every((m) => claudeTierOf(m.id)) ? claudeScale(models) : genericScale(models));

/** The scale of a harness. Pi takes the models of one provider; `provider` is absent only when the caller has none, and then Pi names it (`piProvider`). */
export const scaleFor = (harness: Harness, paths: Paths, provider: string | undefined, opts: RungsOpts = DEFAULT_RUNGS_OPTS): Scale => {
  if (harness === "claude") return CLAUDE_SCALE;
  const named = provider ?? piProvider(paths);
  const scale = piScale(opts.piModels(paths, named));
  if (scale.kens.length === 0) throw new Error(`Pi lists no model of ${named} that can think. Pass --provider <name>`);
  return scale;
};

/** The models that accept a level of the ladder. A model that accepts none is not on the ladder. */
const ladderable = (models: ScaleEntry[]): ScaleEntry[] => models.filter((m) => ladderLevelsOf(m).length > 0);

/**
 * The ladder of the Kens of a scale, from the lowest to the highest. The weakest model starts at
 * `ENTRY_LEVEL` when other models follow: it is the cheap model, and below that level it skips checks
 * that nobody corrects.
 */
export const kenRungs = (scale: Scale): Rung[] => {
  const kens = ladderable(scale.kens);
  return kens.flatMap((m, i) => {
    const levels = ladderLevelsOf(m);
    const from = i === 0 && kens.length > 1 ? Math.max(0, levels.indexOf(ENTRY_LEVEL)) : 0;
    return levels.slice(from).map((effort) => ({ model: m.model, effort }));
  });
};

/**
 * The levels of a model on the ladder, from the lowest to the highest. A model that does not accept `xhigh`
 * takes `max` in its place: the user knows `max` on GLM as what `xhigh` is on Claude.
 */
const ladderLevelsOf = (model: ScaleEntry): string[] => {
  const levels = LADDER_LEVELS.filter((level) => model.levels.includes(level));
  return !levels.includes("xhigh") && model.levels.includes("max") ? [...levels, "max"] : levels;
};

/** The rung of each difficulty on the ladder of the Kens: `easy` the bottom, `medium` the first rung of the strongest model, `hard` its second, `extreme` its last. */
const anchorOf = (strongest: string, ladder: Rung[], difficulty: Difficulty): number => {
  const first = ladder.findIndex((r) => r.model === strongest);
  const last = ladder.findLastIndex((r) => r.model === strongest);
  return { easy: 0, medium: first, hard: Math.min(first + 1, last), extreme: last }[difficulty];
};

/**
 * The reviewer runs `REVIEWER_STEPS` rungs above the author on the ladder of the Kens, thus on the model of
 * the author when that model has the levels. An author at the top rung gets the model that only reviewers
 * run on, one level above its lowest: a reviewer below the author catches little, and a reviewer far above
 * it costs for nothing on a small diff.
 */
const reviewerOf = (scale: Scale, author: Rung): Rung => {
  const ladder = kenRungs(scale);
  const at = ladder.findIndex((r) => r.model === author.model && r.effort === author.effort);
  const landed = ladder[Math.min(at + REVIEWER_STEPS, ladder.length - 1)];
  const reviewers = ladderable(scale.reviewers);
  const above = at === ladder.length - 1 ? reviewers[reviewers.length - 1] : undefined;
  if (!above) return landed;
  const levels = ladderLevelsOf(above);
  return { model: above.model, effort: levels[Math.min(1, levels.length - 1)] };
};

export type Choice = { difficulty: Difficulty; raise: number; rung: Rung; reviewer: Rung; top: boolean };

/** The rung of a difficulty, `raise` rungs up. */
export const chooseRung = (scale: Scale, difficulty: Difficulty, raise = 0): Choice => {
  const ladder = kenRungs(scale);
  if (ladder.length === 0) throw new Error("no model of this provider accepts a level of the ladder (medium, high, xhigh)");
  // The strongest model on the ladder, which a model without a ladder level never reaches.
  const kens = ladderable(scale.kens);
  const index = anchorOf(kens[kens.length - 1].model, ladder, difficulty) + raise;
  const top = ladder[ladder.length - 1];
  if (index >= ladder.length) throw new Error(`${rungName(top)} is the top rung. Make a card with the open findings`);
  const rung = ladder[index];
  return { difficulty, raise, rung, reviewer: reviewerOf(scale, rung), top: index === ladder.length - 1 };
};

const readLine = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, "utf8").trim() || undefined : undefined);

/** `bell-labs start` records the harness and the provider of Linus here, and `spawn` takes its defaults from them. A Linus without a Pi model removes the provider, so that a Pi spawn takes the `defaultProvider` of Pi. */
export const recordLinus = (paths: Paths, harness: Harness, provider: string | undefined): void => {
  writeFileSync(join(paths.state, "harness"), `${harness}\n`);
  const file = join(paths.state, "provider");
  if (provider) writeFileSync(file, `${provider}\n`);
  else rmSync(file, { force: true });
};

export const recordedHarness = (paths: Paths): Harness | undefined => {
  const recorded = readLine(join(paths.state, "harness"));
  return recorded === "claude" || recorded === "pi" ? recorded : undefined;
};

/** The provider of a Pi spawn: the flag, else the provider of the model that the Linus on Pi runs on, else the `defaultProvider` of Pi. A Linus on Claude Code that sends a lane to Pi has no Pi model, thus Pi names the provider. */
export const piProvider = (paths: Paths, flag?: string): string => {
  const recorded = flag ?? readLine(join(paths.state, "provider"));
  if (recorded) return recorded;
  const settings = readJson<{ defaultProvider?: string }>(join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "settings.json"), {});
  if (settings.defaultProvider) return settings.defaultProvider;
  throw new Error("Pi has no default provider in its settings. Pass --provider <name>");
};

const levelsOf = (map: PiCatalogEntry["thinkingLevelMap"]): string[] | undefined => (map ? LEVELS.filter((level) => typeof map[level] === "string") : undefined);

/** The models that the Pi session of Linus wrote, as Pi gave them. Absent when no Pi session runs in this home. */
export const readPiModels = (paths: Paths): { writtenAt?: string; models: PiModel[] } | undefined => {
  const file = join(paths.state, PI_MODELS_FILE);
  if (!existsSync(file)) return undefined;
  const saved = readJson<{ writtenAt?: string; models: PiCatalogEntry[] }>(file, { models: [] });
  return { writtenAt: saved.writtenAt, models: saved.models.map((m) => ({ provider: m.provider, id: m.id, reasoning: m.reasoning, cost: m.cost, levels: levelsOf(m.thinkingLevelMap) })) };
};

/** The rows of `pi --list-models`: provider, model, context, max-out, thinking, images. The list has no price and no thinking map. */
export const parseListModelModels = (text: string): PiModel[] =>
  text
    .split("\n")
    .filter((line) => /^\S+\s+\S+\s+\S+\s+\S+\s+(yes|no)\s+(yes|no)\s*$/.test(line))
    .map((line) => {
      const [provider, id, , , thinking] = line.trim().split(/\s+/);
      return { provider, id, reasoning: thinking === "yes" };
    });

function piModels(paths: Paths, provider: string): PiModel[] {
  const saved = readPiModels(paths);
  // A Pi session writes the models with their catalog. Without one, the list of the CLI gives the models and no catalog.
  const all = saved && saved.models.length > 0 ? saved.models : parseListModelModels(run("pi", ["--list-models"]).out);
  return all.filter((m) => m.provider === provider);
}

/** The table of the ladder: each rung, the difficulty that starts there, and the model that its reviewers run on. */
export const modelsMarkdown = (harness: Harness, provider: string | undefined, scale: Scale, paths: Paths): string => {
  const choices = DIFFICULTIES.map((difficulty) => chooseRung(scale, difficulty));
  const source = harness === "claude"
    ? "the aliases of Claude Code, each with the levels of Claude Code"
    : `provider \`${provider}\`, from ${piModelsSource(paths)}`;
  return [
    `Harness \`${harness}\`: ${source}.`,
    "",
    "| Rung | Model | Effort | Difficulty | Reviewers run on |",
    "| --- | --- | --- | --- | --- |",
    ...kenRungs(scale).map((rung, index) => {
      // The difficulties that start on one rung share its reviewer: the reviewer depends on the rung of the author only.
      const here = choices.filter((c) => c.rung.model === rung.model && c.rung.effort === rung.effort);
      return `| ${index + 1} | ${rung.model} | ${rung.effort} | ${here.map((c) => c.difficulty).join(", ")} | ${rungName(reviewerOf(scale, rung))} |`;
    }),
    ...(scale.reviewers.length ? ["", `Reviewers only: ${scale.reviewers.map((r) => `\`${r.model}\``).join(", ")}.`] : []),
    ...(scale.dropped.length ? [`Off the ladder: ${scale.dropped.map((d) => `${d.model} (${d.reason})`).join(", ")}.`] : []),
  ].join("\n");
};

const piModelsSource = (paths: Paths): string => {
  const saved = readPiModels(paths);
  return saved ? `\`${PI_MODELS_FILE}\`, written by the Pi session of ${saved.writtenAt ?? "an unknown time"}` : "`pi --list-models`, which gives no price and no thinking map";
};
