#!/usr/bin/env bun
import { basename, join } from "node:path";
import { unwrap } from "../../llm-capabilities/ste/shell.ts";
import { acquire, listMarkdown, release, resetSlot } from "../lib/clones.ts";
import { ack, dijkstraWatch, pending, scan, watch } from "../lib/events.ts";
import { panel } from "../lib/panel.ts";
import { gatherMemory, linkMemory, reindexMemory, sharedMemoryDir } from "../lib/memory.ts";
import { AGY_SANDBOX, agyWarnings, DEFAULT_WRAP_OPTS, halt, harnessAncestor, isLaneRole, kill, peek, PROTOCOL, psRow, registeredSessions, renderRole, resume, type Role, SESSION_SETTINGS, sessionsMarkdown, spawn, statusLineWarnings, steer, teardown, wrap, writeAgyRules, writeLinusSettings } from "../lib/sessions.ts";
import { type Harness, HARNESSES, isDifficulty, isHarness, loadModels, modelsMarkdown, profileFor, recordLinus } from "../lib/rungs.ts";
import { writeAgyAgents, writePiAgents } from "../lib/pi-agents.ts";
import { judgePush } from "../lib/push-guard.ts";
import { type AgyHookAnswer, agyHookAnswer, type AgyHookInput } from "../lib/agy-hook.ts";
import { checkFindings, DEFAULT_REVIEW_OPTS, reviewAgent, reviewCodex, reviewTheo, threatModelFor } from "../lib/review.ts";
import { DEFAULT_LAND_OPTS, land, landPr, revert, verify } from "../lib/landing.ts";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { budgetFor, defaultFootprint, permitKey, repoFor, statusMarkdown } from "../lib/permits.ts";
import { DEFAULT_PERMIT_RUN_OPTS, grantRun, OUTER_PERMIT, PERMIT_TIMEOUT_S, runInOuterPermit, runWithPermit, spendGrant } from "../lib/permit-run.ts";
import { PermitStore } from "../lib/permit-store.ts";
import { init, type Paths, pathsFor, weeklyTmpClean } from "../lib/state.ts";

const USAGE = `Usage: bell-labs <command>

  init                                   Make the state folder, and make plain claude or agy in the home folder start Linus
  start [--harness <claude|pi|agy>]      What each Linus session runs first: init, tmp weekly, then the prompt of Linus,
                                         the protocol, the handover, the open cards, the pending events, and the sessions.
                                         Records the harness of Linus, whose default profile a spawn takes
  models [--profile <name>]              Show the ladder of the profile: each rung, the difficulties that start there,
                                         and the rung of its reviewers. Names the file of the profiles: .bell-labs/models.json
                                         of the home folder, else the shipped settings/models.json
  panel                                  Name the reviewers of the branch in the current folder, from its diff
  clone acquire <repo> --lane <lane>     Give a clone of <repo> that no lane holds to <lane>, or make one
  clone release <clone> [--lane <lane>] [--force]
                                         Free a clean clone, and delete its tmp/ and target/. --force frees the clone of an interrupted lane
  clone list                             Show each clone, its slot, and its lane, as a Markdown table
  slot reset <clone>                     Remove the containers and volumes of the slot stack, and each unused anonymous volume
  memory link <path> <repo>              Point the auto memory of <path> at the shared folder of <repo>
  memory gather <repo>                   Copy the memory of each existing clone of <repo> into its shared folder
  memory reindex <repo>                  Make MEMORY.md of <repo> again from its files
  tmp weekly                             Delete tmp/ of this Linus when the last deletion is 7 days old
  spawn <ken|hipp|dijkstra> <id> --cwd <path> [--profile <name>] --difficulty <easy|medium|hard|extreme> [--raise <n>] [--replace]
                                         Start a session in Rex (from a Rex terminal) or tmux, and count it only when it runs the agent.
                                         The profile gives the harness and the ladder, and its default is the one of the harness of Linus.
                                         The difficulty selects the rung of a Ken (see models); --raise starts <n> rungs higher.
                                         --replace tears down an existing session of the same id before opening the new one.
                                         A Dijkstra takes no difficulty: it runs on the dijkstra rung of the profile.
  steer <id> <message>                   Type a message into the pane of a Dijkstra or a Ken
  peek <id> [--lines <n>]                Show the last lines of the pane
  permit [--repo <repo>] [--key <name>] [--timeout <seconds>] -- <command> [args...]
                                         Run the command under a permit. It reserves the predicted peak RAM and average CPU of the command, at
                                         most the budget, and waits until the budget and the free RAM of the machine have room. When the
                                         other permits hold almost no RAM, the head runs with the RAM that there is. It samples the process group of the
                                         command each second and records both for the next run, under the words of the command or --key.
                                         After the time limit
                                         (default 1800 s), the group gets SIGTERM, then SIGKILL after 10 s, and the exit is 124
                                         A lane needs a grant for a --timeout above 1800 s
  permit grant <lane> <seconds>          Linus only, after the answer of the user on a card: let the lane run one command
                                         for at most <seconds>
  permit status                          Show the budget of the machine, each permit, and the queue, as a Markdown table
  teardown <id>                          Close the window of a session
  sessions                               Show each session and its state, as a Markdown table
  watch [--timeout <seconds>]            Wait for a lane event for Linus, then print the pending events
  events                                 Scan for new lane events and print the pending events
  events ack <id>... | --all             Acknowledge events
  dijkstra-watch <id>                    Wait until a lane of the Dijkstra <id> needs it, or until its longest wait
                                         runs out, then print the reasons. Its end starts the next pass
  pi-agents                              Write the Pi files of the subagents from their Claude Code files
  agy-agents                             Write the agy files of the subagents from their Claude Code files
  review theo --issue <issue> [--base <branch>]
                                         Run Theo on GLM through Pi for the branch in the current folder
  review codex --issue <issue> [--base <branch>]
                                         Run Codex, read-only, as a reviewer of correctness and security for the branch in the current folder
  review agent <ken-thompson-review|michael-stonebraker-review> --issue <issue> [--base <branch>]
                                         Run the reviewer agent in agy print mode, read-only, on the reviewer rung of the agy lane
                                         BELL_LABS_ID, for the branch in the current folder
  findings check <lane> [--head <sha>]   Check the findings ledger of a lane against the panel and the head
  verify <lane>                          Check the proof of a lane at waiting-verify:, and write waiting-merge: when it holds
  land <lane> [--dry-run]                Merge the PR of a lane when each landing check holds on its head
  land --pr <url> [--dry-run]            Merge a PR of no lane (a revert) when its state and checks hold
  revert <pr>                            Open the revert PR of a merged PR
  guard-push                             The PreToolUse hook of a Bell Labs session: allow a force-push with a lease of a
                                         lane branch, and deny one of the default branch. Reads the hook input on stdin
  agy-hook                               The hook of agy: deny a command of a Bell Labs session that a deny rule of the
                                         session settings or the push guard denies. Reads the hook input on stdin
  halt                                   Park each lane at a clean state, and stop each Dijkstra
  kill                                   Stop each pane at once
  resume                                 End a halt, so that spawn runs again
  wrap [--timeout <seconds>]             End the day: halt, wait until each Ken parks (5 minutes at most), close each Ken and
                                         Dijkstra, then end the session of Linus. A Ken that does not park in time stays open

The home folder is --home, else BELL_LABS_HOME, else the current folder. The machine folder is --machine, else ~/.bell-labs.`;

const SPAWN_FLAGS = ["--home", "--cwd", "--profile", "--difficulty", "--raise", "--prompt", "--replace"];

const flag = (args: string[], name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

const main = async (all: string[]): Promise<unknown> => {
  // `--` ends the words of bell-labs: `permit` runs each word after it as the command, with the flags of that command.
  const argv = all.includes("--") ? all.slice(0, all.indexOf("--")) : all;
  const home = flag(argv, "--home") ?? process.env.BELL_LABS_HOME ?? process.cwd();
  const valued = new Set(["--home", "--lane", "--cwd", "--profile", "--prompt", "--lines", "--timeout", "--harness", "--issue", "--base", "--head", "--pr", "--difficulty", "--raise", "--repo", "--key", "--machine"]);
  const args = argv.filter((a, i) => !a.startsWith("--") && !valued.has(argv[i - 1] ?? ""));
  const paths = pathsFor(home, flag(argv, "--machine") ?? join(homedir(), ".bell-labs"));
  const [group, action, target, extra] = args;
  const need = (value: string | undefined, what: string): string => {
    if (!value) throw new Error(`missing ${what}\n\n${USAGE}`);
    return value;
  };
  const command = ["start", "models", "panel", "spawn", "steer", "peek", "teardown", "sessions", "watch", "dijkstra-watch", "help", "pi-agents", "agy-agents", "verify", "land", "revert", "halt", "kill", "resume", "wrap", "permit"].includes(group ?? "") ? group : `${group} ${action ?? ""}`.trim();
  const harnessArg = flag(argv, "--harness");
  const harnessFlag = harnessArg && isHarness(harnessArg) ? harnessArg : undefined;
  if (harnessArg && !harnessFlag) throw new Error(`--harness takes ${HARNESSES.join(" or ")}, not ${harnessArg}`);
  if (command === "spawn") {
    const unknown = argv.find((a, i) => a.startsWith("--") && !valued.has(argv[i - 1] ?? "") && !SPAWN_FLAGS.includes(a));
    if (unknown) throw new Error(`spawn takes no ${unknown}. It takes ${SPAWN_FLAGS.join(", ")}`);
  }
  switch (command) {
    case "init":
      return { made: init(paths), settings: writeLinusSettings(paths), warnings: writeAgyRules(paths.home, "linus") };
    case "start":
      return startText(paths, harnessFlag ?? "claude");
    case "models": {
      const models = loadModels(paths);
      return modelsMarkdown(models, profileFor(models, paths, flag(argv, "--profile")));
    }
    case "pi-agents":
      return { written: writePiAgents() };
    case "agy-agents":
      return { written: writeAgyAgents() };
    case "review theo":
    case "review codex":
    case "review agent": {
      const id = process.env.BELL_LABS_ID;
      const threatModel = threatModelFor(paths, process.cwd());
      const lane = id || threatModel ? { ...(id ? { id, ledger: join(paths.state, "lanes", id, "findings.md") } : {}), ...(threatModel ? { threatModel } : {}) } : undefined;
      const issue = need(flag(argv, "--issue"), "--issue <issue>");
      if (command === "review theo") {
        const r = reviewTheo(process.cwd(), issue, flag(argv, "--base"), lane, { ...DEFAULT_REVIEW_OPTS, theoFallback: theoFallbackFor(paths, id) });
        const via = r.fallback ? `, via fallback ${r.fallback}` : "";
        return `${r.report}\n\n(Head ${r.head}, base ${r.base}${via}. Saved in ${r.file}.)`;
      }
      const r = command === "review agent" ? reviewAgent(process.cwd(), need(target, "<agent>"), issue, flag(argv, "--base"), lane, reviewerRung(paths, id)) : reviewCodex(process.cwd(), issue, flag(argv, "--base"), lane);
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
    case "wrap": {
      const role = process.env.BELL_LABS_ROLE;
      if (role && role !== "linus") throw new Error(`only Linus runs wrap, not a ${role}`);
      const timeout = flag(argv, "--timeout");
      const r = wrap(paths, timeout ? { ...DEFAULT_WRAP_OPTS, timeoutMs: Number(timeout) * 1000 } : DEFAULT_WRAP_OPTS);
      if (r.open.length > 0) return r;
      const harness = harnessAncestor(process.pid, psRow);
      console.log(JSON.stringify({ ...r, stopped: harness ?? null }, null, 2));
      // SIGTERM lets the harness save its session and exit. Its window stays, with this output on the screen.
      if (harness !== undefined) process.kill(harness, "SIGTERM");
      return undefined;
    }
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
      const role = need(action, "<ken|hipp|dijkstra>");
      if (!isLaneRole(role) && role !== "dijkstra") throw new Error(`spawn takes ken, hipp, or dijkstra, not ${role}`);
      const id = need(target, "<id>");
      const difficultyFlag = flag(argv, "--difficulty");
      const difficulty = difficultyFlag && isDifficulty(difficultyFlag) ? difficultyFlag : undefined;
      if (difficultyFlag && !difficulty) throw new Error(`--difficulty takes easy, medium, hard, or extreme, not ${difficultyFlag}`);
      const raise = Number(flag(argv, "--raise") ?? 0);
      if (!Number.isInteger(raise) || raise < 0) throw new Error(`--raise takes a count of rungs, not ${flag(argv, "--raise")}`);
      const cwdArg = flag(argv, "--cwd");
      if (cwdArg?.startsWith("--")) throw new Error(`spawn: --cwd takes a folder path, not ${cwdArg}`);
      return spawn(paths, {
        role,
        id,
        profile: flag(argv, "--profile"),
        cwd: role === "dijkstra" ? (cwdArg ?? paths.home) : need(cwdArg, "--cwd <path>"),
        difficulty,
        raise,
        prompt: flag(argv, "--prompt") ?? defaultPrompt(paths, role, id),
        replace: argv.includes("--replace"),
      });
    }
    case "steer":
      steer(paths, need(action, "<id>"), need(target, "<message>"));
      return { steered: action };
    case "peek":
      return peek(paths, need(action, "<id>"), Number(flag(argv, "--lines") ?? 80));
    case "permit": {
      if (action === "grant") {
        if (isLane(process.env)) throw new Error("bell-labs permit grant: only Linus grants a longer run, after the answer of the user on a card.");
        const seconds = Number(extra);
        if (!target || !Number.isInteger(seconds) || seconds <= PERMIT_TIMEOUT_S) throw new Error(`bell-labs permit grant takes <lane> <seconds>, with seconds above ${PERMIT_TIMEOUT_S}\n\n${USAGE}`);
        grantRun(paths, target, seconds);
        return { granted: target, seconds };
      }
      if (action === "status") {
        const store = PermitStore.open(paths.machine);
        try {
          return statusMarkdown(store.status());
        } finally {
          store.close();
        }
      }
      const at = all.indexOf("--");
      const run = all.slice(at + 1);
      if (at < 0 || run.length === 0) throw new Error(`permit takes -- <command>\n\n${USAGE}`);
      const timeout = Number(flag(argv, "--timeout") ?? PERMIT_TIMEOUT_S);
      if (!(timeout > 0)) throw new Error(`permit --timeout takes a number of seconds above 0\n\n${USAGE}`);
      const repo = flag(argv, "--repo") ?? repoFor(paths, process.cwd());
      const name = flag(argv, "--key");
      await permitCommand(paths, run, name ? `${repo}:${name}` : permitKey(repo, run), timeout * 1000);
      return undefined;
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
    case "events":
      scan(paths);
      return pending(paths);
    case "events ack":
      return { acknowledged: ack(paths, argv.includes("--all") ? pending(paths).map((e) => e.id) : args.slice(2)) };
    default:
      throw new Error(USAGE);
  }
};

const section = (title: string, file: string): string =>
  `## ${title}\n\n${existsSync(file) ? readFileSync(file, "utf8").trim() || "(empty)" : "(missing)"}`;

/** agy keeps about 49 KB of a SessionStart systemMessage; trim large state files before that cap so events stay intact. */
const AGY_START_MAX_BYTES = 46_000;

/**
 * The output of the SessionStart hook of Linus in Claude Code and in agy, and of the `bell-labs`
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
  const warnings = harness === "claude" ? statusLineWarnings() : harness === "agy" ? [...writeAgyRules(paths.home, "linus"), ...agyWarnings()] : [];
  const cleaned = weeklyTmpClean(paths);
  const events = pending(paths);
  const linusPrompt = harness === "agy" ? renderRole("linus", harness).replaceAll("$BELL_LABS_HOME", paths.home) : renderRole("linus", harness);
  const handoverFile = join(paths.state, "handover.md");
  const cardsFile = join(paths.state, "cards.md");
  const assemble = (handover: string, cards: string) =>
    [
      "# Bell Labs start",
      `Home: ${paths.home}. ${cleaned ? "The weekly cleanup deleted tmp/." : "The weekly cleanup of tmp/ is not due."}`,
      ...(warnings.length ? [`## Warnings for the user\n\n${warnings.map((w) => `- ${w}`).join("\n")}`] : []),
      linusPrompt,
      readFileSync(PROTOCOL, "utf8").trim(),
      ...(harness === "agy" ? [AGY_SANDBOX] : []),
      handover,
      cards,
      `## Pending events\n\n${events.length ? events.map((e) => `- ${e.id}: ${e.lane} ${e.status}`).join("\n") : "(none)"}`,
      `## Sessions\n\n${sessionsMarkdown(paths)}`,
    ].join("\n\n");
  const full = assemble(section("Handover", handoverFile), section("Open cards", cardsFile));
  if (harness !== "agy" || Buffer.byteLength(full, "utf8") <= AGY_START_MAX_BYTES) return full;
  return assemble(
    `## Handover\n\n(Omitted to stay under the agy 49 KB SessionStart limit. Read ${handoverFile}.)`,
    `## Open cards\n\n(Omitted to stay under the agy 49 KB SessionStart limit. Read ${cardsFile}.)`,
  );
};

const defaultPrompt = (paths: Paths, role: Role, id: string): string =>
  isLaneRole(role)
    ? `You are the ${role === "ken" ? "Ken" : "Hipp"} of lane ${id}. Read your brief at ${join(paths.state, "lanes", id, "brief.md")}, then your status and report in the same folder, and continue.`
    : `You are ${id}. Read your lane list at ${join(paths.state, "dijkstra", id, "lanes")} and start your pass.`;

/** The reviewer rung of an agy lane, which `spawn` recorded. */
const reviewerRung = (paths: Paths, id: string | undefined): { model: string; effort: string } => {
  const record = registeredSessions(paths).find((s) => s.id === id);
  if (!record || record.harness !== "agy" || !record.reviewer) throw new Error(`review agent runs in an agy lane, and ${id ?? "this session"} is not one: run the agent as a subagent`);
  const at = record.reviewer.lastIndexOf(":");
  return { model: record.reviewer.slice(0, at), effort: record.reviewer.slice(at + 1) };
};

/** The configured Theo fallback of the lane's profile (or of the default profile when run outside a registered lane). */
const theoFallbackFor = (paths: Paths, id: string | undefined) => {
  try {
    const models = loadModels(paths);
    const record = id ? registeredSessions(paths).find((s) => s.id === id) : undefined;
    return profileFor(models, paths, record?.profile).theoFallback;
  } catch {
    // A manual `review theo` outside a configured home runs without a profile fallback and reports the primary error directly.
    return undefined;
  }
};

/** A session of a lane role. Linus, and a person at a terminal, have no role or the role `linus`. */
const isLane = (env: NodeJS.ProcessEnv): boolean => env.BELL_LABS_ROLE !== undefined && env.BELL_LABS_ROLE !== "linus";

/** Reserves the predicted footprint of the command, runs it under the permit, and records the measured footprint for the next run. */
const permitCommand = async (paths: Paths, argv: string[], key: string, timeoutMs: number): Promise<void> => {
  if (["git", "gh"].includes(basename(unwrap(argv)[0] ?? ""))) throw new Error("bell-labs permit runs no git or gh command: a test needs neither, and their deny rules must see the command.");
  const store = PermitStore.open(paths.machine);
  try {
    const [outerId, outerToken] = (process.env[OUTER_PERMIT] ?? "").split(":");
    if (outerToken && store.holds(Number(outerId), outerToken)) {
      const code = await runInOuterPermit(argv);
      if (code !== 0) process.exitCode = code;
      return;
    }
    const lane = process.env.BELL_LABS_ID;
    if (timeoutMs > PERMIT_TIMEOUT_S * 1000 && isLane(process.env) && !(lane && spendGrant(paths, lane, timeoutMs / 1000))) {
      throw new Error(`bell-labs permit: a run longer than ${PERMIT_TIMEOUT_S} s needs a grant of the user for one run. Write \`needs-decision: run <command> for <seconds> s\`, with the evidence that the command works, and Linus asks the user.`);
    }
    const fallback = defaultFootprint(budgetFor(paths.machine));
    const foot = store.predict(key, fallback);
    const code = await runWithPermit(argv, { store, who: `${lane ? `${lane} ` : ""}${key}`, foot, guess: foot === fallback, onFootprint: (measured) => store.record(key, measured) }, { ...DEFAULT_PERMIT_RUN_OPTS, timeoutMs });
    if (code !== 0) process.exitCode = code;
  } finally {
    store.close();
  }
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

/** agy fails open when a hook crashes or prints an answer that it does not know, thus each error also answers `{}`. */
const agyHook = async (): Promise<void> => {
  let answer: AgyHookAnswer = {};
  try {
    const deny = (JSON.parse(readFileSync(SESSION_SETTINGS, "utf8")) as { permissions?: { deny?: string[] } }).permissions?.deny ?? [];
    // agy is the only writer of this stdin, and the answer reads each field as optional.
    const input = JSON.parse(await Bun.stdin.text()) as AgyHookInput;
    answer = agyHookAnswer(input, process.env, { denyRules: deny, startText: (home) => startText(pathsFor(home, join(homedir(), ".bell-labs")), "agy") });
  } catch {
    // No decision: the tool runs.
  }
  console.log(JSON.stringify(answer));
};

if (process.argv[2] === "guard-push") {
  await guardPush();
  process.exit(0);
}

if (process.argv[2] === "agy-hook") {
  await agyHook();
  process.exit(0);
}

try {
  const out = await main(process.argv.slice(2));
  if (out !== undefined) console.log(typeof out === "string" ? out : JSON.stringify(out, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
