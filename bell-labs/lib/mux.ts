import type { Result } from "./state.ts";

export type MuxKind = "tmux" | "rex";
export type Runner = (args: string[], input?: string) => Result;
export type PaneLook = { exists: boolean; dead: boolean; command: string };
export type Window = { name: string; cwd: string; env: Record<string, string>; command: string[] };

/** The terminal multiplexer that holds the window of each spawned session. A target is the id that `open` returns. */
export type Mux = {
  /** The names of the windows of `session`, or undefined when the session does not exist. */
  windowNames: (session: string) => string[] | undefined;
  open: (session: string, exists: boolean, w: Window) => Result;
  look: (target: string) => PaneLook;
  /** The state of each pane in `targets`, by target. A target that is gone is missing from the map. */
  looks: (targets: string[]) => Map<string, { dead: boolean }>;
  /** Types `text` as a bracketed paste, so that a newline in it does not submit, then presses Enter. */
  paste: (target: string, text: string, sleep: (ms: number) => void) => Result;
  /** Sends a single Enter keypress to `target`. */
  enter: (target: string) => Result;
  capture: (target: string, lines: number) => Result;
  close: (target: string) => void;
};

export const tmuxMux = (tmux: Runner): Mux => ({
  windowNames: (session) => (tmux(["has-session", "-t", `=${session}`]).ok ? tmux(["list-windows", "-t", `=${session}`, "-F", "#{window_name}"]).out.split("\n") : undefined),
  open: (session, exists, w) => {
    const env = Object.entries(w.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    // A window id (@N) is unique in the tmux server. A window name is not, thus the id is the target.
    const made = exists
      ? tmux(["new-window", "-d", "-P", "-F", "#{window_id}", "-t", `=${session}:`, "-n", w.name, "-c", w.cwd, ...env, "--", ...w.command])
      : tmux(["new-session", "-d", "-P", "-F", "#{window_id}", "-s", session, "-n", w.name, "-c", w.cwd, ...env, "--", ...w.command]);
    if (made.ok) tmux(["set-option", "-w", "-t", made.out, "remain-on-exit", "on"]);
    return made;
  },
  look: (target) => {
    // While its server runs, tmux answers display-message with success for a window that is gone. list-panes fails.
    const r = tmux(["list-panes", "-t", target, "-f", "#{pane_active}", "-F", "#{pane_dead} #{pane_current_command}"]);
    if (!r.ok) return { exists: false, dead: true, command: "" };
    const [dead, ...command] = r.out.split(" ");
    return { exists: true, dead: dead === "1", command: command.join(" ") };
  },
  // One tmux call for each pane of the server, because a poll every 2 seconds runs this.
  looks: () => {
    const r = tmux(["list-panes", "-a", "-F", "#{window_id} #{pane_dead}"]);
    const panes = new Map<string, { dead: boolean }>();
    if (r.ok) for (const [target, dead] of r.out.split("\n").map((line) => line.split(" "))) if (target) panes.set(target, { dead: dead === "1" });
    return panes;
  },
  paste: (target, text, sleep) => {
    const buffer = `bell-labs-${target}`;
    const loaded = tmux(["load-buffer", "-b", buffer, "-"], text);
    if (!loaded.ok) return loaded;
    tmux(["paste-buffer", "-p", "-d", "-b", buffer, "-t", target]);
    sleep(300);
    return tmux(["send-keys", "-t", target, "Enter"]);
  },
  enter: (target) => tmux(["send-keys", "-t", target, "Enter"]),
  capture: (target, lines) => tmux(["capture-pane", "-p", "-J", "-t", target, "-S", `-${lines}`]),
  close: (target) => {
    tmux(["kill-window", "-t", target]);
  },
});

type RexProcess = { last_exit?: unknown; child?: { name: string }; foreground?: { name: string } };

/**
 * The target is the full id of the terminal block. `-s` takes a block id too and selects the
 * session that holds it, thus a call needs no session label. Without `-s`, Rex looks in the
 * session of the caller's own terminal and does not find the block.
 */
export const rexMux = (rex: Runner): Mux => {
  const look = (target: string): PaneLook => {
    const r = rex(["block", "call", "-s", target, "-b", target, "process"]);
    if (!r.ok) return { exists: false, dead: true, command: "" };
    const p = JSON.parse(r.out) as RexProcess;
    // `--keep-open` keeps the block after its program exits: Rex then reports `last_exit` and no child.
    return { exists: true, dead: !p.child && p.last_exit != null, command: p.foreground?.name ?? p.child?.name ?? "" };
  };
  return {
    windowNames: (session) => {
      const r = rex(["window", "ls", "-s", session, "--json"]);
      return r.ok ? (JSON.parse(r.out) as { windows: { label?: string }[] }).windows.map((w) => w.label ?? "") : undefined;
    },
    open: (session, exists, w) => {
      // The installed Rex CLI has no `--env`, thus env sets the variables, and `--shell none` starts it directly.
      const command = ["/usr/bin/env", ...Object.entries(w.env).map(([k, v]) => `${k}=${v}`), ...w.command];
      const flags = ["--keep-open", "--shell", "none", "-c", w.cwd, "--json"];
      const made = exists
        ? rex(["window", "new", "-s", session, w.name, "--focus=false", ...flags, "--", ...command])
        : rex(["new", session, "--window", w.name, ...flags, "--", ...command]);
      if (!made.ok) return made;
      const out = JSON.parse(made.out) as { block_ids?: string[]; initial_windows?: { block_ids: string[] }[] };
      return { ...made, out: (out.block_ids ?? out.initial_windows?.[0]?.block_ids ?? [])[0] ?? "" };
    },
    look,
    // Rex has no call that reports each block at once, thus this asks once for each target.
    looks: (targets) => {
      const panes = new Map<string, { dead: boolean }>();
      for (const target of targets) {
        const pane = look(target);
        if (pane.exists) panes.set(target, { dead: pane.dead });
      }
      return panes;
    },
    paste: (target, text, sleep) => {
      const written = rex(["block", "call", "-s", target, "-b", target, "write", JSON.stringify({ data: `\u001b[200~${text}\u001b[201~` })]);
      if (!written.ok) return written;
      sleep(300);
      return rex(["send-key", "-s", target, "-b", target, "enter"]);
    },
    enter: (target) => rex(["send-key", "-s", target, "-b", target, "enter"]),
    capture: (target, lines) => {
      const r = rex(["block", "capture", "-s", target, "-b", target, "--unwrap", "--trim"]);
      return r.ok ? { ...r, out: r.out.split("\n").slice(-lines).join("\n") } : r;
    },
    close: (target) => {
      rex(["block", "close", "-s", target, target]);
    },
  };
};

/** Rex sets `REX_BLOCK` in each of its terminals, thus a session started from Rex gets its windows in Rex. */
export const detectMux = (env: Record<string, string | undefined>): MuxKind => (env.REX_BLOCK ? "rex" : "tmux");
