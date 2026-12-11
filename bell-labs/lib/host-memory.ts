import { dlopen, ptr } from "bun:ffi";
import { freemem } from "node:os";
import { run } from "./state.ts";

const MiB = 2 ** 20;

const libproc =
  process.platform === "darwin" ? dlopen("/usr/lib/libproc.dylib", { proc_pid_rusage: { args: ["i32", "i32", "ptr"], returns: "i32" } }) : undefined;

/** `struct rusage_info_v0` of <sys/resource.h>: a uuid of 16 bytes, then ten 64-bit counters. */
const RUSAGE_INFO_V0 = 0;
const RUSAGE_WORDS = 12;
const PHYS_FOOTPRINT = 9;

/**
 * The physical footprint of a process in MiB, the number that Activity Monitor shows. The RSS of `ps` leaves out the pages
 * that macOS compressed or swapped, thus on a full machine it shows a small part of the load, and it counts the pages of
 * files that macOS takes back at no cost. Undefined on another system, for a process that ended, and for one of another user.
 */
export const processRam = (pid: number): number | undefined => {
  if (!libproc) return undefined;
  const usage = new BigUint64Array(RUSAGE_WORDS);
  return libproc.symbols.proc_pid_rusage(pid, RUSAGE_INFO_V0, ptr(usage)) === 0 ? Number(usage[PHYS_FOOTPRINT]) / MiB : undefined;
};

/**
 * The RAM that a new program can take with no compression and no swap, in MiB. On macOS, it is the free pages and the pages
 * that the system takes back at no cost. `os.freemem` gives only the free pages there. Undefined when `sysctl` fails.
 */
export const availableRam = (): number | undefined => {
  if (process.platform !== "darwin") return Math.floor(freemem() / MiB);
  const r = run("sysctl", ["-n", "hw.pagesize", "vm.page_free_count", "vm.page_pageable_external_count", "vm.page_purgeable_count"]);
  const values = r.out.split("\n").map(Number);
  if (!r.ok || values.length !== 4 || !values.every(Number.isFinite)) return undefined;
  const [pageSize, free, files, purgeable] = values;
  return Math.floor((pageSize * (free + files + purgeable)) / MiB);
};
