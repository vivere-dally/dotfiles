import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { availableRam, processRam } from "../lib/host-memory.ts";

const MiB = 2 ** 20;

describe("the RAM of the real machine", () => {
  test("the available RAM is above 0 and below the RAM of the machine", () => {
    const available = availableRam() ?? Number.NaN;
    expect(available).toBeGreaterThan(0);
    expect(available).toBeLessThan(totalmem() / MiB);
  });

  test.skipIf(process.platform !== "darwin")("the RAM of a process grows with the memory that it writes, and a pid with no process gives undefined", () => {
    const before = processRam(process.pid) ?? Number.NaN;
    const block = Buffer.alloc(128 * MiB, 7);
    expect((processRam(process.pid) ?? 0) - before).toBeGreaterThan(100);
    expect(block[0]).toBe(7);
    expect(processRam(2 ** 30)).toBeUndefined();
  });
});

describe.skipIf(process.platform !== "darwin")("the reading of macOS", () => {
  const path = process.env.PATH;
  let bin: string;

  beforeEach(() => {
    bin = join(mkdtempSync(join(tmpdir(), "bell-labs-host-memory-")), "bin");
    mkdirSync(bin);
    process.env.PATH = bin;
  });
  afterEach(() => {
    process.env.PATH = path;
  });

  const sysctl = (body: string) => writeFileSync(join(bin, "sysctl"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

  test("it sums the free pages, the pages of files, and the purgeable pages", () => {
    sysctl("printf '16384\\n64\\n128\\n64\\n'");
    expect(availableRam()).toBe(4);
  });

  test("a sysctl that fails, or that gives another shape, is no reading", () => {
    sysctl("exit 1");
    expect(availableRam()).toBeUndefined();
    sysctl("printf '16384\\n64\\n'");
    expect(availableRam()).toBeUndefined();
  });
});
