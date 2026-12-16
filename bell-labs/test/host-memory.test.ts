import { describe, expect, test } from "bun:test";
import { totalmem } from "node:os";
import { availableRam, processRam, sysctlUint } from "../lib/host-memory.ts";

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

  test.skipIf(process.platform !== "darwin")("sysctlUint reads both 32-bit and 64-bit keys, and returns undefined for an unknown key", () => {
    expect(sysctlUint("hw.pagesize")).toBeGreaterThan(0);
    expect(sysctlUint("vm.page_free_count")).toBeGreaterThanOrEqual(0);
    expect(sysctlUint("vm.page_purgeable_count")).toBeGreaterThanOrEqual(0);
    expect(sysctlUint("bell.labs.no.such.key")).toBeUndefined();
  });
});

describe.skipIf(process.platform !== "darwin")("the reading of macOS", () => {
  const from = (values: Record<string, number | undefined>) => (name: string) => values[name];

  test("it sums the free pages, the pages of files, and the purgeable pages", () => {
    const read = from({
      "hw.pagesize": 16384,
      "vm.page_free_count": 64,
      "vm.page_pageable_external_count": 128,
      "vm.page_purgeable_count": 64,
    });
    expect(availableRam(read)).toBe(4);
  });

  test("a missing or invalid counter is no reading", () => {
    expect(availableRam(from({ "hw.pagesize": 16384, "vm.page_free_count": 64 }))).toBeUndefined();
    expect(
      availableRam(
        from({
          "hw.pagesize": 0,
          "vm.page_free_count": 64,
          "vm.page_pageable_external_count": 128,
          "vm.page_purgeable_count": 64,
        }),
      ),
    ).toBeUndefined();
    expect(
      availableRam(
        from({
          "hw.pagesize": 16384,
          "vm.page_free_count": -1,
          "vm.page_pageable_external_count": 128,
          "vm.page_purgeable_count": 64,
        }),
      ),
    ).toBeUndefined();
  });
});
