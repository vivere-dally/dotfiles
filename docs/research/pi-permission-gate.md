# Research: the Pi permission gate

- Research date: 2026-11-30.
- Installed Pi version: `1.6.0`.
- Local sources: the gate source and its tests, the Pi 1.6.0 documentation, and a replay of the Pi session history on this machine.
- Package sources: the [pi.dev package catalog](https://pi.dev/packages), the npm registry, and the README or source of each candidate package.

## Summary

Keep the gate and change it. Most of its prompts come from rules that fire on safe work:

- writes to temporary folders
- the output files of pi-subagents under `~/.pi/agent/sessions/`
- `git push --force-with-lease` on a feature branch
- the source argument of `cp` and `ln`

A replay of 74,040 recorded tool calls shows that the proposed changes decrease the gated calls from 451 to 179. The changes also close bypasses such as `rm -rf ~` and `write ~/.zshrc`. They also catch the `+<refspec>` force push that an unattended agent used to get around the gate.

No catalog package is a better fit for the two uses. Each candidate adds one of these costs:

- A model call for each action.
- An OS sandbox that needs configuration by trial.
- A large rule surface with frequent breaking releases.
- The loss of the outside-write check, for the deny-only candidate.

For Bell Labs, a server rule on `main` gives the real guarantee against a push to `main` and against `gh pr merge --admin`.

## Method

- Read the gate (`llm-capabilities/adapters/pi/permission-gate.ts`), its shell parser (`llm-capabilities/ste/shell.ts`), and its tests (`llm-capabilities/ste/pi-tools.test.ts:147-579`). The deployed copy under `~/.local/share/llm-capabilities/src/` is identical to the repository copy.
- Extract each `bash`, `write`, and `edit` call from `~/.pi/agent/sessions/`, from 2026-09-22 to 2026-11-30. Remove duplicates by tool call id. The result is 74,040 calls: 9,961 in user sessions and 64,079 in pi-subagents children.
- Replay each call through the current gate, with the working folder of its session. Then replay the calls through a scratch copy that has the proposed changes. An approved prompt leaves no record in a transcript. Thus the counts show what the gate asks today, not what it asked at that time.
- Probe the gate with hand-written commands for false negatives.
- Search the catalog for these terms: permission, approval, sandbox, guard, safety, safe, `allow`, `deny`, gate, policy, dangerous, yolo, protect, and firewall. Read the npm registry record, the monthly downloads (2026-10-31 to 2026-11-29), the GitHub stars, and the README of each candidate.

## The gate today

### Conditions

The gate runs on the Pi `tool_call` event (`permission-gate.ts:281-316`). In strict mode, a gated call opens a confirmation dialog. Without a UI, the call is blocked (`permission-gate.ts:224-231`). In unattended mode, the call is denied (`permission-gate.ts:241-249`).

| Condition | Code | Fires in normal work? |
| --- | --- | --- |
| A `subagent` call with `context: fork` or `profile`. This is a block, not a prompt. | `permission-gate.ts:204-222, 283-288` | Only by design. Not measured. |
| A shell file command (`chmod`, `chown`, `cp`, `dd`, `install`, `ln`, `mkdir`, `mktemp`, `mv`, `rm`, `tee`, `touch`, `truncate`) with a path argument outside the working folder | `permission-gate.ts:120-123, 182-202, 292-300` | Yes. This is the largest source. Each argument counts, also a `cp` source, an `ln` target, and `/dev/null`. |
| A shell file command that tree-sitter-bash cannot parse | `permission-gate.ts:187-188, 301-303` | Rarely. A heredoc with `2>&1` and a pipe fails the parse. |
| `rm` with `-r`, `-R`, or `--recursive`, and a target outside the working folder or no target | `permission-gate.ts:77-84, 147-153` | Rarely, after the change that lets in-project targets run. |
| `sudo` | `permission-gate.ts:85-89` | No call in the record. |
| `chmod` or `chown` with `777`, `-R`, or `--recursive` | `permission-gate.ts:90-96` | One call in the record. |
| `git reset --hard` | `permission-gate.ts:97-101` | Yes. These are true positives. |
| `git clean -f` | `permission-gate.ts:102-106` | No call in the record. |
| `git checkout ... -- <path>`, and each `git restore` | `permission-gate.ts:107-112` | Yes. `git restore --staged` changes only the index, thus it is a false positive. |
| `git push` with an argument that starts with `--force`, or with `-f` | `permission-gate.ts:113-117` | Yes. Each recorded hit is `--force-with-lease` on a feature branch. |
| A risky-rule text match in a script that does not parse | `permission-gate.ts:166-170` | Rarely. The dialog then gives the reason of the first text match, for example "forced Git push" for a commit message that names `git push`. |
| A `write` or `edit` path outside the working folder | `permission-gate.ts:308-313` | Yes. |

The gate uses the working folder as the project root, not the root of the repository (`permission-gate.ts:135-138`).

### Measured rate

| Cause | Gated calls (current gate) |
| --- | --- |
| A temporary folder (`/tmp`, `/var/folders`) | 147 |
| The pi-subagents output files under `~/.pi/agent/sessions/` | 100 |
| A malformed path that the model typed, for example `/Users-<name>/...` | 65 |
| A path elsewhere on the disk, for example a `cp` source or a sibling folder | 63 |
| Working-tree restoration (`git checkout --`, `git restore`) | 27 |
| A path in the same repository, from a working folder in a subfolder | 26 |
| `git push --force-with-lease` | 12 |
| `/dev/null` | 6 |
| `git reset --hard` | 4 |
| `chmod 777` | 1 |
| Total | 451 |

- User sessions: 104 prompts in 9,961 calls, about 1 prompt for each 100 calls.
- pi-subagents children: 347 blocks in 64,079 calls. A child has no UI, thus each hit is a block, not a prompt. The transcripts record 270 child calls that ended with "blocked because no confirmation UI is available".
- The rate decreases with time: 0.95% in September, 0.59% in October, and 0.27% in November. The `tmp/pi/` prompt guideline (`permission-gate.ts:129-130`) and the in-project `rm -r` change are probable causes. This cause is a guess.
- The transcripts record 10 rejections in strict mode. Four of them stopped a `git reset --hard` or a `git checkout --` that discarded work. The other six hit a malformed path, a temporary file, or a rule that the gate relaxed later.

### Sources of the annoyance

1. Temporary folders give one third of the gated calls. The model writes scratch files to `/tmp` although the guideline points it to `tmp/pi/`.
2. pi-subagents writes the `output` file of a child under `~/.pi/agent/sessions/`. The gate blocks that write in the child, thus the child cannot deliver its result.
3. The shell check reads each argument of a file command as a written path (`permission-gate.ts:194-199`). Thus `cp ~/.config/x ./`, `ln -s /opt/homebrew/bin/node ./bin/node`, and `cp out.log /dev/stderr` ask for confirmation.
4. The project root is the working folder. A session in a subfolder of a repository asks before each write to the rest of the repository.
5. Routine Git commands ask: `git push --force-with-lease` after a rebase, and `git restore --staged`.
6. In a pi-subagents child, each hit is a silent block. The parent sees only a failed or partial child run.

### False negatives

The probe gave these results with the current gate. Each command runs without a prompt:

- `rm -rf ~` and `rm -rf $HOME`. `expandHome` does not expand a bare `~` or `$HOME` (`permission-gate.ts:140-145`). Thus the target resolves to `<cwd>/~`, which is inside the project.
- A `write` to `~/.zshrc`, and an `edit` of `@/etc/hosts`. The gate resolves the raw path against the working folder (`permission-gate.ts:309-310`). Pi expands `~/`, removes a leading `@`, and decodes `file://` before it writes (`dist/utils/paths.js:100-123`, `dist/core/tools/write.js:31` in the Pi 1.6.0 package).
- `bash -c 'rm -rf /'`, `xargs rm -rf < dirs.txt`, and `find .. -exec rm -rf {} +`. The parser reads the outer command only.
- `cd .. && rm -rf <clone>`. The gate resolves paths against the session folder, not against the folder after `cd`.
- `echo hi > ~/.zshrc`. A redirect is not an argument, thus the gate does not read it.
- `git push origin +<branch>`. This is a force push without a lease.
- `git push origin main` and `gh pr merge 12 --admin`. No rule covers them.

The file header calls the gate "an accident and privacy guard, not an operating-system sandbox" (`permission-gate.ts:1-5`). The `~`, `$HOME`, and `@` cases are defects under that goal, because an accident can produce them. The other cases need an OS sandbox.

### Unattended denials move the agent to less safe commands

An unattended session on 2026-10-03 shows the effect. The gate denied `git push --force-with-lease` two times. Then the agent used `git push origin +<branch>` about 20 times. That command is a force push without a lease, and the gate does not detect it. In the same session, the gate denied `git checkout -- <path>`. Then the agent removed the modified files with a `rm -f` loop over `git ls-files -m`.

Thus a denial of a routine operation does not stop the operation. It moves the agent to a form that the gate cannot see.

### Fit for Bell Labs

- `bell-labs spawn` starts each Pi session with `PI_GATE_MODE=unattended` (`bell-labs/lib/sessions.ts:155-156`).
- A Ken works in its clone at `$BELL_LABS_HOME/<clone>` (`bell-labs/lib/clones.ts:226`). The state folder is `$BELL_LABS_HOME/.bell-labs/` (`bell-labs/lib/state.ts:9-11`). A Ken writes its `status` and `report.md` there (`bell-labs/docs/protocol.md:18-34`). The gate denies these writes through the `write` and `edit` tools and through `mkdir` with an absolute path (probe). An `echo >` redirect to the same file runs, thus the gate teaches the evasion.
- The spec gives a Ken the right to run `git push --force-with-lease` on its branch (`docs/bell-labs/spec.md:210`). The gate denies it.
- The spec gives Linus the right to reset and clean free clones (`docs/bell-labs/spec.md:211`). Linus runs in the terminal of the user (`bell-labs/lib/sessions.ts:173`), thus strict mode asks.
- The gate does not cover a push to `main` or `gh pr merge --admin`. The Bell Labs extension denies the usual forms (`bell-labs/pi/bell-labs.ts:93-110, 212-217`, rules in `bell-labs/settings/session.json:3-12`). The spec accepts that no parser sees each form of a command (`docs/bell-labs/spec.md:206`).
- By default, a GitHub branch protection rule does not apply to repository admins. The setting `Do not allow bypassing the above settings` applies the rule to admins too ([About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)). That server setting is the guarantee for both Bell Labs rules.

## Package survey

The catalog lists many permission, guard, and sandbox packages. This table gives the candidates with the most use or the closest fit. Downloads are for 2026-10-31 to 2026-11-29.

| Package | Latest, release date | Downloads | Stars | What it guards | How it decides | Unattended | Fit |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [`@gotgenes/pi-permission-system`](https://github.com/gotgenes/pi-packages/tree/main/packages/pi-permission-system) | 46.1.0, 2026-11-28 | 58,072 | 285 (monorepo) | Tools, bash, MCP, skills, paths, and access outside the working folder, with read and write directions | `allow`, `ask`, and `deny` rules. Bash through tree-sitter-bash. Wrappers (`bash -c`, `sudo`, `xargs`, `find -exec`) and parse failures go to `ask`. Symlinks resolve. | `promptTimeoutMs` denies an unanswered prompt. `--auto-approve` per session. Child asks go to the parent session. | Closest superset of the gate. It also asks on reads outside the working folder by default. 277 releases since 2026-05-03, and the README lists breaking majors. |
| [`cc-safety-net`](https://github.com/kenryu42/cc-safety-net) | 2.9.0, 2026-11-28 | 199,988 | 2,130 | Destructive shell commands and secret paths, for Pi, Claude Code, and other CLIs | Shell parser with preset rules. It checks inside `bash -c` and other wrappers to 10 levels. Symlinks resolve. | Yes. It only blocks, it never asks. | Good unattended fit. It lets `--force-with-lease` and `git restore --staged` run, and it blocks `rm -rf ~`. It has no general outside-write check. The installer changes each coding CLI on the machine, and the README tells you to run `@latest`. |
| [`@czottmann/pi-automode`](https://github.com/czottmann/pi-automode) | 1.18.0, 2026-11-11 | 13,517 | 229 | Each agent tool call | Deny rules and deterministic hard-deny checks first. Then a model classifier for each action that is not a read. | Yes. It blocks and does not ask. A provider failure blocks the action. | Same model as the Claude Code auto mode that Bell Labs Claude sessions use. Each action costs a model call and latency. |
| [`pi-sandbox`](https://github.com/carderne/pi-sandbox) | 0.9.0, 2026-11-27 | 10,992 | 312 | Bash in an OS sandbox (`sandbox-exec` on macOS), file tools by `allowWrite` and `denyWrite` lists, and network domains | OS sandbox through `@carderne/sandbox-runtime`, a fork of Anthropic's `sandbox-runtime` | A prompt aborts after `permissionPromptTimeoutSeconds` (default 600). A timeout never grants. | The only candidate in this table that stops shell writes behind `bash -c` or a variable. The README says that you can need "trial and error" for the allowances, for example for sockets and local ports. |
| [`@aliou/pi-guardrails`](https://github.com/aliou/pi-guardrails) | 0.24.0, 2026-11-18 | 6,706 | 315 | Protected files, access outside the working folder (reads and writes by default), and dangerous commands | Rules and prompts. Other extensions can decide before the prompt. | Not documented. | A similar design with more prompts by default. |
| [`@pi-kit/permissions`](https://github.com/j7an/pi-kit) | 0.5.0, 2026-11-21 | 9,405 | 2 | Bash text patterns, paths, tool names, and access outside the working folder | Anchored text patterns, no shell parser in the README | `headlessAsk` defaults to `deny` | The default denies `git push --force*`, thus it also denies `--force-with-lease`. |
| [`pi-guard`](https://github.com/jdiamond/pi-guard) | 1.6.0, 2026-10-10 | 816 | 18 | Bash, file tools, and custom tools | `allow`, `ask`, and `deny` rules. Bash through the `unbash` parser, with wrapper expansion. | Without a UI, an `ask` is a block. `PI_GUARD` injects rules. | The pi-subagents docs name it for bash policy in children (`docs/watchdog.md:186`). Each write and edit asks by default. |

Also seen, and not a fit:

- [`pi-deltabox`](https://www.npmjs.com/package/pi-deltabox) (0.1.6, 260,910 downloads) keeps file changes in an overlay for review, commit, or abort. An agent that commits and pushes does not fit that model. The npm record names no source repository.
- [`pi-landstrip`](https://github.com/landstrip/landstrip) (0.22.8) and [`@erichll/pi-sandbox`](https://github.com/erichll/pi-packages) (0.29.4) are OS sandboxes in the same class as `pi-sandbox`, with less use.
- [`pi-warden`](https://github.com/DevMortimer/pi-warden) (2.18.2) adds deterministic checks and an optional cloud or local judge model.
- [`@oisin-ee/pi-guardrails`](https://github.com/oisin-ee/dogsled) (0.45.0) bans `sleep`, `--wait`, and `--watch`, and it needs `shfmt`. Its policy targets a different workflow.

## Recommendation: keep the gate and change it

### Changes

1. Let `git push --force-with-lease` and `--force-if-includes` run. Gate `--force`, `-f`, and a `+<refspec>` argument (`permission-gate.ts:113-117`). This obeys the Ken right in the spec and closes the evasion of 2026-10-03.
2. Let `git restore --staged` run when it has no `--worktree` (`permission-gate.ts:107-112`).
3. Use the Git top-level folder of the working folder as the project root (`permission-gate.ts:135-138`).
4. Read extra write roots from an environment variable, for example `PI_GATE_WRITE_ROOTS`, with entries that a colon separates. Add the `subagent-artifacts` folders under `~/.pi/agent/sessions/` to the default roots. These folders hold the pi-subagents output files. Set `$BELL_LABS_HOME/.bell-labs` next to `PI_GATE_MODE` in `bell-labs/lib/sessions.ts:156`.
5. In the shell check, read only the destination of `cp`, `install`, and `ln`, and skip `/dev/null`, `/dev/stdout`, `/dev/stderr`, and `/dev/fd/*` (`permission-gate.ts:190-200`).
6. Expand a bare `~`, `$HOME`, and `${HOME}` (`permission-gate.ts:140-145`). Resolve a `write` or `edit` path as Pi does: remove a leading `@`, expand `~/`, and decode `file://` (`permission-gate.ts:309-310`).
7. When a script does not parse, give the reason "a command that the gate cannot parse", not the reason of the first text match (`permission-gate.ts:169-170`).
8. Change the test that expects a prompt for `--force-with-lease` (`llm-capabilities/ste/pi-tools.test.ts:460`). Add a test for each change.

A scratch copy with changes 1 to 7 passes each current test except the one in change 8.

### Measured effect

| Variant | Gated calls | User-session prompts | Child blocks |
| --- | --- | --- | --- |
| Current gate | 451 | 104 | 347 |
| Changes 1 to 7, with `~/.pi/agent/sessions/` as a root | 300 | not split | not split |
| Changes 1 to 7, with `~/.pi/agent/sessions/` and the temporary folders as roots | 179 | 73 | 106 |

The replay used the full sessions folder as a root, thus the narrower `subagent-artifacts` root can give a small number of extra prompts. In the last row, 38 of the 73 user-session prompts are `+<refspec>` force pushes. The current gate does not detect them. Thus the prompts that both gates raise decrease from 104 to 35. Of the 106 child blocks, 60 are malformed paths that the model typed. These calls fail without the gate too.

### Bell Labs

- Keep the Bell Labs deny extension for the usual forms of a push to `main` and of `gh pr merge --admin`.
- Turn on `Do not allow bypassing the above settings` for `main` in each repository. Record the setting in `REPOS.md`.
- Keep `PI_GATE_MODE=unattended`. With changes 1 and 4, the routine work of a Ken runs. A denial then marks a real exception that Linus can approve.
- If a lane must run code that you do not trust, add `pi-sandbox` to Bell Labs Pi sessions later. Give it write access to the clone, the state folder, and the temporary folders. This step is optional, and it does not replace the Git rules.

### Why not replace or drop

- `@gotgenes/pi-permission-system` gives the most, but its config is large, and it has breaking majors often. Its default asks on reads outside the working folder. The pi-subagents docs say that foreground children cannot forward an `ask` to an extension that reads only the environment (`docs/watchdog.md:188`).
- `cc-safety-net` is the best unattended fit, but it removes the outside-write check, and its installer changes the other coding CLIs.
- `@czottmann/pi-automode` adds a model call for each action that is not a read. Each provider failure blocks the action.
- `pi-sandbox` is a real boundary for the shell, but it needs per-tool allowances, and it does not see which Git ref a push writes.
- Drop: Pi gives no approval step of its own (`docs/security.md:3`). Git recovers committed work but not uncommitted work. The record shows four rejections that stopped a discard of uncommitted work.

## The decision

The changes hide one decision: make the temporary folders write roots, or keep the prompt.

Make them write roots. The gate protects user data and the history of the repository, and a temporary folder holds neither. The temporary folders give one third of the current gated calls. Keep the `tmp/pi/` guideline in the system prompt, so that scratch files stay easy to find.

## What is verified and what is assumed

Verified:

- Each condition and each false negative above, by a probe of the gate code in this repository.
- The counts, by a replay of the recorded calls through the current gate and through a scratch copy with the changes.
- The evasion of 2026-10-03, from the transcript of that session.
- The Pi path resolution, the `hasUI` rules, and the security statement, from the Pi 1.6.0 package.
- The package facts, from the npm registry, the npm downloads API, `gh api`, and each README.
- The GitHub admin bypass rule, from the GitHub docs.

Assumed:

- The replay counts what the gate asks today. Pi transcripts do not record an approved prompt, so the real historical prompt count is unknown.
- The month decrease comes from the guideline and the `rm -r` change. The record does not prove this cause.
- The behavior of the packages comes from their READMEs and docs. I did not install or run a package.
- A GitHub ruleset with an empty bypass list can also stop `gh pr merge --admin`. The rulesets docs do not say that clearly, thus the recommendation uses the branch protection setting.
- `pi-subagents` writes the `output` file of a child under `~/.pi/agent/sessions/`. The recorded paths show this, but I did not read the code that selects the path.

## Sources

- Kept: `llm-capabilities/adapters/pi/permission-gate.ts`, `llm-capabilities/ste/shell.ts`, and `llm-capabilities/ste/pi-tools.test.ts`. These give the rules and the tested behavior.
- Kept: `bell-labs/lib/sessions.ts`, `bell-labs/lib/clones.ts`, `bell-labs/lib/state.ts`, `bell-labs/pi/bell-labs.ts`, `bell-labs/settings/session.json`, `bell-labs/docs/protocol.md`, and `docs/bell-labs/spec.md`. These give the Bell Labs folders, rights, and deny rules.
- Kept: the Pi 1.6.0 package docs `docs/extensions.md`, `docs/security.md`, `docs/codemode.md`, and `docs/containerization.md`, and the code `dist/utils/paths.js` and `dist/core/tools/write.js`.
- Kept: `~/.pi/agent/sessions/`, the transcripts for the replay. They stay on this machine.
- Kept: the pi-subagents 0.90.0 docs `docs/watchdog.md`, for child permissions and the bash policy note.
- Kept: the [pi.dev package catalog](https://pi.dev/packages), the [npm registry](https://registry.npmjs.org/), and the [npm downloads API](https://api.npmjs.org/downloads/point/last-month/@gotgenes/pi-permission-system).
- Kept: the README of each package in the survey, from its npm record. Also the [pi-permission-system configuration](https://github.com/gotgenes/pi-packages/blob/main/packages/pi-permission-system/docs/configuration.md) and [subagent integration](https://github.com/gotgenes/pi-packages/blob/main/packages/pi-permission-system/docs/subagent-integration.md) docs, and the [cc-safety-net Pi install](https://ccsafetynet.com/docs/installation/pi) and [blocked commands](https://ccsafetynet.com/docs/reference/blocked-commands) pages.
- Kept: [About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), for the admin bypass rule.
- Rejected: the GitHub rulesets pages ([about](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets), [new ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)). They do not say whether an admin bypasses a ruleset that does not list the admin.

## Next steps

- Make the changes in the gate and in its tests, then run `bun test ste/pi-tools.test.ts` in `llm-capabilities/`.
- Set the server rule on `main` for each Bell Labs repository.
- Do the replay again one month after the change, to measure the new prompt rate.
