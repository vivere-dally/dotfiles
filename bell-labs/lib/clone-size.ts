import { join } from "node:path";
import { list } from "./clones.ts";
import { readJson, run, update, type Paths } from "./state.ts";

/** The size of a leased clone at which Linus gets an event. Acquire and release clean a clone, thus nothing else bounds a lane that runs for days. */
export const CLONE_LIMIT_GIB = 30;

/** `du` on a clone with a million files takes some seconds, and the watcher waits for it. Thus it measures one clone in this time. */
const MEASURE_EVERY_MS = 60_000;
const MEASURE_AGAIN_MS = 10 * 60_000;
const DU_TIMEOUT_MS = 60_000;

export type Measure = (path: string) => number | undefined;

/** `gib` is null when `du` gave no size. */
type Size = { lane: string; at: number; gib: number | null };
type Sizes = Record<string, Size>;

const sizesFile = (paths: Paths) => join(paths.state, "clone-sizes.json");

/** The disk use of a folder in GiB. `du` fails when a file goes away during its walk, but it still prints the size. */
export const diskUse: Measure = (path) => {
  const kib = Number.parseInt(run("du", ["-skx", path], undefined, undefined, undefined, DU_TIMEOUT_MS).out, 10);
  return Number.isNaN(kib) ? undefined : kib / 2 ** 20;
};

const leasedClones = (paths: Paths) => list(paths).flatMap((c) => (c.lease ? [{ name: c.name, path: c.path, lane: c.lease.lane }] : []));

/** Measures the leased clone whose size is the oldest, when one is due. */
export const measureNext = (paths: Paths, now: number, measure: Measure = diskUse): void => {
  const sizes = readJson<Sizes>(sizesFile(paths), {});
  if (Object.values(sizes).some((s) => now - s.at < MEASURE_EVERY_MS)) return;
  const leased = leasedClones(paths);
  const measuredAt = (c: { name: string; lane: string }) => (sizes[c.name]?.lane === c.lane ? sizes[c.name].at : Number.NEGATIVE_INFINITY);
  const due = leased.filter((c) => now - measuredAt(c) >= MEASURE_AGAIN_MS).sort((a, b) => (measuredAt(a) < measuredAt(b) ? -1 : 1))[0];
  if (!due) return;
  const gib = measure(due.path) ?? null;
  const names = new Set(leased.map((c) => c.name));
  update<Sizes>(sizesFile(paths), {}, (all) => {
    for (const name of Object.keys(all)) if (!names.has(name)) delete all[name];
    all[due.name] = { lane: due.lane, at: now, gib };
  });
};

/** The last size of each leased clone that its present lane has. */
export const cloneSizes = (paths: Paths): { clone: string; lane: string; gib: number }[] => {
  const sizes = readJson<Sizes>(sizesFile(paths), {});
  return leasedClones(paths).flatMap(({ name, lane }) => {
    const size = sizes[name];
    return size?.lane === lane && size.gib !== null ? [{ clone: name, lane, gib: size.gib }] : [];
  });
};

/**
 * The step of a size: 0 below the limit, 1 from the limit, and one more at each double of it. A step goes down only
 * below half of the size that it starts at, so that a clone that moves around the limit gives one event.
 */
export const sizeStep = (gib: number, before: number): number => {
  const step = gib < CLONE_LIMIT_GIB ? 0 : Math.floor(Math.log2(gib / CLONE_LIMIT_GIB)) + 1;
  return step < before && gib >= CLONE_LIMIT_GIB * 2 ** (before - 2) ? before : step;
};
