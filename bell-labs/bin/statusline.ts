#!/usr/bin/env bun
// The status line of each Bell Labs session. Claude Code sends the session data on
// stdin. The context use goes to the state folder, where the supervisor reads it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type StatusInput = { model?: { display_name?: string }; context_window?: { used_percentage?: number | null } };

// Claude Code is the only writer of this stdin, and each field is optional in the type.
const input = JSON.parse((await Bun.stdin.text()) || "{}") as StatusInput;
const used = input.context_window?.used_percentage;
const { BELL_LABS_HOME: home, BELL_LABS_ID: id, BELL_LABS_ROLE: role } = process.env;

if (home && id && typeof used === "number") {
  const dir = join(home, ".bell-labs", "context");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, id), `${Math.round(used)}\n`);
}

const parts = [`${role ?? "bell-labs"} ${id ?? ""}`.trim(), input.model?.display_name, typeof used === "number" ? `ctx ${Math.round(used)}%` : undefined];
console.log(parts.filter(Boolean).join(" · "));
