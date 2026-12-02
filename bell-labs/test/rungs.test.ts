import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseRung, CLAUDE_SCALE, DIFFICULTIES, modelsMarkdown, parseListModelModels, piProvider, piScale, readPiModels, recordedHarness, recordLinus, rungName, rungsOf, scaleFor, type PiModel, type RungsOpts } from "../lib/rungs.ts";
import { init, pathsFor, type Paths } from "../lib/state.ts";

const ZAI = "zai";
const glm = (id: string, cost?: [number, number], map?: Record<string, string | null>): PiModel => ({
  provider: ZAI,
  id,
  reasoning: true,
  ...(cost ? { cost: { input: cost[0], output: cost[1] } } : {}),
  ...(map ? { levels: ["low", "medium", "high", "xhigh", "max"].filter((level) => typeof map[level] === "string") } : {}),
});

/** The rows of `pi --list-models` for z.ai on 2026-12-02, with the price and the thinking map of the catalog of Pi. */
const ZAI_MODELS: PiModel[] = [
  glm("glm-4.7", [0.6, 2.2]),
  glm("glm-5-turbo", [1.2, 4]),
  glm("glm-5.2", [1.4, 4.4], { high: "high", max: "max" }),
  glm("glm-5.2-highspeed", undefined, { high: "high", max: "max" }),
  glm("glm-5.3", [1.4, 4.4], { low: "low", high: "high", max: "max" }),
  glm("glm-5.3-flash", [0.15, 0.5], { low: "low", high: "high", max: "max" }),
  glm("glm-5.3-highspeed", undefined, { low: "low", high: "high", max: "max" }),
  glm("glm-5.4", undefined, { low: "low", high: "high", max: "max" }),
];

const LIST = `provider            model                       context  max-out  thinking  images
cliproxy-anthropic  claude-3-5-haiku-20241022   128K     8.2K     yes       yes
cliproxy-anthropic  claude-3-7-sonnet-20250219  128K     8.2K     no        yes
zai                 glm-5.3-flash               1M       131.1K   yes       yes
`;

const rungOf = (scale: ReturnType<typeof piScale> | typeof CLAUDE_SCALE, difficulty: (typeof DIFFICULTIES)[number], raise = 0) => rungName(chooseRung(scale, difficulty, raise).rung);

describe("the scale of a Pi provider", () => {
  test("keeps the light variant and the two newest base models, and names why each other model is off the ladder", () => {
    const scale = piScale(ZAI_MODELS);
    expect(scale.entries.map((e) => e.model)).toEqual(["zai/glm-5.3-flash", "zai/glm-5.3", "zai/glm-5.4"]);
    expect(scale.entries.map((e) => e.levels)).toEqual([
      ["low", "high", "max"],
      ["low", "high", "max"],
      ["low", "high", "max"],
    ]);
    expect(scale.dropped).toEqual([
      { model: "zai/glm-5.2-highspeed", reason: "a speed variant of zai/glm-5.2" },
      { model: "zai/glm-5.3-highspeed", reason: "a speed variant of zai/glm-5.3" },
      { model: "zai/glm-5.2", reason: "an older version than zai/glm-5.3" },
      { model: "zai/glm-5-turbo", reason: "an older version than zai/glm-5.3" },
      { model: "zai/glm-4.7", reason: "an older version than zai/glm-5.3" },
    ]);
  });

  test("a speed variant without its base model stays, and a model that does not think goes off", () => {
    const scale = piScale([glm("kimi-k2.5-turbo"), glm("kimi-k2.5-pro"), { ...glm("kimi-k2.4"), reasoning: false }]);
    expect(scale.entries.map((e) => e.model)).toEqual(["zai/kimi-k2.5-turbo", "zai/kimi-k2.5-pro"]);
    expect(scale.dropped).toEqual([{ model: "zai/kimi-k2.4", reason: "it does not think" }]);
  });

  test("a model with no thinking map accepts low, medium, and high", () => {
    expect(piScale([glm("glm-4.7")]).entries[0].levels).toEqual(["low", "medium", "high"]);
  });

  test("the Claude models of a provider take the order of the tiers, with the newest model of each tier", () => {
    const claude = (id: string, reasoning = true): PiModel => ({ provider: "cliproxy-anthropic", id, reasoning });
    const scale = piScale([
      claude("claude-3-7-sonnet-20250219", false),
      claude("claude-fable-5"),
      claude("claude-fable-5-2"),
      claude("claude-opus-4-6"),
      claude("claude-opus-5-5"),
      claude("claude-sonnet-4-6"),
      claude("claude-sonnet-5"),
      claude("claude-sonnet-5-5"),
      claude("claude-haiku-4-5-20251001", false),
      claude("claude-3-5-haiku-20241022"),
      claude("claude-haiku-5-5"),
    ]);
    expect(scale.entries.map((e) => e.model)).toEqual([
      "cliproxy-anthropic/claude-haiku-5-5",
      "cliproxy-anthropic/claude-sonnet-5-5",
      "cliproxy-anthropic/claude-opus-5-5",
      "cliproxy-anthropic/claude-fable-5-2",
    ]);
    expect(scale.dropped).toContainEqual({ model: "cliproxy-anthropic/claude-opus-4-6", reason: "an older version than cliproxy-anthropic/claude-opus-5-5" });
    expect(scale.dropped).toContainEqual({ model: "cliproxy-anthropic/claude-3-7-sonnet-20250219", reason: "it does not think" });
    expect(scale.dropped).toHaveLength(7);
  });
});

describe("the rung of a difficulty", () => {
  test("on Claude Code, each difficulty starts on its own tier, and the strongest tier starts one level up", () => {
    expect(DIFFICULTIES.map((d) => rungOf(CLAUDE_SCALE, d))).toEqual(["haiku:medium", "sonnet:medium", "opus:medium", "fable:high"]);
    expect(rungsOf(CLAUDE_SCALE)).toHaveLength(12);
  });

  test("the reviewer runs one model above the author at the effort of the author, and never below the level at which its model starts", () => {
    expect(DIFFICULTIES.map((d) => rungName(chooseRung(CLAUDE_SCALE, d).reviewer))).toEqual(["sonnet:medium", "opus:medium", "fable:high", "fable:xhigh"]);
  });

  test("the Claude models of a provider: a date in an ID is not a minor version, so the newer model wins", () => {
    const claude = (id: string): PiModel => ({ provider: "bedrock", id, reasoning: true });
    const scale = piScale([claude("claude-sonnet-4-20250514"), claude("claude-sonnet-4-5-20250929"), claude("claude-opus-4-20250514"), claude("claude-opus-4-1-20250805")]);
    expect(scale.entries.map((e) => e.model)).toEqual(["bedrock/claude-sonnet-4-5-20250929", "bedrock/claude-opus-4-1-20250805"]);
    expect(scale.dropped.map((d) => d.model)).toEqual(["bedrock/claude-sonnet-4-20250514", "bedrock/claude-opus-4-20250514"]);
  });

  test("a date in the ID of another family is not a minor version either", () => {
    const kimi = (id: string): PiModel => ({ provider: "moonshot", id, reasoning: true });
    expect(piScale([kimi("kimi-k2-0905-preview"), kimi("kimi-k2.5")]).entries.map((e) => e.model)).toEqual(["moonshot/kimi-k2-0905-preview", "moonshot/kimi-k2.5"]);
  });

  test("a raise is the next rung, and a raise past the top rung makes a card", () => {
    expect(rungOf(CLAUDE_SCALE, "hard", 1)).toBe("opus:high");
    expect(rungOf(CLAUDE_SCALE, "medium", 2)).toBe("sonnet:xhigh");
    expect(rungOf(CLAUDE_SCALE, "medium", 3)).toBe("opus:medium");
    expect(rungOf(CLAUDE_SCALE, "extreme", 1)).toBe("fable:xhigh");
    expect(chooseRung(CLAUDE_SCALE, "extreme", 1).top).toBe(true);
    expect(() => chooseRung(CLAUDE_SCALE, "extreme", 2)).toThrow("fable:xhigh is the top rung. Make a card with the open findings");
  });

  test("on z.ai, the levels come from the thinking map of the catalog, so each model has one rung", () => {
    const scale = piScale(ZAI_MODELS);
    expect(rungsOf(scale).map(rungName)).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.3:high", "zai/glm-5.4:high"]);
    expect(DIFFICULTIES.map((d) => rungOf(scale, d))).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.3:high", "zai/glm-5.3:high", "zai/glm-5.4:high"]);
    expect(DIFFICULTIES.map((d) => rungName(chooseRung(scale, d).reviewer))).toEqual(["zai/glm-5.3:high", "zai/glm-5.4:high", "zai/glm-5.4:high", "zai/glm-5.4:high"]);
    expect(rungOf(scale, "hard", 1)).toBe("zai/glm-5.4:high");
    expect(() => chooseRung(scale, "hard", 2)).toThrow("zai/glm-5.4:high is the top rung");
  });

  test("a model that accepts no level of the ladder is not on the ladder", () => {
    const scale = piScale([glm("glm-5.3", undefined, { low: "low", max: "max" }), glm("glm-5.4")]);
    expect(rungsOf(scale).map(rungName)).toEqual(["zai/glm-5.4:medium", "zai/glm-5.4:high"]);
    expect(rungOf(scale, "easy")).toBe("zai/glm-5.4:high");
    expect(() => chooseRung({ entries: [{ model: "zai/x", levels: ["low"] }], dropped: [] }, "easy")).toThrow("no model of this provider accepts a level of the ladder");
  });
});

describe("the source of the Pi models", () => {
  test("the rows of pi --list-models give the provider, the model, and whether it thinks", () => {
    expect(parseListModelModels(LIST)).toEqual([
      { provider: "cliproxy-anthropic", id: "claude-3-5-haiku-20241022", reasoning: true },
      { provider: "cliproxy-anthropic", id: "claude-3-7-sonnet-20250219", reasoning: false },
      { provider: ZAI, id: "glm-5.3-flash", reasoning: true },
    ]);
    expect(parseListModelModels("")).toEqual([]);
  });

  let paths: Paths;
  beforeEach(() => {
    paths = pathsFor(mkdtempSync(join(tmpdir(), "bell-labs-rungs-")));
    init(paths);
  });

  test("the file of the Pi session gives the levels from the thinking map, where null marks a level that the model does not accept", () => {
    writeFileSync(
      join(paths.state, "pi-models.json"),
      JSON.stringify({
        writtenAt: "2026-12-02T21:00:00.000Z",
        models: [
          { provider: ZAI, id: "glm-5.3", reasoning: true, cost: { input: 1.4, output: 4.4 }, thinkingLevelMap: { low: "low", medium: null, high: "high", max: "max" } },
          { provider: ZAI, id: "glm-4.7", reasoning: true },
        ],
      }),
    );
    expect(readPiModels(paths)).toEqual({
      writtenAt: "2026-12-02T21:00:00.000Z",
      models: [
        { provider: ZAI, id: "glm-5.3", reasoning: true, cost: { input: 1.4, output: 4.4 }, levels: ["low", "high", "max"] },
        { provider: ZAI, id: "glm-4.7", reasoning: true, levels: undefined },
      ],
    });
    expect(readPiModels(pathsFor(join(paths.home, "other")))).toBeUndefined();
  });

  test("the scale of a harness comes from the model list of the harness, and the model list is the seam of a test", () => {
    const rungs: RungsOpts = { piModels: (_paths, provider) => ZAI_MODELS.filter((m) => m.provider === provider) };
    expect(scaleFor("claude", paths, undefined, rungs)).toBe(CLAUDE_SCALE);
    expect(scaleFor("pi", paths, ZAI, rungs).entries.map((e) => e.model)).toEqual(["zai/glm-5.3-flash", "zai/glm-5.3", "zai/glm-5.4"]);
  });

  test("a provider with no model that can think is an error that names the provider", () => {
    expect(() => scaleFor("pi", paths, "kimi", { piModels: () => [{ provider: "kimi", id: "k2.4", reasoning: false }] })).toThrow(
      "Pi lists no model of kimi that can think. Pass --provider <name>",
    );
  });
});

describe("the harness and the provider of Linus", () => {
  let paths: Paths;
  let saved: string | undefined;
  beforeEach(() => {
    paths = pathsFor(mkdtempSync(join(tmpdir(), "bell-labs-rungs-")));
    init(paths);
    saved = process.env.PI_CODING_AGENT_DIR;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved;
    rmSync(paths.home, { recursive: true, force: true });
  });

  test("start records the harness and the provider, and spawn reads them back; a Linus without a Pi model removes a stale provider", () => {
    expect(recordedHarness(paths)).toBeUndefined();
    recordLinus(paths, "pi", ZAI);
    expect(readFileSync(join(paths.state, "harness"), "utf8")).toBe("pi\n");
    expect(readFileSync(join(paths.state, "provider"), "utf8")).toBe("zai\n");
    recordLinus(paths, "claude", undefined);
    expect(recordedHarness(paths)).toBe("claude");
    expect(existsSync(join(paths.state, "provider"))).toBe(false);
  });

  test("the provider of a Pi spawn is the flag, else the recorded provider, else the default provider of Pi", () => {
    const agentDir = join(paths.home, "agent");
    mkdirSync(agentDir);
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "kimi" }));
    process.env.PI_CODING_AGENT_DIR = agentDir;
    expect(piProvider(paths, "openai")).toBe("openai");
    expect(piProvider(paths)).toBe("kimi");
    recordLinus(paths, "pi", ZAI);
    expect(piProvider(paths)).toBe(ZAI);
  });

  test("without a default provider, Pi cannot name one", () => {
    process.env.PI_CODING_AGENT_DIR = join(paths.home, "nowhere");
    expect(() => piProvider(paths)).toThrow("Pi has no default provider in its settings. Pass --provider <name>");
  });
});

describe("the table of the ladder", () => {
  const paths = pathsFor(join(tmpdir(), "bell-labs-rungs-table"));

  test("each rung is a row, the difficulty that starts there names its model and the model of its reviewers, and the models off the ladder give their reason", () => {
    const text = modelsMarkdown("claude", undefined, CLAUDE_SCALE, paths);
    expect(text).toStartWith("Harness `claude`: the aliases of Claude Code");
    expect(text).toContain("| 1 | haiku | medium | easy | sonnet:medium |");
    expect(text).toContain("| 4 | sonnet | medium | medium | opus:medium |");
    expect(text).toContain("| 7 | opus | medium | hard | fable:high |");
    expect(text).toContain("| 11 | fable | high | extreme | fable:xhigh |");
    expect(text).toContain("| 12 | fable | xhigh |  |  |");
    expect(text).not.toContain("Off the ladder");
  });

  test("a Pi provider names its source, and the models that it dropped", () => {
    const text = modelsMarkdown("pi", ZAI, piScale(ZAI_MODELS), paths);
    expect(text).toStartWith("Harness `pi`: provider `zai`, from `pi --list-models`, which gives no price and no thinking map.");
    expect(text).toContain("| 3 | zai/glm-5.4 | high | extreme | zai/glm-5.4:high |");
    expect(text).toContain("Off the ladder: zai/glm-5.2-highspeed (a speed variant of zai/glm-5.2)");
  });
});
