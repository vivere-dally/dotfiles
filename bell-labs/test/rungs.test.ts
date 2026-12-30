import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseRung, DIFFICULTIES, loadModels, type Models, modelsMarkdown, parseModels, type Profile, profileFor, recordedHarness, recordLinus, rungName, type RungsOpts, SHIPPED_MODELS } from "../lib/rungs.ts";
import { init, pathsFor, type Paths } from "../lib/state.ts";

const SHIPPED = parseModels(SHIPPED_MODELS, readFileSync(SHIPPED_MODELS, "utf8"));
const profile = (name: string): Profile => SHIPPED.profiles[name];
const rungOf = (p: Profile, difficulty: (typeof DIFFICULTIES)[number], raise = 0) => rungName(chooseRung(p, difficulty, raise).rung);
const reviewerOf = (p: Profile, difficulty: (typeof DIFFICULTIES)[number]) => rungName(chooseRung(p, difficulty).reviewer);

/** A valid profile file with one change to the profile `p`. */
const withProfile = (change: Record<string, unknown>): string =>
  JSON.stringify({
    default: { claude: "p" },
    profiles: { p: { harness: "claude", rungs: [{ ken: "sonnet:high", review: "opus:high" }], difficulty: { easy: 0, medium: 0, hard: 0, extreme: 0 }, dijkstra: "sonnet:high", ...change } },
  });

describe("the shipped profiles", () => {
  test("claude: sonnet:high for easy, then opus from medium to xhigh, the reviewers two rungs up, capped at opus:xhigh", () => {
    const claude = profile("claude");
    expect(claude.harness).toBe("claude");
    expect(claude.rungs.map((r) => rungName(r.ken))).toEqual(["sonnet:high", "sonnet:xhigh", "opus:medium", "opus:high", "opus:xhigh"]);
    expect(DIFFICULTIES.map((d) => rungOf(claude, d))).toEqual(["sonnet:high", "opus:medium", "opus:high", "opus:xhigh"]);
    expect(DIFFICULTIES.map((d) => reviewerOf(claude, d))).toEqual(["opus:medium", "opus:xhigh", "opus:xhigh", "opus:xhigh"]);
    expect(rungName(claude.dijkstra)).toBe("sonnet:medium");
    expect(claude.theoFallback).toEqual({ harness: "agy", rung: { model: "gemini-4-neon", effort: "high" } });
  });

  test("glm: flash:high for easy, then glm-5.4 from high to max on Pi, and a Pi model keeps its provider", () => {
    const glm = profile("glm");
    expect(glm.harness).toBe("pi");
    expect(glm.rungs.map((r) => rungName(r.ken))).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.3-flash:max", "zai/glm-5.4:high", "zai/glm-5.4:max"]);
    expect(DIFFICULTIES.map((d) => rungOf(glm, d))).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.4:high", "zai/glm-5.4:max", "zai/glm-5.4:max"]);
    expect(DIFFICULTIES.map((d) => reviewerOf(glm, d))).toEqual(["zai/glm-5.4:high", "zai/glm-5.4:max", "zai/glm-5.4:max", "zai/glm-5.4:max"]);
    expect(glm.dijkstra).toEqual({ model: "zai/glm-5.3-flash", effort: "high" });
    expect(glm.theoFallback).toEqual({ harness: "agy", rung: { model: "gemini-4-neon", effort: "high" } });
  });

  test("gemini: hydrogen at high and xhigh, helium at medium and high, then neon at xhigh on agy, with no carbon and a family id apart from effort", () => {
    const gemini = profile("gemini");
    expect(gemini.harness).toBe("agy");
    expect(gemini.rungs.map((r) => rungName(r.ken))).toEqual(["gemini-4-hydrogen:high", "gemini-4-hydrogen:xhigh", "gemini-helium:medium", "gemini-helium:high", "gemini-4-neon:xhigh"]);
    expect(gemini.rungs.map((r) => rungName(r.review))).toEqual(["gemini-helium:medium", "gemini-helium:high", "gemini-helium:xhigh", "gemini-helium:xhigh", "gemini-4-neon:xhigh"]);
    expect(DIFFICULTIES.map((d) => rungOf(gemini, d))).toEqual(["gemini-4-hydrogen:high", "gemini-helium:medium", "gemini-helium:high", "gemini-4-neon:xhigh"]);
    expect(gemini.dijkstra).toEqual({ model: "gemini-4-hydrogen", effort: "medium" });
    expect(gemini.theoFallback).toEqual({ harness: "claude", rung: { model: "opus", effort: "high" } });
  });

  test("each harness has a default profile", () => {
    expect(SHIPPED.default).toEqual({ claude: "claude", pi: "glm", agy: "gemini" });
  });
});

describe("the rung of a difficulty", () => {
  test("a raise is the next rung, and a raise past the top rung makes a card", () => {
    const claude = profile("claude");
    expect(rungOf(claude, "easy", 1)).toBe("sonnet:xhigh");
    expect(rungOf(claude, "easy", 2)).toBe("opus:medium");
    expect(rungOf(claude, "medium", 1)).toBe("opus:high");
    expect(chooseRung(claude, "hard", 1)).toMatchObject({ rung: { model: "opus", effort: "xhigh" }, reviewer: { model: "opus", effort: "xhigh" } });
    expect(() => chooseRung(claude, "hard", 2)).toThrow("opus:xhigh is the top rung. Make a card with the open findings");
    expect(() => chooseRung(claude, "extreme", 1)).toThrow("opus:xhigh is the top rung. Make a card with the open findings");
    expect(() => chooseRung(profile("glm"), "hard", 1)).toThrow("zai/glm-5.4:max is the top rung");
  });

  test("the effort of a rung is the text after the last colon, so that a model ID can hold a colon", () => {
    const models = parseModels("m.json", withProfile({ rungs: [{ ken: "openrouter/qwen:free:high", review: "openrouter/qwen:free:max" }] }));
    expect(chooseRung(models.profiles.p, "easy")).toMatchObject({ rung: { model: "openrouter/qwen:free", effort: "high" }, reviewer: { model: "openrouter/qwen:free", effort: "max" } });
  });
});

describe("the validation of a profile file", () => {
  test.each([
    ["not JSON", "{", "m.json: not JSON"],
    ["no profiles", JSON.stringify({ default: {} }), "m.json: no profiles object"],
    ["an unknown harness", withProfile({ harness: "codex" }), 'm.json: profile p has the harness "codex", not claude or pi'],
    ["an empty ladder", withProfile({ rungs: [] }), "m.json: profile p has no rungs"],
    ["a rung with no effort", withProfile({ rungs: [{ ken: "sonnet", review: "opus:high" }] }), 'm.json: the ken of rung 1 of profile p is "sonnet", not <model>:<effort>'],
    ["a rung with an empty effort", withProfile({ rungs: [{ ken: "sonnet:high", review: "opus:" }] }), 'm.json: the review of rung 1 of profile p is "opus:", not <model>:<effort>'],
    ["a missing difficulty", withProfile({ difficulty: { easy: 0, medium: 0, hard: 0 } }), "m.json: profile p has no difficulty extreme"],
    ["a difficulty out of range", withProfile({ difficulty: { easy: 0, medium: 1, hard: 0, extreme: 0 } }), "m.json: the difficulty medium of profile p is 1, not a rung index from 0 to 0"],
    ["a difficulty that is not an index", withProfile({ difficulty: { easy: "0", medium: 0, hard: 0, extreme: 0 } }), 'm.json: the difficulty easy of profile p is "0", not a rung index from 0 to 0'],
    ["a missing dijkstra rung", withProfile({ dijkstra: undefined }), "m.json: profile p has no dijkstra rung"],
    ["a dijkstra rung with no effort", withProfile({ dijkstra: "sonnet" }), 'm.json: the dijkstra rung of profile p is "sonnet", not <model>:<effort>'],
    ["a default of an unknown harness", JSON.stringify({ ...JSON.parse(withProfile({})), default: { codex: "p" } }), "m.json: default names the harness codex, not claude or pi"],
    ["a default that names no profile", JSON.stringify({ ...JSON.parse(withProfile({})), default: { claude: "q" } }), 'm.json: default.claude names the profile "q", and no profile has that name'],
    ["a default on another harness", JSON.stringify({ ...JSON.parse(withProfile({})), default: { pi: "p" } }), "m.json: default.pi names the profile p, whose harness is claude"],
    ["a theoFallback that is not an object", withProfile({ theoFallback: "agy" }), "m.json: theoFallback of profile p is not an object"],
    ["a theoFallback with an unknown harness", withProfile({ theoFallback: { harness: "codex", rung: "m:high" } }), 'm.json: theoFallback of profile p has the harness "codex", not claude or pi'],
    ["a theoFallback with a bad rung", withProfile({ theoFallback: { harness: "agy", rung: "neon" } }), 'm.json: the rung of theoFallback of profile p is "neon", not <model>:<effort>'],
  ])("%s is an error that names the file and the fault", (_name, text, message) => {
    expect(() => parseModels("m.json", text)).toThrow(message);
  });
});

describe("the profile of an instance", () => {
  let paths: Paths;
  let shipped: string;
  let opts: RungsOpts;
  beforeEach(() => {
    paths = pathsFor(mkdtempSync(join(tmpdir(), "bell-labs-rungs-")));
    init(paths);
    shipped = join(paths.home, "shipped.json");
    writeFileSync(shipped, readFileSync(SHIPPED_MODELS, "utf8"));
    opts = { shippedFile: shipped };
  });
  afterEach(() => rmSync(paths.home, { recursive: true, force: true }));

  test("without a models.json in the state folder, the instance gets the shipped file", () => {
    const models = loadModels(paths, opts);
    expect(models.file).toBe(shipped);
    expect(Object.keys(models.profiles)).toEqual(["claude", "glm", "gemini"]);
  });

  test("a models.json in the state folder replaces the shipped file whole, with no merge", () => {
    const own = join(paths.state, "models.json");
    writeFileSync(own, withProfile({}));
    const models = loadModels(paths, opts);
    expect(models.file).toBe(own);
    expect(Object.keys(models.profiles)).toEqual(["p"]);
    expect(() => profileFor(models, paths, "claude")).toThrow(`${own} has no profile claude. It has p`);
    writeFileSync(own, withProfile({ rungs: [] }));
    expect(() => loadModels(paths, opts)).toThrow(`${own}: profile p has no rungs`);
  });

  test("a spawn takes the named profile, else the default of the harness that start recorded, else the default of Claude Code", () => {
    const models = loadModels(paths, opts);
    expect(profileFor(models, paths).name).toBe("claude");
    recordLinus(paths, "pi");
    expect(recordedHarness(paths)).toBe("pi");
    expect(readFileSync(join(paths.state, "harness"), "utf8")).toBe("pi\n");
    expect(profileFor(models, paths).name).toBe("glm");
    expect(profileFor(models, paths, "claude").name).toBe("claude");
    expect(() => profileFor(models, paths, "kimi")).toThrow(`${shipped} has no profile kimi. It has claude, glm`);
  });

  test("a harness with no default profile needs --profile", () => {
    const models: Models = { ...loadModels(paths, opts), default: { claude: "claude" } };
    recordLinus(paths, "pi");
    expect(() => profileFor(models, paths)).toThrow(`${shipped} names no default profile for the harness pi. Pass --profile <name>`);
    expect(profileFor(models, paths, "glm").name).toBe("glm");
  });
});

describe("the table of a profile", () => {
  test("each rung is a row with the difficulties that start there and its reviewers, and the table names the file and the rung of a Dijkstra", () => {
    const text = modelsMarkdown(SHIPPED, profile("claude"));
    expect(text).toStartWith(`Profile \`claude\` on the harness \`claude\`, from \`${SHIPPED_MODELS}\`.`);
    expect(text).toContain("| 1 | sonnet | high | easy | opus:medium |");
    expect(text).toContain("| 2 | sonnet | xhigh |  | opus:high |");
    expect(text).toContain("| 3 | opus | medium | medium | opus:xhigh |");
    expect(text).toContain("| 4 | opus | high | hard | opus:xhigh |");
    expect(text).toContain("| 5 | opus | xhigh | extreme | opus:xhigh |");
    expect(text).toEndWith("A Dijkstra runs on `sonnet:medium`.");
    expect(modelsMarkdown(SHIPPED, profile("glm"))).toContain("| 4 | zai/glm-5.4 | max | hard, extreme | zai/glm-5.4:max |");
  });
});
