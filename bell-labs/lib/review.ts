import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { list, type RepoConfig } from "./clones.ts";
import { panel } from "./panel.ts";
import { agentBody, CLAUDE_AGENTS } from "./pi-agents.ts";
import { rungName, type Rung, type TheoFallback } from "./rungs.ts";
import { git, readJson, run, type Paths, type Result } from "./state.ts";

/** The finding format that Ken gives each reviewer. The Ken prompt shows it as `{{finding_format}}`. */
export const FINDING_FORMAT = [
  "```text",
  "[<id>] <critical|major|minor> · <high|medium|low> confidence · <file>:<line> · <finding> · <evidence> · <fix>",
  "Verdict: ok | ok concept | not ok, on <head SHA>",
  "```",
  "",
  "- `ok`: the change can merge when each finding has a disposition. Use `ok` when only minor notes, style suggestions, or pre-existing defects outside the change remain.",
  "- `ok concept`: the approach is correct, but the code must change before the merge. Use `ok concept` only for a concrete defect in the changed scope: a crash, data loss, a security hole, a broken contract, or a broken invariant. Name the findings that must be fixed.",
  "- `not ok`: the approach is wrong. The change needs a different design.",
  "",
  "When `openspec/changes/*/design.md` has a responsibility map, check the code against each rule of it. A finding names the rule that it breaks. A defect that no rule covers is a gap of the map: say so in the finding.",
].join("\n");

export type ReviewOpts = {
  run: (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number) => Result;
  pi: string;
  codex: string;
  agy: string;
  claude?: string;
  /** The model of Theo on Pi. Codex runs on the model of its own config. */
  model: string;
  /** Fallback harness and rung for `reviewTheo` when Pi/GLM times out or fails. */
  theoFallback?: TheoFallback;
  /** The time limit of a review run. A Theo run on GLM takes 10 to 25 minutes, thus a hung run cannot hold a lane longer. */
  timeoutMs: number;
};
export const DEFAULT_REVIEW_OPTS: ReviewOpts = { run, pi: "pi", codex: "codex", agy: "agy", claude: "claude", model: "zai/glm-5.4", timeoutMs: 25 * 60 * 1000 };

/**
 * Generated lockfiles. The manifests next to them state the dependencies, and the CI of a repo checks each lock, thus the
 * review diff gives a lockfile as one stat line. A lockfile can be larger than the whole change.
 */
const LOCKFILES = ["pixi.lock", "Cargo.lock", "bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "uv.lock", "poetry.lock", "go.sum"];

const defaultBase = (top: string) => git(top, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").out || "origin/main";

export type ReviewLane = { id?: string; ledger?: string; threatModel?: string };

/** The configured threat model of the repo that holds `cwd`, from `repos.json`. */
export const threatModelFor = (paths: Paths, cwd: string): string | undefined => {
  const top = git(cwd, "rev-parse", "--show-toplevel").out;
  if (!top) return undefined;
  const clone = readJson<{ clones: { repo: string; path: string }[] }>(join(paths.state, "clones.json"), { clones: [] }).clones.find(
    (c) => existsSync(c.path) && realpathSync(c.path) === realpathSync(top),
  );
  const repo = clone?.repo ?? basename(top);
  const text = readJson<Record<string, RepoConfig>>(join(paths.state, "repos.json"), {})[repo]?.threatModel?.trim();
  return text || undefined;
};

type ReviewFiles = { top: string; head: string; base: string; range: string; hasLedger: boolean; threatModel?: string };

/**
 * Writes the diff, the issue, and the findings ledger of the lane into `tmp/` of the clone, for a
 * reviewer that runs as its own process.
 */
const reviewFiles = (cwd: string, issue: string, base: string | undefined, lane: ReviewLane | undefined, opts: ReviewOpts): ReviewFiles => {
  const top = git(cwd, "rev-parse", "--show-toplevel").out;
  if (!top) throw new Error(`${cwd} is not in a git repository`);
  const head = git(top, "rev-parse", "HEAD").out;
  const from = base ?? defaultBase(top);
  const range = `${from}...${head}`;
  mkdirSync(join(top, "tmp"), { recursive: true });
  const diffFile = join(top, "tmp", "review.diff");
  // `--output` writes the diff to the file, thus no diff passes through the output buffer of a process, whatever its size.
  const diff = git(top, "diff", `--output=${diffFile}`, range, "--", ".", ...LOCKFILES.map((f) => `:(exclude,glob)**/${f}`));
  if (!diff.ok) throw new Error(`git diff ${range}: ${diff.err}`);
  const locks = git(top, "diff", "--stat=1000", range, "--", ...LOCKFILES.map((f) => `:(glob)**/${f}`));
  if (!locks.ok) throw new Error(`git diff --stat ${range}: ${locks.err}`);
  if (locks.out) appendFileSync(diffFile, `\n## Lockfiles (stat only, generated)\n\n${locks.out}\n`);
  const body = opts.run("gh", ["issue", "view", issue], top);
  if (!body.ok) throw new Error(`gh issue view ${issue}: ${body.err}`);
  // `--comments` prints the comments only, thus the body needs its own call.
  const comments = opts.run("gh", ["issue", "view", issue, "--comments"], top);
  writeFileSync(join(top, "tmp", "review-issue.md"), `${body.out}\n\n## Comments\n\n${comments.out || "(none)"}\n`);
  // Without the ledger, each run is a first review, and the reviewer raises a finding that the lane rejected again.
  // A clone serves many lanes, thus a run with no ledger removes the copy of an earlier lane.
  const ledger = join(top, "tmp", "review-findings.md");
  const hasLedger = lane?.ledger !== undefined && existsSync(lane.ledger);
  if (hasLedger && lane?.ledger) copyFileSync(lane.ledger, ledger);
  else rmSync(ledger, { force: true });
  const threatModel = lane?.threatModel?.trim() || undefined;
  return { top, head, base: from, range, hasLedger, threatModel };
};

const reviewTask = (first: string, files: ReviewFiles, prefix = ""): string =>
  [
    first,
    "",
    `- The issue is in ${prefix}tmp/review-issue.md.`,
    ...(files.threatModel
      ? [`- Threat model of the repo: ${files.threatModel} Obey these trust boundaries; do not flag trusted or internal inputs as untrusted.`]
      : []),
    ...(files.hasLedger
      ? [
          `- The findings ledger of the earlier rounds is in ${prefix}tmp/review-findings.md. For each finding with the disposition \`rejected\`, judge its reason: accept the rejection, or say why it is wrong. Do not raise a rejected finding again as a new finding. Number your new findings after the highest id in the ledger.`,
        ]
      : []),
    `- The diff is in ${prefix}tmp/review.diff (${files.range}). Each generated lockfile has only its stat line at the end. The working tree is checked out at that head SHA.`,
    `- Head SHA: ${files.head}`,
    "",
    "Give each finding in this format:",
    "",
    FINDING_FORMAT,
  ].join("\n");

const reviewEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, BELL_LABS_ROLE: "review" };
  delete env.BELL_LABS_ID;
  return env;
};

/**
 * Runs a read-only print review in agy from an empty scratch folder under `--sandbox` and
 * `toolPermission: "proceed-in-sandbox"`, granting `read_file` and denying `write_file` on `top`.
 */
const runAgyPrint = (top: string, body: string, task: string, rung: Rung, opts: ReviewOpts): Result => {
  const scratch = mkdtempSync(join(tmpdir(), "bell-labs-review-"));
  try {
    const settings = {
      trustedWorkspaces: [scratch, top],
      enableTerminalSandbox: true,
      toolPermission: "proceed-in-sandbox",
      artifactReviewPolicy: "always-proceed",
      permissions: {
        allow: [`read_file(${top})`],
        deny: [`write_file(${top})`],
      },
    };
    const args = ["-p", `${body}\n\n${task}\n\n${FINAL_ANSWER}`, "--model", rung.model, "--effort", rung.effort, "--sandbox", "--settings", JSON.stringify(settings)];
    return opts.run(opts.agy, args, scratch, undefined, reviewEnv(), opts.timeoutMs);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const runTheoFallback = (files: ReviewFiles, theo: string, issue: string, lane: ReviewLane | undefined, fallback: TheoFallback, opts: ReviewOpts): Result => {
  if (fallback.harness === "agy") {
    const intro = lane?.id
      ? `Do the security review of lane ${lane.id}, for the issue ${issue}. The repository under review is at ${files.top} (read-only).`
      : `Do the security review of the change for the issue ${issue}. The repository under review is at ${files.top} (read-only).`;
    return runAgyPrint(files.top, theo.trim(), reviewTask(intro, files, `${files.top}/`), fallback.rung, opts);
  }
  const intro = lane?.id
    ? `Do the security review of lane ${lane.id}, for the issue ${issue}.`
    : `Do the security review of the change for the issue ${issue}.`;
  const task = reviewTask(intro, files);
  if (fallback.harness === "claude") {
    const args = [
      "--print",
      "--model", fallback.rung.model,
      "--effort", fallback.rung.effort,
      "--append-system-prompt", theo,
      "--permission-mode", "auto",
      "--disallowedTools", "Bash", "Edit", "Write", "NotebookEdit", "Agent",
      "--no-session-persistence",
      "--output-format", "text",
    ];
    return opts.run(opts.claude ?? "claude", args, files.top, task, reviewEnv(), opts.timeoutMs);
  }
  const args = ["-p", "--model", fallback.rung.model, "--thinking", fallback.rung.effort, "--tools", "read,grep,find,ls", "--append-system-prompt", theo, task];
  return opts.run(opts.pi, args, files.top, undefined, undefined, opts.timeoutMs);
};

/**
 * Runs Theo on GLM through Pi. Pi gives Theo no shell and no network, thus the diff, the issue,
 * and the findings ledger of the lane go into files first. When Pi times out or fails and
 * `opts.theoFallback` is set, Theo runs read-only on that fallback harness and rung instead.
 * The report also goes to `tmp/review-theo.md`.
 */
export const reviewTheo = (cwd: string, issue: string, base?: string, lane?: ReviewLane, opts: ReviewOpts = DEFAULT_REVIEW_OPTS): { head: string; base: string; file: string; report: string; fallback?: string } => {
  const files = reviewFiles(cwd, issue, base, lane, opts);
  // The usage dashboard counts the Pi session of Theo toward the lane that the first line names.
  const task = reviewTask(lane?.id ? `Do the security review of lane ${lane.id}, for the issue ${issue}.` : `Do the security review of the change for the issue ${issue}.`, files);
  const theo = agentBody(readFileSync(join(CLAUDE_AGENTS, "theo-de-raadt.md"), "utf8"));
  const args = ["-p", "--model", opts.model, "--thinking", "high", "--tools", "read,grep,find,ls", "--append-system-prompt", theo, task];
  const r = opts.run(opts.pi, args, files.top, undefined, undefined, opts.timeoutMs);
  if (r.ok && r.out) {
    const file = join(files.top, "tmp", "review-theo.md");
    writeFileSync(file, `${r.out}\n`);
    return { head: files.head, base: files.base, file, report: r.out };
  }
  const primaryError = r.timedOut
    ? `pi ran for ${opts.timeoutMs / 1000} s, the time limit of a Theo run`
    : `pi failed (${r.err || "no output"})`;
  if (!opts.theoFallback) throw new Error(`${primaryError}. Give the same task to the theo-de-raadt agent`);
  const fb = opts.theoFallback;
  const label = `${fb.harness}:${rungName(fb.rung)}`;
  const second = runTheoFallback(files, theo, issue, lane, fb, opts);
  if (second.timedOut) throw new Error(`${primaryError}; fallback ${label} ran for ${opts.timeoutMs / 1000} s. Write needs-decision: with this error`);
  if (!second.ok || !second.out) throw new Error(`${primaryError}; fallback ${label} failed (${second.err || "no output"}). Write needs-decision: with this error`);
  const file = join(files.top, "tmp", "review-theo.md");
  writeFileSync(file, `${second.out}\n`);
  return { head: files.head, base: files.base, file, report: second.out, fallback: label };
};

/**
 * Runs Codex as a reviewer of correctness and security, read-only, on the same files as Theo. Codex is a
 * model family of its own, thus no Claude agent replaces a failed run. `-o` writes its last message, the report.
 */
export const reviewCodex = (cwd: string, issue: string, base?: string, lane?: ReviewLane, opts: ReviewOpts = DEFAULT_REVIEW_OPTS): { head: string; base: string; file: string; report: string } => {
  const files = reviewFiles(cwd, issue, base, lane, opts);
  const scope = "find each defect of correctness and of security.";
  const task = reviewTask(lane?.id ? `Do the review of lane ${lane.id}, for the issue ${issue}: ${scope}` : `Do the review of the change for the issue ${issue}: ${scope}`, files);
  const file = join(files.top, "tmp", "review-codex.md");
  rmSync(file, { force: true });
  const args = ["exec", "--sandbox", "read-only", "--ephemeral", "--color", "never", "-C", files.top, "-o", file, task];
  const r = opts.run(opts.codex, args, files.top, undefined, undefined, opts.timeoutMs);
  if (r.timedOut) throw new Error(`codex ran for ${opts.timeoutMs / 1000} s, the time limit of a review run. Write needs-decision: with this error`);
  if (!r.ok || !existsSync(file)) throw new Error(`codex failed (${r.err || "no report"}). Write needs-decision: with this error`);
  const report = readFileSync(file, "utf8").trim();
  return { head: files.head, base: files.base, file, report };
};

/** The reviewers of a lane that run as a print run on an agy lane: an agy subagent takes a model tier and no effort. */
export const AGENT_REVIEWERS = ["ken-thompson-review", "michael-stonebraker-review"];

/** agy print mode can stop at a plan and wait for an approval that nobody gives. */
const FINAL_ANSWER = "Give the complete result as your final answer. Do not write a plan file, and do not ask for approval.";

/**
 * Runs a reviewer agent of a lane in agy print mode, on the reviewer rung of the lane, on the same files as Theo.
 * To enforce a true OS-level read-only boundary over the clone, agy starts in an empty scratch folder with
 * `--sandbox` and `toolPermission: "proceed-in-sandbox"`, granting `read_file` and denying `write_file` on the
 * clone. The OS sandbox then rejects every write to the clone, whether through file tools or shell commands, and
 * `BELL_LABS_ROLE=review` makes `agy-hook` deny `BypassSandbox` while keeping the run off the lane's status line.
 * The report also goes to `tmp/review-<agent>.md`.
 */
export const reviewAgent = (cwd: string, agent: string, issue: string, base: string | undefined, lane: ReviewLane | undefined, rung: Rung, opts: ReviewOpts = DEFAULT_REVIEW_OPTS): { head: string; base: string; file: string; report: string } => {
  if (!AGENT_REVIEWERS.includes(agent)) throw new Error(`review agent takes ${AGENT_REVIEWERS.join(" or ")}, not ${agent}`);
  const files = reviewFiles(cwd, issue, base, lane, opts);
  const intro = lane?.id
    ? `Do the review of lane ${lane.id}, for the issue ${issue}. The repository under review is at ${files.top} (read-only).`
    : `Do the review of the change for the issue ${issue}. The repository under review is at ${files.top} (read-only).`;
  const task = reviewTask(intro, files, `${files.top}/`);
  const body = agentBody(readFileSync(join(CLAUDE_AGENTS, `${agent}.md`), "utf8")).trim();
  const r = runAgyPrint(files.top, body, task, rung, opts);
  if (r.timedOut) throw new Error(`agy ran for ${opts.timeoutMs / 1000} s, the time limit of a review run. Write needs-decision: with this error`);
  if (!r.ok || !r.out) throw new Error(`agy failed (${r.err || "no report"}). Write needs-decision: with this error`);
  const file = join(files.top, "tmp", `review-${agent}.md`);
  writeFileSync(file, `${r.out}\n`);
  return { head: files.head, base: files.base, file, report: r.out };
};

export type Verdict = { reviewer: string; verdict: string; sha: string };
export type Finding = { id: string; reviewer: string; severity: string; finding: string; disposition: string; reason: string };

const tableRows = (text: string, heading: string): string[][] => {
  const start = text.search(new RegExp(`^## ${heading}\\s*$`, "m"));
  if (start < 0) return [];
  const section = text.slice(start).split(/\n(?=## )/)[0];
  return section
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .slice(2)
    .map((line) => line.trim().slice(1, -1).split("|").map((cell) => cell.trim()));
};

/** Reads `lanes/<lane>/findings.md`: a `## Verdicts` table and a `## Findings` table (protocol template). */
export const parseLedger = (text: string): { verdicts: Verdict[]; findings: Finding[] } => ({
  verdicts: tableRows(text, "Verdicts").map(([reviewer = "", verdict = "", sha = ""]) => ({ reviewer, verdict, sha })),
  findings: tableRows(text, "Findings").map(([id = "", reviewer = "", severity = "", finding = "", disposition = "", reason = ""]) => ({
    id,
    reviewer,
    severity,
    finding,
    disposition,
    reason,
  })),
});

/**
 * The patch id of the own change of `commit`: its commits that `base` does not hold yet,
 * by patch. In a stack, the commits of the lane below count as held after that lane lands.
 *
 * The change leaves out `openspec/`. Ken archives the OpenSpec change after the last review
 * (ken-thompson.md), which moves the reviewed spec deltas into `openspec/specs/`. The cost:
 * an edit of a spec after the review lands without a review. A change of code never does.
 */
const ownChange = (clone: string, base: string, commit: string): string => {
  const own = git(clone, "cherry", base, commit)
    .out.split("\n")
    .filter((line) => line.startsWith("+ "))
    .map((line) => line.slice(2));
  if (own.length === 0) return "";
  const diff = git(clone, "diff", `${own[0]}^`, commit, "--", ".", ":(exclude)openspec/").out;
  return diff ? run("git", ["patch-id", "--stable"], clone, `${diff}\n`).out.split(" ")[0] : "";
};

/**
 * A verdict on `reviewed` still holds for `head` when it is the same commit, the same tree
 * (an autosquash), or the same own change on a newer base (a rebase without a conflict
 * edit, or a stack after the lane below landed).
 */
export const sameChange = (clone: string, base: string, reviewed: string, head: string): boolean => {
  const a = git(clone, "rev-parse", "--verify", `${reviewed}^{commit}`).out;
  const b = git(clone, "rev-parse", "--verify", `${head}^{commit}`).out;
  if (!a || !b) return false;
  if (a === b) return true;
  if (git(clone, "rev-parse", `${a}^{tree}`).out === git(clone, "rev-parse", `${b}^{tree}`).out) return true;
  const id = ownChange(clone, base, b);
  return id !== "" && ownChange(clone, base, a) === id;
};

export type FindingsCheck = { ok: boolean; head: string; reviewers: string[]; gaps: string[]; notes: string[] };

/**
 * The review part of the proof of a lane: each reviewer that the panel names gave `ok` on
 * the head (or on the same change), and each finding is fixed or rejected with a reason.
 */
export const checkFindings = (paths: Paths, lane: string, head?: string): FindingsCheck => {
  const gaps: string[] = [];
  const notes: string[] = [];
  const clone = list(paths).find((c) => c.lease?.lane === lane);
  if (!clone) return { ok: false, head: head ?? "", reviewers: [], gaps: [`no clone holds the lane ${lane}`], notes };
  const at = head ?? git(clone.path, "rev-parse", "HEAD").out;
  // The panel comes from the diff of the head, not from the branch that the clone has out.
  if (!git(clone.path, "rev-parse", "--verify", "--quiet", `${at}^{commit}`).ok) {
    return { ok: false, head: at, reviewers: [], gaps: [`the clone of ${lane} has no commit ${at}: steer the Ken to fetch it`], notes };
  }
  const reviewers = panel(paths, clone.path, at).reviewers;
  const file = join(paths.state, "lanes", lane, "findings.md");
  if (!existsSync(file)) return { ok: false, head: at, reviewers, gaps: [`no findings ledger at ${file}`], notes };
  const ledger = parseLedger(readFileSync(file, "utf8"));
  const base = defaultBase(clone.path);

  for (const reviewer of reviewers) {
    const row = ledger.verdicts.find((v) => v.reviewer === reviewer);
    if (!row) gaps.push(`${reviewer} has no verdict`);
    else if (row.verdict === "ok") {
      if (!sameChange(clone.path, base, row.sha, at)) gaps.push(`the ok of ${reviewer} is on ${row.sha}, a different change than ${at}: get a review of the difference`);
    } else if (row.verdict === "waived" || row.verdict.startsWith("waived:")) {
      const reason = row.verdict.startsWith("waived:") ? row.verdict.slice("waived:".length).trim() : "";
      if (!reason) gaps.push(`${reviewer} is waived without a reason`);
      else if (!sameChange(clone.path, base, row.sha, at)) gaps.push(`the waiver of ${reviewer} is on ${row.sha}, a different change than ${at}: get a review of the difference`);
      else notes.push(`${reviewer} is waived (${reason}): a landing trigger`);
    } else gaps.push(`${reviewer} gave "${row.verdict}": fix the named findings, then get a recheck`);
  }
  for (const f of ledger.findings) {
    if (f.disposition === "fixed") continue;
    if (f.disposition === "rejected") {
      if (!f.reason) gaps.push(`${f.id} is rejected without a reason`);
      else if (f.reviewer === "theo-de-raadt") notes.push(`${f.id} is a rejected Theo finding: a landing trigger`);
      continue;
    }
    gaps.push(`${f.id} has no disposition ("${f.disposition}"): fix it, or reject it with a reason`);
  }
  return { ok: gaps.length === 0, head: at, reviewers, gaps, notes };
};
