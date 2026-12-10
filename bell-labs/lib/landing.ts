import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { list, type RepoConfig, release } from "./clones.ts";
import { checkFindings } from "./review.ts";
import { registeredSessions, teardown } from "./sessions.ts";
import { readJson, run, type Paths, type Result } from "./state.ts";

export type LandOpts = { run: (cmd: string, args: string[], cwd?: string, input?: string) => Result; dryRun: boolean };
export const DEFAULT_LAND_OPTS: LandOpts = { run, dryRun: false };

type PrView = { url: string; state: string; isDraft: boolean; headRefOid: string; headRefName: string; baseRefName: string; mergeStateStatus: string; reviewDecision: string | null };
export type Landed = { pr: string; head: string; merged: boolean; gaps: string[]; notes: string[] };
/** `gaps` need the Ken. `waits` close without the Ken: the approval of a person, a check that runs. */
export type Verified = { pr: string; head: string; verified: boolean; gaps: string[]; waits: string[]; notes: string[] };

const gh = (opts: LandOpts, args: string[]): string => {
  const r = opts.run("gh", args);
  if (!r.ok) throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.err || r.out}`);
  return r.out;
};

const view = (opts: LandOpts, pr: string): PrView =>
  // gh is the only writer of this JSON, and the --json list names each field of the type.
  JSON.parse(gh(opts, ["pr", "view", pr, "--json", "url,state,isDraft,headRefOid,headRefName,baseRefName,mergeStateStatus,reviewDecision"])) as PrView;

const MERGE_STATE: Record<string, string | undefined> = {
  CLEAN: undefined,
  HAS_HOOKS: undefined,
  BEHIND: "the branch is behind its base: steer the Ken to rebase on a fresh default branch, push with a lease, and give you the new head SHA",
  DIRTY: "the branch has conflicts with its base: steer the Ken to rebase and resolve them",
  BLOCKED: "GitHub blocks the merge: an approval or a required check is missing",
  UNSTABLE: "a check that is not required fails",
  UNKNOWN: "GitHub has not computed the merge state yet: run the command again",
};

/** `approval`: a person must approve the PR before Bell Labs merges it (`mergePolicy` in `repos.json`). */
type MergePolicy = "self" | "approval";

/**
 * The gaps of the pull request itself: its state, its base, its merge state, its approval,
 * and its checks on the head.
 */
const APPROVAL_WAIT = "the PR waits for the approval of a person";
const NO_POLICY_WAIT = "repos.json gives no mergePolicy for";
const waitsForPerson = (wait: string): boolean => wait === APPROVAL_WAIT || wait.startsWith(NO_POLICY_WAIT);

/**
 * The check runs of the head SHA, in the buckets of `gh pr checks`. A `workflow_dispatch` run is not in the status rollup of
 * the PR, thus `gh pr checks` does not show it. The API keeps only the latest run of each check name.
 */
const headCheckRuns = (opts: LandOpts, repo: string, sha: string): { name: string; bucket: string }[] =>
  gh(opts, ["api", "--paginate", "--jq", ".check_runs[] | {name, status, conclusion}", `repos/${repo}/commits/${sha}/check-runs?per_page=100`])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      // gh prints one object for each check run, with the fields that the jq filter selects.
      const run = JSON.parse(line) as { name: string; status: string; conclusion: string | null };
      const bucket = run.status !== "completed" ? "pending" : run.conclusion === "success" || run.conclusion === "neutral" ? "pass" : run.conclusion === "skipped" ? "skipping" : "fail";
      return { name: run.name, bucket };
    });

const prGaps = (opts: LandOpts, pr: PrView, policy: MergePolicy): { gaps: string[]; waits: string[] } => {
  // The merge state and the checks of a closed or merged PR say nothing.
  if (pr.state !== "OPEN") return { gaps: [`the PR is ${pr.state.toLowerCase()}`], waits: [] };
  const gaps: string[] = [];
  const waits: string[] = [];
  if (pr.isDraft) gaps.push("the PR is a draft");
  const repo = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url)?.[1];
  const defaultBranch = repo ? gh(opts, ["repo", "view", repo, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]) : "";
  if (pr.baseRefName !== defaultBranch) gaps.push(`the base is ${pr.baseRefName}, not ${defaultBranch}: land the PR below it first`);
  const unapproved = policy === "approval" && pr.reviewDecision !== "APPROVED";
  if (unapproved) waits.push(APPROVAL_WAIT);
  // A state that GitHub does not document, or none at all, must not pass as clean. Before
  // an approval, GitHub blocks the merge for that reason.
  const state = pr.mergeStateStatus in MERGE_STATE ? MERGE_STATE[pr.mergeStateStatus] : `GitHub gives no known merge state ("${pr.mergeStateStatus}")`;
  if (pr.mergeStateStatus === "UNKNOWN") waits.push(MERGE_STATE.UNKNOWN ?? "");
  else if (state && !(unapproved && pr.mergeStateStatus === "BLOCKED")) gaps.push(state);
  // `gh pr checks` exits with a code that is not 0 while a check fails or waits, and still prints the JSON.
  const listed = JSON.parse(opts.run("gh", ["pr", "checks", pr.url, "--json", "name,bucket"]).out || "[]") as { name: string; bucket: string }[];
  const all = [...listed, ...(repo ? headCheckRuns(opts, repo, pr.headRefOid) : [])];
  const checks = all.filter((c, i) => all.findIndex((d) => d.name === c.name && d.bucket === c.bucket) === i);
  if (checks.length === 0) gaps.push("no check ran on the head");
  for (const c of checks) {
    if (c.bucket === "pending") waits.push(`the check ${c.name} is pending`);
    else if (c.bucket !== "pass" && c.bucket !== "skipping") gaps.push(`the check ${c.name} is ${c.bucket}`);
  }
  return { gaps, waits };
};

/**
 * Moves each open PR whose base is the head branch of `pr` to the base of `pr`. `--delete-branch` deletes that
 * branch at the merge, and GitHub then closes each PR that targets it: a closed PR whose base is gone cannot open again.
 */
const moveStackAbove = (opts: LandOpts, pr: PrView): string[] => {
  const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url)?.[1];
  if (!repo) throw new Error(`${pr.url} is not the URL of a GitHub pull request`);
  // The list comes from gh, thus each item has the url field that `--json url` asks for.
  const above = JSON.parse(gh(opts, ["pr", "list", "--repo", repo, "--base", pr.headRefName, "--state", "open", "--json", "url"])) as { url: string }[];
  return above.map(({ url }) => {
    gh(opts, ["pr", "edit", url, "--base", pr.baseRefName]);
    return `moved ${url} to ${pr.baseRefName}: steer its lane to rebase on a fresh origin/${pr.baseRefName}`;
  });
};

const merge = (opts: LandOpts, pr: PrView): string[] => {
  const notes = moveStackAbove(opts, pr);
  gh(opts, ["pr", "merge", pr.url, "--rebase", "--delete-branch", "--match-head-commit", pr.headRefOid]);
  const after = view(opts, pr.url);
  if (after.state !== "MERGED") throw new Error(`the merge of ${pr.url} reported no error, but the PR is ${after.state}`);
  return notes;
};

/**
 * The proof of a lane whose status is `<kind>: <PR URL>`: the PR, its approval where the
 * merge policy of the repo needs one, its checks, and the findings ledger, all on the head SHA.
 */
const proof = (paths: Paths, lane: string, kinds: string[], opts: LandOpts): { url: string; pr: PrView; gaps: string[]; waits: string[]; notes: string[] } => {
  const file = join(paths.state, "lanes", lane, "status");
  const status = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  const url = new RegExp(`^(?:${kinds.join("|")}): (\\S+)`).exec(status)?.[1];
  if (!url) throw new Error(`the status of ${lane} is "${status}", not ${kinds.map((k) => `${k}:`).join(" or ")} <PR URL>`);
  const repo = list(paths).find((c) => c.lease?.lane === lane)?.repo ?? "";
  const configured = readJson<Record<string, RepoConfig>>(join(paths.state, "repos.json"), {})[repo]?.mergePolicy;
  const pr = view(opts, url);
  const { gaps, waits } = prGaps(opts, pr, configured ?? "approval");
  // A repo with no policy waits for a person, thus no PR merges by an omission.
  if (!configured) waits.push(`${NO_POLICY_WAIT} ${repo || lane}: Linus must set it, and until then the PR waits for an approval`);
  const findings = checkFindings(paths, lane, pr.headRefOid);
  return { url, pr, gaps: [...gaps, ...findings.gaps], waits, notes: findings.notes };
};

/**
 * Checks the proof of a lane that waits for it (`waiting-verify:` or `waiting-approval:`). A proof that holds
 * writes `waiting-merge:`, and a proof that waits only for a person writes `waiting-approval:`: each wakes Linus.
 * A gap or a check that runs gives the lane back `waiting-verify:`, and a gap goes back to the Ken.
 */
export const verify = (paths: Paths, lane: string, opts: LandOpts = DEFAULT_LAND_OPTS): Verified => {
  const { url, pr, gaps, waits, notes } = proof(paths, lane, ["waiting-verify", "waiting-approval"], opts);
  const verified = gaps.length === 0 && waits.length === 0;
  const kind = verified ? "waiting-merge" : gaps.length === 0 && waits.every(waitsForPerson) ? "waiting-approval" : "waiting-verify";
  const file = join(paths.state, "lanes", lane, "status");
  // The watcher of a Dijkstra verifies a proof again when its status file changes, thus the same line is not written again.
  if (readFileSync(file, "utf8") !== `${kind}: ${url}\n`) writeFileSync(file, `${kind}: ${url}\n`);
  return { pr: url, head: pr.headRefOid, verified, gaps, waits, notes };
};

/**
 * The mechanical part of a landing (landing.md): the proof must hold on the head SHA again,
 * because the PR can change after `verify`. Then it merges that SHA only, reads the result
 * back, writes `done:`, and frees the session and the clone.
 */
export const land = (paths: Paths, lane: string, opts: LandOpts = DEFAULT_LAND_OPTS): Landed => {
  const laneDir = join(paths.state, "lanes", lane);
  const { url, pr, gaps, waits, notes } = proof(paths, lane, ["waiting-merge"], opts);
  const result: Landed = { pr: url, head: pr.headRefOid, merged: false, gaps: [...gaps, ...waits], notes };
  if (result.gaps.length || opts.dryRun) return result;

  result.notes.push(...merge(opts, pr));
  writeFileSync(join(laneDir, "status"), `done: ${url} merged\n`);
  if (registeredSessions(paths).some((s) => s.id === lane)) teardown(paths, lane);
  const clone = list(paths).find((c) => c.lease?.lane === lane);
  try {
    if (clone) release(paths, clone.name, lane);
  } catch (error) {
    result.notes.push(error instanceof Error ? error.message : String(error));
  }
  result.notes.push(`watch the CI of ${pr.baseRefName}: gh run list --branch ${pr.baseRefName} --limit 3`);
  return { ...result, merged: true };
};

/** Lands a PR that belongs to no lane, for example a revert: its state, its base, and its checks on the head. */
export const landPr = (url: string, opts: LandOpts = DEFAULT_LAND_OPTS): Landed => {
  const pr = view(opts, url);
  // A PR of no lane has no repo in repos.json. GitHub blocks it when its ruleset needs an approval.
  const { gaps: own, waits } = prGaps(opts, pr, "self");
  const gaps = [...own, ...waits];
  if (gaps.length || opts.dryRun) return { pr: pr.url, head: pr.headRefOid, merged: false, gaps, notes: [] };
  const moved = merge(opts, pr);
  return { pr: pr.url, head: pr.headRefOid, merged: true, gaps, notes: [...moved, `watch the CI of ${pr.baseRefName}: gh run list --branch ${pr.baseRefName} --limit 3`] };
};

/** Opens the revert PR of a merged PR. It lands with `landPr` when its checks pass. */
export const revert = (pr: string, opts: LandOpts = DEFAULT_LAND_OPTS): { revertPr: string } => {
  const out = gh(opts, ["pr", "revert", pr]);
  const url = /https:\/\/github\.com\/\S+\/pull\/\d+/.exec(out)?.[0];
  if (!url) throw new Error(`gh pr revert printed no PR URL: ${out}`);
  return { revertPr: url };
};
