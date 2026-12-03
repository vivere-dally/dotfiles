import { resolve } from "node:path";
import { git } from "./state.ts";

export type PushJudgment = { decision?: "allow" | "deny"; reason: string };

/** Options that change only the output or the upstream, never which commits or refs the push replaces. */
const HARMLESS = new Set(["--force-if-includes", "-u", "--set-upstream", "-q", "--quiet", "-v", "--verbose", "--porcelain", "--progress", "--no-progress"]);

/** A word with shell syntax can hide a second command or a target that only the shell resolves. */
const PLAIN_WORD = /^[A-Za-z0-9_./:@=,+^~-]+$/;

const ALWAYS_PROTECTED = ["main", "master"];

const none = (reason: string): PushJudgment => ({ reason });

/**
 * Judges a Bash command that may be a force-push with a lease. Bell Labs gives each Ken the right to
 * force-push its lane branch with a lease, and the auto mode classifier sometimes refuses such a push.
 * Thus a plain lease push to a branch that is not the default branch is allowed, and a lease push to the
 * default branch, `main`, or `master` is denied, in each spelling of the target. Each other command
 * gets no decision and goes through the normal permission flow, because an allow covers the whole
 * command.
 */
export const judgePush = (command: string, cwd: string): PushJudgment => {
  let words = command.trim().split(/\s+/);
  // `bell-labs permit -- ` runs a command under a test permit. The guard looks through the wrapper, else a force-push in it passes the hook and the Pi extension.
  if (words[0] === "bell-labs" && words[1] === "permit" && words[2] === "--") words = words.slice(3);
  if (!words.every((w) => PLAIN_WORD.test(w))) return none("not one plain command");
  if (words[0] !== "git") return none("not git");
  let dir = cwd;
  let at = 1;
  while (words[at] === "-C" && words[at + 1]) {
    dir = resolve(dir, words[at + 1]);
    at += 2;
  }
  if (words[at] !== "push") return none("not git push");
  let lease = false;
  const positionals: string[] = [];
  for (const word of words.slice(at + 1)) {
    if (word === "--force-with-lease" || word.startsWith("--force-with-lease=")) lease = true;
    else if (HARMLESS.has(word)) continue;
    else if (word.startsWith("-")) return none(`the option ${word}`);
    else positionals.push(word);
  }
  if (!lease) return none("not a force-push with a lease");
  const [remote, ...refspecs] = positionals;
  if (remote !== undefined && remote !== "origin") return none(`the remote ${remote}`);

  const top = git(dir, "rev-parse", "--show-toplevel");
  if (!top.ok) return none("not a git repository");
  const head = git(dir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD");
  if (!head.ok) return none("the default branch of origin is not known");
  const defaultBranch = head.out.replace(/^origin\//, "");
  const protectedBranches = new Set([defaultBranch, ...ALWAYS_PROTECTED]);

  const targets: string[] = [];
  if (refspecs.length === 0) {
    const push = git(dir, "rev-parse", "--symbolic-full-name", "@{push}");
    if (!push.ok || !push.out.startsWith("refs/remotes/origin/")) return none("the push target of the branch is not known");
    targets.push(push.out.slice("refs/remotes/origin/".length));
  }
  for (const refspec of refspecs) {
    if (refspec.startsWith("+") || refspec.startsWith(":")) return none(`the refspec ${refspec}`);
    let target = refspec.includes(":") ? refspec.slice(refspec.indexOf(":") + 1) : refspec;
    if (target === "HEAD") {
      const branch = git(dir, "symbolic-ref", "--short", "HEAD");
      if (!branch.ok) return none("HEAD is not on a branch");
      target = branch.out;
    }
    if (target.startsWith("refs/heads/")) target = target.slice("refs/heads/".length);
    else if (target.startsWith("refs/")) return none(`the ref ${target}`);
    targets.push(target);
  }
  const hit = targets.find((t) => protectedBranches.has(t));
  if (hit) return { decision: "deny", reason: `Bell Labs: no force-push to ${hit === defaultBranch ? `the default branch ${hit}` : hit}. Push a lane branch.` };
  return { decision: "allow", reason: `Bell Labs: a force-push with a lease of the lane branch ${targets.join(", ")}` };
};
