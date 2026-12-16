import { deniedBy, denyMatchers, detectSession } from "../pi/bell-labs.ts";
import { judgePush } from "./push-guard.ts";

/** The fields of an agy hook payload that Bell Labs reads. agy sends camelCase keys. */
export type AgyHookInput = {
  hookEventName?: string;
  cwd?: string;
  toolCall?: { name?: string; args?: { CommandLine?: unknown; Cwd?: unknown; BypassSandbox?: unknown } };
};

export type AgyHookOpts = {
  denyRules: string[];
  /** The start text of the Linus of a home: `bell-labs start --harness agy`. */
  startText: (home: string) => string;
};

export type AgyHookAnswer = { decision?: "deny"; reason?: string; injectSteps?: { systemMessage: { systemMessage: string } }[] };

/**
 * The answer of `bell-labs agy-hook` to one hook event of agy. agy parses an answer strictly, and an
 * answer with an unknown key fails open, thus each answer is a deny, the start text, or `{}`. A deny
 * holds also under `--dangerously-skip-permissions`, the flag of each spawned session. Only a Bell Labs
 * session gets an answer: the hook is in the global hooks file of the user, and each plain agy session
 * runs it too.
 */
export const agyHookAnswer = (input: AgyHookInput, env: Record<string, string | undefined>, opts: AgyHookOpts): AgyHookAnswer => {
  if (input.hookEventName === "SessionStart") return linusStart(input, env, opts);
  if (input.hookEventName !== "PreToolUse" || input.toolCall?.name !== "run_command") return {};
  const command = input.toolCall.args?.CommandLine;
  if (typeof command !== "string") return {};
  // Read-only print reviewers run with BELL_LABS_ROLE=review and must stay inside the sandbox.
  if (env.BELL_LABS_ROLE === "review" && input.toolCall.args?.BypassSandbox === true) {
    return { decision: "deny", reason: "Bell Labs denies BypassSandbox in a read-only review" };
  }
  // Session identity belongs to the session folder (`input.cwd`), not a per-command directory (`args.Cwd`),
  // so a plain Linus running a command inside a clone still gets the deny rules and push guard.
  const sessionCwd = input.cwd;
  const session = sessionCwd ? detectSession(env, sessionCwd) : env.BELL_LABS_ROLE ? detectSession(env, "") : undefined;
  if (!session && env.BELL_LABS_ROLE !== "review") return {};
  const rule = deniedBy(command, denyMatchers(opts.denyRules));
  if (rule) return { decision: "deny", reason: `Bell Labs denies this command (${rule})` };
  // The flag of the session lets a lease push run, thus only the deny of the push guard applies here.
  const pushCwd = typeof input.toolCall.args?.Cwd === "string" ? input.toolCall.args.Cwd : sessionCwd;
  const push = pushCwd && command.includes("--force-with-lease") ? judgePush(command, pushCwd) : undefined;
  return push?.decision === "deny" ? { decision: "deny", reason: push.reason } : {};
};

/**
 * The user starts Linus with a plain agy in the home folder. A spawned session in that folder has its role in
 * its environment, and gets its prompt from its agent file. agy adds the message after the first message of the
 * user, and it keeps about 49 KB of it.
 */
const linusStart = (input: AgyHookInput, env: Record<string, string | undefined>, opts: AgyHookOpts): AgyHookAnswer => {
  const session = input.cwd && !env.BELL_LABS_ROLE ? detectSession(env, input.cwd) : undefined;
  if (session?.role !== "linus") return {};
  try {
    const text = opts.startText(session.home);
    return text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {};
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { injectSteps: [{ systemMessage: { systemMessage: `# Bell Labs start failed\n\nHome: ${session.home}\nError: ${message}\n\nTell the user that Bell Labs could not start Linus, and give this error.` } }] };
  }
};
