import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { cpus, totalmem, tmpdir } from "node:os";
import { join } from "node:path";
import { budgetFor, BUDGET_SHARE, defaultFootprint, machineBudget, permitKey, repoFor } from "../lib/permits.ts";
import { git, init, pathsFor, writeJson, type Paths } from "../lib/state.ts";

const f = (ram: number, cpu = ram) => ({ ram, cpu });

let paths: Paths;
let machine: string;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "bell-labs-permits-"));
  paths = pathsFor(join(root, "work"), join(root, "machine"));
  init(paths);
  machine = paths.machine;
});

describe("the budget", () => {
  test("the budget of the machine is 80% of its RAM and of its cores", () => {
    expect(machineBudget()).toEqual({ ram: Math.round((totalmem() * BUDGET_SHARE) / 2 ** 20), cpu: Math.round(cpus().length * 100 * BUDGET_SHARE) });
  });

  test("permits.json sets the budget, a file of another shape names the file, and no file gives the budget of the machine", () => {
    writeJson(join(machine, "permits.json"), { budget: { ram: 4096, cpu: 400 } });
    expect(budgetFor(machine)).toEqual(f(4096, 400));
    writeJson(join(machine, "permits.json"), { budget: { ram: -1, cpu: 400 } });
    expect(() => budgetFor(machine)).toThrow(`${join(machine, "permits.json")} must hold { "budget": { "ram": <MiB>, "cpu": <percent of one core> } }, both whole numbers above 0`);
    writeJson(join(machine, "permits.json"), { budget: { ram: 4096.5, cpu: 400 } });
    expect(() => budgetFor(machine)).toThrow("both whole numbers above 0");
    writeJson(join(machine, "permits.json"), {});
    expect(() => budgetFor(machine)).toThrow("both whole numbers above 0");
    writeJson(join(machine, "permits.json"), { budget: { ram: 4096, cpu: 400 } });
    expect(budgetFor(machine)).toEqual(f(4096, 400));
  });

  test("a command with no history reserves an eighth of the RAM and a quarter of the CPU of the budget", () => {
    expect(defaultFootprint(f(80, 400))).toEqual(f(10, 100));
    for (const budget of [{ ram: 39_322, cpu: 1_440 }, { ram: 39_323, cpu: 1_443 }]) {
      const share = defaultFootprint(budget);
      expect(share.ram * 4).toBeLessThanOrEqual(budget.ram);
      expect(share.cpu * 4).toBeLessThanOrEqual(budget.cpu);
    }
  });
});

describe("the key and the repo of a command", () => {
  test("the key of a command is the repo, then the words of the command inside `env`, up to the first short option, `--`, or path", () => {
    expect([
      permitKey("api", ["go", "test", "./..."]),
      permitKey("api", ["vitest", "run", "packages/foo"]),
      permitKey("api", ["just", "test"]),
      permitKey("api", ["just", "test", "e2e"]),
      permitKey("api", ["pytest", "tests/x.py"]),
      permitKey("api", ["npm", "test", "--", "-g", "x"]),
      permitKey("api", ["npm", "run", "test:unit"]),
      permitKey("api", ["npm", "run", "test:e2e"]),
      permitKey("api", ["uv", "run", "pytest", "tests/x.py"]),
      permitKey("api", ["./scripts/test.sh"]),
      permitKey("api", ["bun", "test", "--coverage"]),
      permitKey("api", ["env", "-u", "CLAUDECODE", "-u", "AI_AGENT", "npm", "run", "test:stress", "--", "a.test.ts"]),
      permitKey("api", ["env", "CI=1", "-i", "go", "test", "./..."]),
      permitKey("api", ["npm", "run", "--silent", "knip"]),
    ]).toEqual([
      "api:go test",
      "api:vitest run",
      "api:just test",
      "api:just test e2e",
      "api:pytest",
      "api:npm test",
      "api:npm run test:unit",
      "api:npm run test:e2e",
      "api:uv run pytest",
      "api:./scripts/test.sh",
      "api:bun test",
      "api:npm run test:stress",
      "api:go test",
      "api:npm run knip",
    ]);
  });

  test("the key of a script that an interpreter runs ends with the name of the script, and a program in an option stays under the interpreter", () => {
    expect([
      permitKey("api", ["bash", "scripts/dag-ci/test.sh", "--plan", "a/b"]),
      permitKey("api", ["env", "RUNNER_TEMP=/x", "bash", "/clone/scripts/precheck.sh"]),
      permitKey("api", ["sh", "run.sh"]),
      permitKey("api", ["python3", "-I", "tmp/mutate.py"]),
      permitKey("api", ["node", "--env-file=.env", "scripts/seed.ts"]),
      permitKey("api", ["bun", "run", "scripts/build.ts"]),
      permitKey("api", ["bash", "-c", "cd x && ./test.sh"]),
      permitKey("api", ["sh", "-ec", "./test.sh"]),
      permitKey("api", ["python3", "-m", "pytest", "tests/x.py"]),
      permitKey("api", ["bun", "test", "src/x.test.ts"]),
    ]).toEqual([
      "api:bash test.sh",
      "api:bash precheck.sh",
      "api:sh run.sh",
      "api:python3 mutate.py",
      "api:node seed.ts",
      "api:bun run build.ts",
      "api:bash",
      "api:sh",
      "api:python3",
      "api:bun test",
    ]);
  });

  test("the repo of a folder is the repo of its clone, else the name of the folder of its git root", () => {
    writeJson(join(paths.state, "clones.json"), { clones: [{ name: "api-eddard-stark", repo: "api", path: join(paths.home, "api-eddard-stark"), lease: null }] });
    expect(repoFor(paths, join(paths.home, "api-eddard-stark", "pkg"))).toBe("api");
    mkdirSync(join(paths.home, "pkg"));
    git(paths.home, "init", "-q");
    expect(repoFor(paths, join(paths.home, "pkg"))).toBe("work");
    expect(repoFor(paths, "/no/such/folder")).toBe("folder");
  });
});
