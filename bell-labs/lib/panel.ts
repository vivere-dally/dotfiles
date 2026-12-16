import { existsSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { git, readJson, type Paths } from "./state.ts";

/** Paths that hold database work, unless `repos.json` gives `dbPaths` (regular expressions) for the repo. */
export const DEFAULT_DB_PATHS = ["(^|/)(migrations?|sql|schema|db)/", "\\.sql$", "(^|/)schema\\.[a-z]+$"];

export type Panel = { reviewers: string[]; databaseFiles: string[]; base: string };

export type PanelOpts = { hasCodex: () => boolean };
export const DEFAULT_PANEL_OPTS: PanelOpts = { hasCodex: () => Bun.which("codex") !== null };

/**
 * The reviewers of a change, from its diff against the default branch: of `head`, or of the
 * branch in `cwd`. The builder does not choose them. Codex reviews each change on a machine
 * that has the codex CLI.
 */
export const panel = (paths: Paths, cwd: string, head = "HEAD", opts: PanelOpts = DEFAULT_PANEL_OPTS): Panel => {
  const top = git(cwd, "rev-parse", "--show-toplevel").out;
  if (!top) throw new Error(`${cwd} is not in a git repository`);
  const branch = git(top, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").out || "origin/main";
  const diff = git(top, "diff", "--name-only", `${branch}...${head}`);
  if (!diff.ok) throw new Error(`git diff ${branch}...${head}: ${diff.err}`);
  const files = diff.out.split("\n").filter(Boolean);
  // git gives the real path, and the registry keeps the path as it was given (macOS links /var to /private/var).
  const clone = readJson<{ clones: { repo: string; path: string }[] }>(join(paths.state, "clones.json"), { clones: [] }).clones.find(
    (c) => existsSync(c.path) && realpathSync(c.path) === realpathSync(top),
  );
  const repo = clone?.repo ?? basename(top);
  const config = readJson<Record<string, { dbPaths?: string[] }>>(join(paths.state, "repos.json"), {})[repo] ?? {};
  const patterns = (config.dbPaths ?? DEFAULT_DB_PATHS).map((p) => new RegExp(p));
  const databaseFiles = files.filter((f) => patterns.some((p) => p.test(f)));
  return {
    base: branch,
    databaseFiles,
    reviewers: ["ken-thompson-review", "theo-de-raadt", ...(opts.hasCodex() ? ["codex"] : []), ...(databaseFiles.length ? ["michael-stonebraker-review"] : [])],
  };
};
