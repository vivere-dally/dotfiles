import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { listGoals } from "./goals.ts";
import { readMemoryEntries } from "./memory.ts";
import { readJson, update, writeJson, type Paths } from "./state.ts";

export const INVARIANTS_FILE = "invariants.json";

export type InvariantLedger = { sealedAt: string; hashes: Record<string, string> };
export type InvariantCheck = {
  ok: boolean;
  modified: string[];
  deleted: string[];
  unsealed: string[];
  warnings: string[];
};

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const ledgerFile = (paths: Paths): string => join(paths.state, INVARIANTS_FILE);

/**
 * Computes current SHA-256 digests for every user-owned invariant in the home:
 * - Every `owner: user` memory file under `.bell-labs/memory/<scope>/*.md`
 * - Every active goal's `## Vision` section under `.bell-labs/goals/<slug>.md`
 */
export const currentInvariants = (paths: Paths): Record<string, string> => {
  const hashes: Record<string, string> = {};
  const memRoot = join(paths.state, "memory");
  if (existsSync(memRoot)) {
    for (const scope of readdirSync(memRoot).sort()) {
      const scopeDir = join(memRoot, scope);
      if (!statSync(scopeDir).isDirectory()) continue;
      for (const entry of readMemoryEntries(scopeDir)) {
        if (entry.owner === "user") hashes[`memory/${scope}/${entry.file}`] = sha256(entry.raw);
      }
    }
  }
  for (const goal of listGoals(paths)) {
    if (goal.vision) hashes[`goal/${goal.slug}#vision`] = sha256(goal.vision);
  }
  return hashes;
};

/** Seals all current user invariants into `.bell-labs/invariants.json`. Run only after explicit user approval. */
export const sealInvariants = (paths: Paths, now = new Date()): { sealedAt: string; count: number; keys: string[] } => {
  const hashes = currentInvariants(paths);
  const sealedAt = now.toISOString();
  writeJson(ledgerFile(paths), { sealedAt, hashes } satisfies InvariantLedger);
  const keys = Object.keys(hashes).sort();
  return { sealedAt, count: keys.length, keys };
};

/**
 * Seals only newly added (unsealed) invariants while keeping existing sealed hashes untouched,
 * so a distillation commit can never silently absorb an unauthorized edit or deletion.
 */
export const sealNewInvariants = (
  paths: Paths,
  now = new Date(),
): { sealedAt: string; sealedNew: number; total: number; modified: string[]; deleted: string[] } => {
  const check = checkInvariants(paths);
  const live = currentInvariants(paths);
  const sealedAt = now.toISOString();
  let total = 0;
  if (check.unsealed.length > 0 || !existsSync(ledgerFile(paths))) {
    update<InvariantLedger>(ledgerFile(paths), { sealedAt, hashes: {} }, (ledger) => {
      ledger.sealedAt = sealedAt;
      ledger.hashes ??= {};
      for (const key of check.unsealed) {
        if (key in live) ledger.hashes[key] = live[key];
      }
      total = Object.keys(ledger.hashes).length;
    });
  } else {
    total = Object.keys(readJson<InvariantLedger>(ledgerFile(paths), { sealedAt: "", hashes: {} }).hashes ?? {}).length;
  }
  return { sealedAt, sealedNew: check.unsealed.length, total, modified: check.modified, deleted: check.deleted };
};

/** Removes a single key from `.bell-labs/invariants.json` (used when archiving a finished goal). */
export const unsealInvariant = (paths: Paths, key: string): boolean => {
  const file = ledgerFile(paths);
  if (!existsSync(file)) return false;
  let removed = false;
  update<InvariantLedger>(file, { sealedAt: "", hashes: {} }, (ledger) => {
    if (ledger.hashes && key in ledger.hashes) {
      delete ledger.hashes[key];
      removed = true;
    }
  });
  return removed;
};

/** Compares live `owner: user` memories and active goal `## Vision` sections against `.bell-labs/invariants.json`. */
export const checkInvariants = (paths: Paths): InvariantCheck => {
  const live = currentInvariants(paths);
  const file = ledgerFile(paths);
  const ledger = existsSync(file) ? readJson<InvariantLedger>(file, { sealedAt: "", hashes: {} }) : { sealedAt: "", hashes: {} };
  const sealed = ledger.hashes ?? {};
  const modified: string[] = [];
  const deleted: string[] = [];
  const unsealed: string[] = [];

  for (const [key, digest] of Object.entries(sealed).sort(([a], [b]) => a.localeCompare(b))) {
    if (!(key in live)) deleted.push(key);
    else if (live[key] !== digest) modified.push(key);
  }
  for (const key of Object.keys(live).sort()) {
    if (!(key in sealed)) unsealed.push(key);
  }

  const warnings: string[] = [];
  if (modified.length) warnings.push(`user invariants were modified without sealing: ${modified.join(", ")}`);
  if (deleted.length) warnings.push(`user invariants were deleted without sealing: ${deleted.join(", ")}`);
  if (unsealed.length) warnings.push(`new user invariants are not sealed yet (run bell-labs invariants seal after user approval): ${unsealed.join(", ")}`);

  return { ok: modified.length === 0 && deleted.length === 0 && unsealed.length === 0, modified, deleted, unsealed, warnings };
};
