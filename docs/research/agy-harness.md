# agy 1.5.32 as a harness of the dotfiles and of Bell Labs: synthesis

Date: 2026-12-16. Inputs: `instructions.md`, `context.md`, `wake.md`, `agents-permissions-install.md`, `krajla.md` (this folder), and the Bell Labs and llm-capabilities code.
New checks of this synthesis are in `scratch-synth/` and have the key [V].

## Conclusion

agy can run a lane, Linus, and Dijkstra with the mechanisms below. No part of the design needs a feature that agy does not have.
One cluster of unknowns stops the build: the behavior of the global folder `~/.gemini/config/`. One test with the consent of the user can close it.

## New checks [V]

- The status line command inherits the environment of the launcher. A run with `BELL_LABS_HOME=/x/home BELL_LABS_ID=ken-1` wrote both values from the status line script (`scratch-synth/log/`).
- `--effort` overrides the effort of the model ID. `--model gemini-4-neon-low --effort high` showed `Gemini 4 Neon (High)`, `effort: high` in the status line payload.
- A model family with no effort suffix works. `--model gemini-4-neon --effort xhigh` showed `Gemini 4 Neon (XHigh)` (`scratch-synth/log2/`). Thus a rung `gemini-4-neon:xhigh` fits `parseRung` of `bell-labs/lib/rungs.ts:50`. The server use of that model is not proven, only the payload.
- Workspace hooks fire under `--agent`. With `--agent r` (a custom main agent), a SessionStart hook wrote its payload, and a PreToolUse hook on `run_command` denied `echo hi` with the reason `SYNTH-DENY`. The model obeyed the role prefix `R:`.
- The hook file format is `{"<group>": {"<Event>": [...]}}`. A Claude Code shape (`{"hooks": {...}}`) loaded nothing and gave no error. A PreToolUse entry with a matcher takes a nested `hooks` list: `{"matcher": "run_command", "hooks": [{"command": "..."}]}`.
- tmux shows `agy` as `pane_current_command`. Thus `isAgent` of `bell-labs/lib/sessions.ts:46` can test `cmd === "agy"`.
- The official `install.sh` runs `"$BINARY_PATH" install || true` with no `--skip-path` (lines 236 and 239). The uncommitted lines in `.zshrc` and `.zprofile` of the dotfiles come from that step (`git diff`).
- The joined pi rules file `~/.local/share/llm-capabilities/pi/AGENTS.md` has 26,269 bytes. A single rules file of agy keeps only the first 24 KB (instructions.md E7a). Thus the dotfiles cannot give agy one joined `AGENTS.md`.
- The Ken prompt (`ken-thompson.md` + `lane.md` + `docs/protocol.md`) has approximately 21.4 KB. The Linus prompt has approximately 23.2 KB before the start text. Both are below the 49 KB cap of a hook message.

## Disagreements and overreach

1. **Role prompt.** instructions.md recommends a custom main agent (`--agent`, real system prompt, no cap at 100 KB, a bad name fails with exit code 1). krajla uses a SessionStart `systemMessage`. That message comes after the first user message, has a cap of about 49 KB, and does not run again on `--conversation`. Decision: use `--agent` for each spawned session. Use the hook only for Linus, because the user starts Linus with plain `agy`.
2. **Context percent.** krajla divides the token sum of the last `PLANNER_RESPONSE` of the transcript by 1,000,000. context.md shows that the transcript tokens are provider counts whose cache split changes between calls, and that the raw window is 1,048,576. krajla also reads `transcript.jsonl`, not `transcript_full.jsonl`. Decision: use the status line, and compute `100 * total_input_tokens / context_window_size`. Do not use `used_percentage`: it is relative to the auto-compaction ceiling of 512,000 tokens. Claude Code gives the percent of the raw window, thus the two harnesses agree.
3. **Lanes on agy.** krajla does not run lanes on agy and gives no reason. agents-permissions-install.md shows that a subagent takes only a model tier (`inherit`, `pro`, `flash`, `flash_lite`) and no effort. Thus the named reviewers cannot run on the reviewer rung as subagents. This stops only the subagent path. The lane already runs Theo and Codex as print commands (`bell-labs/lib/sessions.ts:73-77`). Decision: lanes on agy are feasible if `ken-thompson-review` and `michael-stonebraker-review` also run as print commands with an exact model and effort.
4. **Dijkstra by stream-json.** wake.md gives `--input-format stream-json` as an alternative. A person cannot attach to that session, and the TUI pattern already works. Drop it.
5. **The Stop hook guard.** wake.md says that a Stop hook can start the watcher again. This is inferred from the fields, not tested. For Dijkstra, `watcherStopped` of `bell-labs/lib/events.ts:337` already sends Linus a `dijkstra:` event. Keep the Stop hook as an option for Linus only, after a test.
6. **Status line script of context.md.** The sample script writes a new file under `$BELL_LABS_STATE`. Bell Labs already has `bell-labs/bin/statusline.ts`. Decision: add an agy branch to that script. Do not add a second script.
7. **Docs against experiments.** The customization-discovery doc permits absolute paths in a workspace manifest. E12 and the changelog show that agy skips each path outside the workspace. The experiment wins.
8. **Deny rules in settings.** A prefix rule is easy to get around (`git push origin main --force` ran), and a regex rule failed for an unknown cause (EXP-7). EXP-5 has an unexplained denial. Decision: the policy goes in a PreToolUse hook that reuses `deniedBy` (`bell-labs/pi/bell-labs.ts:108`) and `judgePush` (`bell-labs/lib/push-guard.ts`).

## Decisions

| Target | Recommendation | Reason |
| --- | --- | --- |
| Skills | Add `harnesses/agy.json` to llm-capabilities. Link each built skill into `~/.gemini/config/skills/<name>`. | The render already makes one build for each harness. The global skills path is documented. A link in a global path is not tested (U1). |
| Rules | `render.ts` writes each rule as `~/.gemini/config/rules/<file>.md` with `trigger: always_on` frontmatter. | A rule in `rules/` without frontmatter is discarded. One joined file exceeds the cap of 24 KB. The rules use approximately 7K of the budget of 20K tokens. |
| STE gate | Add an agy dialect to `llm-capabilities/ste/cli.ts`: read `toolCall.name` and `toolCall.args`, and answer `{"decision":"deny","reason":...}`. Register it in `~/.gemini/config/hooks.json` for `run_command`, `write_file`, and `edit_file`. Merge the file, do not link it. | The payload and answer differ from Claude Code and Codex. A hook that fails, fails open, thus the adapter needs a test. The `/hooks` command can write the shared file. |
| Install script | `scripts/install-agy.sh`: get the manifest, do a check of the SHA-512, copy the binary to `~/.local/bin/agy`. Do not run `agy install`. | The official script always edits `.zshrc`, `.zprofile`, and `~/.profile`. `.zshrc` already puts `~/.local/bin` on the PATH. |
| Rung | Add `agy` to `Harness` (`rungs.ts:5`), and an agy profile with rungs such as `gemini-4-neon:high`. The launch is `--model <model> --effort <effort>`. | Verified [V]. The choice of models for each rung is a decision of the user. |
| Lane role prompt | Write the session prompt as a custom main agent `bl-<home>-<id>.md`: `mainAgent: true`, an explicit `tools:` list, the body from `writeSystemPrompt`. Start with `agy --agent bl-<home>-<id>`. | The body is the system prompt. With no `tools:`, the agent has no shell. A bad name fails closed. |
| Lane task and trust | `-i "<prompt>"`, and `--settings` with `trustedWorkspaces: [<clone>]` and the status line. | `-i` starts the first turn with no keystroke. `--settings` is never saved. |
| Context file | Add an agy branch to `bin/statusline.ts`: percent from the raw window, transcript path from `conversation_id` under `~/.gemini/antigravity-cli/brain/`. Accept an empty ID before the first turn. | The payload `transcript_path` names `~/.gemini/antigravity/...`, which does not exist. |
| Restart at 40% | Keep the restart by Dijkstra and Linus. Do not set `AGY_CLI_AUTO_COMPACT_OVERRIDE`. | 40% of 1,048,576 is about 419K tokens. The default ceiling of 512K comes later, thus no compaction occurs first. |
| Unattended permissions | `--dangerously-skip-permissions`, plus a PreToolUse hook `bell-labs agy-hook` on `run_command` that applies the deny rules of `session.json` and the push guard. Do not set `toolPermission` or `agentMode`. | The hook denied commands under the flag (EXP-10) and under `--agent` [V]. A TUI prompt in a pane with no person stops the lane. |
| Reviewers | `bell-labs review ken` and `bell-labs review stonebraker`: print runs with the exact reviewer rung, as Theo and Codex do. | A subagent has no effort and only a tier. A print run can also use another harness. |
| Linus | Plain `agy` in the Bell Labs home. `<home>/.agents/hooks.json` SessionStart runs `bell-labs start --harness agy` and injects the prompt and the start text. `bell-labs watch` runs with `run_command`, `WaitMsBeforeAsync` 500, `IsDaemon` false. | The workspace hook is verified. A background command end starts a turn, and the user can type at all times (wake.md section 1). |
| Dijkstra | Spawn as a lane: a custom agent whose `tools:` omit `invoke_subagent` and `define_subagent`. `bell-labs dijkstra-watch` runs as the same background command. | This replaces `--disallowedTools Agent`. `watcherStopped` covers a missed start of the watcher. |
| Rule layers | `.agents/rules.json` with a top-level `exclude` of the consent files (and, for Ken and Dijkstra, the conversation files). Write it in the home, and in each clone with an entry in `.git/info/exclude`. If the repository tracks its own `.agents/rules.json`, put a precedence paragraph in the prompt. | agy has no `claudeMdExcludes`. The docs say that `exclude` hides a personal rule, but no test shows it (U1). |
| Harness text | Add `HARNESS_TEXT.agy` in `sessions.ts:83`: `invoke_subagent`, the opsx text of Pi, the watch text with `run_command` and `WaitMsBeforeAsync`. Add `agy` to `harnessAncestor` (`sessions.ts:505`). | The prompts use `{{key}}` placeholders, and `renderPrompt` stops on a missing key. |

## Remaining unknowns

- **U1 (stops the build).** The global folder: does agy load an agent from `~/.gemini/config/agents/`, run `~/.gemini/config/hooks.json`, load a `trigger: always_on` rule from `~/.gemini/config/rules/`, and follow a symbolic link to a skill there? Does a workspace `rules.json` `exclude` hide a global rule? `HOME=<scratch>` does not work because agy then is not signed in. Close it with one test that writes tagged files into `~/.gemini/config/` and removes them. This test needs the consent of the user.
- **U2.** The permissions of a print reviewer: which flags let `agy -p` run `git diff` and `gh` read commands, and nothing else? A command that is not permitted ends the `-p` turn (EXP-3). krajla uses `--mode plan --sandbox`. Not tested.
- **U3.** Does agy write `~/.gemini/config/hooks.json` itself? This decides between a link and a merge. The merge is safe in both cases.
- **U4.** The Stop hook guard for Linus is not tested as one unit.
- **U5.** The stall check reads `<transcript>/subagents` (`events.ts:177`). The place of agy subagent transcripts is not known. Ken also writes nothing while a print reviewer runs, the same as with Theo on Claude Code.
- **U6.** The value of `AGY_CLI_DISABLE_AUTO_UPDATE` is not known. The binary updates itself, thus the tested behavior can change.

## Risks

- Each hook fails open on a crash or on bad JSON. The guard and the STE adapter need tests that prove a deny.
- `steer` types into the pane. In agy, a paste joins a draft in the prompt box, and one Enter was lost one time. `steer` must make sure that a new `USER_INPUT` step is in the transcript.
- Do not send a print turn to a conversation that is open in a TUI. The transcript then has two steps with the same index.
- When the agy process exits, its background watchers stop. A restart must start the watcher again through the `-i` prompt.

## Sources

- Findings: `instructions.md`, `context.md`, `wake.md`, `agents-permissions-install.md`, `krajla.md`, `krajla/`.
- Official docs: `https://antigravity.google/docs/<page>.md`, copies in `scratch-instructions/web/`.
- Bundled docs: `~/.gemini/antigravity-cli/builtin/skills/agy-customizations/`.
- `agy --help`, `agy models`, `agy changelog` (1.5.32).
- Code: `bell-labs/lib/sessions.ts`, `lib/rungs.ts`, `lib/events.ts`, `pi/bell-labs.ts`, `bin/statusline.ts`, `settings/models.json`, `settings/session.json`, `prompts/lane.md`, `scripts/llm-capabilities.sh`, `llm-capabilities/render.ts`, `llm-capabilities/ste/cli.ts`.
- New checks: `scratch-synth/`.

## U1 result (tested 2026-12-16, with consent; probe files removed afterwards)

Tagged files in the global folder `~/.gemini/config/`, model gemini-4-neon-low, print mode, scratch workspace `scratch-global/ws`:

- `rules/blprobe.md` with `trigger: always_on`: loaded ("PLUM-RULE").
- `agents/blprobe-agent.md` with `mainAgent: true`, started with `--agent blprobe-agent`: loaded ("PLUM-AGENT").
- `hooks.json` with a PreToolUse hook on `run_command`: ran and denied the command, also under `--dangerously-skip-permissions` ("tool call denied by pre-tool hook").
- `skills/blprobe-skill` as a real folder: loaded ("PLUM-SKILL").
- `skills/blprobe-skill` as a symlink (to `tmp/` and to `~/.local/share/`): discovered, but `read_file` of the target is denied, also under `--dangerously-skip-permissions`: "Matches hardcoded system protection boundary rule." Thus skills must be real copies in `~/.gemini/config/skills/`, not links.
- Workspace `.agents/rules.json` with a top-level `exclude` hides the global rule. `rules/blprobe.md`, `blprobe.md`, and `/rules/blprobe.md` each worked; a control with an unrelated name kept the rule.
