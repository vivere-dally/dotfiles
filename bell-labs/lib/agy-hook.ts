import { deniedBy, denyMatchers, detectSession } from "../pi/bell-labs.ts";
import { judgePush } from "./push-guard.ts";

/** The fields of an agy hook payload that Bell Labs reads. agy sends camelCase keys. */
export type AgyHookInput = {
  hookEventName?: string;
  cwd?: string;
  toolCall?: { name?: string; args?: { CommandLine?: unknown; Cwd?: unknown; BypassSandbox?: unknown } };
};

/**
 * The answer of `bell-labs agy-hook` to one hook event of agy. agy parses an answer strictly, and an
 * answer with an unknown key fails open, thus each answer is a deny or `{}`. A deny holds also under
 * `--dangerously-skip-permissions`, the flag of each spawned session. Only a Bell Labs session gets a
 * deny: the hook is in the global hooks file of the user, and each plain agy session runs it too.
 */
export const agyHookAnswer = (input: AgyHookInput, env: Record<string, string | undefined>, denyRules: string[]): Record<string, string> => {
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
  const rule = deniedBy(command, denyMatchers(denyRules));
  if (rule) return { decision: "deny", reason: `Bell Labs denies this command (${rule})` };
  // The flag of the session lets a lease push run, thus only the deny of the push guard applies here.
  const pushCwd = typeof input.toolCall.args?.Cwd === "string" ? input.toolCall.args.Cwd : sessionCwd;
  const push = pushCwd && command.includes("--force-with-lease") ? judgePush(command, pushCwd) : undefined;
  return push?.decision === "deny" ? { decision: "deny", reason: push.reason } : {};
};
