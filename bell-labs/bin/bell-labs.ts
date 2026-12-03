#!/usr/bin/env bun
import { join } from "node:path";
import { acquire, listMarkdown, release, resetSlot } from "../lib/clones.ts";
import { ack, dijkstraWatch, pending, watch } from "../lib/events.ts";
import { panel } from "../lib/panel.ts";
import { gatherMemory, linkMemory, reindexMemory, sharedMemoryDir } from "../lib/memory.ts";
import { halt, kill, PROTOCOL, peek, renderPrompt, resume, ROLE_PROMPTS, type Role, sessionsMarkdown, spawn, statusLineWarnings, steer, teardown, writeLinusSettings } from "../lib/sessions.ts";
import { type Harness, HARNESSES, isDifficulty, isHarness, loadModels, modelsMarkdown, profileFor, recordLinus } from "../lib/rungs.ts";
import { writePiAgents } from "../lib/pi-agents.ts";
import { judgePush } from "../lib/push-guard.ts";
import { checkFindings, reviewTheo } from "../lib/review.ts";
import { DEFAULT_LAND_OPTS, land, landPr, revert, verify } from "../lib/landing.ts";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { budgetFor, defaultFootprint, ensurePermitServer, footprintFile, permitKey, permitStatus, permitStop, predictFootprint, readFootprints, recordFootprint, repoFor, statusMarkdown, withinBudget } from "../lib/permits.ts";
import { runWithPermit } from "../lib/permit-run.ts";
import { servePermits } from "../lib/permit-server.ts";
import { init, type Paths, pathsFor, weeklyTmpClean } from "../lib/state.ts";

const USAGE = `Usage: bell-labs <command>

  init                                   Make the state folder, and make plain claude in the home folder start Linus
  start [--harness <claude|pi>]          What each Linus session runs first: init, tmp weekly, then the prompt of Linus,
                                         the protocol, the handover, the open cards, the pending events, and the sessions.
                                         Records the harness of Linus, whose default profile a spawn takes
  models [--profile <name>]              Show the ladder of the profile: each rung, the difficulties that start there,
                                         and the rung of its reviewers. Names the file of the profiles: .bell-labs/models.json
                                         of the home folder, else the shipped settings/models.json
  panel                                  Name the reviewers of the branch in the current folder, from its diff
  clone acquire <repo> --lane <lane>     Give a clone of <repo> that no lane holds to <lane>, or make one
  clone release <clone> [--lane <lane>] [--force]
                                         Free a clean clone. --force frees the clone of an interrupted lane
  clone list                             Show each clone, its slot, and its lane, as a Markdown table
  slot reset <clone>                     Remove the containers and volumes of the slot stack, and each unused anonymous volume
  memory link <path> <repo>              Point the auto memory of <path> at the shared folder of <repo>
  memory gather <repo>                   Copy the memory of each existing clone of <repo> into its shared folder
  memory reindex <repo>                  Make MEMORY.md of <repo> again from its files
  tmp weekly                             Delete tmp/ of this Linus when the last deletion is 7 days old
  spawn <ken|dijkstra> <id> --cwd <path> [--profile <name>] --difficulty <easy|medium|hard|extreme> [--raise <n>]
                                         Start a session in Rex (from a Rex terminal) or tmux, and count it only when it runs the agent.
                                         The profile gives the harness and the ladder, and its default is the one of the harness of Linus.
                                         The difficulty selects the rung of a Ken (see models); --raise starts <n> rungs higher.
                                         A Dijkstra takes no difficulty: it runs on the dijkstra rung of the profile.
  steer <id> <message>                   Type a message into the pane of a Dijkstra or a Ken
  peek <id> [--lines <n>]                Show the last lines of the pane
  permit [--repo <repo>] -- <command> [args...]
                                         Run the command under a test permit. It reserves the predicted peak of the command in RAM and CPU,
                                         at most the budget, and waits until the budget of the machine has room. It samples the process
                                         group of the command each second and records the peak for the next run
  permit status                          Show the budget of the machine, each permit, and the queue, as a Markdown table
  permit stop                            Stop the permit server when no permit is held and no run waits. Run it after a change to permits.json
  permit-server [--machine <path>]       Serve the permits on the socket of the machine folder, in the foreground
  teardown <id>                          Close the window of a session
  sessions                               Show each session and its state, as a Markdown table
  watch [--timeout <seconds>]            Wait for a lane event for Linus, then print the pending events
  events ack <id>... | --all             Acknowledge events
  dijkstra-watch <id>                    Wait until a lane of the Dijkstra <id> needs it, or until its longest wait
                                         runs out, then print the reasons. Its end starts the next pass
  pi-agents                              Write the Pi files of the subagents from their Claude Code files
  review theo --issue <issue> [--base <branch>]
                                         Run Theo on GLM through Pi for the branch in the current folder
  findings check <lane> [--head <sha>]   Check the findings ledger of a lane against the panel and the head
  verify <lane>                          Check the proof of a lane at waiting-verify:, and write waiting-merge: when it holds
  land <lane> [--dry-run]                Merge the PR of a lane when each landing check holds on its head
  land --pr <url> [--dry-run]            Merge a PR of no lane (a revert) when its state and checks hold
  revert <pr>                            Open the revert PR of a merged PR
  guard-push                             The PreToolUse hook of a Bell Labs session: allow a force-push with a lease of a
                                         lane branch, and deny one of the default branch. Reads the hook input on stdin
  halt                                   Park each lane at a clean state, and stop each Dijkstra
  kill                                   Stop each pane at once
  resume                                 End a halt, so that spawn runs again

The home folder is --home, else BELL_LABS_HOME, else the current folder. The machine folder is --machine, else ~/.bell-labs.`;

const SPAWN_FLAGS = ["--home", "--cwd", "--profile", "--difficulty", "--raise", "--prompt"];

const flag = (args: string[], name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

const main = async (argv: string[]): Promise<unknown> => {
  const home = flag(argv, "--home") ?? process.env.BELL_LABS_HOME ?? process.cwd();
  const valued = new Set(["--home", "--lane", "--cwd", "--profile", "--prompt", "--lines", "--timeout", "--harness", "--issue", "--base", "--head", "--pr", "--difficulty", "--raise", "--repo", "--machine"]);
  const args = argv.filter((a, i) => !a.startsWith("--") && !valued.has(argv[i - 1] ?? ""));
  const paths = pathsFor(home, flag(argv, "--machine") ?? join(homedir(), ".bell-labs"));
  const [group, action, target, extra] = args;
  const need = (value: string | undefined, what: string): string => {
    if (!value) throw new Error(`missing ${what}\n\n${USAGE}`);
    return value;
  };
  const command = ["start", "models", "panel", "spawn", "steer", "peek", "teardown", "sessions", "watch", "dijkstra-watch", "help", "pi-agents", "verify", "land", "revert", "halt", "kill", "resume", "permit", "permit-server"].includes(group ?? "") ? group : `${group} ${action ?? ""}`.trim();
  const harnessArg = flag(argv, "--harness");
  const harnessFlag = harnessArg && isHarness(harnessArg) ? harnessArg : undefined;
  if (harnessArg && !harnessFlag) throw new Error(`--harness takes ${HARNESSES.join(" or ")}, not ${harnessArg}`);
  if (command === "spawn") {
    const unknown = argv.find((a, i) => a.startsWith("--") && !valued.has(argv[i - 1] ?? "") && !SPAWN_FLAGS.includes(a));
    if (unknown) throw new Error(`spawn takes no ${unknown}. It takes ${SPAWN_FLAGS.join(", ")}`);
  }
  switch (command) {
    case "init":
      return { made: init(paths), settings: writeLinusSettings(paths) };
    case "start":
      return startText(paths, harnessFlag ?? "claude");
    case "models": {
      const models = loadModels(paths);
      return modelsMarkdown(models, profileFor(models, paths, flag(argv, "--profile")));
    }
    case "pi-agents":
      return { written: writePiAgents() };
    case "review theo": {
      const r = reviewTheo(process.cwd(), need(flag(argv, "--issue"), "--issue <issue>"), flag(argv, "--base"));
      return `${r.report}\n\n(Head ${r.head}, base ${r.base}. Saved in ${r.file}.)`;
    }
    case "findings check": {
      const r = checkFindings(paths, need(target, "<lane>"), flag(argv, "--head"));
      if (!r.ok) process.exitCode = 1;
      return r;
    }
    case "land": {
      const opts = { ...DEFAULT_LAND_OPTS, dryRun: argv.includes("--dry-run") };
      const pr = flag(argv, "--pr");
      const r = pr ? landPr(pr, opts) : land(paths, need(action, "<lane>"), opts);
      if (r.gaps.length) process.exitCode = 1;
      return r;
    }
    case "verify": {
      const r = verify(paths, need(action, "<lane>"));
      if (r.gaps.length) process.exitCode = 1;
      return r;
    }
    case "revert":
      return revert(need(action, "<pr>"));
    case "halt":
      return halt(paths);
    case "kill":
      return kill(paths);
    case "resume":
      return resume(paths);
    case "panel":
      return panel(paths, process.cwd());
    case "help":
      return USAGE;
    case "clone acquire":
      return acquire(paths, need(target, "<repo>"), need(flag(argv, "--lane"), "--lane <lane>"));
    case "clone release":
      release(paths, need(target, "<clone>"), flag(argv, "--lane"), argv.includes("--force"));
      return { released: target };
    case "clone list":
      return listMarkdown(paths);
    case "slot reset":
      return { warnings: resetSlot(need(target, "<clone>")) };
    case "memory link":
      linkMemory(need(target, "<path>"), sharedMemoryDir(paths, need(extra, "<repo>")));
      return { linked: target };
    case "memory gather":
      return gatherMemory(paths, need(target, "<repo>"));
    case "memory reindex":
      return { indexed: reindexMemory(sharedMemoryDir(paths, need(target, "<repo>"))) };
    case "tmp weekly":
      return { cleaned: weeklyTmpClean(paths) };
    case "spawn": {
      const role = need(action, "<ken|dijkstra>") as Role;
      if (role !== "ken" && role !== "dijkstra") throw new Error(`spawn takes ken or dijkstra, not ${role}`);
      const id = need(target, "<id>");
      const difficultyFlag = flag(argv, "--difficulty");
      const difficulty = difficultyFlag && isDifficulty(difficultyFlag) ? difficultyFlag : undefined;
      if (difficultyFlag && !difficulty) throw new Error(`--difficulty takes easy, medium, hard, or extreme, not ${difficultyFlag}`);
      const raise = Number(flag(argv, "--raise") ?? 0);
      if (!Number.isInteger(raise) || raise < 0) throw new Error(`--raise takes a count of rungs, not ${flag(argv, "--raise")}`);
      return spawn(paths, {
        role,
        id,
        profile: flag(argv, "--profile"),
        cwd: need(flag(argv, "--cwd"), "--cwd <path>"),
        difficulty,
        raise,
        prompt: flag(argv, "--prompt") ?? defaultPrompt(paths, role, id),
      });
    }
    case "steer":
      steer(paths, need(action, "<id>"), need(target, "<message>"));
      return { steered: action };
    case "peek":
      return peek(paths, need(action, "<id>"), Number(flag(argv, "--lines") ?? 80));
    case "permit": {
      const socket = join(paths.machine, "permits.sock");
      if (action === "status") return statusMarkdown(await permitStatus(socket));
      if (action === "stop") {
        const stopped = await permitStop(socket);
        if (stopped.stopped) return { stopped: socket };
        process.exitCode = 1;
        return `${stopped.reason}\n\n${statusMarkdown(await permitStatus(socket))}`;
      }
      const at = argv.indexOf("--");
      const run = argv.slice(at + 1);
      if (at < 0 || run.length === 0) throw new Error(`permit takes -- <command>\n\n${USAGE}`);
      await permitCommand(paths, socket, run, flag(argv, "--repo") ?? repoFor(paths, process.cwd()));
      return undefined;
    }
    case "permit-server": {
      const socket = join(paths.machine, "permits.sock");
      const server = await servePermits(socket, budgetFor(paths.machine));
      const stop = () => void server.close();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return `The permit server serves ${socket}.`;
    }
    case "teardown":
      teardown(paths, need(action, "<id>"));
      return { closed: action };
    case "sessions":
      return sessionsMarkdown(paths);
    case "watch": {
      const timeout = flag(argv, "--timeout");
      return watch(paths, { pollMs: 2000, timeoutMs: timeout ? Number(timeout) * 1000 : undefined, sleep: Bun.sleepSync });
    }
    case "dijkstra-watch":
      return dijkstraWatch(paths, need(action, "<id>"));
    case "events ack":
      return { acknowledged: ack(paths, argv.includes("--all") ? pending(paths).map((e) => e.id) : args.slice(2)) };
    default:
      throw new Error(USAGE);
  }
};

const section = (title: string, file: string): string =>
  `## ${title}\n\n${existsSync(file) ? readFileSync(file, "utf8").trim() || "(empty)" : "(missing)"}`;

/**
 * The output of the SessionStart hook of Linus in Claude Code, and of the `bell-labs`
 * extension in Pi. Each harness adds it to the context of the session. The harness of Linus
 * goes into the state folder, and a spawn without `--profile` takes the default profile of that harness.
 */
const startText = (paths: Paths, harness: Harness): string => {
  init(paths);
  // The SessionStart hook of the home folder also fires for a Dijkstra that starts in that folder on Claude Code.
  // The env of the home settings wins over the env of the pane, thus those settings name no role, and the role that the pane gives stays.
  // A Linus on Claude Code has no role, and the Pi extension names `linus`. Only a Linus records its harness, and only a Linus gets this text.
  const role = process.env.BELL_LABS_ROLE;
  if (role && role !== "linus") return "";
  recordLinus(paths, harness);
  if (harness === "claude") writeLinusSettings(paths);
  const cleaned = weeklyTmpClean(paths);
  const events = pending(paths);
  const warnings = harness === "claude" ? statusLineWarnings() : [];
  return [
    "# Bell Labs start",
    `Home: ${paths.home}. ${cleaned ? "The weekly cleanup deleted tmp/." : "The weekly cleanup of tmp/ is not due."}`,
    ...(warnings.length ? [`## Warnings for the user\n\n${warnings.map((w) => `- ${w}`).join("\n")}`] : []),
    renderPrompt(readFileSync(ROLE_PROMPTS.linus, "utf8").trim(), harness),
    readFileSync(PROTOCOL, "utf8").trim(),
    section("Handover", join(paths.state, "handover.md")),
    section("Open cards", join(paths.state, "cards.md")),
    `## Pending events\n\n${events.length ? events.map((e) => `- ${e.id}: ${e.lane} ${e.status}`).join("\n") : "(none)"}`,
    `## Sessions\n\n${sessionsMarkdown(paths)}`,
  ].join("\n\n");
};

const defaultPrompt = (paths: Paths, role: Role, id: string): string =>
  role === "ken"
    ? `You are the Ken of lane ${id}. Read your brief at ${join(paths.state, "lanes", id, "brief.md")}, then your status and report in the same folder, and continue.`
    : `You are ${id}. Read your lane list at ${join(paths.state, "dijkstra", id, "lanes")} and start your pass.`;

/** Reserves the predicted peak of the command, runs it under the permit, and records the measured peak for the next run. */
const permitCommand = async (paths: Paths, socket: string, argv: string[], repo: string): Promise<void> => {
  await ensurePermitServer(socket);
  const key = permitKey(repo, argv);
  const history = footprintFile(paths);
  const budget = budgetFor(paths.machine);
  const foot = withinBudget(predictFootprint(readFootprints(history), key, defaultFootprint(budget)), budget);
  const lane = process.env.BELL_LABS_ID;
  const code = await runWithPermit(argv, { socket, who: `${lane ? `${lane} ` : ""}${key}`, foot, onPeak: (peak) => recordFootprint(history, key, peak) });
  if (code !== 0) process.exitCode = code;
};

/**
 * The PreToolUse hook prints a decision only for a force-push with a lease. With no output, the call
 * goes through the normal permission flow. An error must not block a tool call, thus it gives no output.
 */
const guardPush = async (): Promise<void> => {
  try {
    const input = JSON.parse(await Bun.stdin.text()) as { tool_name?: string; tool_input?: { command?: unknown }; cwd?: string };
    if (input.tool_name !== "Bash" || typeof input.tool_input?.command !== "string" || !input.cwd) return;
    const { decision, reason } = judgePush(input.tool_input.command, input.cwd);
    if (decision) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
  } catch {
    // No decision: the normal permission flow judges the call.
  }
};

if (process.argv[2] === "guard-push") {
  await guardPush();
  process.exit(0);
}

try {
  const out = await main(process.argv.slice(2));
  if (out !== undefined) console.log(typeof out === "string" ? out : JSON.stringify(out, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
