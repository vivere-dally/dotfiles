import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Paths } from "./state.ts";

export type Harness = "claude" | "pi" | "agy";
export const HARNESSES: Harness[] = ["claude", "pi", "agy"];
/** The list is the type, thus the membership check is the type check. */
export const isHarness = (value: string | undefined): value is Harness => HARNESSES.some((h) => h === value);

/**
 * The difficulty of a lane is the one judgment of Linus about the model: it reads the issue and names
 * a level. The profile of the spawn maps each level to a rung of its ladder.
 */
export type Difficulty = "easy" | "medium" | "hard" | "extreme";
export const DIFFICULTIES: Difficulty[] = ["easy", "medium", "hard", "extreme"];
/** The list is the type, thus the membership check is the type check. */
export const isDifficulty = (value: string): value is Difficulty => DIFFICULTIES.some((d) => d === value);

export type Rung = { model: string; effort: string };
export const rungName = (rung: Rung): string => `${rung.model}:${rung.effort}`;

/** A configured fallback for `bell-labs review theo` when Pi/GLM times out or fails (for example on a 429 quota limit). */
export type TheoFallback = { harness: Harness; rung: Rung };

/** A ladder of the rungs of a Ken, each with the rung that its reviewers run on, from the lowest to the highest. */
export type Profile = {
  name: string;
  harness: Harness;
  rungs: { ken: Rung; review: Rung }[];
  /** The index in `rungs` where each difficulty starts. */
  difficulty: Record<Difficulty, number>;
  dijkstra: Rung;
  theoFallback?: TheoFallback;
};

/** The profiles of one instance, and the file that they came from. */
export type Models = { file: string; default: Partial<Record<Harness, string>>; profiles: Record<string, Profile> };

export const MODELS_FILE = "models.json";
export const SHIPPED_MODELS = join(dirname(import.meta.dir), "settings", MODELS_FILE);

export type RungsOpts = {
  /** The profiles that an instance gets when its state folder holds no `models.json`. */
  shippedFile: string;
};

export const DEFAULT_RUNGS_OPTS: RungsOpts = { shippedFile: SHIPPED_MODELS };

type Raw = Record<string, unknown>;
/** A parsed JSON value of type `object` that is not null and not an array is a plain object with string keys. */
const isObject = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);

/** A Pi model is `provider/id`, and an ID can hold a colon, thus the effort is the text after the last colon. */
const parseRung = (value: unknown, fault: (text: string) => Error, where: string): Rung => {
  const at = typeof value === "string" ? value.lastIndexOf(":") : -1;
  if (typeof value !== "string" || at <= 0 || at === value.length - 1) throw fault(`${where} is ${JSON.stringify(value)}, not <model>:<effort>`);
  return { model: value.slice(0, at), effort: value.slice(at + 1) };
};

const parseProfile = (name: string, value: unknown, fault: (text: string) => Error): Profile => {
  if (!isObject(value)) throw fault(`profile ${name} is not an object`);
  const harness = typeof value.harness === "string" ? value.harness : "";
  if (!isHarness(harness)) throw fault(`profile ${name} has the harness ${JSON.stringify(value.harness)}, not ${HARNESSES.join(" or ")}`);
  if (!Array.isArray(value.rungs) || value.rungs.length === 0) throw fault(`profile ${name} has no rungs`);
  const rungs = value.rungs.map((entry: unknown, i) => {
    const pair = isObject(entry) ? entry : {};
    return { ken: parseRung(pair.ken, fault, `the ken of rung ${i + 1} of profile ${name}`), review: parseRung(pair.review, fault, `the review of rung ${i + 1} of profile ${name}`) };
  });
  const levels = isObject(value.difficulty) ? value.difficulty : {};
  // `fromEntries` loses the keys, and the map gives exactly one entry for each difficulty.
  const difficulty = Object.fromEntries(
    DIFFICULTIES.map((d) => {
      const index = levels[d];
      if (index === undefined) throw fault(`profile ${name} has no difficulty ${d}`);
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= rungs.length)
        throw fault(`the difficulty ${d} of profile ${name} is ${JSON.stringify(index)}, not a rung index from 0 to ${rungs.length - 1}`);
      return [d, index];
    }),
  ) as Record<Difficulty, number>;
  if (value.dijkstra === undefined) throw fault(`profile ${name} has no dijkstra rung`);
  let theoFallback: TheoFallback | undefined;
  if (value.theoFallback !== undefined) {
    if (!isObject(value.theoFallback)) throw fault(`theoFallback of profile ${name} is not an object`);
    const fbHarness = typeof value.theoFallback.harness === "string" ? value.theoFallback.harness : "";
    if (!isHarness(fbHarness)) throw fault(`theoFallback of profile ${name} has the harness ${JSON.stringify(value.theoFallback.harness)}, not ${HARNESSES.join(" or ")}`);
    theoFallback = { harness: fbHarness, rung: parseRung(value.theoFallback.rung, fault, `the rung of theoFallback of profile ${name}`) };
  }
  return { name, harness, rungs, difficulty, dijkstra: parseRung(value.dijkstra, fault, `the dijkstra rung of profile ${name}`), ...(theoFallback ? { theoFallback } : {}) };
};

/** Validates the text of a models file one time, so that the code after it trusts each profile. */
export const parseModels = (file: string, text: string): Models => {
  const fault = (what: string) => new Error(`${file}: ${what}`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw fault(`not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(raw) || !isObject(raw.profiles)) throw fault("no profiles object");
  const profiles = Object.fromEntries(Object.entries(raw.profiles).map(([name, value]) => [name, parseProfile(name, value, fault)]));
  if (raw.default !== undefined && !isObject(raw.default)) throw fault("default is not an object");
  const defaults = isObject(raw.default) ? raw.default : {};
  for (const [harness, name] of Object.entries(defaults)) {
    if (!isHarness(harness)) throw fault(`default names the harness ${harness}, not ${HARNESSES.join(" or ")}`);
    const profile = typeof name === "string" ? profiles[name] : undefined;
    if (!profile) throw fault(`default.${harness} names the profile ${JSON.stringify(name)}, and no profile has that name`);
    if (profile.harness !== harness) throw fault(`default.${harness} names the profile ${name}, whose harness is ${profile.harness}`);
  }
  // The loop above made sure that each key is a harness and each value names a profile.
  return { file, default: defaults as Models["default"], profiles };
};

/** The `models.json` of the state folder replaces the shipped file whole: a profile that it does not hold does not exist for this instance. */
export const loadModels = (paths: Paths, opts: RungsOpts = DEFAULT_RUNGS_OPTS): Models => {
  const own = join(paths.state, MODELS_FILE);
  const file = existsSync(own) ? own : opts.shippedFile;
  return parseModels(file, readFileSync(file, "utf8"));
};

/** The profile of a spawn: the named one, else the default of the harness that `start` recorded for Linus, else the default of Claude Code. */
export const profileFor = (models: Models, paths: Paths, name?: string): Profile => {
  const harness = recordedHarness(paths) ?? "claude";
  const chosen = name ?? models.default[harness];
  if (chosen === undefined) throw new Error(`${models.file} names no default profile for the harness ${harness}. Pass --profile <name>`);
  const profile = models.profiles[chosen];
  if (!profile) throw new Error(`${models.file} has no profile ${chosen}. It has ${Object.keys(models.profiles).join(", ")}`);
  return profile;
};

export type Choice = { difficulty: Difficulty; raise: number; rung: Rung; reviewer: Rung };

/** The rung of a difficulty, `raise` rungs up. */
export const chooseRung = (profile: Profile, difficulty: Difficulty, raise = 0): Choice => {
  const index = profile.difficulty[difficulty] + raise;
  const last = profile.rungs.length - 1;
  if (index > last) throw new Error(`${rungName(profile.rungs[last].ken)} is the top rung. Make a card with the open findings`);
  const { ken, review } = profile.rungs[index];
  return { difficulty, raise, rung: ken, reviewer: review };
};

const readLine = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, "utf8").trim() || undefined : undefined);

/** `bell-labs start` records the harness of Linus here, and a spawn without `--profile` takes the default profile of that harness. */
export const recordLinus = (paths: Paths, harness: Harness): void => {
  writeFileSync(join(paths.state, "harness"), `${harness}\n`);
};

export const recordedHarness = (paths: Paths): Harness | undefined => {
  const recorded = readLine(join(paths.state, "harness"));
  return isHarness(recorded) ? recorded : undefined;
};

/** The table of a profile: each rung, the difficulties that start there, and the rung of its reviewers. */
export const modelsMarkdown = (models: Models, profile: Profile): string =>
  [
    `Profile \`${profile.name}\` on the harness \`${profile.harness}\`, from \`${models.file}\`.`,
    "",
    "| Rung | Model | Effort | Difficulty | Reviewers run on |",
    "| --- | --- | --- | --- | --- |",
    ...profile.rungs.map(({ ken, review }, index) => {
      const here = DIFFICULTIES.filter((d) => profile.difficulty[d] === index);
      return `| ${index + 1} | ${ken.model} | ${ken.effort} | ${here.join(", ")} | ${rungName(review)} |`;
    }),
    "",
    `A Dijkstra runs on \`${rungName(profile.dijkstra)}\`.`,
  ].join("\n");
