import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { linkMemory, sharedMemoryDir } from "./memory.ts";
import { excludeLocally, git, readJson, run, update, writeFileAtomic, writeJson, type Paths, type Result } from "./state.ts";

export const STARKS = ["eddard", "catelyn", "robb", "sansa", "arya", "bran", "rickon", "benjen", "lyanna", "brandon", "rickard", "cregan"];

type Lease = { lane: string; since: string };
export type Clone = { name: string; repo: string; path: string; lease: Lease | null };
type CloneRegistry = { clones: Clone[] };
type SlotRegistry = { slots: Record<string, number> };

/** What `repos.json` in the state folder says about one repo. Linus keeps it current. */
export type EnvFile = {
  /** The file that the clone gets a copy of when it has none. Default: the same path in the base clone. */
  base?: string;
  /** Keys to set. `{port:N}` becomes N + 100 × slot, `{clone}` the clone name, `{slot}` the slot number, `{path}` the path of the clone. */
  slotEnv?: Record<string, string>;
};

export type RepoConfig = {
  /** The env files of a clone, by their path in the clone. Default: `.env` alone. A monorepo gives one for each package. */
  envFiles?: Record<string, EnvFile>;
  /** A command that installs the dependencies, run in the clone. */
  setup?: string;
  /** Claude Code deny rules for this repo, for example a reset recipe that reaches outside the slot. */
  deny?: string[];
  /** `approval`: a person must approve each PR before Bell Labs merges it. With no value, a PR waits for an approval. */
  mergePolicy?: "self" | "approval";
};

export type CloneOpts = { docker: (args: string[]) => Result; gh: (args: string[]) => Result; trimCargo: (target: string) => Result };
export const DEFAULT_CLONE_OPTS: CloneOpts = {
  docker: (args) => run("docker", args),
  gh: (args) => run("gh", args),
  trimCargo: (target) => run("cargo-trim", [target]),
};

const registryFile = (paths: Paths) => join(paths.state, "clones.json");
const slotsFile = (paths: Paths) => join(paths.machine, "slots.json");
const repoConfig = (paths: Paths, repo: string): RepoConfig => {
  const config = readJson<Record<string, RepoConfig & { slotEnv?: unknown; baseEnv?: unknown }>>(join(paths.state, "repos.json"), {})[repo] ?? {};
  if ("slotEnv" in config || "baseEnv" in config) {
    throw new Error(`repos.json gives slotEnv or baseEnv for ${repo}. Move them into envFiles: { ".env": { "slotEnv": ..., "base": ... } }`);
  }
  for (const file of Object.keys(config.envFiles ?? {})) {
    if (isAbsolute(file) || normalize(file).split(sep)[0] === "..") {
      throw new Error(`repos.json gives the env file ${file} for ${repo}, which is not a path inside the clone`);
    }
  }
  return config;
};

const defaultBranch = (path: string): string =>
  git(path, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").out.replace(/^origin\//, "") || "main";

/**
 * Local branches with work that exists nowhere else. A rebase merge gives the lane
 * commits new hashes on the default branch, so a commit counts as saved when
 * `git cherry` finds an equivalent patch there.
 */
const unsavedBranches = (path: string): { unsaved: string[]; merged: string[] } => {
  const base = `origin/${defaultBranch(path)}`;
  const unsaved: string[] = [];
  const merged: string[] = [];
  for (const branch of git(path, "for-each-ref", "--format=%(refname:short)", "refs/heads").out.split("\n").filter(Boolean)) {
    if (!git(path, "log", branch, "--not", "--remotes", "--oneline").out) continue;
    const cherry = git(path, "cherry", base, branch).out.split("\n").filter(Boolean);
    (cherry.some((line) => line.startsWith("+")) ? unsaved : merged).push(branch);
  }
  return { unsaved, merged };
};

/** The reason that a clone cannot take a new lane, or `undefined` when it can. */
export const whyNotFree = (path: string): string | undefined => {
  if (!existsSync(path)) return "the folder does not exist";
  const status = git(path, "status", "--porcelain");
  if (!status.ok) return `git status failed: ${status.err}`;
  if (status.out) return "it has uncommitted changes";
  const fetched = git(path, "fetch", "--prune", "--quiet", "origin");
  if (!fetched.ok) return `git fetch failed: ${fetched.err}`;
  const { unsaved } = unsavedBranches(path);
  return unsaved.length ? `branch ${unsaved.join(", ")} has commits that no remote has` : undefined;
};

const nextName = (paths: Paths, repo: string, taken: Set<string>): string => {
  for (let round = 1; ; round++) {
    for (const stark of STARKS) {
      const name = `${repo}-${stark}-stark${round === 1 ? "" : `-${round}`}`;
      if (!taken.has(name) && !existsSync(join(paths.home, name))) return name;
    }
  }
};

export const slotOf = (paths: Paths, path: string): number =>
  update<SlotRegistry>(slotsFile(paths), { slots: {} }, (reg) => {
    if (reg.slots[path] !== undefined) return;
    const used = new Set(Object.values(reg.slots));
    let slot = 1;
    while (used.has(slot)) slot++;
    reg.slots[path] = slot;
  }).slots[path];

export const renderSlotEnv = (template: Record<string, string>, clone: string, slot: number, path: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(template).map(([key, value]) => [
      key,
      value
        .replace(/\{port:(\d+)\}/g, (_, base: string) => String(Number(base) + 100 * slot))
        .replace(/\{clone\}/g, clone)
        .replace(/\{slot\}/g, String(slot))
        .replace(/\{path\}/g, path),
    ]),
  );

/** Sets each key in an env file. Each other line stays as it was, byte for byte. */
export const setEnvKeys = (file: string, keys: Record<string, string>): void => {
  const existed = existsSync(file);
  const lines = existed ? readFileSync(file, "utf8").split("\n") : [""];
  for (const [key, value] of Object.entries(keys)) {
    const line = `${key}=${value}`;
    const at = lines.findIndex((l) => l.startsWith(`${key}=`) || l.startsWith(`export ${key}=`));
    if (at >= 0) lines[at] = line;
    else if (lines[lines.length - 1] === "") lines.splice(lines.length - 1, 0, line);
    else lines.push(line);
  }
  writeFileAtomic(file, lines.join("\n"), existed ? statSync(file).mode : 0o600);
};

/** Removes the containers and volumes of the compose project of one slot, by the compose label, so no other project can match. */
export const resetSlot = (project: string, opts: Pick<CloneOpts, "docker"> = DEFAULT_CLONE_OPTS): string[] => {
  const label = `label=com.docker.compose.project=${project}`;
  const containers = opts.docker(["ps", "-aq", "--filter", label]);
  if (!containers.ok) return [`docker is not available, the slot of ${project} was not reset: ${containers.err}`];
  const warnings: string[] = [];
  const ids = containers.out.split("\n").filter(Boolean);
  if (ids.length) {
    const removed = opts.docker(["rm", "-f", ...ids]);
    if (!removed.ok) warnings.push(`docker rm failed: ${removed.err}`);
  }
  const volumes = opts.docker(["volume", "ls", "-q", "--filter", label]).out.split("\n").filter(Boolean);
  if (volumes.length) {
    const removed = opts.docker(["volume", "rm", ...volumes]);
    if (!removed.ok) warnings.push(`docker volume rm failed: ${removed.err}`);
  }
  // A test container that its reaper removed leaves an anonymous volume with no label of the slot, thus no
  // filter finds the volume of this slot. The prune removes only anonymous volumes that no container uses.
  const pruned = opts.docker(["volume", "prune", "-f"]);
  if (!pruned.ok) warnings.push(`docker volume prune failed: ${pruned.err}`);
  return warnings;
};

type BranchRule = { type: string; ruleset_id: number; ruleset_source: string; ruleset_source_type: string };

/**
 * Why GitHub does not stop a direct push of this user to `branch`, or `undefined` when it does.
 * The deny rules of `session.json` see only the plain forms of a command, thus the guarantee
 * is a server rule: a ruleset that requires a pull request (or blocks each update) with no
 * bypass for the user, or a classic protection that requires reviews and holds for admins.
 */
export const openPushReason = (origin: string, branch: string, gh: CloneOpts["gh"]): string | undefined => {
  const slug = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(origin)?.[1];
  if (!slug) return `${origin} is not on GitHub: no server rule stops a push to ${branch}`;
  const rules = gh(["api", `repos/${slug}/rules/branches/${branch}`]);
  // gh is the only writer of this JSON, the rules of the branch that GitHub documents.
  const blocking = rules.ok ? (JSON.parse(rules.out || "[]") as BranchRule[]).filter((r) => r.type === "pull_request" || r.type === "update") : [];
  for (const r of new Map(blocking.map((r) => [r.ruleset_id, r])).values()) {
    const path = r.ruleset_source_type === "Organization" ? `orgs/${r.ruleset_source}/rulesets/${r.ruleset_id}` : `repos/${slug}/rulesets/${r.ruleset_id}`;
    if (gh(["api", path, "--jq", ".current_user_can_bypass"]).out === "never") return undefined;
  }
  const classic = gh(["api", `repos/${slug}/branches/${branch}/protection`, "--jq", "(.required_pull_request_reviews != null) and .enforce_admins.enabled"]);
  if (classic.out === "true") return undefined;
  return `GitHub does not stop a direct push to ${branch} of ${slug}: only the deny rules of session.json do. Ask the user for a ruleset that requires a pull request, with no bypass`;
};

/** Adds deny rules to the local Claude Code settings of a clone. Rules that are there stay. */
export const addDenyRules = (clonePath: string, rules: string[]): void => {
  const file = join(clonePath, ".claude", "settings.local.json");
  const settings = readJson<{ permissions?: { deny?: string[] } }>(file, {});
  const deny = new Set([...(settings.permissions?.deny ?? []), ...rules]);
  settings.permissions = { ...settings.permissions, deny: [...deny] };
  writeJson(file, settings);
};

export type Acquired = { clone: string; path: string; slot: number; branch: string; created: boolean; skipped: string[]; warnings: string[] };

/** Keeps the work of an interrupted lane in a stash, so the clone can take a new lane and nothing is lost. */
const saveLeftovers = (clone: Clone): string[] => {
  const notes: string[] = [];
  if (git(clone.path, "status", "--porcelain").out) {
    const label = `bell-labs leftover of an interrupted lane, ${new Date().toISOString()}`;
    const stashed = git(clone.path, "stash", "push", "--include-untracked", "--message", label);
    if (!stashed.ok) throw new Error(`${clone.name} has leftover work that git stash cannot save: ${stashed.err}`);
    notes.push(`${clone.name} had uncommitted leftover work. It is in the stash "${label}"`);
  }
  const { unsaved } = unsavedBranches(clone.path);
  if (unsaved.length) notes.push(`${clone.name} keeps local branch ${unsaved.join(", ")} with commits that no remote has`);
  return notes;
};

const prepare = (paths: Paths, clone: Clone, opts: CloneOpts): { slot: number; branch: string; warnings: string[] } => {
  const { path, repo, name } = clone;
  const config = repoConfig(paths, repo);
  const envFiles = Object.entries(config.envFiles ?? { ".env": {} }).map(([file, env]) => ({
    file,
    target: join(path, file),
    base: env.base ?? join(paths.home, repo, file),
    slotEnv: env.slotEnv ?? {},
  }));
  const warnings: string[] = [];
  if (envFiles.every((env) => Object.keys(env.slotEnv).length === 0)) {
    warnings.push(`repos.json has no slot keys for ${repo}. Find out if two stacks of ${repo} can run at the same time, and talk to the user about the changes`);
  }
  for (const env of envFiles) {
    if (existsSync(env.base) && !git(path, "check-ignore", "-q", env.file).ok) {
      warnings.push(`${repo} does not ignore ${env.file} in git, thus a broad git add can stage it. Tell the user`);
    }
  }

  rmSync(join(path, "tmp"), { recursive: true, force: true });
  // The review files go into tmp/. A repo that does not ignore it would keep the clone from a release.
  excludeLocally(path, "tmp/", "/tmp/");
  const fetched = git(path, "fetch", "--prune", "--quiet", "origin");
  if (!fetched.ok) throw new Error(`git fetch failed in ${name}: ${fetched.err}`);
  const branch = defaultBranch(path);
  const switched = git(path, "switch", "--quiet", branch);
  if (!switched.ok) throw new Error(`git switch ${branch} failed in ${name}: ${switched.err}`);
  const merged = git(path, "merge", "--ff-only", "--quiet", `origin/${branch}`);
  if (!merged.ok) throw new Error(`${name}: ${branch} cannot fast-forward to origin/${branch}: ${merged.err}`);
  const { merged: rebased } = unsavedBranches(path);
  for (const local of git(path, "for-each-ref", "--format=%(refname:short)", "refs/heads").out.split("\n").filter(Boolean)) {
    if (local === branch) continue;
    const onDefault = git(path, "merge-base", "--is-ancestor", local, `origin/${branch}`).ok;
    const onRemote = git(path, "show-ref", "--verify", "--quiet", `refs/remotes/origin/${local}`).ok;
    if (rebased.includes(local) || (onDefault && !onRemote)) git(path, "branch", "-D", local);
  }

  const slot = slotOf(paths, path);
  for (const env of envFiles) {
    const copy = !existsSync(env.target) && existsSync(env.base);
    const keys = Object.keys(env.slotEnv).length > 0;
    if (copy || keys) mkdirSync(dirname(env.target), { recursive: true });
    if (copy) copyFileSync(env.base, env.target);
    if (keys) setEnvKeys(env.target, renderSlotEnv(env.slotEnv, name, slot, path));
  }
  linkMemory(path, sharedMemoryDir(paths, repo));
  if (config.deny?.length) addDenyRules(path, config.deny);
  warnings.push(...resetSlot(name, opts));
  const target = join(path, "target");
  if (existsSync(target)) {
    const trimmed = opts.trimCargo(target);
    if (!trimmed.ok) warnings.push(`cargo-trim failed in ${name}: ${trimmed.err}`);
  }
  if (config.setup) {
    const setup = run("sh", ["-c", config.setup], path);
    if (!setup.ok) throw new Error(`setup of ${name} failed: ${setup.err}`);
  }
  return { slot, branch, warnings };
};

const LEASE_ATTEMPTS = 3;

/** A clone for a lane: a free clone, a clone with leftover work (`dirty`), or none (make one). */
export type ClonePick = { clone?: Clone; dirty: boolean; skipped: string[] };

/**
 * Picks a clone without the lock of the registry. `whyNotFree` fetches, and a fetch can
 * take longer than the lock waits, thus the fetch must not hold the lock.
 */
export const pickClone = (paths: Paths, repo: string, lane: string): ClonePick => {
  const clones = readJson<CloneRegistry>(registryFile(paths), { clones: [] }).clones;
  const held = clones.find((c) => c.lease?.lane === lane);
  if (held) throw new Error(`lane ${lane} already holds ${held.name}`);
  const open = clones.filter((c) => c.repo === repo && !c.lease && existsSync(c.path));
  const skipped: string[] = [];
  const free = open.find((c) => {
    const why = whyNotFree(c.path);
    if (why) skipped.push(`${c.name}: ${why}`);
    return !why;
  });
  if (free) return { clone: free, dirty: false, skipped };
  return open.length ? { clone: open[0], dirty: true, skipped } : { dirty: false, skipped };
};

/**
 * Writes the lease of a pick under the lock. It gives `undefined` when another process
 * leased the picked clone after the pick, so that the caller picks again.
 */
export const leaseClone = (paths: Paths, repo: string, lane: string, pick: ClonePick): Clone | undefined => {
  let leased: Clone | undefined;
  update<CloneRegistry>(registryFile(paths), { clones: [] }, (reg) => {
    const held = reg.clones.find((c) => c.lease?.lane === lane);
    if (held) throw new Error(`lane ${lane} already holds ${held.name}`);
    let entry = pick.clone && reg.clones.find((c) => c.name === pick.clone?.name);
    if (pick.clone && (!entry || entry.lease)) return;
    if (!entry) {
      const name = nextName(paths, repo, new Set(reg.clones.map((c) => c.name)));
      entry = { name, repo, path: join(paths.home, name), lease: null };
      reg.clones.push(entry);
    }
    entry.lease = { lane, since: new Date().toISOString() };
    leased = { ...entry };
  });
  return leased;
};

/**
 * Gives a clone of `repo` that no lane holds to `lane`, or makes a new clone when each
 * clone is held. A clean clone comes first. The leftover work of an interrupted lane
 * goes into a stash. The clone ends on a fresh default branch, with an empty `tmp/`,
 * its slot keys in `.env`, its memory linked, its slot stack reset, and its unused Cargo builds trimmed.
 */
export const acquire = (paths: Paths, repo: string, lane: string, opts: CloneOpts = DEFAULT_CLONE_OPTS): Acquired => {
  const base = join(paths.home, repo);
  const origin = git(base, "remote", "get-url", "origin");
  if (!origin.ok) throw new Error(`${base} is not a clone with an origin remote: ${origin.err}`);

  let pick: ClonePick | undefined;
  let clone: Clone | undefined;
  for (let attempt = 0; attempt < LEASE_ATTEMPTS && !clone; attempt++) {
    pick = pickClone(paths, repo, lane);
    clone = leaseClone(paths, repo, lane, pick);
  }
  if (!pick || !clone) throw new Error(`other lanes took each clone that acquire picked for ${lane}. Run acquire again`);
  const { skipped, dirty } = pick;
  const created = pick.clone === undefined;

  try {
    if (created) {
      const cloned = run("git", ["clone", "--quiet", origin.out, clone.path]);
      if (!cloned.ok) throw new Error(`git clone failed: ${cloned.err}`);
    }
    const leftovers = dirty ? saveLeftovers(clone) : [];
    const { slot, branch, warnings } = prepare(paths, clone, opts);
    const open = openPushReason(origin.out, branch, opts.gh);
    return { clone: clone.name, path: clone.path, slot, branch, created, skipped, warnings: [...leftovers, ...warnings, ...(open ? [open] : [])] };
  } catch (error) {
    update<CloneRegistry>(registryFile(paths), { clones: [] }, (reg) => {
      const entry = reg.clones.find((c) => c.name === clone.name);
      if (!entry) return;
      if (created && !existsSync(clone.path)) reg.clones.splice(reg.clones.indexOf(entry), 1);
      else entry.lease = null;
    });
    throw error;
  }
};

/** The folders that only the lane of a clone needs: its scratch files, and the build output of Cargo. */
const LANE_FOLDERS = ["tmp", "target"];

const trashDir = (paths: Paths) => join(paths.state, "trash");

/** Moves the lane folders out of the clone. A repo can keep sources in a folder of that name, thus only a folder that git ignores and does not track goes. */
const discardLaneFolders = (paths: Paths, clone: Clone): void => {
  for (const folder of LANE_FOLDERS) {
    const path = join(clone.path, folder);
    if (!existsSync(path) || !git(clone.path, "check-ignore", "-q", folder).ok || git(clone.path, "ls-files", folder).out) continue;
    mkdirSync(trashDir(paths), { recursive: true });
    renameSync(path, join(trashDir(paths), `${clone.name}-${folder}-${randomUUID()}`));
  }
};

/**
 * Deletes the trash in a process of its own: a large folder takes minutes, and a landing must not wait for it. A
 * delete that did not end leaves its folder there for the next release. Go makes the folders of its module cache
 * read-only, and `rm` cannot delete from such a folder.
 */
const emptyTrash = (paths: Paths): void => {
  const dir = trashDir(paths);
  const entries = existsSync(dir) ? readdirSync(dir).map((entry) => join(dir, entry)) : [];
  if (entries.length === 0) return;
  spawn("sh", ["-c", 'find "$@" -type d ! -perm -u+w -exec chmod u+w {} +; rm -rf "$@"', "sh", ...entries], { detached: true, stdio: "ignore" }).unref();
};

/**
 * Frees a clean clone, and deletes its `tmp/` and `target/`. `force` frees the clone of an interrupted lane with
 * its uncommitted work, which the next acquire saves. The folders leave the clone before the lease does, under the
 * same lock, so that the delete cannot reach the files of the next lane. `whyNotFree` fetches without the lock, as in `pickClone`, thus
 * the lock frees the lease only when it is still the lease that the check saw.
 */
export const release = (paths: Paths, name: string, lane?: string, force = false): void => {
  const leaseOf = (clones: Clone[]): Clone => {
    const clone = clones.find((c) => c.name === name);
    if (!clone) throw new Error(`no clone named ${name}`);
    if (lane && clone.lease?.lane !== lane) throw new Error(`${name} is not leased to lane ${lane}`);
    return clone;
  };
  const checked = leaseOf(readJson<CloneRegistry>(registryFile(paths), { clones: [] }).clones);
  const why = force ? undefined : whyNotFree(checked.path);
  if (why) throw new Error(`${name} cannot be freed, because ${why}. Use --force for an interrupted lane`);
  update<CloneRegistry>(registryFile(paths), { clones: [] }, (reg) => {
    const clone = leaseOf(reg.clones);
    if (JSON.stringify(clone.lease) !== JSON.stringify(checked.lease)) throw new Error(`${name} changed its lease during the release. Run it again`);
    discardLaneFolders(paths, clone);
    clone.lease = null;
  });
  emptyTrash(paths);
};

export const list = (paths: Paths): (Clone & { slot?: number })[] => {
  const slots = readJson<SlotRegistry>(slotsFile(paths), { slots: {} }).slots;
  return readJson<CloneRegistry>(registryFile(paths), { clones: [] }).clones.map((c) => ({ ...c, slot: slots[c.path] }));
};

export const listMarkdown = (paths: Paths): string => {
  const rows = list(paths).map((c) => `| ${c.name} | ${c.repo} | ${c.slot ?? "-"} | ${c.lease ? `${c.lease.lane} since ${c.lease.since}` : "free"} |`);
  return ["| Clone | Repo | Slot | Lane |", "| --- | --- | --- | --- |", ...rows].join("\n");
};
