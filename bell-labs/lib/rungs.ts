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
 * `max` is prone to overthinking, thus it stays for an order of the user: `--effort max`.
 */
const LADDER_LEVELS = ["medium", "high", "xhigh"];

export type Rung = { model: string; effort: string };
export const rungName = (rung: Rung): string => `${rung.model}:${rung.effort}`;

/** One model of a scale, with the levels that it accepts, from the lowest to the highest. */
export type ScaleEntry = { model: string; levels: string[] };
export type Scale = { entries: ScaleEntry[]; dropped: { model: string; reason: string }[] };

/** The aliases of Claude Code, from the lowest to the highest capability. The alias selects the newest model of its tier. */
export const CLAUDE_SCALE: Scale = {
  entries: ["haiku", "sonnet", "opus", "fable"].map((model) => ({ model, levels: LEVELS })),
  dropped: [],
};

/** One model that Pi can run, with the fields of the catalog of Pi that the scale needs. */
export type PiModel = {
  provider: string;
  id: string;
  reasoning: boolean;
  /** The levels that the model accepts. Absent when the catalog gives no map: Pi then offers `low`, `medium`, and `high`. */
  levels?: string[];
  /** The price of one million tokens. Absent when the catalog gives none, as for a subscription. */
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
const CLAUDE_TIERS = ["haiku", "sonnet", "opus", "fable"];

/**
 * The versions of each variant that a scale keeps. A provider keeps its old models for compatibility,
 * and a Ken on an old generation wastes rounds. Two versions give a scale of three models or more
 * when the provider has a light variant, which is what the four levels need.
 */
const KEPT_VERSIONS = 2;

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
const price = (m: PiModel): number => (m.cost?.input ?? 0) + (m.cost?.output ?? 0);
const entry = (m: PiModel): ScaleEntry => ({ model: name(m), levels: m.levels ?? ["low", "medium", "high"] });

type Keyed = { m: PiModel; version: Version; variant: Variant; speed: boolean };

/** The scale of the models of one provider that are not Claude: the light variants, then the base models, then the heavy variants, and in each the older version first. */
const genericScale = (models: PiModel[]): Scale => {
  const dropped: Scale["dropped"] = [];
  const thinking: Keyed[] = [];
  for (const m of models) {
    if (m.reasoning) thinking.push({ m, version: versionOf(m.id), variant: variantOf(m.id), speed: SPEED.test(m.id) });
    else dropped.push({ model: name(m), reason: "it does not think" });
  }
  // A speed variant has the capability of its base model, thus the base model takes its place.
  const kept: Keyed[] = [];
  for (const k of thinking) {
    const base = thinking.find((o) => !o.speed && o.variant === k.variant && sameVersion(o.version, k.version));
    if (k.speed && base) dropped.push({ model: name(k.m), reason: `a speed variant of ${name(base.m)}` });
    else kept.push(k);
  }
  const byVariant = new Map<Variant, Keyed[]>();
  for (const k of kept) byVariant.set(k.variant, [...(byVariant.get(k.variant) ?? []), k]);
  const newest: Keyed[] = [];
  for (const ks of byVariant.values()) {
    const ordered = [...ks].sort((a, b) => compareVersion(b.version, a.version) || price(a.m) - price(b.m) || a.m.id.localeCompare(b.m.id));
    newest.push(...ordered.slice(0, KEPT_VERSIONS));
    for (const k of ordered.slice(KEPT_VERSIONS)) dropped.push({ model: name(k.m), reason: `an older version than ${name(ordered[KEPT_VERSIONS - 1].m)}` });
  }
  newest.sort((a, b) => VARIANT_ORDER[a.variant] - VARIANT_ORDER[b.variant] || compareVersion(a.version, b.version) || price(a.m) - price(b.m) || a.m.id.localeCompare(b.m.id));
  return { entries: newest.map((k) => entry(k.m)), dropped };
};

/** The scale of the Claude models of one provider, for example `cliproxy-anthropic`: the tiers of Claude, each with its newest model. */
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
  const entries = CLAUDE_TIERS.flatMap((tier) => {
    const kept = newest.get(tier);
    return kept ? [entry(kept.m)] : [];
  });
  for (const m of thinking) {
    const kept = newest.get(tierOf(m.id).tier);
    if (kept && kept.m !== m) dropped.push({ model: name(m), reason: `an older version than ${name(kept.m)}` });
  }
  return { entries, dropped };
};

/** The scale of the models of a Pi provider, from the lowest to the highest capability. */
export const piScale = (models: PiModel[]): Scale => (models.length > 0 && models.every((m) => claudeTierOf(m.id)) ? claudeScale(models) : genericScale(models));

/** The scale of a harness. Pi takes the models of one provider; `provider` is absent only when the caller has none, and then Pi names it (`piProvider`). */
export const scaleFor = (harness: Harness, paths: Paths, provider: string | undefined, opts: RungsOpts = DEFAULT_RUNGS_OPTS): Scale => {
  if (harness === "claude") return CLAUDE_SCALE;
  const named = provider ?? piProvider(paths);
  const scale = piScale(opts.piModels(paths, named));
  if (scale.entries.length === 0) throw new Error(`Pi lists no model of ${named} that can think. Pass --provider <name>`);
  return scale;
};

/** The rungs of a scale, from the lowest to the highest: each model with the ladder levels that it accepts. */
export const rungsOf = (scale: Scale): Rung[] =>
  scale.entries.flatMap((m) => LADDER_LEVELS.filter((level) => m.levels.includes(level)).map((effort) => ({ model: m.model, effort })));

/** The rungs of each model of a scale that accepts a ladder level. A model that accepts none is not on the ladder. */
const ladderable = (scale: Scale): ScaleEntry[] => scale.entries.filter((m) => LADDER_LEVELS.some((level) => m.levels.includes(level)));

/** The position of a difficulty on a scale, as a share of its models: `easy` is the first and `extreme` the last. */
const positionOf = (difficulty: Difficulty, count: number): number => Math.round((DIFFICULTIES.indexOf(difficulty) * (count - 1)) / (DIFFICULTIES.length - 1));

/** The levels of a model that are on the ladder, from the lowest to the highest. */
const ladderLevelsOf = (m: ScaleEntry): string[] => LADDER_LEVELS.filter((level) => m.levels.includes(level));

/**
 * The level at which a model starts: its lowest level on the ladder. The strongest model of a scale
 * starts one level higher: a model at the top is bought for its headroom, and at its lowest level it
 * stops early.
 */
const entryLevelOf = (scale: ScaleEntry[], model: ScaleEntry): string => {
  const levels = ladderLevelsOf(model);
  return levels[Math.min(scale.at(-1) === model ? 1 : 0, levels.length - 1)];
};

/**
 * The reviewer runs one model above the author, at the effort of the author: a reviewer below the author
 * catches little, and a reviewer far above it costs for nothing on a small diff. The top model reviews
 * itself one level up. A reviewer never runs below the level at which its model starts.
 */
const reviewerOf = (scale: ScaleEntry[], author: Rung): Rung => {
  const at = scale.findIndex((m) => m.model === author.model);
  const target = scale[at + 1] ?? scale[at];
  const levels = ladderLevelsOf(target);
  const wanted = scale[at + 1] ? author.effort : (levels[levels.indexOf(author.effort) + 1] ?? author.effort);
  const floor = LEVELS.indexOf(entryLevelOf(scale, target));
  return { model: target.model, effort: levels.find((level) => LEVELS.indexOf(level) >= Math.max(LEVELS.indexOf(wanted), floor)) ?? levels[levels.length - 1] ?? author.effort };
};

export type Choice = { difficulty: Difficulty; raise: number; rung: Rung; reviewer: Rung; top: boolean };

/** The rung of a difficulty, `raise` rungs up. */
export const chooseRung = (scale: Scale, difficulty: Difficulty, raise = 0): Choice => {
  const models = ladderable(scale);
  const ladder = rungsOf(scale);
  if (models.length === 0) throw new Error("no model of this provider accepts a level of the ladder (medium, high, xhigh)");
  const model = models[positionOf(difficulty, models.length)];
  const entryLevel = entryLevelOf(models, model);
  const index = ladder.findIndex((r) => r.model === model.model && r.effort === entryLevel) + raise;
  const top = ladder[ladder.length - 1];
  if (index >= ladder.length) throw new Error(`${rungName(top)} is the top rung. Make a card with the open findings`);
  const rung = ladder[index];
  return { difficulty, raise, rung, reviewer: reviewerOf(models, rung), top: index === ladder.length - 1 };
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
  const starts = (rung: Rung) => choices.find((c) => c.rung.model === rung.model && c.rung.effort === rung.effort);
  const source = harness === "claude"
    ? "the aliases of Claude Code, each with the levels of Claude Code"
    : `provider \`${provider}\`, from ${piModelsSource(paths)}`;
  return [
    `Harness \`${harness}\`: ${source}.`,
    "",
    "| Rung | Model | Effort | Difficulty | Reviewers run on |",
    "| --- | --- | --- | --- | --- |",
    ...rungsOf(scale).map((rung, index) => {
      const start = starts(rung);
      return `| ${index + 1} | ${rung.model} | ${rung.effort} | ${start?.difficulty ?? ""} | ${start ? rungName(start.reviewer) : ""} |`;
    }),
    ...(scale.dropped.length ? ["", `Off the ladder: ${scale.dropped.map((d) => `${d.model} (${d.reason})`).join(", ")}.`] : []),
  ].join("\n");
};

const piModelsSource = (paths: Paths): string => {
  const saved = readPiModels(paths);
  return saved ? `\`${PI_MODELS_FILE}\`, written by the Pi session of ${saved.writtenAt ?? "an unknown time"}` : "`pi --list-models`, which gives no price and no thinking map";
};
