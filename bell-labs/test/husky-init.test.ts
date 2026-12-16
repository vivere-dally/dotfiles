import { beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INIT = join(import.meta.dir, "..", "..", ".config", "husky", "init.sh");

/** The part of `.husky/_/h` of husky 9.1 that sources the init file and runs the hook. */
const HUSKY = `#!/usr/bin/env sh
n=$(basename "$0")
s=$(dirname "$(dirname "$0")")/$n
[ ! -f "$s" ] && exit 0
. "${INIT}"
[ "\${HUSKY-}" = "0" ] && exit 0
export PATH="node_modules/.bin:$PATH"
sh -e "$s" "$@"
exit $?
`;

/** The same part of husky 9.0, which names the hook `h`, not `n`. */
const HUSKY_9_0 = `#!/usr/bin/env sh
h="\${0##*/}"
s="\${0%/*/*}/$h"
[ ! -f "$s" ] && exit 0
. "${INIT}"
[ "\${HUSKY-}" = "0" ] && exit 0
export PATH="node_modules/.bin:$PATH"
sh -e "$s" "$@"
exit $?
`;

let repo: string;
let bin: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "bell-labs-husky-"));
  bin = join(repo, "bin");
  mkdirSync(bin);
  mkdirSync(join(repo, ".husky", "_"), { recursive: true });
  mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(repo, "node_modules", ".bin", "lint-staged"), "#!/bin/sh\necho lint-staged ran\nexit 3\n", { mode: 0o755 });
  // It prints its words before `--`, then runs the command, as `bell-labs permit` does.
  writeFileSync(join(bin, "bell-labs"), '#!/bin/sh\nwhile [ "$1" != -- ]; do printf "%s " "$1"; shift; done\necho\nshift\nexec "$@"\n', { mode: 0o755 });
  for (const hook of ["pre-commit", "commit-msg"]) {
    writeFileSync(join(repo, ".husky", hook), "lint-staged\n");
    writeFileSync(join(repo, ".husky", "_", hook), HUSKY, { mode: 0o755 });
  }
});

const commit = (hook: string, env: Record<string, string>) => {
  const r = spawnSync(join(".husky", "_", hook), [], { cwd: repo, encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, ...env } });
  return [r.status, r.stdout, r.stderr];
};

describe("the commit hook of a lane", () => {
  test("the pre-commit hook runs under a permit with its own key, and its exit is the exit of the hook", () => {
    expect(commit("pre-commit", { BELL_LABS_ROLE: "ken" })).toEqual([3, "permit --key pre-commit \nlint-staged ran\n", ""]);
  });

  test("the pre-commit hook of husky 9.0 runs under a permit also", () => {
    writeFileSync(join(repo, ".husky", "_", "pre-commit"), HUSKY_9_0, { mode: 0o755 });
    expect(commit("pre-commit", { BELL_LABS_ROLE: "ken" })).toEqual([3, "permit --key pre-commit \nlint-staged ran\n", ""]);
  });

  test("a commit of a person, Linus, another hook, and HUSKY=0 take no permit", () => {
    expect(commit("pre-commit", {})).toEqual([3, "lint-staged ran\n", ""]);
    expect(commit("pre-commit", { BELL_LABS_ROLE: "linus" })).toEqual([3, "lint-staged ran\n", ""]);
    expect(commit("commit-msg", { BELL_LABS_ROLE: "ken" })).toEqual([3, "lint-staged ran\n", ""]);
    expect(commit("pre-commit", { BELL_LABS_ROLE: "ken", HUSKY: "0" })).toEqual([0, "", ""]);
  });

  test("a missing bell-labs binary or unset hook path falls back to running the hook directly", () => {
    const noBellLabs = spawnSync(join(".husky", "_", "pre-commit"), [], {
      cwd: repo,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", BELL_LABS_ROLE: "ken" },
    });
    expect([noBellLabs.status, noBellLabs.stdout, noBellLabs.stderr]).toEqual([3, "lint-staged ran\n", ""]);

    writeFileSync(
      join(repo, ".husky", "_", "pre-commit"),
      `#!/usr/bin/env sh\n. "${INIT}"\nexport PATH="node_modules/.bin:$PATH"\nsh -e "${join(repo, ".husky", "pre-commit")}" "$@"\nexit $?\n`,
      { mode: 0o755 },
    );
    expect(commit("pre-commit", { BELL_LABS_ROLE: "ken" })).toEqual([3, "lint-staged ran\n", ""]);
  });

  test("node_modules/.bin is added for the hook, not before bell-labs itself", () => {
    writeFileSync(join(repo, "node_modules", ".bin", "bell-labs"), "#!/bin/sh\necho hijacked\nexit 99\n", { mode: 0o755 });
    expect(commit("pre-commit", { BELL_LABS_ROLE: "ken" })).toEqual([3, "permit --key pre-commit \nlint-staged ran\n", ""]);
  });
});
