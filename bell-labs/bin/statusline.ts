#!/usr/bin/env bun
// The status line of each Bell Labs session. Claude Code and agy send the session data on
// stdin. The context use goes to the state folder, where the supervisor reads it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { detectSession } from "../pi/bell-labs.ts";

type CurrentUsage = {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
};

type StatusInput = {
  model?: { display_name?: string };
  context_window?: {
    used_percentage?: number | null;
    total_input_tokens?: number;
    context_window_size?: number;
    current_usage?: CurrentUsage | null;
  };
  transcript_path?: string;
  /** Only agy sends it. It is empty before the first turn. */
  conversation_id?: string;
  cwd?: string;
};

// Claude Code and agy are the only writers of this stdin, and each field is optional in the type.
const input = JSON.parse((await Bun.stdin.text()) || "{}") as StatusInput;
const agy = input.conversation_id !== undefined;
const window = input.context_window;
// `total_input_tokens` of agy is an estimate that can lag behind provider prompt tokens (input + cache).
// Taking the maximum of both against `context_window_size` ensures 40% restarts never fire late.
const currentPrompt = window?.current_usage
  ? (window.current_usage.input_tokens ?? 0) + (window.current_usage.cache_creation_input_tokens ?? 0) + (window.current_usage.cache_read_input_tokens ?? 0)
  : 0;
const agyPromptTokens = Math.max(window?.total_input_tokens ?? 0, currentPrompt);
// The `used_percentage` of agy is relative to its compaction ceiling, about half of the window. Claude Code gives the use of the whole window, thus both harnesses restart at the same use.
const used = agy ? (input.conversation_id && window?.context_window_size ? (100 * agyPromptTokens) / window.context_window_size : undefined) : window?.used_percentage;
// The `transcript_path` of agy names a folder that agy does not write.
const transcript = agy
  ? input.conversation_id && join(homedir(), ".gemini", "antigravity-cli", "brain", input.conversation_id, ".system_generated", "logs", "transcript_full.jsonl")
  : input.transcript_path;
// The home settings of Linus on Claude Code name only the home, thus a session with no role in its home is Linus.
// A plain agy has no Bell Labs environment, thus a session in a home folder is Linus.
const home = process.env.BELL_LABS_HOME ?? (agy ? input.cwd : undefined);
const session = home ? detectSession(process.env, home) : undefined;

const transcriptFile = session ? join(session.home, ".bell-labs", "transcript", session.id) : undefined;
const sameConversation = Boolean(transcript && transcriptFile && existsSync(transcriptFile) && readFileSync(transcriptFile, "utf8").trim() === transcript);

if (session && typeof used === "number") {
  const dir = join(session.home, ".bell-labs", "context");
  const file = join(dir, session.id);
  let recorded = Math.round(used);
  // Keep the high-water mark within one conversation so an unexpected compaction cannot hide a 40% restart from Dijkstra.
  if (sameConversation && existsSync(file)) {
    const previous = Number(readFileSync(file, "utf8").trim());
    if (Number.isFinite(previous) && previous > recorded) recorded = previous;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${recorded}\n`);
}

// The Dijkstra watcher reads the time of the last write of the transcript, and of each transcript of a subagent beside it.
if (session && transcript) {
  const dir = join(session.home, ".bell-labs", "transcript");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, session.id), `${transcript}\n`);
}

const parts = [session ? `${session.role} ${session.id}` : "bell-labs", input.model?.display_name, typeof used === "number" ? `ctx ${Math.round(used)}%` : undefined];
// agy runs this command for each session of the user, below its own line, thus a session outside Bell Labs adds no text.
if (session || !agy) console.log(parts.filter(Boolean).join(" · "));
