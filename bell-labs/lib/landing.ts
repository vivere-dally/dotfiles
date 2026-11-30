import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { list, release } from "./clones.ts";
import { checkFindings } from "./review.ts";
import { registeredSessions, teardown } from "./sessions.ts";
import { run, type Paths, type Result } from "./state.ts";

export type LandOpts = { run: (cmd: string, args: string[], cwd?: string, input?: string) => Result; dryRun: boolean };
export const DEFAULT_LAND_OPTS: LandOpts = { run, dryRun: false };

type PrView = { url: string; state: string; isDraft: boolean; headRefOid: string; baseRefName: string; mergeStateStatus: string };
export type Landed = { pr: string; head: string; merged: boolean; gaps: string[]; notes: string[] };

const gh = (opts: LandOpts, args: string[]): string => {
  const r = opts.run("gh", args);
  if (!r.ok) throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.err || r.out}`);
  return r.out;
};

const view = (opts: LandOpts, pr: string): PrView =>
  // gh is the only writer of this JSON, and the --json list names each field of the type.
  JSON.parse(gh(opts, ["pr", "view", pr, "--json", "url,state,isDraft,headRefOid,baseRefName,mergeStateStatus"])) as PrView;

const MERGE_STATE: Record<string, string | undefined> = {
  CLEAN: undefined,
  HAS_HOOKS: undefined,
  BEHIND: "the branch is behind its base: steer the Ken to rebase on a fresh default branch, push with a lease, and give you the new head SHA",
  DIRTY: "the branch has conflicts with its base: steer the Ken to rebase and resolve them",
  BLOCKED: "GitHub blocks the merge: an approval or a required check is missing",
  UNSTABLE: "a check that is not required fails",
  UNKNOWN: "GitHub has not computed the merge state yet: run the command again",
};

/** The gaps of the pull request itself: its state, its base, its merge state, and its checks on the head. */
const prGaps = (opts: LandOpts, pr: PrView): string[] => {
  // The merge state and the checks of a closed or merged PR say nothing.
  if (pr.state !== "OPEN") return [`the PR is ${pr.state.toLowerCase()}`];
  const gaps: string[] = [];
  if (pr.isDraft) gaps.push("the PR is a draft");
  const repo = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url)?.[1];
  const defaultBranch = repo ? gh(opts, ["repo", "view", repo, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]) : "";
  if (pr.baseRefName !== defaultBranch) gaps.push(`the base is ${pr.baseRefName}, not ${defaultBranch}: land the PR below it first`);
  // A state that GitHub does not document, or none at all, must not pass as clean.
  const state = pr.mergeStateStatus in MERGE_STATE ? MERGE_STATE[pr.mergeStateStatus] : `GitHub gives no known merge state ("${pr.mergeStateStatus}")`;
  if (state) gaps.push(state);
  // `gh pr checks` exits with a code that is not 0 while a check fails or waits, and still prints the JSON.
  const checks = JSON.parse(opts.run("gh", ["pr", "checks", pr.url, "--json", "name,bucket"]).out || "[]") as { name: string; bucket: string }[];
  if (checks.length === 0) gaps.push("no check ran on the head");
  for (const c of checks) if (c.bucket !== "pass" && c.bucket !== "skipping") gaps.push(`the check ${c.name} is ${c.bucket}`);
  return gaps;
};

const merge = (opts: LandOpts, pr: PrView): void => {
  gh(opts, ["pr", "merge", pr.url, "--rebase", "--delete-branch", "--match-head-commit", pr.headRefOid]);
  const after = view(opts, pr.url);
  if (after.state !== "MERGED") throw new Error(`the merge of ${pr.url} reported no error, but the PR is ${after.state}`);
};

/** Each hex word of 7 or more characters in a `Verified by` line names a SHA. */
const verifiedFor = (report: string, head: string): boolean =>
  report
    .split("\n")
    .filter((line) => line.startsWith("Verified by "))
    .some((line) => (line.match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((sha) => head.startsWith(sha)));

/**
 * The mechanical part of a landing (landing.md): the PR, its checks, the `Verified by`
 * line, and the findings ledger must all hold on the head SHA. Then it merges that SHA
 * only, reads the result back, writes `done:`, and frees the session and the clone.
 */
export const land = (paths: Paths, lane: string, opts: LandOpts = DEFAULT_LAND_OPTS): Landed => {
  const laneDir = join(paths.state, "lanes", lane);
  const status = existsSync(join(laneDir, "status")) ? readFileSync(join(laneDir, "status"), "utf8").trim() : "";
  const url = /^waiting-merge: (\S+)/.exec(status)?.[1];
  if (!url) throw new Error(`the status of ${lane} is "${status}", not waiting-merge: <PR URL>`);
  const pr = view(opts, url);
  const gaps = prGaps(opts, pr);
  const report = existsSync(join(laneDir, "report.md")) ? readFileSync(join(laneDir, "report.md"), "utf8") : "";
  if (!verifiedFor(report, pr.headRefOid)) gaps.push(`the report has no Verified by line for ${pr.headRefOid}: steer the Ken to write waiting-verify: again`);
  const findings = checkFindings(paths, lane, pr.headRefOid);
  gaps.push(...findings.gaps);
  const result: Landed = { pr: url, head: pr.headRefOid, merged: false, gaps, notes: findings.notes };
  if (gaps.length || opts.dryRun) return result;

  merge(opts, pr);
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
  const gaps = prGaps(opts, pr);
  if (gaps.length || opts.dryRun) return { pr: pr.url, head: pr.headRefOid, merged: false, gaps, notes: [] };
  merge(opts, pr);
  return { pr: pr.url, head: pr.headRefOid, merged: true, gaps, notes: [`watch the CI of ${pr.baseRefName}: gh run list --branch ${pr.baseRefName} --limit 3`] };
};

/** Opens the revert PR of a merged PR. It lands with `landPr` when its checks pass. */
export const revert = (pr: string, opts: LandOpts = DEFAULT_LAND_OPTS): { revertPr: string } => {
  const out = gh(opts, ["pr", "revert", pr]);
  const url = /https:\/\/github\.com\/\S+\/pull\/\d+/.exec(out)?.[0];
  if (!url) throw new Error(`gh pr revert printed no PR URL: ${out}`);
  return { revertPr: url };
};
