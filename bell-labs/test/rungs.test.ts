import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseRung, CLAUDE_SCALE, DIFFICULTIES, kenRungs, modelsMarkdown, parseListModelModels, piProvider, piScale, readPiModels, recordedHarness, recordLinus, rungName, scaleFor, type PiModel, type RungsOpts } from "../lib/rungs.ts";
import { init, pathsFor, type Paths } from "../lib/state.ts";

const ZAI = "zai";
const glm = (id: string, cost?: [number, number], map?: Record<string, string | null>): PiModel => ({
  provider: ZAI,
  id,
  reasoning: true,
  ...(cost ? { cost: { input: cost[0], output: cost[1] } } : {}),
  ...(map ? { levels: ["low", "medium", "high", "xhigh", "max"].filter((level) => typeof map[level] === "string") } : {}),
});

/** The rows of `pi --list-models` for z.ai on 2026-12-02, with the price and the thinking map of the catalog of Pi. `glm-5.4` has no price: the subscription includes it. */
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
const ZAI_SCALE = piScale(ZAI_MODELS);

const LIST = `provider            model                       context  max-out  thinking  images
cliproxy-anthropic  claude-3-5-haiku-20241022   128K     8.2K     yes       yes
cliproxy-anthropic  claude-3-7-sonnet-20250219  128K     8.2K     no        yes
zai                 glm-5.3-flash               1M       131.1K   yes       yes
`;

const rungOf = (scale: typeof CLAUDE_SCALE, difficulty: (typeof DIFFICULTIES)[number], raise = 0) => rungName(chooseRung(scale, difficulty, raise).rung);
const reviewerOf = (scale: typeof CLAUDE_SCALE, difficulty: (typeof DIFFICULTIES)[number]) => rungName(chooseRung(scale, difficulty).reviewer);

describe("the scale of a Pi provider", () => {
  test("keeps a model of a variant only when no newer model of the variant costs no more, and names why each other model is off", () => {
    expect(ZAI_SCALE.kens.map((e) => e.model)).toEqual(["zai/glm-5.3-flash", "zai/glm-5.4"]);
    expect(ZAI_SCALE.kens.map((e) => e.levels)).toEqual([
      ["low", "high", "max"],
      ["low", "high", "max"],
    ]);
    expect(ZAI_SCALE.reviewers).toEqual([]);
    expect(ZAI_SCALE.dropped).toEqual([
      { model: "zai/glm-5.2-highspeed", reason: "a speed variant of zai/glm-5.2" },
      { model: "zai/glm-5.3-highspeed", reason: "a speed variant of zai/glm-5.3" },
      { model: "zai/glm-4.7", reason: "zai/glm-5.4 is newer and costs no more" },
      { model: "zai/glm-5-turbo", reason: "zai/glm-5.4 is newer and costs no more" },
      { model: "zai/glm-5.2", reason: "zai/glm-5.4 is newer and costs no more" },
      { model: "zai/glm-5.3", reason: "zai/glm-5.4 is newer and costs no more" },
    ]);
  });

  test("a newer model that costs more stays on the scale as a step", () => {
    const scale = piScale([glm("glm-5.3", [1.4, 4.4]), glm("glm-5.4", [2, 6])]);
    expect(scale.kens.map((e) => e.model)).toEqual(["zai/glm-5.3", "zai/glm-5.4"]);
    expect(scale.dropped).toEqual([]);
  });

  test("a speed variant without its base model stays, a heavy variant comes last, and a model that does not think goes off", () => {
    const scale = piScale([glm("kimi-k2.5-pro"), glm("kimi-k2.5-turbo"), { ...glm("kimi-k2.4"), reasoning: false }]);
    expect(scale.kens.map((e) => e.model)).toEqual(["zai/kimi-k2.5-turbo", "zai/kimi-k2.5-pro"]);
    expect(scale.dropped).toEqual([{ model: "zai/kimi-k2.4", reason: "it does not think" }]);
  });

  test("a model with no thinking map accepts low, medium, and high", () => {
    expect(piScale([glm("glm-4.7")]).kens[0].levels).toEqual(["low", "medium", "high"]);
  });

  test("the Claude models of a provider take the roles of the tiers, each with its newest model: sonnet and opus for the Kens, fable for the reviewers, haiku for neither", () => {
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
    expect(scale.kens.map((e) => e.model)).toEqual(["cliproxy-anthropic/claude-sonnet-5-5", "cliproxy-anthropic/claude-opus-5-5"]);
    expect(scale.reviewers.map((e) => e.model)).toEqual(["cliproxy-anthropic/claude-fable-5-2"]);
    expect(scale.dropped).toEqual([
      { model: "cliproxy-anthropic/claude-3-7-sonnet-20250219", reason: "it does not think" },
      { model: "cliproxy-anthropic/claude-haiku-4-5-20251001", reason: "it does not think" },
      { model: "cliproxy-anthropic/claude-fable-5", reason: "an older version than cliproxy-anthropic/claude-fable-5-2" },
      { model: "cliproxy-anthropic/claude-opus-4-6", reason: "an older version than cliproxy-anthropic/claude-opus-5-5" },
      { model: "cliproxy-anthropic/claude-sonnet-4-6", reason: "an older version than cliproxy-anthropic/claude-sonnet-5-5" },
      { model: "cliproxy-anthropic/claude-sonnet-5", reason: "an older version than cliproxy-anthropic/claude-sonnet-5-5" },
      { model: "cliproxy-anthropic/claude-3-5-haiku-20241022", reason: "an older version than cliproxy-anthropic/claude-haiku-5-5" },
      { model: "cliproxy-anthropic/claude-haiku-5-5", reason: "a Ken does not run on the lightest tier" },
    ]);
  });

  test("a date in an ID is not a minor version, so the newer model wins", () => {
    const claude = (id: string): PiModel => ({ provider: "bedrock", id, reasoning: true });
    const scale = piScale([claude("claude-sonnet-4-20250514"), claude("claude-sonnet-4-5-20250929"), claude("claude-opus-4-20250514"), claude("claude-opus-4-1-20250805")]);
    expect(scale.kens.map((e) => e.model)).toEqual(["bedrock/claude-sonnet-4-5-20250929", "bedrock/claude-opus-4-1-20250805"]);
    expect(scale.dropped.map((d) => d.model)).toEqual(["bedrock/claude-sonnet-4-20250514", "bedrock/claude-opus-4-20250514"]);
    const kimi = (id: string): PiModel => ({ provider: "moonshot", id, reasoning: true });
    // Both have no price, thus the newer one takes the place of the older one. Before the date rule, `0905` ranked above `2.5`.
    const kimiScale = piScale([kimi("kimi-k2-0905-preview"), kimi("kimi-k2.5")]);
    expect(kimiScale.kens.map((e) => e.model)).toEqual(["moonshot/kimi-k2.5"]);
    expect(kimiScale.dropped).toEqual([{ model: "moonshot/kimi-k2-0905-preview", reason: "moonshot/kimi-k2.5 is newer and costs no more" }]);
  });
});

describe("the rung of a difficulty", () => {
  test("on Claude Code: sonnet:high for easy, then opus from medium to xhigh; haiku and fable are not rungs of a Ken", () => {
    expect(kenRungs(CLAUDE_SCALE).map(rungName)).toEqual(["sonnet:high", "sonnet:xhigh", "opus:medium", "opus:high", "opus:xhigh"]);
    expect(DIFFICULTIES.map((d) => rungOf(CLAUDE_SCALE, d))).toEqual(["sonnet:high", "opus:medium", "opus:high", "opus:xhigh"]);
  });

  test("the reviewer runs two rungs above the author on the ladder of the Kens, and fable at high only for an author at the top rung; max is never a level", () => {
    expect(DIFFICULTIES.map((d) => reviewerOf(CLAUDE_SCALE, d))).toEqual(["opus:medium", "opus:xhigh", "opus:xhigh", "fable:high"]);
    expect(kenRungs(CLAUDE_SCALE).map(rungName)).not.toContain("max");
  });

  test("a raise is the next rung, and a raise past the top rung makes a card", () => {
    expect(rungOf(CLAUDE_SCALE, "easy", 1)).toBe("sonnet:xhigh");
    expect(rungOf(CLAUDE_SCALE, "easy", 2)).toBe("opus:medium");
    expect(rungOf(CLAUDE_SCALE, "medium", 1)).toBe("opus:high");
    expect(chooseRung(CLAUDE_SCALE, "hard", 1)).toMatchObject({ rung: { model: "opus", effort: "xhigh" }, reviewer: { model: "fable", effort: "high" }, top: true });
    expect(() => chooseRung(CLAUDE_SCALE, "hard", 2)).toThrow("opus:xhigh is the top rung. Make a card with the open findings");
    expect(() => chooseRung(CLAUDE_SCALE, "extreme", 1)).toThrow("opus:xhigh is the top rung. Make a card with the open findings");
  });

  test("on z.ai, a model without xhigh takes max in its place: flash:high for easy, then glm-5.4 from high to max, and a raise has a step", () => {
    expect(kenRungs(ZAI_SCALE).map(rungName)).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.3-flash:max", "zai/glm-5.4:high", "zai/glm-5.4:max"]);
    expect(DIFFICULTIES.map((d) => rungOf(ZAI_SCALE, d))).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.4:high", "zai/glm-5.4:max", "zai/glm-5.4:max"]);
    expect(DIFFICULTIES.map((d) => reviewerOf(ZAI_SCALE, d))).toEqual(["zai/glm-5.4:high", "zai/glm-5.4:max", "zai/glm-5.4:max", "zai/glm-5.4:max"]);
    expect(rungOf(ZAI_SCALE, "easy", 1)).toBe("zai/glm-5.3-flash:max");
    expect(rungOf(ZAI_SCALE, "medium", 1)).toBe("zai/glm-5.4:max");
    expect(() => chooseRung(ZAI_SCALE, "hard", 1)).toThrow("zai/glm-5.4:max is the top rung");
  });

  test("a model that accepts no level of the ladder is not on the ladder, and a scale with one model keeps its lowest level", () => {
    const scale = piScale([glm("glm-5.3", undefined, { low: "low", max: "max" }), glm("glm-5.4")]);
    expect(kenRungs(scale).map(rungName)).toEqual(["zai/glm-5.4:medium", "zai/glm-5.4:high"]);
    expect(DIFFICULTIES.map((d) => rungOf(scale, d))).toEqual(["zai/glm-5.4:medium", "zai/glm-5.4:medium", "zai/glm-5.4:high", "zai/glm-5.4:high"]);
    expect(reviewerOf(scale, "easy")).toBe("zai/glm-5.4:high");
    expect(() => chooseRung({ kens: [{ model: "zai/x", levels: ["low"] }], reviewers: [], dropped: [] }, "easy")).toThrow("no model of this provider accepts a level of the ladder");
  });

  test("the strongest model that accepts no level of the ladder is not on the ladder either, and each difficulty starts on the strongest model that is", () => {
    const scale = piScale([glm("glm-5.3-flash", [0.15, 0.5], { low: "low", high: "high", max: "max" }), glm("glm-5.4-lite", [2, 6], { low: "low" })]);
    expect(kenRungs(scale).map(rungName)).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.3-flash:max"]);
    expect(DIFFICULTIES.map((d) => rungOf(scale, d))).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.3-flash:high", "zai/glm-5.3-flash:max", "zai/glm-5.3-flash:max"]);
    expect(rungOf(scale, "medium", 1)).toBe("zai/glm-5.3-flash:max");
    expect(() => chooseRung(scale, "hard", 1)).toThrow("zai/glm-5.3-flash:max is the top rung");
  });

  test("a model with only low and max is on the ladder at max", () => {
    const scale = piScale([glm("glm-5.3-flash", [0.15, 0.5], { low: "low", high: "high", max: "max" }), glm("glm-5.4-pro", [2, 6], { low: "low", max: "max" })]);
    expect(kenRungs(scale).map(rungName)).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.3-flash:max", "zai/glm-5.4-pro:max"]);
    expect(DIFFICULTIES.map((d) => rungOf(scale, d))).toEqual(["zai/glm-5.3-flash:high", "zai/glm-5.4-pro:max", "zai/glm-5.4-pro:max", "zai/glm-5.4-pro:max"]);
  });

  test("a reviewer-only model with no level of the ladder gives the author at the top rung the top rung itself", () => {
    const scale: typeof CLAUDE_SCALE = { kens: CLAUDE_SCALE.kens, reviewers: [{ model: "fable", levels: ["low"] }], dropped: [] };
    expect(reviewerOf(scale, "extreme")).toBe("opus:xhigh");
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
    expect(scaleFor("pi", paths, ZAI, rungs).kens.map((e) => e.model)).toEqual(["zai/glm-5.3-flash", "zai/glm-5.4"]);
  });

  test("a provider with no model that a Ken can run on is an error that names the provider", () => {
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

  test("each rung is a row, the difficulty that starts there names its reviewers, and the models off the ladder give their reason", () => {
    const text = modelsMarkdown("claude", undefined, CLAUDE_SCALE, paths);
    expect(text).toStartWith("Harness `claude`: the aliases of Claude Code");
    expect(text).toContain("| 1 | sonnet | high | easy | opus:medium |");
    expect(text).toContain("| 2 | sonnet | xhigh |  | opus:high |");
    expect(text).toContain("| 3 | opus | medium | medium | opus:xhigh |");
    expect(text).toContain("| 4 | opus | high | hard | opus:xhigh |");
    expect(text).toContain("| 5 | opus | xhigh | extreme | fable:high |");
    expect(text).toContain("Reviewers only: `fable`.");
    expect(text).toContain("Off the ladder: haiku (a Ken does not run on the lightest tier).");
  });

  test("a Pi provider names its source, the difficulties that share a rung, and the models that it dropped", () => {
    const text = modelsMarkdown("pi", ZAI, ZAI_SCALE, paths);
    expect(text).toStartWith("Harness `pi`: provider `zai`, from `pi --list-models`, which gives no price and no thinking map.");
    expect(text).toContain("| 1 | zai/glm-5.3-flash | high | easy | zai/glm-5.4:high |");
    expect(text).toContain("| 2 | zai/glm-5.3-flash | max |  | zai/glm-5.4:max |");
    expect(text).toContain("| 3 | zai/glm-5.4 | high | medium | zai/glm-5.4:max |");
    expect(text).toContain("| 4 | zai/glm-5.4 | max | hard, extreme | zai/glm-5.4:max |");
    expect(text).toContain("Off the ladder: zai/glm-5.2-highspeed (a speed variant of zai/glm-5.2)");
    expect(text).toContain("zai/glm-5.3 (zai/glm-5.4 is newer and costs no more)");
    expect(text).not.toContain("Reviewers only");
  });
});
