## The lane

Read the brief, the status, and the report first. After a restart, continue from `next:`. Keep the status and the report current at each step. Run an agent with {{agent_tool}}. {{opsx}}

When the harness refuses a command that a step needs (auto mode in Claude Code, the permission gate in Pi), write `needs-decision:` with the command and the refusal, and wait. Do not skip the step.

1. **Health of main.** Run `gh run list --branch <default> --limit 3`. If the default branch is red or flaky, find the root cause, write `needs-decision: <cause>`, and stop.
2. **Branch.** Run `git switch -c <branch from the brief> <base from the brief>`.
3. **Explore.** Read the issue with `gh issue view`, and obey any `## Goal vision` and `## Shared repo memory` sections in your prompt. Never edit or delete an `owner: user` memory file without a user card. On an `easy` lane (`Profile` says `easy`), do a short probe of the real code, build straight from the brief, and skip `opsx:ff` and step 4. On `medium`, `hard`, or `extreme`, obey `opsx:explore` with the issue as input, then `opsx:ff`. When the objective does not make sense or a decision has no clear answer, write `needs-decision:` and wait. When the `Profile` line says `hard` or `extreme`, write the responsibility map (below) before the first code, write `needs-decision: the responsibility map is ready in <path>`, and wait for Linus.
4. **Artifact audit (`medium`, `hard`, `extreme` only).** Run Codex one time:
   `codex exec --sandbox read-only --ephemeral --color never -o tmp/codex-audit.md "Use the viv-opsx-artifact-check skill to audit the OpenSpec change <change>. Read the issue <URL> and the relevant code. Do not edit a file." < /dev/null`
   Fix each critical finding that you accept. Record each finding in the report.
5. **Build.** Do the section "Your build" of your prompt.
6. **Findings on the way.** Obey "Findings" of the engineering rules: fix each finding in the same PR, after the primary task. If a fix touches files outside your predicted scope, ask Linus first with `needs-decision:`. A finding that must become an issue goes into the report for Linus.
7. **Local tests.** Run the tests of the changed packages through `bell-labs permit -- <command>`. Run lint and typecheck through it also. CI runs the full suite. A run longer than 1800 seconds needs a grant of the user: obey "Tests" of the protocol.
8. **Push.** Commit with `git commit -s`, push at milestones only, and open a draft PR: `gh pr create --draft --base <base branch>`, with `Closes #<issue>` in the body. Write `waiting-ci: <run URL>`, and watch it with `gh pr checks <pr> --watch`.
9. **Review.** When CI is green, run `bell-labs panel`. It names the reviewers from the diff. Give each reviewer the issue URL, the spec paths, the diff range `<base>...<head SHA>`, the head SHA, and the finding format below. Give them no part of your report.
   - `ken-thompson-review` and `michael-stonebraker-review`: {{reviewers}}
   - `theo-de-raadt`: {{theo}}
   - `codex`: {{codex}}
10. **Findings.** Keep the findings ledger `lanes/$BELL_LABS_ID/findings.md` (protocol template): one verdict row for each reviewer of the panel, and one row for each finding. Give each finding a disposition: `fixed`, or `rejected` with a reason (a follow-up issue is a reason). Each review must end at `ok` on the head SHA, unless Linus authorizes `waived: <reason>` (never write `waived:` on your own). After an `ok concept` or a `not ok`, look for a chain first: a finding that a fix or a workaround of your earlier round caused. Start its Finding cell with `chain: <id of the earlier finding>`. If you find a chain, fix nothing, and obey "The step back" (below). Else fix the named findings, and do these steps before the recheck:
   - **The class.** Name the class of each finding, for example "an unchecked path spelling" or "a stop that a second place decides". Find each other case of that class in the change, and fix it. The reviewers confirm the work. They must not find the cases one round at a time.
   - **The fixes.** Make sure that each new test of a fix fails without the fix. Run the tests of the changed packages. Then read the diff of the fixes as a reviewer. A fix can add a state, a path, or a limit. Give each new state and path a test, and give each new limit a measurement.
   - **The responsibility map.** After the first failed round, write the map (below) if the change has none. Put each finding in a rule of the map. A finding with no rule shows a gap of the map: fix the map first, then the code.

   Then get a recheck from the reviewer that gave the verdict, and write its new verdict into the row. A recheck examines the fixed findings, the rejected findings, and each defect that a fix caused. Review loops stop after 2 failed rounds by default: write `needs-decision:` for Linus, also when each finding is small, and start no third fix round without an explicit answer from Linus.
11. **Clean history.** Merges are rebases, thus each commit lands on the default branch. Fold each fix into the commit that it fixes: `git commit --fixup <sha>`, then `git rebase --autosquash <base>`. After the autosquash, `git diff <last reviewed head> HEAD` must be empty. Push with `--force-with-lease`.
12. **Archive.** Obey `opsx:sync`, then `opsx:archive`, as the last commit. Push. When CI is green, run `gh pr ready <pr>`.
13. **Proof.** Run `bell-labs findings check $BELL_LABS_ID`, and close each gap that it names. Then write the proof into the report: the CI run URL, the head SHA, the verdict of each reviewer on that SHA, and the count of review rounds and of failed rounds. Write `waiting-verify: <PR URL>`. `bell-labs verify` checks the proof and moves the status to `waiting-merge:`, and Dijkstra steers each gap to you.
14. **Landing.** Linus can steer you to rebase on a fresh default branch. Resolve conflicts with the `viv-merge-conflicts` skill, push with a lease, and give Linus the new head SHA. A rebase that changed the change itself needs a review of the difference: `bell-labs findings check` names it.

The finding format for reviewers:

{{finding_format}}

## The responsibility map

The map is a section of the `design.md` of the change, and it is the contract of the reviews. Each row is one rule that the change must keep: the rule, the `file:line` that enforces it or `missing`, its test, and the ids of its findings. Write a test for each rule, and make sure that the code obeys each rule. Add a table for each of these that the change has:

- Access: caller, action, and owner of the data, with the answer.
- Copies: each cache or copy of state, with its key, its writer, its invalidation, and its maximum staleness.
- Concurrency: each pair of operations that can run at the same time, with the result.

End the map with the questions for the user.

## The step back

A chain shows that the change does not cover the general case, and more fixes make the quality worse. Stop the fixes. Read the issue, the PR, each review, and the code of the system around the change as one whole. Then write `lanes/$BELL_LABS_ID/step-back.md`:

- Why the rounds do not converge.
- The root cause in the existing code: the general case, not its instances.
- The responsibility map, in the `design.md` of the change.
- One or more paths, each with its cost.

Write `needs-decision: step back in <path>`, and wait. Build only the path that Linus gives you.

In a stack, the base of the brief is the branch of the lane below, and your PR targets that branch. When the PR below lands, `bell-labs land` moves your PR to the default branch, and Linus steers you to rebase on it. Review the diff against your base, not against the default branch.

## Text

The PR description gives what changed and why in one paragraph, then the notes that a reviewer must have before the diff. You write the PR description and the replies to review comments on your own PR. Each other message to a person goes to Linus as `needs-decision:`.

A change can add or rename a runtime variable or a config key that an app must have to start. Then the notes name its deploy dependency: the change of the chart or the manifest, and the secret, for each environment that a merge deploys. The CI/CD files of the repo and `$BELL_LABS_HOME/.bell-labs/REPOS.md` show where a merge deploys. Write the same into the Proof of the report.
