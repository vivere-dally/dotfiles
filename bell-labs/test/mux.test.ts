import { describe, expect, test } from "bun:test";
import { detectMux, type Runner, rexMux } from "../lib/mux.ts";
import type { Result } from "../lib/state.ts";

const BLOCK = "block:01a2326d-3a37-722e-9660-cf22b831e2c0";

/** Answers each `rex` call from `answers` by its first words, and records the calls. */
const fakeRex = (answers: Record<string, Result>) => {
  const calls: string[][] = [];
  const rex: Runner = (args) => {
    calls.push(args);
    const key = Object.keys(answers).find((k) => args.join(" ").startsWith(k));
    return key ? answers[key] : { ok: false, out: "", err: `no answer for ${args.join(" ")}` };
  };
  return { rex, calls };
};
const ok = (out: unknown): Result => ({ ok: true, out: typeof out === "string" ? out : JSON.stringify(out), err: "" });

describe("detection", () => {
  test("a terminal of Rex gets Rex, each other terminal gets tmux", () => {
    expect(detectMux({ REX_BLOCK: BLOCK, TMUX: "/tmp/tmux-501/default" })).toBe("rex");
    expect(detectMux({ TMUX: "/tmp/tmux-501/default" })).toBe("tmux");
    expect(detectMux({})).toBe("tmux");
  });
});

describe("the Rex multiplexer", () => {
  const window = { name: "api-264", cwd: "/work", env: { BELL_LABS_ROLE: "ken" }, command: ["claude", "--name", "api-264"] };

  test("a new session starts the agent directly, with its variables, and the block id is the target", () => {
    const { rex, calls } = fakeRex({ new: ok({ session_id: "session:1", initial_windows: [{ window_id: "window:1", block_ids: [BLOCK] }] }) });
    expect(rexMux(rex).open("bell-labs-work", false, window)).toEqual(ok(BLOCK));
    expect(calls[0]).toEqual([
      "new", "bell-labs-work", "--window", "api-264", "--keep-open", "--shell", "none", "-c", "/work", "--json",
      "--", "/usr/bin/env", "BELL_LABS_ROLE=ken", "claude", "--name", "api-264",
    ]);
  });

  test("a session that exists gets a new window, and the focus stays where the user is", () => {
    const { rex, calls } = fakeRex({ "window new": ok({ window_id: "window:2", block_ids: [BLOCK] }) });
    expect(rexMux(rex).open("bell-labs-work", true, window).out).toBe(BLOCK);
    expect(calls[0].slice(0, 5)).toEqual(["window", "new", "-s", "bell-labs-work", "api-264"]);
    expect(calls[0]).toContain("--focus=false");
  });

  test("the window names come from the labels, and a missing session gives no names", () => {
    expect(rexMux(fakeRex({ "window ls": ok({ windows: [{ label: "dijkstra-1" }, { label: "api-264" }] }) }).rex).windowNames("s")).toEqual(["dijkstra-1", "api-264"]);
    expect(rexMux(fakeRex({}).rex).windowNames("s")).toBeUndefined();
  });

  test("a pane runs while its program runs, is dead after the program exits, and is gone after a close", () => {
    const running = fakeRex({ "block call": ok({ last_exit: null, child: { name: "2.1.330" }, foreground: { name: "2.1.330" } }) });
    expect(rexMux(running.rex).look(BLOCK)).toEqual({ exists: true, dead: false, command: "2.1.330" });
    expect(running.calls[0]).toEqual(["block", "call", "-s", BLOCK, "-b", BLOCK, "process"]);
    expect(rexMux(fakeRex({ "block call": ok({ last_exit: { exit_code: 0 }, home: "/Users/x" }) }).rex).look(BLOCK)).toEqual({ exists: true, dead: true, command: "" });
    expect(rexMux(fakeRex({}).rex).look(BLOCK)).toEqual({ exists: false, dead: true, command: "" });
    expect(rexMux(fakeRex({}).rex).looks([BLOCK]).size).toBe(0);
  });

  test("a message goes in as one bracketed paste, then Enter", () => {
    const { rex, calls } = fakeRex({ "block call": ok("{}"), "send-key": ok("") });
    expect(rexMux(rex).paste(BLOCK, "line one\nline two", () => {}).ok).toBe(true);
    expect(JSON.parse(calls[0][7])).toEqual({ data: "\u001b[200~line one\nline two\u001b[201~" });
    expect(calls[1]).toEqual(["send-key", "-s", BLOCK, "-b", BLOCK, "enter"]);
  });

  test("a capture keeps only the last lines", () => {
    expect(rexMux(fakeRex({ "block capture": ok("a\nb\nc\nd") }).rex).capture(BLOCK, 2).out).toBe("c\nd");
  });
});
