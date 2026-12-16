import { dlopen, ptr } from "bun:ffi";
import { readFileSync } from "node:fs";
import { freemem } from "node:os";

const MiB = 2 ** 20;

const libproc =
  process.platform === "darwin" ? dlopen("/usr/lib/libproc.dylib", { proc_pid_rusage: { args: ["i32", "i32", "ptr"], returns: "i32" } }) : undefined;

const libc =
  process.platform === "darwin"
    ? dlopen("/usr/lib/libSystem.B.dylib", { sysctlbyname: { args: ["cstring", "ptr", "ptr", "ptr", "usize"], returns: "i32" } })
    : undefined;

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

/** Reads one unsigned integer `sysctl` key on macOS (32-bit or 64-bit) with no subprocess. */
export const sysctlUint = (name: string): number | undefined => {
  if (!libc) return undefined;
  const buf = new ArrayBuffer(8);
  const len = new BigUint64Array([8n]);
  if (libc.symbols.sysctlbyname(Buffer.from(`${name}\0`), ptr(new Uint8Array(buf)), ptr(len), null, 0) !== 0) return undefined;
  if (len[0] === 4n) return new Uint32Array(buf)[0];
  if (len[0] === 8n) return Number(new BigUint64Array(buf)[0]);
  return undefined;
};

const linuxAvailableRam = (): number => {
  try {
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(readFileSync("/proc/meminfo", "utf8"));
    if (match) return Math.floor(Number(match[1]) / 1024);
  } catch {
    // Fall back to os.freemem when /proc/meminfo is absent.
  }
  return Math.floor(freemem() / MiB);
};

/**
 * The RAM that a new program can take with no compression and no swap, in MiB. On macOS, it is the free pages and the pages
 * that the system takes back at no cost, read through `sysctlbyname`. `os.freemem` gives only the free pages there.
 * Undefined when `sysctlbyname` fails.
 */
export const availableRam = (read: (name: string) => number | undefined = sysctlUint): number | undefined => {
  if (process.platform !== "darwin") return linuxAvailableRam();
  const pageSize = read("hw.pagesize");
  const free = read("vm.page_free_count");
  const files = read("vm.page_pageable_external_count");
  const purgeable = read("vm.page_purgeable_count");
  if (pageSize === undefined || free === undefined || files === undefined || purgeable === undefined) return undefined;
  if (!(pageSize > 0) || ![free, files, purgeable].every((v) => Number.isFinite(v) && v >= 0)) return undefined;
  return Math.floor((pageSize * (free + files + purgeable)) / MiB);
};
