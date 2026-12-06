/**
 * Pi project trust controls project extensions, not tool calls. This gate adds
 * user-level boundaries for risky host access and parent conversation disclosure.
 * It is an accident and privacy guard, not an operating-system sandbox.
 */

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type ToolCallEvent = {
  toolName: string;
  input?: Record<string, unknown>;
};

export type ToolCallContext = {
  cwd: string;
  hasUI: boolean;
  ui: {
    confirm(title: string, message: string): Promise<boolean>;
  };
};

export type ToolCallDecision = { block: true; reason: string } | undefined;

export type BeforeAgentStartEvent = {
  systemPromptOptions: {
    promptGuidelines: string[];
  };
};

export type PermissionGateEvent = ToolCallEvent | BeforeAgentStartEvent;
export type PermissionGateEventName = "before_agent_start" | "tool_call";
export type PermissionGateHandler = (
  event: PermissionGateEvent,
  ctx: ToolCallContext,
) => Promise<ToolCallDecision | void> | ToolCallDecision | void;

type GateCommandContext = {
  ui: {
    notify(message: string, level?: string): void;
  };
};

type Pi = {
  on(event: PermissionGateEventName, handler: PermissionGateHandler): void;
  registerCommand(
    name: string,
    command: { description: string; handler(args: string, ctx: GateCommandContext): Promise<void> | void },
  ): void;
};

/**
 * `pattern` is a cheap test on the raw text, so that most commands skip the parser.
 * It is loose on purpose, because it also meets quoted text such as a grep pattern
 * that holds `rm -f`. Only `matches`, which reads the parsed words of one simple
 * command, decides.
 */
type CommandRule = {
  pattern: RegExp;
  reason: string;
  matches: (name: string, args: string[], sh: Shell, cwd: string) => boolean;
};

type Shell = typeof import("../../ste/shell.ts");

const hasShortFlag = (args: string[], letters: RegExp) => args.some((a) => /^-[^-]/.test(a) && letters.test(a.slice(1)));

const git = (sub: string, test: (args: string[]) => boolean) => (name: string, args: string[], sh: Shell) => {
  if (name !== "git") return false;
  const [actual, rest] = sh.gitSubcommand(args);
  return actual === sub && test(rest);
};

const commandRules: CommandRule[] = [
  {
    pattern: /\brm\b/,
    reason: "recursive file removal",
    matches: (name, args, _sh, cwd) =>
      name === "rm" &&
      (args.includes("--recursive") || hasShortFlag(args, /[rR]/)) &&
      !recursiveRmTargetsInsideProject(cwd, args),
  },
  {
    pattern: /\bsudo\b/,
    reason: "elevated command",
    matches: (name) => name === "sudo",
  },
  {
    pattern: /\b(?:chmod|chown)\b/,
    reason: "broad permission change",
    matches: (name, args) =>
      (name === "chmod" || name === "chown") &&
      (args.includes("777") || args.includes("--recursive") || hasShortFlag(args, /R/)),
  },
  {
    pattern: /\bgit\b[\s\S]*\breset\b/,
    reason: "destructive Git reset",
    matches: git("reset", (args) => args.includes("--hard")),
  },
  {
    pattern: /\bgit\b[\s\S]*\bclean\b/,
    reason: "untracked-file removal",
    matches: git("clean", (args) => args.includes("--force") || hasShortFlag(args, /f/)),
  },
  {
    pattern: /\bgit\b[\s\S]*\b(?:checkout|restore)\b/,
    reason: "working-tree restoration",
    matches: (name, args, sh) =>
      git("checkout", (rest) => rest.includes("--"))(name, args, sh) || git("restore", restoresWorkingTree)(name, args, sh),
  },
  {
    // `--force-with-lease` and `--force-if-includes` refuse to drop commits that the
    // pusher has not seen. `--force`, `-f`, and a `+<refspec>` drop them.
    pattern: /\bgit\b[\s\S]*\bpush\b/,
    reason: "forced Git push",
    matches: git("push", (args) => args.includes("--force") || hasShortFlag(args, /f/) || args.some((a) => a.startsWith("+"))),
  },
];

/** `git restore --staged` changes only the index: the work in the files stays. */
function restoresWorkingTree(args: string[]): boolean {
  const staged = args.includes("--staged") || hasShortFlag(args, /S/);
  const worktree = args.includes("--worktree") || hasShortFlag(args, /W/);
  return !staged || worktree;
}

const filesystemMutation =
  /(?:^|[;&|\n]\s*)(?:command\s+|env(?:\s+-[^\s]+|\s+[A-Za-z_][A-Za-z0-9_]*=[^\s]+)*\s+|bell-labs\s+permit\b[^;&|\n]*?\s--\s+)?(?:chmod|chown|cp|dd|install|ln|mkdir|mktemp|mv|rm|tee|touch|truncate)\b/;
const mutationCommands = new Set(["chmod", "chown", "cp", "dd", "install", "ln", "mkdir", "mktemp", "mv", "rm", "tee", "touch", "truncate"]);
const pathPrefix = /^(?:\/|~(?:\/|$)|\$HOME(?:\/|$)|\$\{HOME\}(?:\/|$)|\.\.?(?:\/|$))/;
// These commands write only their destination: the last operand, or the folder of `-t`.
// Their other operands are files that they read.
const destinationOnly = new Set(["cp", "install", "ln"]);
const DEVICE = /^\/dev\/(?:null|stdout|stderr|fd\/\d+)$/;

const PREVIEW_LIMIT = 500;
// The directory is inside the project, thus the write checks below let it without a
// prompt. The agent makes it on the first write. A session start does not make it,
// because that puts a `tmp/` directory into each project that Pi opens.
const PI_TEMP_GUIDELINE =
  "Store temporary files under tmp/pi/ at the root of the active project, not under /tmp.";

const preview = (text: string): string =>
  text.length <= PREVIEW_LIMIT ? text : `${text.slice(0, PREVIEW_LIMIT)}…`;

const expandHome = (path: string): string => {
  for (const home of ["~", "$HOME", "${HOME}"]) {
    if (path === home) return homedir();
    if (path.startsWith(`${home}/`)) return resolve(homedir(), path.slice(home.length + 1));
  }
  return path;
};

/** Pi strips a leading `@`, expands `~/`, and reads a `file://` URL in the path of `write` and `edit`. */
const toolPath = (path: string): string => {
  const bare = path.startsWith("@") ? path.slice(1) : path;
  return bare.startsWith("file://") ? fileURLToPath(bare) : expandHome(bare);
};

const within = (root: string, path: string, rootItself: boolean): boolean => {
  const rel = relative(root, path);
  return rel === "" ? rootItself : rel !== ".." && !rel.startsWith(`..${sep}`);
};

const projectRoots = new Map<string, string>();

/**
 * The Git top-level folder of the working folder, else the working folder. `--show-cdup`
 * keeps the spelling of the working folder; a real path from `--show-toplevel` would not
 * match it under a link such as /var on macOS.
 */
const projectRoot = (cwd: string): string => {
  let root = projectRoots.get(cwd);
  if (root === undefined) {
    const r = spawnSync("git", ["rev-parse", "--show-cdup"], { cwd, encoding: "utf8" });
    root = resolve(cwd, r.status === 0 ? r.stdout.trim() : "");
    projectRoots.set(cwd, root);
  }
  return root;
};

/**
 * Folders outside the project that hold no user data or repository history: the
 * temporary folders, the roots of `PI_GATE_WRITE_ROOTS` (separated by colons), and the
 * output files of pi-subagents. A change of the folder itself still asks.
 */
let rootsCache: { key: string; roots: string[] } | undefined;

const writeRoots = (): string[] => {
  const key = process.env.PI_GATE_WRITE_ROOTS ?? "";
  if (rootsCache?.key === key) return rootsCache.roots;
  const roots = new Set(["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp", tmpdir()]);
  try {
    roots.add(realpathSync(tmpdir()));
  } catch {
    // A missing temporary folder leaves the other roots.
  }
  for (const root of key.split(":")) if (root) roots.add(resolve(expandHome(root)));
  rootsCache = { key, roots: [...roots] };
  return rootsCache.roots;
};

// pi-subagents writes the output files of a child under ~/.pi/agent/sessions/<project>/subagent-artifacts/.
const isSubagentArtifact = (path: string): boolean => {
  const parts = relative(join(homedir(), ".pi", "agent", "sessions"), path).split(sep);
  return parts.length > 2 && parts[0] !== ".." && parts[1] === "subagent-artifacts";
};

/** A path that the agent can change without a confirmation. */
const inside = (cwd: string, path: string): boolean => {
  const target = resolve(cwd, expandHome(path));
  return within(projectRoot(cwd), target, true) || writeRoots().some((root) => within(root, target, false)) || isSubagentArtifact(target);
};

// `rm -r` on in-project targets is routine agent work, so only a target that resolves
// outside the project keeps the gate. Options never name targets.
const recursiveRmTargetsInsideProject = (cwd: string, args: string[]): boolean => {
  const tail = args.includes("--") ? args.slice(args.indexOf("--") + 1) : args;
  const targets = tail.filter((arg) => !arg.startsWith("-"));
  return targets.length > 0 && targets.every((target) => inside(cwd, target));
};

// pi loads this file through a symlink in its extensions directory. The real path
// finds ste/shell.ts, whatever way jiti resolves a relative import from a symlink.
const shellPath = join(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..", "ste", "shell.ts");
let shellModule: Promise<typeof import("../../ste/shell.ts")> | undefined;
const loadShell = () => (shellModule ??= import(pathToFileURL(shellPath).href));

/** The words of each simple command, or `undefined` when the parser cannot read the script. */
const parseCommands = async (command: string) => (await loadShell()).parseCommands(command);

/** The reason of the first risky rule that a real command meets, not quoted text. */
const riskyCommandReason = async (cwd: string, command: string): Promise<string | undefined> => {
  const candidates = commandRules.filter((rule) => rule.pattern.test(command));
  if (candidates.length === 0) return undefined;
  const commands = await parseCommands(command);
  // A script that the gate cannot read fails closed.
  if (!commands) return "a command that the gate cannot parse";
  const sh = await loadShell();
  for (const words of commands) {
    const [name, ...args] = sh.unwrap(words);
    const rule = name ? candidates.find((r) => r.matches(name, args, sh, cwd)) : undefined;
    if (rule) return rule.reason;
  }
  return undefined;
};

type ShellFinding = { kind: "external"; path: string } | { kind: "unparsed" };

const writtenPaths = (name: string, args: string[]): string[] => {
  // `dd of=/path` names its output after the equals sign. `if=` is a read.
  if (name === "dd") return args.filter((a) => a.startsWith("of=")).map((a) => a.slice("of=".length));
  if (!destinationOnly.has(name)) return args;
  const short = args.findIndex((a) => a === "-t" || a === "--target-directory");
  if (short >= 0 && args[short + 1]) return [args[short + 1]];
  const long = args.find((a) => a.startsWith("--target-directory="));
  if (long) return [long.slice("--target-directory=".length)];
  return args.filter((a) => !a.startsWith("-")).slice(-1);
};

const externalMutationPath = async (cwd: string, command: string): Promise<ShellFinding | undefined> => {
  if (!filesystemMutation.test(command)) return undefined;

  // This is an accident guard for common shell file commands. The shell can hide
  // a path behind arbitrary code, so operating-system isolation remains the security boundary.
  const commands = await parseCommands(command);
  if (!commands) return { kind: "unparsed" };
  const { unwrap } = await loadShell();
  let externalPath: string | undefined;
  for (const words of commands) {
    const [name, ...args] = unwrap(words);
    if (!name || !mutationCommands.has(name)) continue;
    for (const path of writtenPaths(name, args)) {
      if (!DEVICE.test(path) && pathPrefix.test(path) && !inside(cwd, path)) externalPath = path;
    }
  }
  return externalPath === undefined ? undefined : { kind: "external", path: externalPath };
};

const inheritedContextInScript = /\b(?:context|defaultContext)\b["'`]?\s*:\s*(["'`])(?:fork|profile)\1/;

const requestsParentTranscript = (value: unknown, key?: string): boolean => {
  if (key === "workflowScript" && typeof value === "string") {
    return inheritedContextInScript.test(value);
  }
  if (Array.isArray(value)) return value.some((item) => requestsParentTranscript(item));
  if (typeof value !== "object" || value === null) return false;

  return Object.entries(value).some(([childKey, child]) => {
    if (
      (childKey === "context" || childKey === "defaultContext") &&
      (child === "fork" || child === "profile")
    ) {
      return true;
    }
    return requestsParentTranscript(child, childKey);
  });
};

const request = async (
  ctx: ToolCallContext,
  title: string,
  message: string,
): Promise<ToolCallDecision> => {
  if (!ctx.hasUI) return { block: true, reason: `${title} blocked because no confirmation UI is available` };
  return (await ctx.ui.confirm(title, message)) ? undefined : { block: true, reason: "Blocked by user" };
};

export type GateMode = "strict" | "unattended";

// `/gate` overrides PI_GATE_MODE for the rest of this Pi process. Registration seeds
// the mode from the environment again.
let mode: GateMode = "strict";

// Unattended mode answers each confirmation on its own, so an overnight run never
// stalls: the fact that would prompt becomes a denial the agent can route around.
const confirmOrDeny = async (
  ctx: ToolCallContext,
  title: string,
  fact: string,
  detail: string,
): Promise<ToolCallDecision> =>
  mode === "unattended"
    ? { block: true, reason: `Unattended mode denied: ${fact}` }
    : request(ctx, title, `${fact}:\n\n${detail}`);

export default function registerPermissionGate(pi: Pi) {
  mode = process.env.PI_GATE_MODE === "unattended" ? "unattended" : "strict";

  pi.on("before_agent_start", (event) => {
    if (!("systemPromptOptions" in event)) return;
    if (!event.systemPromptOptions.promptGuidelines.includes(PI_TEMP_GUIDELINE)) {
      event.systemPromptOptions.promptGuidelines.push(PI_TEMP_GUIDELINE);
    }
  });

  pi.registerCommand("gate", {
    description: "Show or set the permission gate mode: /gate strict or /gate unattended",
    handler: async (args, ctx) => {
      const requested = args.trim().toLowerCase();
      if (requested === "strict" || requested === "unattended") {
        mode = requested;
        ctx.ui.notify(`Permission gate mode: ${mode}`, "info");
      } else if (requested === "") {
        ctx.ui.notify(
          mode === "unattended"
            ? "Permission gate mode: unattended (in-project work runs; gated actions are denied without asking)"
            : "Permission gate mode: strict (gated actions ask for confirmation)",
          "info",
        );
      } else {
        ctx.ui.notify(`Unknown permission gate mode "${requested}"; use strict or unattended`, "error");
      }
    },
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!("toolName" in event)) return;
    if (event.toolName === "subagent" && requestsParentTranscript(event.input)) {
      return {
        block: true,
        reason: "Forked subagent context is disabled; send the child an explicit task instead",
      };
    }

    if (event.toolName === "bash") {
      const command = typeof event.input?.command === "string" ? event.input.command : "";
      const finding = await externalMutationPath(ctx.cwd, command);
      if (finding?.kind === "external") {
        return confirmOrDeny(
          ctx,
          "Confirm host command",
          `filesystem command references a path outside the active project (${finding.path})`,
          preview(command),
        );
      }
      if (finding?.kind === "unparsed") {
        return confirmOrDeny(ctx, "Confirm host command", "filesystem command that the gate cannot parse", preview(command));
      }
      const reason = await riskyCommandReason(ctx.cwd, command);
      if (reason) return confirmOrDeny(ctx, "Confirm host command", reason, preview(command));
    }

    if (event.toolName === "write" || event.toolName === "edit") {
      const path = typeof event.input?.path === "string" ? event.input.path : "";
      if (path && !inside(ctx.cwd, toolPath(path))) {
        return confirmOrDeny(ctx, "Confirm external write", `write outside the active project (${path})`, preview(path));
      }
    }

    return undefined;
  });
}
