import { deniedBy, denyMatchers, detectSession } from "../pi/bell-labs.ts";
import { judgePush } from "./push-guard.ts";

/** The fields of an agy hook payload that Bell Labs reads. agy sends camelCase keys. */
export type AgyHookInput = {
  hookEventName?: string;
  cwd?: string;
  toolCall?: { name?: string; args?: { CommandLine?: unknown; Cwd?: unknown } };
};

/**
 * The answer of `bell-labs agy-hook` to one hook event of agy. agy parses an answer strictly, and an
 * answer with an unknown key fails open, thus each answer is a deny or `{}`. A deny holds also under
 * `--dangerously-skip-permissions`, the flag of each spawned session. Only a Bell Labs session gets a
 * deny: the hook is in the global hooks file of the user, and each plain agy session runs it too.
 */
export const agyHookAnswer = (input: AgyHookInput, env: Record<string, string | undefined>, denyRules: string[]): Record<string, string> => {
  const cwd = typeof input.toolCall?.args?.Cwd === "string" ? input.toolCall.args.Cwd : input.cwd;
  if (input.hookEventName !== "PreToolUse" || input.toolCall?.name !== "run_command" || !cwd) return {};
  const command = input.toolCall.args?.CommandLine;
  if (typeof command !== "string" || !detectSession(env, cwd)) return {};
  const rule = deniedBy(command, denyMatchers(denyRules));
  if (rule) return { decision: "deny", reason: `Bell Labs denies this command (${rule})` };
  // The flag of the session lets a lease push run, thus only the deny of the push guard applies here.
  const push = command.includes("--force-with-lease") ? judgePush(command, cwd) : undefined;
  return push?.decision === "deny" ? { decision: "deny", reason: push.reason } : {};
};
