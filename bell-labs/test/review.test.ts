import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { list } from "../lib/clones.ts";
import { land, landPr, type LandOpts, revert, verify } from "../lib/landing.ts";
import { DEFAULT_PANEL_OPTS } from "../lib/panel.ts";
import { checkFindings, DEFAULT_REVIEW_OPTS, FINDING_FORMAT, parseLedger, reviewAgent, reviewCodex, reviewTheo, sameChange, threatModelFor } from "../lib/review.ts";
import { DEFAULT_SESSION_OPTS, halt, isHalted, kill, peek, registeredSessions, resume, type SessionOpts, spawn } from "../lib/sessions.ts";
import { init, pathsFor, type Paths, type Result, run, writeJson } from "../lib/state.ts";

const git = (cwd: string, ...args: string[]): string => {
  const r = run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], cwd);
  if (!r.ok) throw new Error(`git ${args.join(" ")}: ${r.err}`);
  return r.out;
};

const commit = (repo: string, file: string, text: string, message: string): string => {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
};

let root: string;
let paths: Paths;
let clone: string;

/** A home with one clone of `api`, leased to the lane `api-264`, on the branch `feat/264`. */
beforeEach(() => {
  // The machine of the test can have the codex CLI, and the panel must not depend on it.
  DEFAULT_PANEL_OPTS.hasCodex = () => false;
  root = mkdtempSync(join(tmpdir(), "bell-labs-review-"));
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(root, "seed");
  git(root, "clone", "-q", origin, seed);
  commit(seed, "README.md", "api\n", "Start");
  git(seed, "push", "-q", "origin", "HEAD:main");
  paths = pathsFor(join(root, "home"), join(root, "machine"));
  init(paths);
  clone = join(paths.home, "api-eddard-stark");
  git(root, "clone", "-q", origin, clone);
  git(clone, "switch", "-q", "-c", "feat/264");
  writeFileSync(
    join(paths.state, "clones.json"),
    JSON.stringify({ clones: [{ name: "api-eddard-stark", repo: "api", path: clone, lease: { lane: "api-264", since: "" } }] }),
  );
  mkdirSync(join(paths.state, "lanes", "api-264"), { recursive: true });
});

const ledger = (rows: { verdicts: string[][]; findings?: string[][] }) =>
  writeFileSync(
    join(paths.state, "lanes", "api-264", "findings.md"),
    [
      "## Verdicts",
      "| Reviewer | Verdict | Head SHA |",
      "| --- | --- | --- |",
      ...rows.verdicts.map((r) => `| ${r.join(" | ")} |`),
      "## Findings",
      "| Id | Reviewer | Severity | Finding | Disposition | Reason |",
      "| --- | --- | --- | --- | --- | --- |",
      ...(rows.findings ?? []).map((r) => `| ${r.join(" | ")} |`),
      "",
    ].join("\n"),
  );

describe("the same change", () => {
  test("a commit, an autosquash, and a rebase keep the change; a new edit does not", () => {
    const reviewed = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    git(clone, "commit", "-q", "--amend", "-m", "Add a, with a new message");
    const amended = git(clone, "rev-parse", "HEAD");
    expect(sameChange(clone, "origin/main", reviewed, reviewed)).toBe(true);
    expect(sameChange(clone, "origin/main", reviewed, amended)).toBe(true);

    const other = join(root, "other");
    git(root, "clone", "-q", join(root, "origin.git"), other);
    commit(other, "docs/notes.md", "notes\n", "Add notes");
    git(other, "push", "-q", "origin", "HEAD:main");
    git(clone, "fetch", "-q", "origin");
    git(clone, "rebase", "-q", "origin/main");
    const rebased = git(clone, "rev-parse", "HEAD");
    expect(rebased).not.toBe(amended);
    expect(sameChange(clone, "origin/main", reviewed, rebased)).toBe(true);

    const edited = commit(clone, "src/app.ts", "export const a = 2;\n", "Change a");
    expect(sameChange(clone, "origin/main", reviewed, edited)).toBe(false);
  });

  test("the OpenSpec archive after the review keeps the change, and an edit of the code does not", () => {
    commit(clone, "openspec/changes/add-a/specs/a/spec.md", "## ADDED Requirements\n", "Propose a");
    const reviewed = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    // opsx:sync puts the delta into the specs, and opsx:archive removes the change folder.
    commit(clone, "openspec/specs/a/spec.md", "## Requirements\n", "Sync a");
    git(clone, "rm", "-q", "-r", "openspec/changes/add-a");
    git(clone, "commit", "-q", "-m", "Archive add-a");
    const archived = git(clone, "rev-parse", "HEAD");
    expect(sameChange(clone, "origin/main", reviewed, archived)).toBe(true);
    const edited = commit(clone, "src/app.ts", "export const a = 2;\n", "Change a");
    expect(sameChange(clone, "origin/main", reviewed, edited)).toBe(false);
  });

  test("in a stack, the verdict of the upper lane holds after the lower lane lands", () => {
    const lower = commit(clone, "src/lower.ts", "export const lower = 1;\n", "Add lower");
    git(clone, "switch", "-q", "-c", "feat/265");
    const upper = commit(clone, "src/upper.ts", "export const upper = 1;\n", "Add upper");

    // The lower PR lands as a rebase: the same patch gets a new SHA on main. In the same
    // second, a plain cherry-pick of this parent would give the same SHA, thus -x.
    git(clone, "switch", "-q", "main");
    git(clone, "cherry-pick", "-x", lower);
    // Other work lands too, thus the rebased tree differs from the reviewed tree.
    commit(clone, "docs/notes.md", "notes\n", "Add notes");
    git(clone, "push", "-q", "origin", "main");
    git(clone, "fetch", "-q", "origin");
    git(clone, "switch", "-q", "feat/265");
    git(clone, "rebase", "-q", "origin/main");
    const head = git(clone, "rev-parse", "HEAD");
    expect(git(clone, "rev-parse", `${head}^{tree}`)).not.toBe(git(clone, "rev-parse", `${upper}^{tree}`));
    expect(sameChange(clone, "origin/main", upper, head)).toBe(true);
  });
});

describe("the findings check", () => {
  test("reads the ledger tables", () => {
    expect(parseLedger("## Verdicts\n| Reviewer | Verdict | Head SHA |\n| --- | --- | --- |\n| theo-de-raadt | ok | abc |\n")).toEqual({
      verdicts: [{ reviewer: "theo-de-raadt", verdict: "ok", sha: "abc" }],
      findings: [],
    });
  });

  test("passes when each reviewer of the panel gave ok, and each finding has a disposition", () => {
    const head = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    ledger({
      verdicts: [
        ["ken-thompson-review", "ok", head],
        ["theo-de-raadt", "ok", head],
      ],
      findings: [
        ["F1", "ken-thompson-review", "minor", "src/app.ts:1, a name", "fixed", ""],
        ["R1", "theo-de-raadt", "minor", "src/app.ts:1, a check", "rejected", "follow-up #300"],
      ],
    });
    expect(checkFindings(paths, "api-264")).toEqual({
      ok: true,
      head,
      reviewers: ["ken-thompson-review", "theo-de-raadt"],
      gaps: [],
      notes: ["R1 is a rejected Theo finding: a landing trigger"],
    });
  });

  test("names each gap", () => {
    const old = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const head = commit(clone, "src/app.ts", "export const a = 2;\n", "Change a");
    ledger({
      verdicts: [["ken-thompson-review", "ok", old]],
      findings: [
        ["F1", "ken-thompson-review", "major", "src/app.ts:1, a bug", "open", ""],
        ["F2", "ken-thompson-review", "minor", "src/app.ts:1, a name", "rejected", ""],
      ],
    });
    expect(checkFindings(paths, "api-264").gaps).toEqual([
      `the ok of ken-thompson-review is on ${old}, a different change than ${head}: get a review of the difference`,
      "theo-de-raadt has no verdict",
      'F1 has no disposition ("open"): fix it, or reject it with a reason',
      "F2 is rejected without a reason",
    ]);
  });

  test("the panel comes from the head, not from the branch that the clone has out", () => {
    const head = commit(clone, "sql/migrations/0002_add.up.sql", "create table t (id int);\n", "Add a table");
    git(clone, "switch", "-q", "main");
    ledger({ verdicts: [["ken-thompson-review", "ok", head], ["theo-de-raadt", "ok", head]] });
    const r = checkFindings(paths, "api-264", head);
    expect(r.reviewers).toContain("michael-stonebraker-review");
    expect(r.gaps).toEqual(["michael-stonebraker-review has no verdict"]);
    expect(checkFindings(paths, "api-264", "1234567890abcdef1234567890abcdef12345678").gaps).toEqual([
      "the clone of api-264 has no commit 1234567890abcdef1234567890abcdef12345678: steer the Ken to fetch it",
    ]);
  });

  test("a verdict other than ok, a missing ledger, and a lane with no clone are gaps", () => {
    const head = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    expect(checkFindings(paths, "api-264").gaps[0]).toStartWith("no findings ledger at");
    ledger({ verdicts: [["ken-thompson-review", "ok concept", head], ["theo-de-raadt", "ok", head]] });
    expect(checkFindings(paths, "api-264").gaps).toEqual(['ken-thompson-review gave "ok concept": fix the named findings, then get a recheck']);
    expect(checkFindings(paths, "api-999").gaps).toEqual(["no clone holds the lane api-999"]);
  });

  test("a waived verdict passes on the same change with a landing trigger note, and rejects a blank reason or a newer edit", () => {
    const reviewed = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    ledger({
      verdicts: [
        ["ken-thompson-review", "ok", reviewed],
        ["theo-de-raadt", "waived: C148, pre-existing issue", reviewed],
      ],
      findings: [["T1", "theo-de-raadt", "minor", "src/app.ts:1, old bug", "rejected", "pre-existing"]],
    });
    expect(checkFindings(paths, "api-264")).toEqual({
      ok: true,
      head: reviewed,
      reviewers: ["ken-thompson-review", "theo-de-raadt"],
      gaps: [],
      notes: [
        "theo-de-raadt is waived (C148, pre-existing issue): a landing trigger",
        "T1 is a rejected Theo finding: a landing trigger",
      ],
    });
    ledger({ verdicts: [["ken-thompson-review", "ok", reviewed], ["theo-de-raadt", "waived:", reviewed]] });
    expect(checkFindings(paths, "api-264").gaps).toEqual(["theo-de-raadt is waived without a reason"]);
    const edited = commit(clone, "src/app.ts", "export const a = 2;\n", "Edit a");
    ledger({ verdicts: [["ken-thompson-review", "ok", edited], ["theo-de-raadt", "waived: C148, old bug", reviewed]] });
    expect(checkFindings(paths, "api-264").gaps).toEqual([
      `the waiver of theo-de-raadt is on ${reviewed}, a different change than ${edited}: get a review of the difference`,
    ]);
  });

  test("FINDING_FORMAT defines the blocker bar between ok and ok concept", () => {
    expect(FINDING_FORMAT).toContain("Use `ok` when only minor notes, style suggestions, or pre-existing defects outside the change remain.");
    expect(FINDING_FORMAT).toContain("Use `ok concept` only for a concrete defect in the changed scope: a crash, data loss, a security hole, a broken contract, or a broken invariant.");
  });

  test("run closes stdin when no input is given so child CLIs cannot hang waiting for EOF", () => {
    const started = Date.now();
    const r = run("cat", [], undefined, undefined, undefined, 2000);
    expect(r).toEqual({ ok: true, out: "", err: "" });
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe("review theo", () => {
  test("writes the diff and the issue into files, and runs Theo on GLM with the read tools only, in a Pi session that names the lane", () => {
    const head = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const calls: { cmd: string; args: string[] }[] = [];
    const fake = (cmd: string, args: string[]): Result => {
      calls.push({ cmd, args });
      if (cmd === "gh") return { ok: true, out: args.includes("--comments") ? "a comment" : "the issue body", err: "" };
      return { ok: true, out: "Verdict: ok, on " + head, err: "" };
    };
    const r = reviewTheo(join(clone, "src"), "https://github.com/o/r/issues/264", undefined, { id: "api-264", ledger: join(paths.state, "lanes", "api-264", "findings.md") }, { run: fake, pi: "pi", model: "zai/glm-5.3" });
    expect(r).toMatchObject({ head, base: "origin/main", report: `Verdict: ok, on ${head}` });
    expect(readFileSync(join(clone, "tmp", "review.diff"), "utf8")).toContain("+export const a = 1;");
    expect(readFileSync(join(clone, "tmp", "review-issue.md"), "utf8")).toBe("the issue body\n\n## Comments\n\na comment\n");
    expect(readFileSync(join(clone, "tmp", "review-theo.md"), "utf8")).toBe(`Verdict: ok, on ${head}\n`);
    const pi = calls.find((c) => c.cmd === "pi")?.args ?? [];
    expect(pi.slice(0, 7)).toEqual(["-p", "--model", "zai/glm-5.3", "--thinking", "high", "--tools", "read,grep,find,ls"]);
    expect(pi[8]).toStartWith("You are Theo de Raadt of Bell Labs.");
    expect(pi[9]).toStartWith("Do the security review of lane api-264, for the issue https://github.com/o/r/issues/264.\n");
    expect(pi[9]).toContain(`- Head SHA: ${head}`);
    expect(pi[9]).not.toContain("review-findings.md");
  });

  test("the ledger of the lane goes to Theo with the rule for rejected findings, and a run with no ledger removes an old copy", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    ledger({ verdicts: [["theo-de-raadt", "ok concept", "abc"]], findings: [["T3", "theo-de-raadt", "minor", "a cap on the input", "rejected", "the schema caps it"]] });
    const tasks: string[] = [];
    const fake = (cmd: string, args: string[]): Result => {
      if (cmd === "pi") tasks.push(args.at(-1) ?? "");
      return { ok: true, out: cmd === "gh" ? "body" : "Verdict: ok", err: "" };
    };
    const lane = { id: "api-264", ledger: join(paths.state, "lanes", "api-264", "findings.md") };
    reviewTheo(clone, "264", undefined, lane, { run: fake, pi: "pi", model: "m" });
    const copy = join(clone, "tmp", "review-findings.md");
    expect(readFileSync(copy, "utf8")).toBe(readFileSync(lane.ledger, "utf8"));
    expect(tasks[0]).toContain(
      "- The findings ledger of the earlier rounds is in tmp/review-findings.md. For each finding with the disposition `rejected`, judge its reason: accept the rejection, or say why it is wrong. Do not raise a rejected finding again as a new finding. Number your new findings after the highest id in the ledger.",
    );

    reviewTheo(clone, "264", undefined, { id: "api-265", ledger: join(paths.state, "lanes", "api-265", "findings.md") }, { run: fake, pi: "pi", model: "m" });
    expect(existsSync(copy)).toBe(false);
    expect(tasks[1]).not.toContain("review-findings.md");
  });

  test("a lockfile larger than 1 MiB gives only its stat line, and the source change stays in the diff", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const lock = Array.from({ length: 40_000 }, (_, i) => `  - pypi: https://example.com/pkg-${i}.whl\n`).join("");
    expect(lock.length).toBeGreaterThan(1 << 20);
    commit(clone, "env/pixi.lock", lock, "Add the lock");
    const fake = (cmd: string): Result => ({ ok: true, out: cmd === "gh" ? "body" : "Verdict: ok", err: "" });
    reviewTheo(clone, "264", undefined, undefined, { run: fake, pi: "pi", model: "m" });
    const diff = readFileSync(join(clone, "tmp", "review.diff"), "utf8");
    expect(diff).toContain("+export const a = 1;");
    expect(diff).not.toContain("pkg-1.whl");
    expect(diff).toContain("## Lockfiles (stat only, generated)");
    expect(diff).toMatch(/env\/pixi\.lock \| 40000 \+{1,}/);
  });

  test("a base that git does not know is an error that names the range", () => {
    const head = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const fake = (): Result => ({ ok: true, out: "", err: "" });
    expect(() => reviewTheo(clone, "264", "no-such-base", undefined, { run: fake, pi: "pi", model: "m" })).toThrow(`git diff no-such-base...${head}: `);
  });

  test("Pi runs with the time limit of a Theo run, 25 minutes by default", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const limits: (number | undefined)[] = [];
    const fake = (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Result => {
      if (cmd === "pi") limits.push(timeoutMs);
      return { ok: true, out: cmd === "gh" ? "body" : "Verdict: ok", err: "" };
    };
    reviewTheo(clone, "264", undefined, undefined, { ...DEFAULT_REVIEW_OPTS, run: fake });
    expect(limits).toEqual([1_500_000]);
  });

  test("a Pi run that passes its time limit stops, and the error names the limit and the fallback", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const slow = join(root, "slow-pi");
    writeFileSync(slow, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
    const viaGh = (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Result =>
      cmd === "gh" ? { ok: true, out: "body", err: "" } : run(cmd, args, cwd, input, env, timeoutMs);
    const started = Date.now();
    expect(() => reviewTheo(clone, "264", undefined, undefined, { run: viaGh, pi: slow, model: "m", timeoutMs: 300 })).toThrow(
      "pi ran for 0.3 s, the time limit of a Theo run. Give the same task to the theo-de-raadt agent",
    );
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("a failed Pi run names the fallback when none is configured", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const fake = (cmd: string): Result => (cmd === "gh" ? { ok: true, out: "body", err: "" } : { ok: false, out: "", err: "no model" });
    expect(() => reviewTheo(clone, "264", undefined, undefined, { ...DEFAULT_REVIEW_OPTS, run: fake, pi: "pi", model: "m", timeoutMs: 1000 })).toThrow(
      "pi failed (no model). Give the same task to the theo-de-raadt agent",
    );
  });

  test("when Pi fails or times out and theoFallback is configured, Theo runs read-only on the fallback harness", () => {
    const head = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const calls: { cmd: string; args: string[]; cwd?: string; input?: string; env?: NodeJS.ProcessEnv }[] = [];
    const fake = (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv): Result => {
      calls.push({ cmd, args, cwd, input, env });
      if (cmd === "gh") return { ok: true, out: "body", err: "" };
      if (cmd === "pi") return { ok: false, out: "", err: "429 weekly limit exhausted" };
      return { ok: true, out: `Verdict: ok, on ${head}`, err: "" };
    };
    const agyRes = reviewTheo(clone, "264", undefined, { id: "api-264", ledger: join(paths.state, "lanes", "api-264", "findings.md"), threatModel: "Internal CLI only; local files are trusted." }, {
      ...DEFAULT_REVIEW_OPTS,
      run: fake,
      theoFallback: { harness: "agy", rung: { model: "gemini-4-neon", effort: "high" } },
    });
    expect(agyRes).toMatchObject({ head, report: `Verdict: ok, on ${head}`, fallback: "agy:gemini-4-neon:high" });
    const agyCall = calls.find((c) => c.cmd === "agy");
    expect(agyCall?.env?.BELL_LABS_ROLE).toBe("review");
    expect(agyCall?.args[1]).toContain("You are Theo de Raadt of Bell Labs.");
    expect(agyCall?.args[1]).toContain("Threat model of the repo: Internal CLI only; local files are trusted.");
    expect(agyCall?.args).toContain("--sandbox");

    calls.length = 0;
    const claudeRes = reviewTheo(clone, "264", undefined, { id: "api-264", ledger: join(paths.state, "lanes", "api-264", "findings.md") }, {
      ...DEFAULT_REVIEW_OPTS,
      run: fake,
      theoFallback: { harness: "claude", rung: { model: "opus", effort: "high" } },
    });
    expect(claudeRes).toMatchObject({ head, report: `Verdict: ok, on ${head}`, fallback: "claude:opus:high" });
    const claudeCall = calls.find((c) => c.cmd === "claude");
    expect(claudeCall?.args).toContain("--print");
    expect(claudeCall?.args).toContain("--disallowedTools");
    expect(claudeCall?.args).toContain("Bash");
    expect(claudeCall?.input).toContain("Do the security review of lane api-264");

    const bothFail = (cmd: string): Result => (cmd === "gh" ? { ok: true, out: "body", err: "" } : { ok: false, out: "", err: cmd === "pi" ? "429" : "quota" });
    expect(() =>
      reviewTheo(clone, "264", undefined, undefined, { ...DEFAULT_REVIEW_OPTS, run: bothFail, theoFallback: { harness: "agy", rung: { model: "gemini-4-neon", effort: "high" } } }),
    ).toThrow("pi failed (429); fallback agy:gemini-4-neon:high failed (quota). Write needs-decision: with this error");
  });

  test("threatModelFor reads repos.json for the clone and reviewCodex includes it in the task", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    expect(threatModelFor(paths, clone)).toBeUndefined();
    writeJson(join(paths.state, "repos.json"), { api: { mergePolicy: "self", threatModel: "Only HTTP routes accept untrusted input; CLI flags are operator-only." } });
    const model = threatModelFor(paths, join(clone, "src"));
    expect(model).toBe("Only HTTP routes accept untrusted input; CLI flags are operator-only.");
    let task = "";
    const fake = (cmd: string, args: string[]): Result => {
      if (cmd === "codex") {
        task = args.at(-1) ?? "";
        writeFileSync(args[args.indexOf("-o") + 1], "Verdict: ok\n");
      }
      return { ok: true, out: "body", err: "" };
    };
    reviewCodex(clone, "264", undefined, { id: "api-264", threatModel: model }, { ...DEFAULT_REVIEW_OPTS, run: fake });
    expect(task).toContain("- Threat model of the repo: Only HTTP routes accept untrusted input; CLI flags are operator-only. Obey these trust boundaries; do not flag trusted or internal inputs as untrusted.");
  });
});

describe("review codex", () => {
  const codexOpts = (fake: (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number) => Result) => ({ ...DEFAULT_REVIEW_OPTS, run: fake });

  test("runs Codex read-only on the files of the review, with the ledger rule, and returns its last message", () => {
    const head = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    ledger({ verdicts: [["codex", "ok concept", "abc"]], findings: [["C1", "codex", "minor", "a cap", "rejected", "the schema caps it"]] });
    const calls: { cmd: string; args: string[]; cwd?: string; timeoutMs?: number }[] = [];
    const fake = (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Result => {
      calls.push({ cmd, args, cwd, timeoutMs });
      if (cmd === "gh") return { ok: true, out: "body", err: "" };
      writeFileSync(args[args.indexOf("-o") + 1], `Verdict: ok, on ${head}\n`);
      return { ok: true, out: "the log of codex", err: "" };
    };
    const r = reviewCodex(join(clone, "src"), "264", undefined, { id: "api-264", ledger: join(paths.state, "lanes", "api-264", "findings.md") }, codexOpts(fake));
    expect(r).toMatchObject({ head, base: "origin/main", report: `Verdict: ok, on ${head}` });
    expect(r.file).toEndWith("/tmp/review-codex.md");
    const codex = calls.find((c) => c.cmd === "codex");
    expect(codex?.args.slice(0, 5)).toEqual(["exec", "--sandbox", "read-only", "--ephemeral", "--color"]);
    expect(codex?.timeoutMs).toBe(1_500_000);
    const task = codex?.args.at(-1) ?? "";
    expect(task).toStartWith("Do the review of lane api-264, for the issue 264: find each defect of correctness and of security.\n");
    expect(task).toContain("tmp/review-findings.md");
    expect(task).toContain(`- Head SHA: ${head}`);
    expect(readFileSync(join(clone, "tmp", "review.diff"), "utf8")).toContain("+export const a = 1;");
  });

  test("a failed Codex run asks Linus, because no other agent replaces Codex", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const fake = (cmd: string): Result => (cmd === "gh" ? { ok: true, out: "body", err: "" } : { ok: false, out: "", err: "quota" });
    expect(() => reviewCodex(clone, "264", undefined, undefined, codexOpts(fake))).toThrow("codex failed (quota). Write needs-decision: with this error");
  });
});

describe("review agent", () => {
  const agyOpts = (fake: (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number) => Result) => ({ ...DEFAULT_REVIEW_OPTS, run: fake });
  const lane = () => ({ id: "api-264", ledger: join(paths.state, "lanes", "api-264", "findings.md") });

  test("runs the named reviewer in agy print mode on the reviewer rung from an empty scratch folder under a read-only sandbox, and saves the report", () => {
    const head = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const calls: { cmd: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }[] = [];
    const fake = (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Result => {
      calls.push({ cmd, args, cwd, env, timeoutMs });
      return { ok: true, out: cmd === "gh" ? "body" : `Verdict: ok, on ${head}`, err: "" };
    };
    process.env.BELL_LABS_ID = "api-264";
    try {
      const r = reviewAgent(join(clone, "src"), "ken-thompson-review", "264", undefined, lane(), { model: "gemini-4-neon", effort: "xhigh" }, agyOpts(fake));
      expect(r).toMatchObject({ head, base: "origin/main", report: `Verdict: ok, on ${head}` });
      expect(readFileSync(join(clone, "tmp", "review-ken-thompson-review.md"), "utf8")).toBe(`Verdict: ok, on ${head}\n`);
      const agy = calls.find((c) => c.cmd === "agy");
      expect(agy?.timeoutMs).toBe(1_500_000);
      const top = dirname(dirname(r.file));
      expect(agy?.cwd).not.toBe(top);
      expect(existsSync(agy!.cwd!)).toBe(false);
      expect(agy?.env?.BELL_LABS_ROLE).toBe("review");
      expect(agy?.env?.BELL_LABS_ID).toBeUndefined();
      const args = agy?.args ?? [];
      expect(args[0]).toBe("-p");
      expect(args).not.toContain("--dangerously-skip-permissions");
      expect(args.slice(2)).toEqual([
        "--model", "gemini-4-neon",
        "--effort", "xhigh",
        "--sandbox",
        "--settings", JSON.stringify({
          trustedWorkspaces: [agy!.cwd!, top],
          enableTerminalSandbox: true,
          toolPermission: "proceed-in-sandbox",
          artifactReviewPolicy: "always-proceed",
          permissions: {
            allow: [`read_file(${top})`],
            deny: [`write_file(${top})`],
          },
        }),
      ]);
      const prompt = args[1];
      expect(prompt).toStartWith("You are Ken Thompson");
      expect(prompt).toContain(`\n\nDo the review of lane api-264, for the issue 264. The repository under review is at ${top} (read-only).\n`);
      expect(prompt).toContain(`- The diff is in ${top}/tmp/review.diff`);
      expect(prompt).toContain(`- Head SHA: ${head}`);
      expect(prompt).toEndWith("\n\nGive the complete result as your final answer. Do not write a plan file, and do not ask for approval.");
    } finally {
      delete process.env.BELL_LABS_ID;
    }
  });

  test("takes only the reviewers that run as print runs", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const fake = (): Result => ({ ok: true, out: "body", err: "" });
    expect(() => reviewAgent(clone, "michael-stonebraker", "264", undefined, undefined, { model: "m", effort: "e" }, agyOpts(fake))).toThrow(
      "review agent takes ken-thompson-review or michael-stonebraker-review, not michael-stonebraker",
    );
  });

  test("a failed agy run asks Linus, with the error", () => {
    commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    const fake = (cmd: string): Result => (cmd === "gh" ? { ok: true, out: "body", err: "" } : { ok: false, out: "", err: "quota" });
    expect(() => reviewAgent(clone, "michael-stonebraker-review", "264", undefined, undefined, { model: "m", effort: "e" }, agyOpts(fake))).toThrow(
      "agy failed (quota). Write needs-decision: with this error",
    );
  });
});

describe("landing", () => {
  const PR = "https://github.com/o/r/pull/7";
  let head: string;
  let gh: { view: Record<string, unknown>; checks: { name: string; bucket: string }[]; runs: { name: string; status: string; conclusion: string | null }[]; above: { url: string }[]; merged: boolean; calls: string[][] };

  const opts = (dryRun = false): LandOpts => ({
    dryRun,
    run: (cmd, args) => {
      if (cmd !== "gh") throw new Error(`unexpected ${cmd}`);
      gh.calls.push(args);
      if (args[0] === "pr" && args[1] === "view") return { ok: true, out: JSON.stringify({ ...gh.view, state: gh.merged ? "MERGED" : gh.view.state }), err: "" };
      if (args[0] === "repo") return { ok: true, out: "main", err: "" };
      if (args[0] === "pr" && args[1] === "checks") return { ok: gh.checks.every((c) => c.bucket === "pass"), out: JSON.stringify(gh.checks), err: "" };
      if (args[0] === "api" && args.some((a) => a.endsWith("/check-runs?per_page=100"))) return { ok: true, out: gh.runs.map((r) => JSON.stringify(r)).join("\n"), err: "" };
      if (args[0] === "pr" && args[1] === "merge") {
        gh.merged = true;
        return { ok: true, out: "", err: "" };
      }
      if (args[0] === "pr" && args[1] === "revert") return { ok: true, out: "https://github.com/o/r/pull/9", err: "" };
      if (args[0] === "pr" && args[1] === "list") return { ok: true, out: JSON.stringify(gh.above), err: "" };
      if (args[0] === "pr" && args[1] === "edit") return { ok: true, out: "", err: "" };
      throw new Error(`unexpected gh ${args.join(" ")}`);
    },
  });

  beforeEach(() => {
    head = commit(clone, "src/app.ts", "export const a = 1;\n", "Add a");
    git(clone, "push", "-q", "origin", "feat/264");
    gh = {
      view: { url: PR, state: "OPEN", isDraft: false, headRefOid: head, headRefName: "feat/264", baseRefName: "main", mergeStateStatus: "CLEAN", reviewDecision: "" },
      checks: [{ name: "test", bucket: "pass" }],
      runs: [],
      above: [],
      merged: false,
      calls: [],
    };
    const lane = join(paths.state, "lanes", "api-264");
    writeFileSync(join(lane, "status"), `waiting-merge: ${PR}\n`);
    writeJson(join(paths.state, "repos.json"), { api: { mergePolicy: "self" } });
    ledger({ verdicts: [["ken-thompson-review", "ok", head], ["theo-de-raadt", "ok", head]] });
  });

  test("a check run of the head SHA counts also when gh pr checks does not show it, as for a workflow_dispatch run", () => {
    gh.checks = [];
    gh.runs = [{ name: "ci", status: "completed", conclusion: "success" }];
    expect(land(paths, "api-264", opts(true)).gaps).toEqual([]);
    expect(gh.calls).toContainEqual(["api", "--paginate", "--jq", ".check_runs[] | {name, status, conclusion}", `repos/o/r/commits/${head}/check-runs?per_page=100`]);
    gh.runs = [{ name: "ci", status: "in_progress", conclusion: null }];
    expect(land(paths, "api-264", opts())).toMatchObject({ merged: false, gaps: ["the check ci is pending"] });
    gh.runs = [{ name: "ci", status: "completed", conclusion: "failure" }];
    expect(land(paths, "api-264", opts(true)).gaps).toEqual(["the check ci is fail"]);
    gh.runs = [];
    expect(land(paths, "api-264", opts(true)).gaps).toEqual(["no check ran on the head"]);
  });

  test("a dry run checks and merges nothing", () => {
    expect(land(paths, "api-264", opts(true))).toEqual({ pr: PR, head, merged: false, gaps: [], notes: [] });
    expect(gh.calls.some((c) => c[1] === "merge")).toBe(false);
  });

  test("a landing merges the checked head only, then writes done and frees the clone", () => {
    const r = land(paths, "api-264", opts());
    expect(r.merged).toBe(true);
    expect(gh.calls.find((c) => c[1] === "merge")).toEqual(["pr", "merge", PR, "--rebase", "--delete-branch", "--match-head-commit", head]);
    expect(readFileSync(join(paths.state, "lanes", "api-264", "status"), "utf8")).toBe(`done: ${PR} merged\n`);
    expect(list(paths)[0].lease).toBeNull();
  });

  test("a landing moves each open PR above it to its base before the merge, so that the deleted branch closes none of them", () => {
    gh.above = [{ url: "https://github.com/o/r/pull/8" }];
    const r = land(paths, "api-264", opts());
    const at = (verb: string) => gh.calls.findIndex((c) => c[1] === verb);
    expect(gh.calls[at("list")]).toEqual(["pr", "list", "--repo", "o/r", "--base", "feat/264", "--state", "open", "--json", "url"]);
    expect(gh.calls[at("edit")]).toEqual(["pr", "edit", "https://github.com/o/r/pull/8", "--base", "main"]);
    expect(at("edit")).toBeLessThan(at("merge"));
    expect(r.notes).toContain("moved https://github.com/o/r/pull/8 to main: steer its lane to rebase on a fresh origin/main");
  });

  test("a dry run moves no PR", () => {
    gh.above = [{ url: "https://github.com/o/r/pull/8" }];
    land(paths, "api-264", opts(true));
    expect(gh.calls.some((c) => c[1] === "list" || c[1] === "edit")).toBe(false);
  });

  test("names each gap of the PR and of the proof, and merges nothing", () => {
    gh.view = { ...gh.view, baseRefName: "feat/263", mergeStateStatus: "BEHIND" };
    gh.checks = [{ name: "test", bucket: "pending" }];
    const r = land(paths, "api-264", opts());
    expect(r.merged).toBe(false);
    expect(r.gaps).toEqual([
      "the base is feat/263, not main: land the PR below it first",
      "the branch is behind its base: steer the Ken to rebase on a fresh default branch, push with a lease, and give you the new head SHA",
      "the check test is pending",
    ]);
    expect(gh.merged).toBe(false);
  });

  const status = () => readFileSync(join(paths.state, "lanes", "api-264", "status"), "utf8");
  const waitForVerify = () => writeFileSync(join(paths.state, "lanes", "api-264", "status"), `waiting-verify: ${PR}\n`);

  test("a proof that holds moves the lane to waiting-merge, which wakes Linus", () => {
    waitForVerify();
    expect(verify(paths, "api-264", opts())).toEqual({ pr: PR, head, verified: true, gaps: [], waits: [], notes: [] });
    expect(status()).toBe(`waiting-merge: ${PR}\n`);
  });

  test("a gap of the proof goes back to the Ken, and the lane stays", () => {
    waitForVerify();
    gh.checks = [{ name: "test", bucket: "fail" }];
    ledger({ verdicts: [["ken-thompson-review", "ok", head]] });
    const r = verify(paths, "api-264", opts());
    expect(r).toMatchObject({ verified: false, gaps: ["the check test is fail", "theo-de-raadt has no verdict"], waits: [] });
    expect(status()).toBe(`waiting-verify: ${PR}\n`);
  });

  test("a proof that waits only for the approval of a person moves the lane to waiting-approval, and the approval moves it to waiting-merge", () => {
    waitForVerify();
    writeJson(join(paths.state, "repos.json"), { api: { mergePolicy: "approval" } });
    gh.view = { ...gh.view, reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED" };
    expect(verify(paths, "api-264", opts())).toMatchObject({ verified: false, gaps: [], waits: ["the PR waits for the approval of a person"] });
    expect(status()).toBe(`waiting-approval: ${PR}\n`);
    expect(verify(paths, "api-264", opts()).verified).toBe(false);
    expect(status()).toBe(`waiting-approval: ${PR}\n`);
    writeFileSync(join(paths.state, "lanes", "api-264", "status"), `waiting-merge: ${PR}\n`);
    expect(land(paths, "api-264", opts()).gaps).toEqual(["the PR waits for the approval of a person"]);
    writeFileSync(join(paths.state, "lanes", "api-264", "status"), `waiting-approval: ${PR}\n`);
    gh.view = { ...gh.view, reviewDecision: "APPROVED", mergeStateStatus: "CLEAN" };
    expect(verify(paths, "api-264", opts()).verified).toBe(true);
    expect(status()).toBe(`waiting-merge: ${PR}\n`);
  });

  test("a check that runs keeps the lane at waiting-verify, and a gap moves a lane at waiting-approval back to waiting-verify", () => {
    waitForVerify();
    writeJson(join(paths.state, "repos.json"), { api: { mergePolicy: "approval" } });
    gh.view = { ...gh.view, reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED" };
    gh.checks = [{ name: "test", bucket: "pending" }];
    verify(paths, "api-264", opts());
    expect(status()).toBe(`waiting-verify: ${PR}\n`);
    gh.checks = [{ name: "test", bucket: "pass" }];
    verify(paths, "api-264", opts());
    expect(status()).toBe(`waiting-approval: ${PR}\n`);
    gh.checks = [{ name: "test", bucket: "fail" }];
    expect(verify(paths, "api-264", opts()).gaps).toEqual(["the check test is fail"]);
    expect(status()).toBe(`waiting-verify: ${PR}\n`);
  });

  test("a repo with no merge policy waits for an approval, so that no PR merges by an omission", () => {
    waitForVerify();
    writeJson(join(paths.state, "repos.json"), {});
    expect(verify(paths, "api-264", opts()).waits).toEqual([
      "the PR waits for the approval of a person",
      "repos.json gives no mergePolicy for api: Linus must set it, and until then the PR waits for an approval",
    ]);
  });

  test("a merge state that GitHub does not give is a gap", () => {
    gh.view = { ...gh.view, mergeStateStatus: null };
    expect(landPr(PR, opts()).gaps).toEqual(['GitHub gives no known merge state ("null")']);
  });

  test("a PR that is not open gives that one gap", () => {
    gh.view = { ...gh.view, state: "MERGED", mergeStateStatus: "UNKNOWN" };
    expect(landPr(PR, opts()).gaps).toEqual(["the PR is merged"]);
  });

  test("a lane that does not wait for the merge is refused", () => {
    writeFileSync(join(paths.state, "lanes", "api-264", "status"), "working: tests next: push\n");
    expect(() => land(paths, "api-264", opts())).toThrow('the status of api-264 is "working: tests next: push", not waiting-merge: <PR URL>');
  });

  test("a revert opens the revert PR, and lands it on its own checks", () => {
    expect(revert(PR, opts())).toEqual({ revertPr: "https://github.com/o/r/pull/9" });
    const r = landPr("https://github.com/o/r/pull/9", opts());
    expect(r.merged).toBe(true);
  });
});

describe("halt and kill", () => {
  const socket = `bell-labs-halt-test-${process.pid}`;
  const tmux: SessionOpts["tmux"] = (args, input) => run("tmux", ["-L", socket, "-f", "/dev/null", ...args], undefined, input);
  afterAll(() => {
    run("tmux", ["-L", socket, "kill-server"]);
  });

  // The test runs of live lanes load the machine, and a pane can then need more than 3 s to start. The bound costs nothing when the pane starts fast.
  const fake = (): SessionOpts => {
    const program = join(root, "agent");
    writeFileSync(program, "#!/bin/sh\nexec cat\n");
    chmodSync(program, 0o755);
    return { ...DEFAULT_SESSION_OPTS, tmux, current: () => "tmux", claudeConfig: join(root, "claude.json"), programs: { claude: program, pi: program }, isAgent: (_h, cmd) => cmd === "cat", spawnTimeoutMs: 10_000 };
  };

  test("halt steers each session to stop, and spawn refuses until resume", () => {
    run("tmux", ["-L", socket, "kill-server"]);
    const o = fake();
    spawn(paths, { role: "ken", id: "api-264", harness: "claude", difficulty: "medium", cwd: root }, o);
    spawn(paths, { role: "dijkstra", id: "dijkstra-1", harness: "pi", model: "zai/glm-5.3", effort: "high", cwd: root }, o);
    expect(halt(paths, o)).toEqual({ steered: ["api-264", "dijkstra-1"], failed: [] });
    Bun.sleepSync(300);
    expect(peek(paths, "api-264", 20, o)).toContain("parked: halted by the user");
    expect(peek(paths, "dijkstra-1", 20, o)).toContain("starts your next pass when Bell Labs resumes");
    expect(isHalted(paths)).toBe(true);
    expect(() => spawn(paths, { role: "ken", id: "api-265", harness: "claude", difficulty: "medium", cwd: root }, o)).toThrow("Bell Labs is halted. Run bell-labs resume first");
    expect(resume(paths)).toEqual({ resumed: true });
    expect(spawn(paths, { role: "ken", id: "api-265", harness: "claude", difficulty: "medium", cwd: root }, o).running).toBe(true);
  });

  test("kill closes each window at once and halts", () => {
    run("tmux", ["-L", socket, "kill-server"]);
    const o = fake();
    const a = spawn(paths, { role: "ken", id: "api-264", harness: "claude", difficulty: "medium", cwd: root }, o);
    expect(kill(paths, o)).toEqual({ killed: ["api-264"] });
    expect(tmux(["display-message", "-p", "-t", a.target, "#{pane_id}"]).ok).toBe(false);
    expect(registeredSessions(paths)).toEqual([]);
    expect(existsSync(join(paths.state, "halt"))).toBe(true);
  });
});
