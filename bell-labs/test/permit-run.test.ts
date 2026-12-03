import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensurePermitServer, permitAlive, permitStatus, permitStop, PermitClient, readFootprints, spawnPermitServer, type Footprint } from "../lib/permits.ts";
import { runWithPermit, sampleGroup } from "../lib/permit-run.ts";
import { servePermits, type PermitServer } from "../lib/permit-server.ts";
import { init, pathsFor, run, writeJson, type Paths } from "../lib/state.ts";

const CLI = join(import.meta.dir, "..", "bin", "bell-labs.ts");

let paths: Paths;
let socket: string;
let server: PermitServer | undefined;
let serverPid: number | undefined;
const clients: PermitClient[] = [];

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "bell-labs-permit-run-"));
  paths = pathsFor(join(root, "work"), join(root, "machine"));
  init(paths);
  socket = join(paths.machine, "permits.sock");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const client of clients.splice(0)) client.close();
  if (await permitAlive(socket)) {
    try {
      await permitStop(socket);
    } catch {
      // The server ended between the two calls.
    }
  }
  for (let i = 0; i < 50 && serverPid !== undefined && (await permitAlive(socket)); i++) await Bun.sleep(20);
  if (serverPid !== undefined && (await permitAlive(socket))) process.kill(serverPid, "SIGTERM");
  serverPid = undefined;
});

const serve = async (budget = { ram: 1000, cpu: 1000 }) => {
  server = await servePermits(socket, budget, { log: () => {}, now: () => 0 });
};
/** A server in another process, as a lane has it. The CLI runs with spawnSync, which blocks this process. */
const serveApart = () => ensurePermitServer(socket, (path) => {
  serverPid = spawnPermitServer(path);
});
const open = async (): Promise<PermitClient> => {
  const client = await PermitClient.open(socket);
  clients.push(client);
  return client;
};

describe("a command under a permit", () => {
  test("the exit of the command is the exit of the wrapper, the sampler reads the group of the command, and the peak goes to onPeak", async () => {
    await serve();
    const peaks: Footprint[] = [];
    const feet = [undefined, { ram: 12, cpu: 3 }, { ram: 40, cpu: 1 }, { ram: 30, cpu: 9 }];
    const code = await runWithPermit(["sh", "-c", "sleep 0.15; exit 3"], { socket, who: "api:sh", foot: { ram: 10, cpu: 1 }, onPeak: (peak) => peaks.push(peak) }, { sampleMs: 20, firstSampleMs: 20, ps: () => feet.shift() });
    expect([code, peaks]).toEqual([3, [{ ram: 40, cpu: 9 }]]);
    expect((await permitStatus(socket)).holders).toEqual([]);
  });

  test("a command that ends before its first sample records no footprint, so it keeps the default reservation", async () => {
    await serve();
    const peaks: Footprint[] = [];
    const code = await runWithPermit(["sh", "-c", "exit 0"], { socket, who: "api:sh", foot: { ram: 10, cpu: 1 }, onPeak: (peak) => peaks.push(peak) }, { sampleMs: 60_000, firstSampleMs: 60_000, ps: () => ({ ram: 99, cpu: 99 }) });
    expect([code, peaks]).toEqual([0, []]);
  });

  test("the first sample comes at its own delay", async () => {
    await serve();
    const peaks: Footprint[] = [];
    const code = await runWithPermit(["sh", "-c", "sleep 0.12"], { socket, who: "api:sh", foot: { ram: 10, cpu: 1 }, onPeak: (peak) => peaks.push(peak) }, { sampleMs: 60_000, firstSampleMs: 20, ps: () => ({ ram: 7, cpu: 2 }) });
    expect([code, peaks]).toEqual([0, [{ ram: 7, cpu: 2 }]]);
  });

  test("sampleGroup sums the RSS and the CPU of each process of a group, from the real ps, also under a locale with a decimal comma", async () => {
    const pgid = Number(run("ps", ["-o", "pgid=", "-p", String(process.pid)]).out);
    process.env.LC_ALL = "de_DE.UTF-8";
    try {
      const own = sampleGroup(pgid);
      expect(own?.ram).toBeGreaterThan(0);
      expect(Number.isFinite(own?.ram)).toBe(true);
      expect(Number.isFinite(own?.cpu)).toBe(true);
    } finally {
      delete process.env.LC_ALL;
    }
    expect(sampleGroup(-1)).toBeUndefined();
    await serve();
    let peak: Footprint | undefined;
    const code = await runWithPermit([process.execPath, "-e", "const b = Buffer.alloc(96 << 20); b.fill(1); await Bun.sleep(700)"], { socket, who: "api:bun -e", foot: { ram: 400, cpu: 100 }, onPeak: (foot) => (peak = foot) }, { sampleMs: 150, firstSampleMs: 150, ps: sampleGroup });
    expect(code).toBe(0);
    expect(peak?.ram).toBeGreaterThanOrEqual(48);
    expect(peak?.cpu).toBeGreaterThanOrEqual(0);
  });

  test("an answer other than ok ends the run before the command starts, with the reason of the server", async () => {
    await serve();
    const marker = join(paths.home, "ran");
    const peaks: Footprint[] = [];
    // A bad measure leaves a null in the history, and JSON keeps the null. The footprint below has that shape, thus the `any` of JSON.parse stands for it.
    const foot: Footprint = JSON.parse('{"ram":10,"cpu":null}');
    await expect(runWithPermit(["sh", "-c", `touch ${marker}`], { socket, who: "api:sh", foot, onPeak: (peak) => peaks.push(peak) })).rejects.toThrow("bell-labs permit got no permit for api:sh: take gives a who and a foot { ram, cpu }");
    expect([existsSync(marker), peaks]).toEqual([false, []]);
    expect((await permitStatus(socket)).holders).toEqual([]);
  });

  test("the wait line names the share that the server reserves, not the prediction", async () => {
    await serve({ ram: 100, cpu: 100 });
    const holder = await open();
    expect((await holder.take("api-265 api:go test", { ram: 70, cpu: 70 })).op).toBe("ok");
    const lines: string[] = [];
    const original = console.error;
    console.error = (line: string) => void lines.push(line);
    try {
      const running = runWithPermit(["sh", "-c", "exit 0"], { socket, who: "api:sh", foot: { ram: 5000, cpu: 5000 }, onPeak: () => {} });
      for (let i = 0; i < 100 && lines.length === 0; i++) await Bun.sleep(20);
      expect(lines).toEqual(["bell-labs permit: api:sh waits for 100 MiB, 100% of a core. bell-labs permit status shows the queue."]);
      holder.close();
      expect(await running).toBe(0);
    } finally {
      console.error = original;
    }
  });

  test("a command that a signal ends exits with 128 and the signal, and the permit is free again", async () => {
    await serve();
    const code = await runWithPermit(["sh", "-c", "kill -TERM $$"], { socket, who: "api:sh", foot: { ram: 10, cpu: 1 }, onPeak: () => {} });
    expect(code).toBe(143);
    expect((await permitStatus(socket)).holders).toEqual([]);
  });

  test("a command that does not exist fails the run, records no footprint, and the permit is free again", async () => {
    await serve();
    const peaks: Footprint[] = [];
    await expect(runWithPermit(["no-such-command-bell-labs"], { socket, who: "api:no-such", foot: { ram: 10, cpu: 1 }, onPeak: (peak) => peaks.push(peak) })).rejects.toThrow("no-such-command-bell-labs");
    expect(peaks).toEqual([]);
    expect((await permitStatus(socket)).holders).toEqual([]);
  });
});

describe("the CLI", () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, "--home", paths.home, "--machine", paths.machine, ...args], { encoding: "utf8", cwd: paths.home });

  test("permit records the peak of the command under the key of the repo, status shows it, a missing server is started then stopped, and its log starts again", async () => {
    writeFileSync(join(paths.machine, "permits.sock.log"), "junk from an old server\n");
    const run = cli("permit", "--repo", "api", "--", "sh", "-c", "sleep 0.15; echo out; echo err >&2; exit 0");
    expect([run.status, run.stdout, run.stderr]).toEqual([0, "out\n", "err\n"]);
    const history = readFootprints(join(paths.machine, "footprints.json"));
    expect(Object.keys(history)).toEqual(["api:sh"]);
    expect(history["api:sh"][0].ram).toBeGreaterThanOrEqual(0);
    const status = cli("permit", "status");
    expect(status.status).toBe(0);
    expect(status.stdout).toContain("Budget: ");
    expect(await permitAlive(socket)).toBe(true);
    cli("permit", "stop");
    for (let i = 0; i < 100 && (await permitAlive(socket)); i++) await Bun.sleep(20);
    expect(await permitAlive(socket)).toBe(false);
    const log = readFileSync(join(paths.machine, "permits.sock.log"), "utf8");
    expect(log).not.toContain("junk from an old server");
    expect(log).toContain("serving");
  });

  test("a history above the budget of a running server reserves that budget, also after a change of permits.json", async () => {
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 100, cpu: 100 } });
    await serveApart();
    writeJson(join(paths.machine, "permits.json"), { budget: { ram: 1000, cpu: 800 } });
    writeJson(join(paths.machine, "footprints.json"), { "api:sh": [{ ram: 5000, cpu: 5000 }] });
    const marker = join(paths.home, "ran");
    const run = cli("permit", "--repo", "api", "--", "sh", "-c", `sleep 0.2; touch ${marker}; exit 0`);
    expect([run.status, run.stderr]).toEqual([0, ""]);
    expect(existsSync(marker)).toBe(true);
    const runs = readFootprints(join(paths.machine, "footprints.json"))["api:sh"];
    expect(runs).toHaveLength(2);
    expect(runs[1].ram).toBeLessThan(5000);
    expect(runs[1].cpu).toBeLessThan(5000);
  });

  test("permit stop shows the table and exits with 1 while a permit is held", async () => {
    await serveApart();
    const holder = await open();
    expect((await holder.take("api-265 api:go test", { ram: 30, cpu: 30 })).op).toBe("ok");
    const refused = cli("permit", "stop");
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain("holds 1 permit(s), and 0 run(s) wait");
    expect(refused.stdout).toContain("| 1 | api-265 api:go test | 30 MiB, 30% of a core |");
    expect(await permitAlive(socket)).toBe(true);
    holder.close();
    for (let i = 0; i < 100 && (await permitStatus(socket)).holders.length > 0; i++) await Bun.sleep(20);
    expect(cli("permit", "stop").status).toBe(0);
  });

  test("permit with no command is a usage error, and permit status with no server fails with a clear reason", () => {
    const none = cli("permit");
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("permit takes -- <command>");
    const status = cli("permit", "status", "--machine", join(paths.home, "empty-machine"));
    expect(status.status).toBe(1);
    expect(status.stderr).toContain("ENOENT");
  });

  test("permit-server serves in the foreground until SIGTERM, then removes its socket", async () => {
    const child = spawnSync(process.execPath, [CLI, "--home", paths.home, "--machine", paths.machine, "permit-server"], { encoding: "utf8", timeout: 1500, killSignal: "SIGTERM" });
    // spawnSync reports its timeout as an ErrnoException with the code ETIMEDOUT.
    expect((child.error as NodeJS.ErrnoException).code).toBe("ETIMEDOUT");
    expect(child.stdout).toContain(`The permit server serves ${socket}.`);
    expect(existsSync(socket)).toBe(false);
  });
});
