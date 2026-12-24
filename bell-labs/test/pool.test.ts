import { beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquire, type CloneOpts, leaseClone, list, openPushReason, pickClone, release, resetSlot, setEnvKeys } from "../lib/clones.ts";
import { gatherMemory, projectFolderName, sharedMemoryDir } from "../lib/memory.ts";
import { DEFAULT_PANEL_OPTS, panel } from "../lib/panel.ts";
import { init, pathsFor, type Paths, type Result, weeklyTmpClean, writeJson } from "../lib/state.ts";

Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});

const sh = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

type Fixture = { root: string; seed: string; paths: Paths; calls: string[][]; trims: string[]; opts: CloneOpts };

const addRepo = (root: string, home: string, repo: string, ignoreEnv: boolean): string => {
  const origin = join(root, `${repo}.git`);
  sh(root, "init", "--quiet", "--bare", "-b", "main", origin);
  const seed = join(root, `${repo}-seed`);
  sh(root, "clone", "--quiet", origin, seed);
  writeFileSync(join(seed, ".gitignore"), ignoreEnv ? ".env\ntmp/\n" : "tmp/\n");
  writeFileSync(join(seed, "README.md"), "start\n");
  sh(seed, "add", ".");
  sh(seed, "commit", "--quiet", "-m", "Start");
  sh(seed, "push", "--quiet", "origin", "main");
  sh(root, "clone", "--quiet", origin, join(home, repo));
  writeFileSync(join(home, repo, ".env"), "SECRET=keep-me\n# a comment\nAPP_PORT=8090\nexport DB_PG_PORT=5432\n");
  return seed;
};

let fx: Fixture;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "bell-labs-"));
  const home = join(root, "home");
  mkdirSync(home);
  const seed = addRepo(root, home, "api", true);
  addRepo(root, home, "web", false);
  const paths = pathsFor(home, join(root, "machine"));
  init(paths);
  writeJson(join(paths.state, "repos.json"), {
    api: { envFiles: { ".env": { slotEnv: { COMPOSE_PROJECT_NAME: "{clone}", APP_PORT: "{port:8090}", DB_PG_PORT: "{port:5432}", API_URL: "http://localhost:{port:8090}" } } } },
  });
  const calls: string[][] = [];
  const trims: string[] = [];
  const opts: CloneOpts = {
    docker: (args) => (calls.push(args), { ok: true, out: "", err: "" }),
    gh: () => ({ ok: true, out: "[]", err: "" }),
    trimCargo: (target) => (trims.push(target), { ok: true, out: "", err: "" }),
  };
  fx = { root, seed, paths, calls, trims, opts };
});

const envOf = (path: string) => readFileSync(join(path, ".env"), "utf8");

/** Runs `script` each time a git command in `clone` updates a ref, for example in the fetch of whyNotFree. */
const onRefUpdate = (clone: string, script: string) => {
  const hook = join(clone, ".git", "hooks", "reference-transaction");
  writeFileSync(hook, `#!/bin/sh\n${script}\n`);
  chmodSync(hook, 0o755);
};

const pushNextCommit = () => {
  writeFileSync(join(fx.seed, "README.md"), "next\n");
  sh(fx.seed, "commit", "--quiet", "-am", "Next");
  sh(fx.seed, "push", "--quiet", "origin", "main");
};

const lockSeenBy = (clone: string): string => {
  const seen = join(fx.root, "lock-seen");
  onRefUpdate(clone, `test ! -d "${join(fx.paths.state, "clones.json.lock")}" || echo locked >> "${seen}"`);
  return seen;
};

const fill = (clone: string, folder: string) => {
  mkdirSync(join(clone, folder, "deep"), { recursive: true });
  writeFileSync(join(clone, folder, "deep", "big.bin"), "x");
};
const trash = () => (existsSync(join(fx.paths.state, "trash")) ? readdirSync(join(fx.paths.state, "trash")) : []);
const trashIsEmpty = async () => {
  for (let i = 0; i < 250 && trash().length; i++) await Bun.sleep(20);
  expect(trash()).toEqual([]);
};

describe("clone acquire", () => {
  test("makes a new clone with its slot keys, its memory link, and a reset slot", () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    expect(got).toMatchObject({ clone: "api-eddard-stark", slot: 1, branch: "main", created: true });
    expect(sh(got.path, "status", "--porcelain")).toBe("");
    expect(envOf(got.path)).toBe(
      "SECRET=keep-me\n# a comment\nAPP_PORT=8190\nDB_PG_PORT=5532\nCOMPOSE_PROJECT_NAME=api-eddard-stark\nAPI_URL=http://localhost:8190\n",
    );
    const settings = JSON.parse(readFileSync(join(got.path, ".claude", "settings.local.json"), "utf8"));
    expect(settings.autoMemoryDirectory).toBe(sharedMemoryDir(fx.paths, "api"));
    expect(fx.calls[0]).toEqual(["ps", "-aq", "--filter", "label=com.docker.compose.project=api-eddard-stark"]);
    expect(list(fx.paths)[0]).toMatchObject({ name: "api-eddard-stark", slot: 1, lease: { lane: "api-264" } });
  });

  test("the deny rules of a repo reach the local settings of its clone", () => {
    writeJson(join(fx.paths.state, "repos.json"), { api: { deny: ["Bash(just reset-everything *)"] } });
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    const settings = JSON.parse(readFileSync(join(got.path, ".claude", "settings.local.json"), "utf8"));
    expect(settings.permissions.deny).toEqual(["Bash(just reset-everything *)"]);
    expect(settings.autoMemoryDirectory).toBe(sharedMemoryDir(fx.paths, "api"));
  });

  test("a second lane gets a second clone with the next slot", () => {
    acquire(fx.paths, "api", "api-264", fx.opts);
    const second = acquire(fx.paths, "api", "api-301", fx.opts);
    expect(second).toMatchObject({ clone: "api-catelyn-stark", slot: 2 });
    expect(envOf(second.path)).toContain("APP_PORT=8290\n");
  });

  test("the fetch of a pick runs without the registry lock", () => {
    const first = acquire(fx.paths, "api", "api-264", fx.opts);
    release(fx.paths, first.clone, "api-264");
    const seen = lockSeenBy(first.path);
    pushNextCommit();
    acquire(fx.paths, "api", "api-301", fx.opts);
    expect(existsSync(seen)).toBe(false);
  });

  test("a clone that another lane leased after the pick is not leased again, and the next pick takes a new clone", () => {
    const first = acquire(fx.paths, "api", "api-264", fx.opts);
    release(fx.paths, first.clone, "api-264");
    const pick = pickClone(fx.paths, "api", "api-301");
    expect(pick.clone?.name).toBe("api-eddard-stark");
    expect(leaseClone(fx.paths, "api", "api-400", pick)).toMatchObject({ name: "api-eddard-stark", lease: { lane: "api-400" } });
    expect(leaseClone(fx.paths, "api", "api-301", pick)).toBeUndefined();
    expect(acquire(fx.paths, "api", "api-301", fx.opts)).toMatchObject({ clone: "api-catelyn-stark", created: true });
  });

  test("a lane holds one clone at a time", () => {
    acquire(fx.paths, "api", "api-264", fx.opts);
    expect(() => acquire(fx.paths, "api", "api-264", fx.opts)).toThrow("already holds api-eddard-stark");
  });

  test("a freed clone is used again: same slot, empty tmp, fresh main", () => {
    const first = acquire(fx.paths, "api", "api-264", fx.opts);
    release(fx.paths, first.clone, "api-264");
    mkdirSync(join(first.path, "tmp"));
    writeFileSync(join(first.path, "tmp", "junk.log"), "x");
    writeFileSync(join(fx.seed, "README.md"), "next\n");
    sh(fx.seed, "commit", "--quiet", "-am", "Next");
    sh(fx.seed, "push", "--quiet", "origin", "main");

    const again = acquire(fx.paths, "api", "api-301", fx.opts);
    expect(again).toMatchObject({ clone: "api-eddard-stark", slot: 1, created: false });
    expect(existsSync(join(again.path, "tmp"))).toBe(false);
    expect(sh(again.path, "rev-parse", "HEAD")).toBe(sh(fx.seed, "rev-parse", "HEAD"));
  });

  test("a freed clone with a Cargo target folder gets its unused build variants trimmed, and a clone without one is not trimmed", () => {
    const first = acquire(fx.paths, "api", "api-264", fx.opts);
    expect(fx.trims).toEqual([]);
    release(fx.paths, first.clone, "api-264");
    mkdirSync(join(first.path, "target"));
    acquire(fx.paths, "api", "api-301", fx.opts);
    expect(fx.trims).toEqual([join(first.path, "target")]);
  });

  test("a trim that fails gives a warning with its error, and the clone is still given", () => {
    const first = acquire(fx.paths, "api", "api-264", fx.opts);
    release(fx.paths, first.clone, "api-264");
    mkdirSync(join(first.path, "target"));
    const failing: CloneOpts = { ...fx.opts, trimCargo: () => ({ ok: false, out: "", err: "spawnSync cargo-trim ENOENT" }) };
    const again = acquire(fx.paths, "api", "api-301", failing);
    expect(again.clone).toBe("api-eddard-stark");
    expect(again.warnings).toContain("cargo-trim failed in api-eddard-stark: spawnSync cargo-trim ENOENT");
  });

  test("a clone of a repo that is not on GitHub gets a warning: no server rule stops a push to its default branch", () => {
    expect(acquire(fx.paths, "api", "api-264", fx.opts).warnings.join("\n")).toContain("is not on GitHub: no server rule stops a push to main");
  });

  test("a monorepo gives an env file for each package: the clone gets a copy of the base file of that path, with its slot keys", () => {
    mkdirSync(join(fx.paths.home, "api", "cli"));
    writeFileSync(join(fx.paths.home, "api", "cli", ".env"), "TOKEN=keep-me\nCLI_PORT=8436\n");
    writeJson(join(fx.paths.state, "repos.json"), {
      api: { envFiles: { "cli/.env": { slotEnv: { CLI_PORT: "{port:8436}", XDG_DATA_HOME: "{path}/tmp/xdg/data", STACK: "{clone}" } } } },
    });
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    expect(readFileSync(join(got.path, "cli", ".env"), "utf8")).toBe(`TOKEN=keep-me\nCLI_PORT=8536\nXDG_DATA_HOME=${got.path}/tmp/xdg/data\nSTACK=api-eddard-stark\n`);
    expect(existsSync(join(got.path, ".env"))).toBe(false);
    expect(got.warnings.join("\n")).not.toContain("no slot keys");
  });

  test("a clone that has the env file keeps each other line of it, byte for byte", () => {
    writeJson(join(fx.paths.state, "repos.json"), { api: { envFiles: { "cli/.env": { slotEnv: { CLI_PORT: "{port:8436}" } } } } });
    const first = acquire(fx.paths, "api", "api-264", fx.opts);
    writeFileSync(join(first.path, "cli", ".env"), "# my notes\nCLI_PORT=1\nLOCAL=yes\n");
    release(fx.paths, first.clone, "api-264");
    const again = acquire(fx.paths, "api", "api-301", fx.opts);
    expect(readFileSync(join(again.path, "cli", ".env"), "utf8")).toBe("# my notes\nCLI_PORT=8536\nLOCAL=yes\n");
  });

  test("each env file that git does not ignore gets a warning with its path", () => {
    mkdirSync(join(fx.paths.home, "web", "cli"));
    writeFileSync(join(fx.paths.home, "web", "cli", ".env"), "A=1\n");
    writeJson(join(fx.paths.state, "repos.json"), { web: { envFiles: { "cli/.env": { slotEnv: { A: "{slot}" } } } } });
    expect(acquire(fx.paths, "web", "web-1", fx.opts).warnings.join("\n")).toContain("web does not ignore cli/.env in git");
  });

  test("repos.json with the env keys outside envFiles is refused, so that no repo loses its slot keys in silence", () => {
    writeJson(join(fx.paths.state, "repos.json"), { api: { slotEnv: { APP_PORT: "{port:8090}" } } });
    expect(() => acquire(fx.paths, "api", "api-264", fx.opts)).toThrow('repos.json gives slotEnv or baseEnv for api. Move them into envFiles: { ".env": { "slotEnv": ..., "base": ... } }');
  });

  test("an env file outside the clone is refused", () => {
    writeJson(join(fx.paths.state, "repos.json"), { api: { envFiles: { "../outside/.env": {} } } });
    expect(() => acquire(fx.paths, "api", "api-264", fx.opts)).toThrow("repos.json gives the env file ../outside/.env for api, which is not a path inside the clone");
  });

  test("a repo with no slot keys and no ignore of .env still gets a lane, with warnings for Linus", () => {
    const got = acquire(fx.paths, "web", "web-1", fx.opts);
    expect(got.clone).toBe("web-eddard-stark");
    expect(got.warnings.join("\n")).toContain("repos.json has no slot keys for web");
    expect(got.warnings.join("\n")).toContain("web does not ignore .env");
  });

  test("an interrupted clone that no lane holds is taken, and its leftover work goes into a stash", () => {
    const first = acquire(fx.paths, "api", "api-264", fx.opts);
    writeFileSync(join(first.path, "half-done.go"), "package x\n");
    release(fx.paths, first.clone, "api-264", true);

    const again = acquire(fx.paths, "api", "api-301", fx.opts);
    expect(again).toMatchObject({ clone: "api-eddard-stark", created: false });
    expect(again.warnings[0]).toContain("It is in the stash");
    expect(sh(again.path, "status", "--porcelain")).toBe("");
    expect(sh(again.path, "stash", "list")).toContain("bell-labs leftover of an interrupted lane");
    expect(sh(again.path, "stash", "show", "--include-untracked", "--name-only", "stash@{0}")).toContain("half-done.go");
  });

  test("a clean clone comes before an interrupted one", () => {
    const first = acquire(fx.paths, "api", "api-264", fx.opts);
    const second = acquire(fx.paths, "api", "api-301", fx.opts);
    writeFileSync(join(first.path, "half-done.go"), "package x\n");
    release(fx.paths, first.clone, "api-264", true);
    release(fx.paths, second.clone, "api-301");
    expect(acquire(fx.paths, "api", "api-400", fx.opts).clone).toBe("api-catelyn-stark");
  });
});

describe("clone release", () => {
  test("a clone with uncommitted changes stays leased, unless the release is forced", () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    writeFileSync(join(got.path, "new.go"), "package x\n");
    expect(() => release(fx.paths, got.clone)).toThrow("it has uncommitted changes");
    release(fx.paths, got.clone, "api-264", true);
    expect(list(fx.paths)[0].lease).toBeNull();
  });

  test("the release deletes tmp/ and an ignored target/, and each other file of the clone stays", async () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    writeFileSync(join(got.path, ".git", "info", "exclude"), "target/\n");
    fill(got.path, "tmp");
    fill(got.path, "target");
    // Go makes the folders of its module cache read-only, and a delete needs write access to the folder.
    chmodSync(join(got.path, "tmp", "deep"), 0o555);
    release(fx.paths, got.clone, "api-264");
    expect([existsSync(join(got.path, "tmp")), existsSync(join(got.path, "target"))]).toEqual([false, false]);
    expect([existsSync(join(got.path, "README.md")), envOf(got.path).includes("SECRET=keep-me")]).toEqual([true, true]);
    await trashIsEmpty();
  });

  test("a forced release deletes tmp/ too, and keeps the uncommitted work", async () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    writeFileSync(join(got.path, "new.go"), "package x\n");
    fill(got.path, "tmp");
    release(fx.paths, got.clone, "api-264", true);
    expect([existsSync(join(got.path, "tmp")), existsSync(join(got.path, "new.go"))]).toEqual([false, true]);
    await trashIsEmpty();
  });

  test("a target/ that git tracks or does not ignore stays, because it can hold sources", () => {
    mkdirSync(join(fx.seed, "target"));
    writeFileSync(join(fx.seed, "target", "source.go"), "package target\n");
    writeFileSync(join(fx.seed, ".gitignore"), ".env\ntmp/\ntarget/\n");
    sh(fx.seed, "add", "-f", ".gitignore", "target/source.go");
    sh(fx.seed, "commit", "--quiet", "-m", "Track target");
    sh(fx.seed, "push", "--quiet", "origin", "main");
    const tracked = acquire(fx.paths, "api", "api-264", fx.opts);
    release(fx.paths, tracked.clone, "api-264");
    expect(existsSync(join(tracked.path, "target", "source.go"))).toBe(true);

    const web = acquire(fx.paths, "web", "web-1", fx.opts);
    fill(web.path, "target");
    release(fx.paths, web.clone, "web-1", true);
    expect(existsSync(join(web.path, "target", "deep", "big.bin"))).toBe(true);
  });

  test("a release that is refused deletes nothing", () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    fill(got.path, "tmp");
    writeFileSync(join(got.path, "new.go"), "package x\n");
    expect(() => release(fx.paths, got.clone, "api-264")).toThrow("it has uncommitted changes");
    expect(existsSync(join(got.path, "tmp", "deep", "big.bin"))).toBe(true);
  });

  test("a clone with unpushed commits stays leased", () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    sh(got.path, "switch", "--quiet", "-c", "feat/264-x");
    writeFileSync(join(got.path, "a.go"), "package a\n");
    sh(got.path, "add", "a.go");
    sh(got.path, "commit", "--quiet", "-m", "Add a");
    expect(() => release(fx.paths, got.clone)).toThrow("branch feat/264-x has commits that no remote has");
  });

  const landLaneBranch = (rewrite: boolean) => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    sh(got.path, "switch", "--quiet", "-c", "feat/264-x");
    writeFileSync(join(got.path, "a.go"), "package a\n");
    sh(got.path, "add", "a.go");
    sh(got.path, "commit", "--quiet", "-m", "Add a");
    sh(got.path, "push", "--quiet", "origin", "feat/264-x");
    sh(fx.seed, "fetch", "--quiet", "origin");
    if (rewrite) {
      // A GitHub rebase merge writes each commit again, so the hash on main differs from the hash on the lane branch.
      process.env.GIT_COMMITTER_DATE = "2030-01-01T00:00:00Z";
      sh(fx.seed, "cherry-pick", "origin/feat/264-x");
      delete process.env.GIT_COMMITTER_DATE;
      expect(sh(fx.seed, "rev-parse", "HEAD")).not.toBe(sh(got.path, "rev-parse", "feat/264-x"));
    } else {
      sh(fx.seed, "merge", "--quiet", "--ff-only", "origin/feat/264-x");
    }
    sh(fx.seed, "push", "--quiet", "origin", "main", ":feat/264-x");
    release(fx.paths, got.clone, "api-264");
    const again = acquire(fx.paths, "api", "api-301", fx.opts);
    expect(again.clone).toBe("api-eddard-stark");
    expect(sh(again.path, "branch", "--list", "feat/264-x")).toBe("");
  };

  test("a lane branch that merged with a rebase does not block the clone, and is deleted", () => landLaneBranch(true));

  test("a lane branch that merged unchanged is deleted too", () => landLaneBranch(false));

  test("a lane can free only its own clone", () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    expect(() => release(fx.paths, got.clone, "api-301")).toThrow("is not leased to lane api-301");
  });

  test("the fetch of a release runs without the registry lock", () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    const seen = lockSeenBy(got.path);
    pushNextCommit();
    release(fx.paths, got.clone, "api-264");
    expect(existsSync(seen)).toBe(false);
    expect(list(fx.paths)[0].lease).toBeNull();
  });

  test("a lease that changes while the release fetches stays", () => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    const registry = join(fx.paths.state, "clones.json");
    const changed = JSON.parse(readFileSync(registry, "utf8"));
    changed.clones[0].lease = { lane: "api-301", since: "2030-01-01T00:00:00.000Z" };
    const other = join(fx.root, "other-lease.json");
    writeFileSync(other, JSON.stringify(changed));
    onRefUpdate(got.path, `cp "${other}" "${registry}"`);
    pushNextCommit();
    expect(() => release(fx.paths, got.clone)).toThrow("api-eddard-stark changed its lease during the release");
    expect(list(fx.paths)[0].lease?.lane).toBe("api-301");
  });

  test("the review files in tmp/ do not block the release, also in a repo that does not ignore tmp/", () => {
    writeFileSync(join(fx.seed, ".gitignore"), ".env\n");
    sh(fx.seed, "commit", "--quiet", "-am", "Stop ignoring tmp");
    sh(fx.seed, "push", "--quiet", "origin", "main");
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    mkdirSync(join(got.path, "tmp"));
    writeFileSync(join(got.path, "tmp", "review.diff"), "diff\n");
    release(fx.paths, got.clone, "api-264");
    expect(list(fx.paths)[0].lease).toBeNull();
  });
});

describe("review panel", () => {
  // The machine of the test can have the codex CLI, and the panel must not depend on it.
  beforeEach(() => {
    DEFAULT_PANEL_OPTS.hasCodex = () => false;
  });

  const branchWith = (file: string) => {
    const got = acquire(fx.paths, "api", "api-264", fx.opts);
    sh(got.path, "switch", "--quiet", "-c", "feat/264-x");
    mkdirSync(join(got.path, file, ".."), { recursive: true });
    writeFileSync(join(got.path, file), "x\n");
    sh(got.path, "add", file);
    sh(got.path, "commit", "--quiet", "-m", "Change");
    return got.path;
  };

  test("a diff with database files adds the database reviewer", () => {
    const got = panel(fx.paths, branchWith("db/migrations/0042_add_index.sql"));
    expect(got.reviewers).toEqual(["ken-thompson-review", "theo-de-raadt", "michael-stonebraker-review"]);
    expect(got.databaseFiles).toEqual(["db/migrations/0042_add_index.sql"]);
  });

  test("a diff with no database files gets the general and the security reviewer", () => {
    expect(panel(fx.paths, branchWith("src/handler.go")).reviewers).toEqual(["ken-thompson-review", "theo-de-raadt"]);
  });

  test("codex joins each panel when the codex CLI is installed", () => {
    expect(panel(fx.paths, branchWith("src/handler.go"), "HEAD", { hasCodex: () => true }).reviewers).toEqual(["ken-thompson-review", "theo-de-raadt", "codex"]);
  });

  test("repos.json can name the database paths of a repo", () => {
    writeJson(join(fx.paths.state, "repos.json"), { api: { dbPaths: ["^store/"] } });
    expect(panel(fx.paths, branchWith("store/queries.go")).databaseFiles).toEqual(["store/queries.go"]);
  });
});

describe("env keys", () => {
  test("only the named keys change, and the file mode stays", () => {
    const file = join(fx.root, "x.env");
    writeFileSync(file, "A=1\n\n# keep\nexport B=2\nC=3", { mode: 0o600 });
    setEnvKeys(file, { B: "20", D: "4" });
    expect(readFileSync(file, "utf8")).toBe("A=1\n\n# keep\nB=20\nC=3\nD=4");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("slot reset", () => {
  test("removes the containers and volumes with the label of the slot project, then the unused anonymous volumes", () => {
    const calls: string[][] = [];
    const out: Record<string, string> = { ps: "c1\nc2", volume: "v1" };
    resetSlot("api-arya-stark", { docker: (args) => (calls.push(args), { ok: true, out: args[0] === "ps" ? out.ps : args[1] === "ls" ? out.volume : "", err: "" }) });
    expect(calls).toEqual([
      ["ps", "-aq", "--filter", "label=com.docker.compose.project=api-arya-stark"],
      ["rm", "-f", "c1", "c2"],
      ["volume", "ls", "-q", "--filter", "label=com.docker.compose.project=api-arya-stark"],
      ["volume", "rm", "v1"],
      ["volume", "prune", "-f"],
    ]);
  });

  test("the anonymous volumes that no container uses go too, because a test container that died leaves its volume with no label of the slot", () => {
    const warnings = resetSlot("api-arya-stark", {
      docker: (args) => (args[1] === "prune" ? { ok: false, out: "", err: "daemon busy" } : { ok: true, out: "", err: "" }),
    });
    expect(warnings).toEqual(["docker volume prune failed: daemon busy"]);
  });

  test("a machine with no docker gives a warning, not an error", () => {
    expect(resetSlot("x", { docker: () => ({ ok: false, out: "", err: "command not found" }) })[0]).toContain("docker is not available");
  });
});

describe("memory gather", () => {
  test("joins the memory of each clone of one repo, and keeps conflicts apart", () => {
    const projects = join(fx.root, "projects");
    const folder = (clone: string, files: Record<string, string>) => {
      const dir = join(projects, projectFolderName(join(fx.paths.home, clone)), "memory");
      mkdirSync(dir, { recursive: true });
      for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    };
    const memory = (name: string, description: string) => `---\nname: ${name}\ndescription: "${description}"\n---\n\nbody\n`;
    folder("api", { "a.md": memory("a", "same"), "b.md": memory("b", "first"), "MEMORY.md": "old index\n" });
    folder("api2", { "a.md": memory("a", "same"), "b.md": memory("b", "second") });
    folder("api-arya-stark", { "c.md": memory("c", "only here") });
    folder("api-lint", { "d.md": memory("d", "another repo") });

    const report = gatherMemory(fx.paths, "api", projects);
    expect(report.copied.sort()).toEqual(["a.md", "b.md", "c.md"]);
    expect(report.duplicates).toEqual(["a.md"]);
    expect(report.conflicts).toEqual(["b.from-2.md"]);
    expect(readFileSync(join(sharedMemoryDir(fx.paths, "api"), "MEMORY.md"), "utf8")).toBe(
      "- [a](a.md) — same\n- [b](b.from-2.md) — second\n- [b](b.md) — first\n- [c](c.md) — only here\n",
    );
  });
});

describe("tmp weekly", () => {
  test("deletes tmp/ of Linus once a week", () => {
    const tmp = join(fx.paths.home, "tmp");
    const start = new Date("2026-11-30T09:00:00Z");
    mkdirSync(tmp);
    expect(weeklyTmpClean(fx.paths, start)).toBe(true);
    expect(existsSync(tmp)).toBe(false);
    mkdirSync(tmp);
    expect(weeklyTmpClean(fx.paths, new Date("2026-12-06T09:00:00Z"))).toBe(false);
    expect(existsSync(tmp)).toBe(true);
    expect(weeklyTmpClean(fx.paths, new Date("2026-12-07T09:00:00Z"))).toBe(true);
    expect(existsSync(tmp)).toBe(false);
  });

  test("moves tmp/ to the trash, and a process of its own deletes it with what an earlier delete left", async () => {
    fill(fx.paths.home, "tmp");
    // A delete in this process cannot enter a read-only folder, but the delete of the trash can.
    chmodSync(join(fx.paths.home, "tmp", "deep"), 0o555);
    fill(join(fx.paths.state, "trash"), "left");
    expect(weeklyTmpClean(fx.paths)).toBe(true);
    expect(existsSync(join(fx.paths.home, "tmp"))).toBe(false);
    await trashIsEmpty();
  });
});

describe("the push guard of the default branch", () => {
  const ORIGIN = "git@github.com:owner/api.git";
  /** A gh that answers each `gh api <path>` from a table. A path that the table does not hold gives a 404. */
  const gh = (answers: Record<string, string>) => (args: string[]): Result =>
    args[1] in answers ? { ok: true, out: answers[args[1]], err: "" } : { ok: false, out: "", err: "gh: Not Found (HTTP 404)" };
  const rule = (type: string, id: number, source = "owner/api", sourceType = "Repository") =>
    ({ type, ruleset_id: id, ruleset_source: source, ruleset_source_type: sourceType });

  test("a ruleset that requires a pull request, with no bypass for the user, stops the push", () => {
    const answers = { "repos/owner/api/rules/branches/main": JSON.stringify([rule("deletion", 7), rule("pull_request", 7)]), "repos/owner/api/rulesets/7": "never" };
    expect(openPushReason(ORIGIN, "main", gh(answers))).toBeUndefined();
  });

  test("a ruleset of the organization counts too", () => {
    const answers = { "repos/owner/api/rules/branches/main": JSON.stringify([rule("update", 9, "owner", "Organization")]), "orgs/owner/rulesets/9": "never" };
    expect(openPushReason("https://github.com/owner/api.git", "main", gh(answers))).toBeUndefined();
  });

  test("a ruleset that the user can bypass, or one without a pull request rule, does not stop the push", () => {
    const bypass = { "repos/owner/api/rules/branches/main": JSON.stringify([rule("pull_request", 7)]), "repos/owner/api/rulesets/7": "always" };
    expect(openPushReason(ORIGIN, "main", gh(bypass))).toContain("GitHub does not stop a direct push to main of owner/api");
    const noPr = { "repos/owner/api/rules/branches/main": JSON.stringify([rule("deletion", 7), rule("non_fast_forward", 7)]) };
    expect(openPushReason(ORIGIN, "main", gh(noPr))).toContain("GitHub does not stop a direct push to main of owner/api");
  });

  test("a classic protection that requires reviews and holds for admins stops the push", () => {
    const answers = { "repos/owner/api/rules/branches/main": "[]", "repos/owner/api/branches/main/protection": "true" };
    expect(openPushReason(ORIGIN, "main", gh(answers))).toBeUndefined();
  });
});
