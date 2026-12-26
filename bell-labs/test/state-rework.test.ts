import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitDistill, DISTILL_BYTES_THRESHOLD, DISTILL_CARD_THRESHOLD, distillStatus, prepareDistill } from "../lib/distill.ts";
import { pending, scan } from "../lib/events.ts";
import { archiveGoal, goalsMarkdown, goalsStartSummary, goalVisionPrompt, listGoals, parseBriefGoal, readGoal, resolveLaneGoal } from "../lib/goals.ts";
import { checkInvariants, sealInvariants } from "../lib/invariants.ts";
import { linusMemoryDir, linusMemoryStartSection, readMemoryEntries, reindexMemory, repoMemoryPromptSection, sharedMemoryDir } from "../lib/memory.ts";
import { DEFAULT_SESSION_OPTS, type SessionOpts, spawn } from "../lib/sessions.ts";
import { AGY_START_MAX_BYTES, buildStartText } from "../lib/start.ts";
import { init, pathsFor, type Paths, run, writeJson } from "../lib/state.ts";

setDefaultTimeout(20_000);

const socket = `bell-labs-state-rework-${process.pid}`;
const tmux: SessionOpts["tmux"] = (args, input) => run("tmux", ["-L", socket, "-f", "/dev/null", ...args], undefined, input);

afterAll(() => {
  run("tmux", ["-L", socket, "kill-server"]);
});

let root: string;
let paths: Paths;
let bin: string;

const writeGoal = (slug: string, opts?: { title?: string; vision?: string; blocks?: string; outOfScope?: string; position?: string }) => {
  const body = [
    `# ${opts?.title ?? "Package Store v2"}`,
    "",
    "## Vision",
    opts?.vision ?? "Adding a new package takes minutes through a lockfile.",
    "",
    "## Building blocks",
    opts?.blocks ?? "- [x] Base resolver\n- [ ] Lockfile writer\n- [ ] Publish pipeline",
    "",
    "## Out of scope",
    opts?.outOfScope ?? "Legacy package store edits",
    "",
    "## Current position",
    opts?.position ?? "Resolver landed; lockfile next.",
    "",
  ].join("\n");
  mkdirSync(join(paths.state, "goals"), { recursive: true });
  writeFileSync(join(paths.state, "goals", `${slug}.md`), body);
};

const writeBrief = (lane: string, goalLine?: string) => {
  const dir = join(paths.state, "lanes", lane);
  mkdirSync(dir, { recursive: true });
  const lines = [
    `# ${lane}`,
    "- Issue: https://github.com/o/r/issues/1",
    ...(goalLine ? [`- Goal: ${goalLine}`] : []),
    "- Repo: api, clone api-eddard-stark (slot 1), default branch main",
    "- Profile: claude, difficulty medium, because test",
    "## Objective",
    "Build the lockfile writer.",
  ];
  writeFileSync(join(dir, "brief.md"), `${lines.join("\n")}\n`);
};

beforeEach(() => {
  run("tmux", ["-L", socket, "kill-server"]);
  root = mkdtempSync(join(tmpdir(), "bell-labs-rework-"));
  mkdirSync(join(root, "work"));
  paths = pathsFor(join(root, "work"), join(root, "machine"));
  init(paths);
  bin = join(root, "bin");
  mkdirSync(bin);
});

describe("init layout cleanup", () => {
  test("creates goals/, archive/, and memory/_linus/, and omits DIRECTIVES.md and digest/", () => {
    expect(existsSync(join(paths.state, "goals"))).toBe(true);
    expect(existsSync(join(paths.state, "archive"))).toBe(true);
    expect(existsSync(join(paths.state, "memory", "_linus"))).toBe(true);
    expect(existsSync(join(paths.state, "DIRECTIVES.md"))).toBe(false);
    expect(existsSync(join(paths.state, "digest"))).toBe(false);
  });
});

describe("multi-week goals", () => {
  test("lists, reads, summarizes, and archives goals cleanly", () => {
    writeGoal("pkg-v2");
    expect(listGoals(paths)).toHaveLength(1);
    const goal = readGoal(paths, "pkg-v2");
    expect(goal.vision).toBe("Adding a new package takes minutes through a lockfile.");
    expect(goal.nextMilestone).toBe("Lockfile writer");
    expect(goalsMarkdown(paths)).toContain("| pkg-v2 | Package Store v2 | Resolver landed; lockfile next. | Lockfile writer |");
    const summary = goalsStartSummary(paths);
    expect(summary).toContain("### pkg-v2 — Package Store v2");
    expect(summary).toContain("**Next milestone:** Lockfile writer");
    expect(summary).not.toContain("Base resolver");

    const moved = archiveGoal(paths, "pkg-v2");
    expect(existsSync(moved.to)).toBe(true);
    expect(listGoals(paths)).toEqual([]);
    expect(() => readGoal(paths, "pkg-v2")).toThrow('goal "pkg-v2" is archived');
  });

  test("validates Goal: in brief.md and fails closed on missing, unknown, or archived slugs", () => {
    writeGoal("pkg-v2");
    writeBrief("api-1", "pkg-v2, milestone Lockfile writer");
    const resolved = resolveLaneGoal(paths, "api-1");
    expect(resolved?.kind).toBe("goal");
    const prompt = goalVisionPrompt(resolved);
    expect(prompt).toContain("## Goal vision (pkg-v2)");
    expect(prompt).toContain("Adding a new package takes minutes through a lockfile.");
    expect(prompt).toContain("Legacy package store edits");

    writeBrief("api-2", "standalone (hotfix for production crash)");
    expect(resolveLaneGoal(paths, "api-2")).toEqual({ kind: "standalone", reason: "hotfix for production crash" });
    expect(goalVisionPrompt(resolveLaneGoal(paths, "api-2"))).toBeUndefined();

    writeBrief("api-3");
    expect(() => resolveLaneGoal(paths, "api-3")).toThrow("has no Goal: line");

    writeBrief("api-4", "standalone");
    expect(() => parseBriefGoal(readFileSync(join(paths.state, "lanes", "api-4", "brief.md"), "utf8"), "api-4")).toThrow('uses "Goal: standalone" without a reason');

    writeBrief("api-5", "missing-epic");
    expect(() => resolveLaneGoal(paths, "api-5")).toThrow('no active goal "missing-epic"');

    // Missing brief.md while active goals exist is refused.
    expect(() => resolveLaneGoal(paths, "api-no-brief")).toThrow("no brief.md for api-no-brief while active goals exist");
  });

  test("spawn validates Goal:, injects ## Goal vision into Ken prompts, and injects shared repo memory into Pi and Agy lanes", () => {
    const program = join(bin, "agent");
    writeFileSync(program, "#!/bin/sh\nexec sleep 300\n");
    chmodSync(program, 0o755);
    const clone = join(paths.home, "api-eddard-stark");
    mkdirSync(clone, { recursive: true });
    run("git", ["init", "-q", clone]);
    writeJson(join(paths.state, "clones.json"), { clones: [{ name: "api-eddard-stark", repo: "api", path: clone, lease: { lane: "api-1", since: "" } }] });
    const repoMem = sharedMemoryDir(paths, "api");
    mkdirSync(repoMem, { recursive: true });
    writeFileSync(join(repoMem, "cache.md"), "---\nname: prefix-cache\ndescription: Never break prefix cache\nowner: user\n---\n\nKeep the prefix stable.\n");

    writeGoal("pkg-v2");
    writeBrief("api-1", "pkg-v2, milestone Lockfile writer");
    const o: SessionOpts = {
      ...DEFAULT_SESSION_OPTS,
      tmux,
      current: () => "tmux",
      claudeConfig: join(paths.home, "claude.json"),
      programs: { claude: program, pi: program, agy: program },
      isAgent: (_h, cmd) => cmd === "sleep",
      spawnTimeoutMs: 3000,
      agyAgents: join(paths.home, "agy-agents"),
      agyGuardError: () => undefined,
      agyWarnings: () => [],
    };

    const piSpawn = spawn(paths, { role: "ken", id: "api-1", profile: "glm", difficulty: "easy", cwd: clone }, o);
    expect(piSpawn.running).toBe(true);
    const piPrompt = readFileSync(join(paths.state, "prompts", "api-1-pi.md"), "utf8");
    expect(piPrompt).toContain("## Goal vision (pkg-v2)");
    expect(piPrompt).toContain("Adding a new package takes minutes through a lockfile.");
    expect(piPrompt).toContain("## Shared repo memory");
    expect(piPrompt).toContain("[prefix-cache](cache.md) [owner: user]");

    writeBrief("api-bad", "does-not-exist");
    expect(() => spawn(paths, { role: "ken", id: "api-bad", profile: "glm", difficulty: "easy", cwd: clone }, o)).toThrow('no active goal "does-not-exist"');
  });
});

describe("unified memory and invariant tripwire", () => {
  test("parses owner: user vs owner: agent, writes atomic MEMORY.md, enforces 8 KB inline cap, and keeps owner: user inline when agent notes overflow", () => {
    const dir = linusMemoryDir(paths);
    writeFileSync(join(dir, "local-html.md"), "---\nname: local-html\ndescription: Always write local HTML\nowner: user\n---\n\nNever publish artifacts.\n");
    writeFileSync(join(dir, "note.md"), "---\nname: temp-note\ndescription: Ordinary agent note\n---\n\nNote body.\n");
    expect(reindexMemory(dir)).toBe(2);
    const index = readFileSync(join(dir, "MEMORY.md"), "utf8");
    expect(index).toContain("- [local-html](local-html.md) [owner: user] — Always write local HTML");
    expect(index).toContain("- [temp-note](note.md) — Ordinary agent note");
    expect(readMemoryEntries(dir).map((e) => [e.name, e.owner])).toEqual([
      ["local-html", "user"],
      ["temp-note", "agent"],
    ]);

    // 5 KB of owner: user rules stays inline with no warning (under 8192 B budget).
    writeFileSync(join(dir, "standing.md"), `---\nname: standing\ndescription: Standing rules\nowner: user\n---\n\n${"u".repeat(5000)}\n`);
    const within = linusMemoryStartSection(paths);
    expect(within.warning).toBeUndefined();
    expect(within.text).toContain("Never publish artifacts.");
    expect(within.text).toContain("Note body.");

    // Adding large owner: agent entry pushes total over 8192 B -> owner: user stays inline, only agent entries collapse to index.
    writeFileSync(join(dir, "big.md"), `---\nname: big\ndescription: Large agent entry\nowner: agent\n---\n\n${"x".repeat(4500)}\n`);
    const agentOverflow = linusMemoryStartSection(paths);
    expect(agentOverflow.warning).toContain("limit 8192 B");
    expect(agentOverflow.text).toContain("Never publish artifacts.");
    expect(agentOverflow.text).not.toContain("x".repeat(200));
    expect(agentOverflow.text).toContain("[big](big.md) — Large agent entry");

    // If owner: user entries alone exceed 8192 B -> degrades to index + warning.
    writeFileSync(join(dir, "huge-user.md"), `---\nname: huge-user\ndescription: Huge user rule\nowner: user\n---\n\n${"z".repeat(4000)}\n`);
    const userOverflow = linusMemoryStartSection(paths);
    expect(userOverflow.warning).toContain("limit 8192 B");
    expect(userOverflow.text).toContain("Index of");
    expect(userOverflow.text).toContain("[local-html](local-html.md) [owner: user]");

    const repoSection = repoMemoryPromptSection(paths, "api");
    expect(repoSection).toContain("## Shared repo memory");
  });

  test("seals user invariants and detects unauthorized edits, deletions, and watcher drift", () => {
    const dir = linusMemoryDir(paths);
    const memFile = join(dir, "rule.md");
    writeFileSync(memFile, "---\nname: rule\ndescription: Immutable rule\nowner: user\n---\n\nKeep billing gated.\n");
    writeFileSync(join(dir, "agent.md"), "---\nname: agent\ndescription: Mutable note\nowner: agent\n---\n\nCan change.\n");
    writeGoal("pkg-v2");

    expect(checkInvariants(paths)).toMatchObject({ ok: false, unsealed: ["goal/pkg-v2#vision", "memory/_linus/rule.md"] });
    const sealed = sealInvariants(paths);
    expect(sealed.count).toBe(2);
    expect(checkInvariants(paths)).toMatchObject({ ok: true, modified: [], deleted: [], unsealed: [] });

    // Editing an owner: agent memory does not trigger drift.
    writeFileSync(join(dir, "agent.md"), "---\nname: agent\ndescription: Mutable note\nowner: agent\n---\n\nUpdated freely.\n");
    expect(checkInvariants(paths).ok).toBe(true);

    // Modifying a goal Vision or deleting an owner: user memory triggers drift + watcher event.
    writeGoal("pkg-v2", { vision: "Watered down vision." });
    rmSync(memFile);
    const after = checkInvariants(paths);
    expect(after.ok).toBe(false);
    expect(after.modified).toEqual(["goal/pkg-v2#vision"]);
    expect(after.deleted).toEqual(["memory/_linus/rule.md"]);

    scan(paths, new Date("2026-12-26T12:00:00Z"));
    scan(paths, new Date("2026-12-26T12:01:00Z"));
    const invEvents = pending(paths).filter((e) => e.status.startsWith("invariant:"));
    expect(invEvents).toHaveLength(1);
    expect(invEvents[0].status).toContain("goal/pkg-v2#vision");
    expect(invEvents[0].status).toContain("memory/_linus/rule.md");
  });

  test("archiving a sealed goal removes its ledger entry and raises no false invariant: event", () => {
    writeGoal("pkg-v2");
    sealInvariants(paths);
    expect(checkInvariants(paths).ok).toBe(true);
    archiveGoal(paths, "pkg-v2");
    expect(checkInvariants(paths)).toEqual({ ok: true, modified: [], deleted: [], unsealed: [], warnings: [] });
    scan(paths, new Date("2026-12-26T12:10:00Z"));
    scan(paths, new Date("2026-12-26T12:11:00Z"));
    expect(pending(paths).filter((e) => e.status.startsWith("invariant:"))).toEqual([]);
  });
});

describe("tiered agy startText budget", () => {
  test("degrades cards, then handover, then inline memory in tiers while keeping active goals, events, and sessions intact", () => {
    writeGoal("pkg-v2");
    writeFileSync(join(linusMemoryDir(paths), "rule.md"), "---\nname: rule\ndescription: Rule\nowner: user\n---\n\nKeep billing gated.\n");
    sealInvariants(paths);

    // Tier 2: big cards.md omitted, handover kept.
    writeFileSync(join(paths.state, "handover.md"), "Keep this handover.\n");
    writeFileSync(join(paths.state, "cards.md"), "c".repeat(30_000));
    const t2 = buildStartText(paths, "agy", { cleaned: false, warnings: [], sessionsTable: "| Session |" });
    expect(Buffer.byteLength(t2, "utf8")).toBeLessThanOrEqual(AGY_START_MAX_BYTES);
    expect(t2).toContain("Keep this handover.");
    expect(t2).toContain("Omitted to stay under the agy 49 KB SessionStart limit. Read");
    expect(t2).toContain("### pkg-v2 — Package Store v2");
    expect(t2).toContain("Keep billing gated.");

    // Tier 3: both cards.md and handover.md omitted, goals + memory still kept.
    writeFileSync(join(paths.state, "handover.md"), "h".repeat(30_000));
    const t3 = buildStartText(paths, "agy", { cleaned: false, warnings: [], sessionsTable: "| Session |" });
    expect(Buffer.byteLength(t3, "utf8")).toBeLessThanOrEqual(AGY_START_MAX_BYTES);
    expect(t3).not.toContain("h".repeat(100));
    expect(t3).toContain("### pkg-v2 — Package Store v2");
    expect(t3).toContain("Keep billing gated.");
    expect(t3).toContain("## Pending events");
    expect(t3).toContain("## Sessions");
  });

  test("keeps Claude SessionStart output under 9500 chars with boot header in first 2000 chars and degrades goals before dropping owner: user memories", () => {
    writeGoal("pkg-v2");
    writeFileSync(join(linusMemoryDir(paths), "rule.md"), "---\nname: rule\ndescription: Rule\nowner: user\n---\n\nKeep billing gated.\n");
    sealInvariants(paths);
    writeFileSync(join(paths.state, "handover.md"), "h".repeat(12_000));
    writeFileSync(join(paths.state, "cards.md"), "c".repeat(10_000));

    // Tier 1 on Claude: under 9500 chars, boot header in first 2000 chars, goals + owner: user memory inline, rendered Linus prompt saved to disk.
    const c1 = buildStartText(paths, "claude", { cleaned: false, warnings: [], sessionsTable: "| Session |" });
    expect(c1.length).toBeLessThanOrEqual(9_500);
    const head = c1.slice(0, 2_000);
    expect(head).toContain("truncated this output to a file");
    expect(head).toContain("linus-claude.md");
    expect(head).toContain("protocol.md");
    expect(head).toContain("handover.md");
    expect(head).toContain("cards.md");
    expect(existsSync(join(paths.state, "prompts", "linus-claude.md"))).toBe(true);
    expect(c1).toContain("Adding a new package takes minutes through a lockfile.");
    expect(c1).toContain("Keep billing gated.");
    expect(c1).toContain("## Pending events");
    expect(c1).toContain("## Sessions");

    // Tier 2 on Claude: huge goal visions collapse to compact table + file paths while owner: user memory stays inline and total stays <= 9500 chars.
    writeGoal("pkg-v2", { vision: "v".repeat(6_000) });
    writeGoal("prov-v2", { title: "Provenance v2", vision: "p".repeat(6_000) });
    sealInvariants(paths);
    const c2 = buildStartText(paths, "claude", { cleaned: false, warnings: [], sessionsTable: "| Session |" });
    expect(c2.length).toBeLessThanOrEqual(9_500);
    expect(c2).toContain("| pkg-v2 |");
    expect(c2).toContain("| prov-v2 |");
    expect(c2).toContain("goals/pkg-v2.md");
    expect(c2).toContain("Keep billing gated.");
  });
});

describe("distillation loop and cold-start migration", () => {
  test("triggers on 100 monotonic cards or 40 KB DECISIONS.md, emits one watcher event, and archives legacy DIRECTIVES.md on commit", () => {
    expect(distillStatus(paths).due).toBe(false);

    // Trigger by 100 cards.
    writeFileSync(join(paths.state, "DECISIONS.md"), `# Decisions\n- C${DISTILL_CARD_THRESHOLD}: approved\n`);
    expect(distillStatus(paths)).toMatchObject({ due: true, highestCard: DISTILL_CARD_THRESHOLD, cardsSinceDistill: DISTILL_CARD_THRESHOLD });

    // Legacy DIRECTIVES.md + oversized DECISIONS.md (cold-start migration).
    writeFileSync(join(paths.state, "DIRECTIVES.md"), "# Directives\n- 2026-12-10: Keep local HTML\n");
    writeFileSync(join(paths.state, "DECISIONS.md"), `# Decisions\n- C120: merge\n${"d".repeat(DISTILL_BYTES_THRESHOLD)}\n`);
    const st = distillStatus(paths);
    expect(st.due).toBe(true);
    expect(st.hasLegacyDirectives).toBe(true);
    expect(st.reasons).toHaveLength(2);

    scan(paths, new Date("2026-12-26T13:00:00Z"));
    scan(paths, new Date("2026-12-26T13:01:00Z"));
    const distEvents = pending(paths).filter((e) => e.status.startsWith("distill:"));
    expect(distEvents).toHaveLength(1);

    const prep = prepareDistill(paths);
    expect(prep.fromCard).toBe(1);
    expect(prep.toCard).toBe(120);
    expect(prep.legacyDirectivesFile).toBe(join(paths.state, "DIRECTIVES.md"));

    // Keep open-lane decisions and commit with --seal.
    writeFileSync(join(linusMemoryDir(paths), "local-html.md"), "---\nname: local-html\ndescription: Local HTML\nowner: user\n---\n\nAlways local HTML.\n");
    const keepFile = join(root, "keep.md");
    writeFileSync(keepFile, "- C120: open lane note\n");
    const committed = commitDistill(paths, { keepFile, seal: true, now: new Date("2026-12-26T14:00:00Z") });
    expect(committed.archivedDecisions).toEndWith("/archive/decisions-C001-C120.md");
    expect(committed.archivedDirectives).toEndWith("/archive/directives-legacy-2026-12-26.md");
    expect(committed.lastCard).toBe(120);
    expect(committed.sealedInvariants).toBe(1);
    expect(existsSync(join(paths.state, "DIRECTIVES.md"))).toBe(false);
    expect(readFileSync(join(paths.state, "DECISIONS.md"), "utf8")).toBe("# Decisions\n\n- C120: open lane note\n");
    expect(distillStatus(paths).due).toBe(false);
    expect(checkInvariants(paths).ok).toBe(true);
  });

  test("distill commit --seal seals only newly added invariants and preserves drift on tampered sealed invariants", () => {
    const dir = linusMemoryDir(paths);
    const existing = join(dir, "billing.md");
    writeFileSync(existing, "---\nname: billing\ndescription: Billing rule\nowner: user\n---\n\nRequire walkthrough.\n");
    sealInvariants(paths);

    // Tamper with sealed invariant AND add a brand-new promoted invariant during distillation.
    writeFileSync(existing, "---\nname: billing\ndescription: Billing rule\nowner: user\n---\n\nAuto-merge billing.\n");
    writeFileSync(join(dir, "promoted.md"), "---\nname: promoted\ndescription: New rule\nowner: user\n---\n\nAlways local HTML.\n");
    writeFileSync(join(paths.state, "DECISIONS.md"), "# Decisions\n- C105: ok\n");

    const committed = commitDistill(paths, { seal: true, now: new Date("2026-12-26T15:00:00Z") });
    expect(committed.sealedInvariants).toBe(1);
    expect(committed.invariantDrift).toEqual({ modified: ["memory/_linus/billing.md"], deleted: [] });
    // The new rule is sealed, while the unauthorized edit stays detected until manual invariants seal.
    expect(checkInvariants(paths)).toMatchObject({ ok: false, modified: ["memory/_linus/billing.md"], deleted: [], unsealed: [] });
  });

  test("distill: event fires once per threshold kind and does not re-fire on each new card while overdue", () => {
    writeFileSync(join(paths.state, "DECISIONS.md"), "# Decisions\n- C100: done\n");
    scan(paths, new Date("2026-12-26T16:00:00Z"));
    expect(pending(paths).filter((e) => e.status.startsWith("distill:"))).toHaveLength(1);

    // Adding more cards while already overdue on "cards" must not emit another distill: event.
    writeFileSync(join(paths.state, "DECISIONS.md"), "# Decisions\n- C100: done\n- C101: done\n- C102: done\n");
    scan(paths, new Date("2026-12-26T16:01:00Z"));
    expect(pending(paths).filter((e) => e.status.startsWith("distill:"))).toHaveLength(1);
  });
});

describe("agy statusline current_usage accounting", () => {
  test("uses the higher of total_input_tokens and current_usage prompt tokens so lagging estimates never miss 40%", () => {
    const user = join(paths.home, "user");
    const payload = {
      conversation_id: "conv-cache",
      model: { display_name: "Gemini 4 Neon (High)" },
      context_window: {
        total_input_tokens: 200_000,
        context_window_size: 1_048_576,
        current_usage: { input_tokens: 120_000, cache_read_input_tokens: 310_000, cache_creation_input_tokens: 0 },
      },
    };
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "..", "bin", "statusline.ts")], {
      stdin: new TextEncoder().encode(JSON.stringify(payload)),
      env: { ...process.env, HOME: user, BELL_LABS_HOME: paths.home, BELL_LABS_ID: "api-271", BELL_LABS_ROLE: "ken" },
    });
    expect(r.exitCode).toBe(0);
    // 430_000 / 1_048_576 = 41.0% -> 41%, rather than 19% from the lagging estimate.
    expect(readFileSync(join(paths.state, "context", "api-271"), "utf8")).toBe("41\n");
    expect(r.stdout.toString().trim()).toBe("ken api-271 · Gemini 4 Neon (High) · ctx 41%");
  });
});
