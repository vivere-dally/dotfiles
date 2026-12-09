#!/usr/bin/env bun
// The status line of each Bell Labs session. Claude Code sends the session data on
// stdin. The context use goes to the state folder, where the supervisor reads it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectSession } from "../pi/bell-labs.ts";

type StatusInput = { model?: { display_name?: string }; context_window?: { used_percentage?: number | null }; transcript_path?: string };

// Claude Code is the only writer of this stdin, and each field is optional in the type.
const input = JSON.parse((await Bun.stdin.text()) || "{}") as StatusInput;
const used = input.context_window?.used_percentage;
const home = process.env.BELL_LABS_HOME;
// The home settings of Linus name only the home, thus a session with no role in its home is Linus.
const session = home ? detectSession(process.env, home) : undefined;

if (session && typeof used === "number") {
  const dir = join(session.home, ".bell-labs", "context");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, session.id), `${Math.round(used)}\n`);
}

// The Dijkstra watcher reads the time of the last write of the transcript, and of each transcript of a subagent beside it.
if (session && input.transcript_path) {
  const dir = join(session.home, ".bell-labs", "transcript");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, session.id), `${input.transcript_path}\n`);
}

const parts = [session ? `${session.role} ${session.id}` : "bell-labs", input.model?.display_name, typeof used === "number" ? `ctx ${Math.round(used)}%` : undefined];
console.log(parts.filter(Boolean).join(" · "));
