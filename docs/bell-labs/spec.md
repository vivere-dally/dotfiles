# Bell Labs: build spec

- Status: approved design, not built. Date: 2026-11-29.
- Sources: the design session of 2026-11-29, the review by Fable 5.2, Codex, and GLM 5.3 (`tmp/claude/bell-labs/reviews/`), and the decision log (`tmp/claude/bell-labs/brainstorm.md`).
- Reference: `~/Downloads/crew-system-explained.md`. Bell Labs reuses its ideas when this spec does not say otherwise.

## 1. Goal

One user runs many AI coding agents in parallel on real work in GitHub repositories. The user talks to one agent only. The agents take each piece of work from an idea or a GitHub issue to a merged PR. Bell Labs starts live on the primary repositories, and the user monitors it. There is no pilot.

## 2. Roles

The persona names honor great engineers. Each agent works in the spirit of its namesake. The persona research is in `docs/research/bell-labs-<name>.md`. Persona names never appear in GitHub text. Each commit uses `git commit -s` with the identity of the user only.

| Name | Job | Runtime | Started by |
| --- | --- | --- | --- |
| Linus Torvalds | The partner of the user for ideas, system design, and new work. Opens all GitHub issues. Starts lanes. Manages clones, slots, and memory. Owns the landing queue and merges. Writes no product code. | Long-lived Claude Code session in tmux | The user |
| Edsger W. Dijkstra | Owns a maximum of 7 lanes. Does a pass when a lane needs it, and at least every 5 minutes while a lane works. Nudges stuck lanes, steers the gaps of each proof, parks a lane with no progress. | Long-lived Claude Code session in tmux | Linus |
| Ken Thompson | Owns one issue from the start to a green, reviewed PR. Writes the OpenSpec artifacts and the product code. | One Claude Code session in tmux for each issue, in its own clone | Linus |
| D. Richard Hipp | Owns a lane that improves the tests of one repo: CI time and test time, flaky tests, shared testing primitives, correct and fast tests. | One Claude Code session in tmux for each test pass, in its own clone | Linus, when the user asks for a test pass |
| Michael Stonebraker | Does all database work (queries, migrations, schema). A fresh Stonebraker reviews each DB diff. | Subagent of Ken | Ken |
| Theo de Raadt | Security review of each PR. Mandatory. Read-only. | `bell-labs review theo`: a headless Pi run with GLM 5.4, with the diff, the issue, the repo threat model, and the findings ledger. A generated lockfile is only a stat line of the diff. The Pi run stops at 25 minutes. When Pi fails or times out, `review theo` uses the `theoFallback` harness and rung of the profile in `models.json`. | Ken |
| Ken (review) | General review of the PR. Gets the diff, the issue, and the specs, not the report of the builder. | Fresh subagent | Ken |
| Codex | Audit of the OpenSpec artifacts, one pass. | Headless `codex exec`, read-only sandbox | Ken |

Rules:

- The builder of a change never reviews it.
- Ken writes the tests of its own change, to the testing philosophy. The `ken-thompson-review` reviewer judges them, because the author of the code wrote them. Hipp does a test pass over a whole repo when the user asks for one.
- The work on the DB performance toolchain of a repo is a normal Ken lane, with Stonebraker as its DB agent.
- Theo reports each concrete defect, also when exploitability is not shown. Theo labels it "defect, exploitability not shown". Theo drops only a concern that points at no code.

Dijkstra lifecycle:

- Linus starts the first Dijkstra with the first lane, also for one lane. This keeps the passes out of the context of Linus.
- When all Dijkstras hold 7 lanes, Linus starts one more.
- A Dijkstra with no lanes for 30 minutes stops.
- Linus gives each new lane to the Dijkstra with the fewest lanes.

## 3. Folders and state

State lives in files, not in context. No state file is in a `tmp/` folder.

Each Linus keeps one folder in the folder where it starts (for example `~/repos/work/.bell-labs/` or `~/repos/me/.bell-labs/`). More than one Linus can run on the machine, each with its own projects.

| Path in `<parent>/.bell-labs/` | Content |
| --- | --- |
| `lanes/<lane>/brief.md` | Objective, inputs, limits, the API contract for a cross-repo feature, the profile, the difficulty, and the reason |
| `lanes/<lane>/status` | One line (section 4) |
| `lanes/<lane>/report.md` | Progress, attempts, decisions, findings ledger, proof |
| `dijkstra/<n>/lanes` | The lanes of each Dijkstra |
| `PIPELINE.md` | Active and queued work items, with `## Active focus` above the table |
| `goals/<slug>.md` | Active multi-week goals: `## Vision`, `## Building blocks`, `## Out of scope`, `## Current position` |
| `DECISIONS.md` | Card answers and Linus preliminary decisions (distilled every 100 cards or 40 KB into `archive/`) |
| `cards.md` | Open cards, with monotonic card IDs (`C1`, `C2`, ...) |
| `REPOS.md` | Each repo: what it owns, how it starts, its merge policy, its slot keys, and its threat model. |
| `clones.json` | The clone registry: clone, repo, path, lease (lane and start time). Only `bell-labs clone` writes it. Agents read it through `bell-labs clone list`, which prints a Markdown table. |
| `repos.json` | For each repo: `envFiles`, `setup`, `mergePolicy`, `deny`, and `threatModel`. Linus keeps it current. |
| `events/` | Events from the watcher, kept until Linus acknowledges them (`bell-labs events ack`) |
| `watch.json` | The last status line that the watcher saw for each lane |
| `clone-sizes.json` | The last disk use of each leased clone, from the watcher |
| `sessions.json` | Each session in tmux: id, role, tmux window id, folder, start time. Only `bell-labs spawn` and `teardown` write it. |
| `context/<id>` | The context use of each session, in percent, from the status line script |
| `memory/_linus/` | Standing home-level rules for Linus (`owner: user`), injected on `bell-labs start` |
| `memory/<repo>/` | Shared repo memory (`owner: user` or `owner: agent`), reindexed atomically and shared across Claude, Pi, and Agy |
| `invariants.json` | SHA-256 hashes of all `owner: user` memories and active goal `## Vision` sections |
| `distill.json` | Last distilled card number and timestamp |
| `archive/` | Archived `DECISIONS.md` batches, legacy `DIRECTIVES.md`, and finished goals |
| `handover.md` | Session-to-session operational continuity for Linus |

The machine owns the resources that all Linuses share, in `~/.bell-labs/`:

- `slots.json`: the slot of each clone path. A slot number is unique on the machine, and a clone keeps its slot for its full life.
- `permits.json`: the budget of the test permits, when the user sets it (section 9).
- `permits.db`: the SQLite ledger of the test permits, and the peak RAM and average CPU of the last runs of each test command of each repo (section 9).
- The supervisor configuration (section 12).

## 4. Lane states

The status file holds one line:

| State | Meaning | Exit |
| --- | --- | --- |
| `working: <what> next: <step>` | The lane works, or waits for its restart at the context limit. | Any other state |
| `waiting-ci: <run URL>` | The lane waits for CI. | CI ends |
| `waiting-user: <card id>` | The lane waits for a card. | The user answers |
| `waiting-verify: <PR URL>` | The proof is in the report and waits for `bell-labs verify`. | `verify` writes `waiting-merge:` or `waiting-approval:`, or Dijkstra steers the gap |
| `waiting-approval: <PR URL>` | The proof holds, and the PR waits only for the approval of a person. Linus makes a card. | The approval: `verify` writes `waiting-merge:`. A gap or a check that runs: `verify` writes `waiting-verify:` |
| `waiting-merge: <PR URL>` | `bell-labs verify` checked the proof. The PR waits in the landing queue. | Merge, or a change request |
| `needs-decision: <question>` | The lane needs an answer. | Linus or a card answers |
| `parked: <reason>` | Dijkstra or Linus stopped the lane. | Linus restarts it or tears it down |
| `done: <proof>` | The PR merged. | Teardown |

Dijkstra parks only a `working:` lane that makes no progress for 15 minutes. Progress is a named quantity that must decrease, for example the failing tests, the open tasks, or the open findings. The wait states are not stuck. When a lane parks, its slot stack stops and the lane writes a handover in its report. The morning digest lists the parked lanes, and Linus restarts or tears down each one.

## 5. The flow of one issue

### Intake

1. The user discusses an idea with Linus, or gives Linus a GitHub issue.
2. For an idea, Linus drafts the issues, one for each repo. Linus shows the full list to the user as one card. Linus opens the issues only after the user approves.
3. For a cross-repo feature, Linus writes the API contract into each brief and records `depends-on` in `PIPELINE.md`. The backend merges first.
4. Before Linus starts two lanes in the same repo, the scout (`viv-issue-scout`) predicts the files of each issue. Issues that overlap run in sequence or as a PR stack. OpenSpec spec files do not count as overlap.
5. Linus starts a lane when a clone is free. Each test run takes its share of the budget of the machine (section 9), thus the count of lanes does not bound the load.

### Start of a lane

6. Linus takes a clone that no lane holds, or makes a new clone (section 8). Linus deletes the `tmp/` folder of the clone. Linus makes sure that the clone is clean and on a fresh `main`. Then Linus resets the slot database and installs the dependencies.
7. Linus judges the difficulty of the lane (section 13), and writes it with the reason into the brief. Then Linus runs `bell-labs spawn <ken|hipp> <lane> --profile <name> --difficulty <level>`, with the role of the `Role` line of the brief. The profile gives the harness, the model, and the effort. The spawn counts only when the pane runs Claude. If Claude does not start, the window closes and the spawn returns the last output of the pane.

### Ken

8. Ken reads the issue. On `easy` lanes, Ken runs a short probe and works from the brief, skipping `opsx:ff` and step 11. On `medium`, `hard`, and `extreme`, Ken runs `opsx:explore` and `opsx:ff`.
9. If `main` is red or CI is flaky before the work starts, Ken stops and reports the root cause. The user decides.
10. If the clarity gate stops, Ken writes `needs-decision:`. Linus answers from `DECISIONS.md`, or makes a card.
11. On `medium`, `hard`, and `extreme` lanes, Codex audits the artifacts one time. Ken fixes the critical findings that it accepts. No second audit.
12. Ken gives the database tasks to Stonebraker and does the other tasks.
13. Tests: for a bug, Ken writes the failing regression test before the fix, and the report shows the failure output. For a feature, Ken writes a test for each spec scenario through the public interface of the change. Coverage is not the goal.
14. Ken fixes each finding that it meets during the work, in the same PR, after the primary task. A flaky test or a stale reference outside the issue is also a finding of the lane. If the fix touches files outside the predicted set of the lane, Ken asks Linus first. Only a large change of the architecture, or a glaring hole that is tangential to the work, goes to Linus as an issue. Only Linus opens issues, after a duplicate search.
15. Ken commits, pushes its branch at a milestone, and opens a draft PR with `Closes #N`. CI cancels the runs that a newer push replaced.

### Review

16. When CI is green, the panel script selects the reviewers from the diff paths: Ken (review) and Theo always, Codex when the machine has the codex CLI, Stonebraker when the diff touches the database. Each review records the head SHA that it reviewed.
17. Each finding gets a disposition: fixed, rejected with a reason, or open. A rejected finding goes back to the reviewer that raised it, for one recheck. A recheck examines the fixed findings, the rejected findings, and defects that a fix caused. Each review ends at `ok` (or a Linus-authorized `waived: <reason>`, which triggers a merge card) on the head SHA:
    - `ok`: the change can merge when each finding has a disposition. Use `ok` when only minor notes, style suggestions, or pre-existing defects outside the change remain.
    - `ok concept`: the approach is correct, but the code must change before the merge. Use `ok concept` only for a concrete defect in the changed scope: a crash, data loss, a security hole, a broken contract, or a broken invariant. Name the findings that must be fixed, and a recheck gives the next verdict.
    - `not ok`: the approach is wrong. The change needs a different design.

    Each reviewer prompt starts from the goal (find each defect). Its list of points is the minimum of the review, not its limit. Each finding has a severity and a confidence, and Ken sorts them.

    Before a recheck, Ken fixes the class of each finding, not only the named case. Ken makes sure that each new test of a fix fails without the fix, and reads the fixes for a new state, path, or limit. A `hard` or `extreme` lane writes a responsibility map into `design.md` before its first code, and Linus checks it. Another lane writes the map after its first failed round.
18. A chain is a finding that a fix or a workaround of an earlier round caused. A lane that finds a chain stops the fixes and steps back. It writes the root cause, the responsibility map, and one or more paths. The user chooses a path on a card. After 2 failed review rounds with no chain, Linus raises the lane one rung (`--raise 1`, section 13), and spawns it again. Past the top rung, or after one more failed round, the lane steps back.
19. Ken folds the review fixes into the commits that they fix (`git commit --fixup`, `git rebase --autosquash`), because merges are rebases and each commit lands on `main`. After the autosquash, the tree must be the same as the reviewed tree. If it is not, the difference gets a review.
20. Ken does `opsx sync` and `opsx archive` as the last commit. Each repo ignores `openspec/changes/archive/`.
21. CI is green again. Ken marks the PR ready, records the accepted findings of each reviewer in its report, and writes `waiting-verify:`.
22. The watcher of Dijkstra runs `bell-labs verify`: the PR state, the checks, the verdicts on the head SHA, and the approval where the merge policy needs one. When the proof holds, `verify` moves the status to `waiting-merge:`, which wakes Linus. Dijkstra steers each gap to the Ken. `verify` and `land` read the checks of the PR and the check runs of the head SHA, because `gh pr checks` does not show a `workflow_dispatch` run.

### Landing

23. Linus lands the PR through the landing queue (section 10).
24. After the merge, Linus deletes the branch, frees the clone, and the lane writes `done:` with proof.

## 6. Testing

- Unit tests only for code with a lot of logic. Integration tests for all other code, through the real entry point: for example a real database in a container, no mocking libraries, and assertions on state. The test rules of each repo win.
- SQLite principles that apply (<https://www.sqlite.org/testing.html>):
  - A bug is not fixed until a test shows it.
  - Boundary values.
  - Anomaly tests (injected failures).
  - Tiers: a fast tier before each push, the full suite in CI.
  - Deterministic tests.
- No mutation testing.
- No scheduled slow tier (fault loops, soak tests, fuzz runs) now. Add it when a repo has bugs that only these tests find.
- A lane does not run the full suite locally. CI runs it. Locally, a lane runs the tests of the packages that it changed.
- The testing philosophy (`bell-labs/docs/testing-philosophy.md`) guides the tests of Ken, the review of the tests, and the test pass of Hipp. Its source is the Hipp persona research and these rules.
- A test-writing subagent for each lane cost 35% to 40% of the tokens of a lane, mostly to read the code again for each review round. Thus Ken writes its own tests. This decision chose cost over the recommendation of `docs/research/agent-test-writing.md`, which keeps a separate test writer because independent tests find more faults (25% against 14%). Two checks replace that independence: `ken-thompson-review` judges the tests of each PR, and a Hipp test pass reviews the tests of a whole repo.

## 7. Database (Stonebraker)

- Ken gives all queries, migrations, and schema changes to Stonebraker.
- Stonebraker measures before it claims a speedup.
- A lane can run migrations on the database of its own slot without consent.
- A fresh Stonebraker reviews each diff that touches the database.
- A query plan on an empty database proves nothing. The first toolchain lane of each repo adds a seed script that loads data of production shape and volume into a slot database.

## 8. Clones, slots, memory, and `tmp/`

### Clones

- No git worktrees. Each repo has a pool of permanent full clones with a Stark suffix (`api-eddard-stark`, `api-arya-stark`), next to the base clone.
- Linus gives a free clone to a new Ken. If all clones are busy, Linus makes one more clone. A clone of one repo has no relation to a clone of another repo.
- A clone has one lease holder at a time. After a restart, Linus compares the leases with the live panes and GitHub before it gives a clone to a new lane.
- Only a lease blocks a clone. A clone that no lane holds can take a new lane, also when an interrupted lane left work in it. A clean clone comes first. Leftover uncommitted work goes into a stash, and Linus tells the user about it.
- `bell-labs clone release` frees only a clean clone. A commit that a rebase merge wrote again on the default branch counts as saved (`git cherry`). `--force` frees the clone of an interrupted lane with its uncommitted work.
- The release deletes `tmp/` and `target/` of the clone, but only a folder that git ignores and does not track. The release moves the folders into `.bell-labs/trash/` under the lock of the registry, and a different process deletes them. A large folder takes minutes, and the landing does not wait for it.
- Nothing cleans a clone while a lane holds it. Thus the watcher of Linus measures each leased clone with `du`: one clone each minute, and each clone again after 10 minutes. A clone of 30 GiB or more gives a `disk:` event, and each double of that size gives one more. The watcher deletes nothing, because the lane can use the files.
- When a clone takes a new lane, the old lane branches that are on the default branch are deleted.
- `bell-labs clone acquire` also deletes the `tmp/` folder of the clone. The review files go into `tmp/`, thus `bell-labs clone acquire` adds it to `.git/info/exclude` of a clone whose repo does not ignore it.
- The user trusts the parent folder in Claude Code, thus a new clone shows no trust prompt.

### Slots

- Each clone has a permanent slot number from `~/.bell-labs/slots.md`.
- `envFiles` in `repos.json` gives the env files of a repo, by their path in the clone. The default is `.env` alone. A monorepo gives one file for each package, for example `cli/.env`.
- The user keeps a base copy of each env file, by default the same path in the base clone. `bell-labs clone acquire` copies it into a new clone. Then it changes only the slot keys, line by line, and keeps each other line as it was. No agent reads the file.
- The slot keys of each file come from its `slotEnv`. A value can hold `{port:N}` (N + 100 × slot), `{clone}`, `{slot}`, and `{path}` (the absolute path of the clone). For example: `COMPOSE_PROJECT_NAME={clone}` and `APP_PORT={port:8090}`.
- If a repo does not ignore an env file in git, Linus tells the user, and the user decides.
- Linus finds out if a repo is ready for Bell Labs by reading it: can two dev stacks run at the same time, which `.env` keys hold ports and names, and does git ignore `.env`. Linus talks to the user about each gap, and records the result in `repos.json` and `REPOS.md`. A repo with no slot keys still gets lanes.
- A lane starts the dev stack of its slot only when it uses it. A compose profile turns off the services that lanes do not use (for example an admin UI).
- `bell-labs slot reset` removes the containers and volumes that carry the compose label of the slot project. No other project can match that label. Then it removes each anonymous volume that no container uses. A test container that its reaper removed leaves such a volume, and the volume has no label of the slot. The deny rules of a repo block its commands that reach outside the slot (section 10).
- When a feature spans repos, Linus points the frontend clone at the backend clone of the same feature. A key in the `.env` of the frontend clone holds the address.

### Memory, goals, and distillation

- Each repo has one shared memory folder, `<parent>/.bell-labs/memory/<repo>/`. Linus has `<parent>/.bell-labs/memory/_linus/` for standing home-level rules.
- Every memory file uses YAML frontmatter (`name`, `description`, `owner: user | agent`). No agent edits or deletes an `owner: user` memory without a user card. `invariants.json` tracks SHA-256 hashes of all `owner: user` memories and active goal `## Vision` sections (`bell-labs invariants seal` and `check`).
- Each clone of a repo sets `autoMemoryDirectory` for Claude Code through `linkMemory`. `reindexMemory` runs atomically under a lock on `clone acquire` and `spawn`, and Pi and Agy lanes receive `MEMORY.md` and the folder path in their system prompt.
- Active multi-week goals live in `<parent>/.bell-labs/goals/<slug>.md`. `bell-labs spawn` validates `- Goal:` in `brief.md` and injects `## Vision` into the lane prompt.
- `bell-labs watch` emits a `distill:` event every 100 monotonic cards or when `DECISIONS.md` reaches 40 KB. Linus runs `bell-labs distill prepare`, reviews promotions on one user card, archives the batch with `bell-labs distill commit --seal`, and trims live `DECISIONS.md`.

### The `tmp/` folder of Linus

- Each week, Linus deletes its own `tmp/` folder. Linus records the date of the last deletion and does it at the first start after 7 days. The start moves the folder into `.bell-labs/trash/`, and a different process deletes it, thus Linus does not wait.

## 9. Test permits

- The budget of the machine is a share of its RAM and of its cores: 80% of each by default. `~/.bell-labs/permits.json` can set the budget, with `ram` in MiB and `cpu` in percent of one core, both whole numbers. Each transaction of the ledger reads the file again, thus a change applies at the next transaction.
- The budget knows only the permits. Docker, the agents, and the editor also take RAM. Thus a concurrent run must also fit in the RAM that the machine has at that moment: the free pages, the pages of files, and the purgeable pages, minus a reserve of 1 GiB. The ledger also subtracts the part of each held share that its command does not use yet. If the machine gives no reading, only the budget limits a run, and `bell-labs permit` writes a warning.
- The live RAM can stay below one run's share for ever, and a wait for holders that have almost no RAM frees almost nothing. Thus when the holders together have at most 5% of the RAM budget, the head of the queue runs immediately if it fits in the budget. The ledger counts the larger of the share and the used RAM of each holder. If only a leftover from an ended command holds budget, the head runs after 60 seconds. Such a run can still make the machine swap, but two large runs never pile onto a full machine together.
- A test run reserves its predicted footprint: the maximum of the peak RAM and of the average CPU of its last runs of the same command in the same repo (the `footprints` table of `~/.bell-labs/permits.db`). The key of a command is its words inside `env`, up to the first short option, `--`, or path. A long option, for example `--silent`, is not part of the key. If an interpreter runs a script, for example `bash scripts/test.sh`, the key ends with the name of the script. A program in an option, for example `bash -c`, stays under the name of the interpreter. The table keeps the most recent keys. A command with no history reserves a guess: an eighth of the RAM budget and a quarter of the CPU budget. After 30 seconds, the command keeps only its peak RAM so far, and the ledger gives the unused part to other runs. A share from the history stays reserved for the full run. `--key <name>` replaces the words of the command in the key.
- `bell-labs permit -- <command>` takes the reservation and waits in a first-come queue until it fits in the free budget. A run that fits goes past the head of the queue, unless the head waited for 60 seconds. Then nothing passes it, so a stream of small runs cannot starve a large one.
- The ledger is the SQLite file `~/.bell-labs/permits.db`, and no process serves it. Each `bell-labs permit` changes the file in `BEGIN IMMEDIATE` transactions. Thus the read, the decision, and the write are one step for the machine. A release admits the runs that fit, in the same transaction. A waiting run polls the file each 500 ms. `bell-labs permit status` shows the budget, each permit, and the queue.
- Each row holds the pid of its wrapper, the process group of its command, and the start time of each. Each transaction removes the rows whose wrapper and command group are both dead. Thus the permit of a crashed agent comes back at the next transaction of any run. A wrapper that a SIGKILL ends keeps its share until its command group ends, because the command still uses the machine. A command that ends and leaves processes in its group keeps only their measured load, until the group ends. `bell-labs permit status` shows the group, so that a person can end it.
- A pid that the system gives again looks alive. Thus, when runs wait, one `ps` of the machine compares the start times, at most once each 5 seconds. A pid with a different start belongs to a new process, and its row goes. If `ps` fails, the check by pid continues, and `bell-labs permit` writes a warning.
- While the command runs, `bell-labs permit` samples its process group and each descendant of that group each second. On macOS, the RAM of a process is its physical footprint, the number that Activity Monitor shows. The RSS leaves out the pages that macOS compressed or swapped. A container runs in the VM of its engine, thus no sample holds its load. It records the peak RAM and the average CPU after the run. If the machine has too little RAM, it swaps. If it has too little CPU, the runs only become slower. Thus the average is sufficient for the CPU. A wrong prediction passes the budget once. The record corrects the next run. A run that ends before its first sample records nothing and keeps the default reservation.
- The ledger caps each reservation at the budget that it reads. A command whose recorded peak RAM is above the budget waits for a free budget and runs alone. The prediction is the maximum of the last 10 runs, thus that peak holds the whole budget until 10 smaller runs replace it. After a change to a lower budget, the ledger admits no run until the holders release.
- `bell-labs permit --` has no entry in `permissions.allow` of `session.json`: the wrapper takes any command, and auto mode judges each wrapped command. In Pi, the permission gate judges the command inside the wrapper. Only `permit status` has an entry.
- `bell-labs permit` refuses a plain `git` or `gh` command, because a test needs neither, and their deny rules must see the command.
- Each command under a permit has a time limit: 1800 seconds, or the value of `--timeout <seconds>`. At the limit, the process group gets SIGTERM, then SIGKILL after 10 seconds, and `bell-labs permit` exits with 124. Thus a test that hangs cannot hold its share and its lane. A permit inside a permit has no limit of its own: the outer limit ends both.
- A lane session (a `BELL_LABS_ROLE` other than `linus`) needs a grant for a `--timeout` above 1800 seconds. Linus writes the grant with `bell-labs permit grant <lane> <seconds>`, only after the answer of the user on a card. The grant is in `grants/<lane>`. One run of at most that time spends it. A person at a terminal and Linus need no grant. `permit grant` refuses a lane session, and no allow rule covers it, thus auto mode judges each grant.
- A permit inside a permit runs its command under the outer permit, with no second permit. A second permit would wait for a share that the outer run holds. `BELL_LABS_PERMIT` gives the command of a permit the id and a random token of that permit. The inner wrapper trusts the variable only when its ledger holds that permit with that token. Thus `setsid` or a shell with job control between the two wrappers does not matter.
- A tool that clears the environment, for example `env -i`, hides the outer permit from the inner wrapper. Then the inner run can wait for a share that the outer run holds, and the queue stops.
- A process that leaves the process group of the command, for example under `setsid` or as a daemon, counts while the command runs. After the command ends, the ledger does not count it.
- `--` ends the flags of `bell-labs permit`. A flag after it, for example `--repo`, belongs to the command.
- Each test run uses limited parallelism (`go test -p`, vitest `--maxWorkers`), because that lowers its real peak.
- Lint and typecheck take a permit also: the typecheck of a large repo takes as much RAM as a test run. `~/.config/husky/init.sh` runs the pre-commit hook of a lane under a permit with the key `pre-commit`. A commit of a person takes no permit. A repo with a different hook manager gets no permit for its hooks.
- The test entry point of each repo (for example `just test`) goes through `bell-labs permit`. The prompts tell lanes to use it.

## 10. Git, GitHub, and the landing queue

### Rights

A Bell Labs session does not get the consent rules of the user (section 14). The consent section of `bell-labs/docs/protocol.md` gives these rights in advance. The rights hold by agreement, through the protocol and the persona prompts. No script parses commands to enforce them, because a parser cannot see each form of a command (`sh -c`, git aliases, scripts).

| Role | Rights |
| --- | --- |
| Ken | Make its branch, commit, rebase, push its branch, `git push --force-with-lease` on its branch, open and edit its PR, drop a leftover stash in its clone |
| Linus | Clone, fetch, reset and clean free clones, push lane branches for the landing queue and for stacks, merge with a rebase, revert, open and edit issues, manage stacks with `gh stack` |
| All others | No git mutations |

Each Bell Labs session starts with `--settings bell-labs/settings/session.json`. Its Claude Code deny rules stop the most costly commands in the forms that agents usually write:

- a push to `main`
- `gh pr merge --admin`

Each repo can add deny rules in `repos.json` (`deny`), for example a reset recipe that reaches outside the slot. `bell-labs clone acquire` writes them into the `.claude/settings.local.json` of the clone. `REPOS.md` records the server rules of each repo, for example its rulesets and push protection.

The deny rules see only the plain forms of a command, for example not `git -C <path> push origin main`. The guarantee is a server rule: a ruleset that requires a pull request, with no bypass for the user. `bell-labs permit` refuses a plain `git` or `gh` command. A script, for example `sh -c`, can still hide one, thus the guarantee stays the server rule. `bell-labs clone acquire` warns when GitHub does not stop a direct push to the default branch, and Linus tells the user.

### The landing queue

Linus owns one landing queue for each repo. For each PR, in order:

1. Rebase the branch on a fresh `main`. Conflicts use `/viv-merge-conflicts`. If the rebase changed the tree, the difference gets a review.
2. Wait for green CI on the rebased head.
3. Merge with a rebase.
4. Read back that the commits are on `main`.
5. Watch CI on `main`. If it turns red because of the merge, Linus reverts first and then starts a fix lane. A failure of the CI runners is not a reason to revert.

The landing queue enforces "up to date before a merge". The repos do not have a required-check setting.

### Merge policy

`mergePolicy` in `repos.json` gives each repo one of these policies. `REPOS.md` keeps the reasons.

- `self`: Linus merges by itself, unless a trigger applies.
- `approval`: other human reviewers must approve. `bell-labs verify` and `bell-labs land` wait for the approval. A repo with no policy waits for an approval too, thus no PR merges by an omission.

Before a merge, Linus reads the review dispositions, the test output, and the diff of each file that a trigger names. Linus does not merge a change that it cannot explain.

Triggers for a merge card (Linus waits for the user):

- a migration that changes or deletes data
- auth and permission code
- a Theo finding that Ken rejected
- a change to a public API contract
- CI/CD or infrastructure files
- new dependencies
- a version bump, or another change that starts a release
- a decision that Linus made for the user in this PR
- any PR that Linus decides needs a review by the user

Other rules:

- `REPOS.md` records what a merge to `main` starts, for example a deploy or a release.
- Agents never write text on GitHub that starts a workflow, for example `@claude`.
- Ken writes the PR description and the replies to review comments on its own PR. Each other message to a person becomes a card. On a repo with human approval, the human reviewers read this text.

## 11. Linus and the user

- Linus is the one place where the user discusses ideas, system design, and new work. Linus gives deep reading (code, research) to subagents and keeps their conclusions. Each decision goes into `DECISIONS.md`.
- Events arrive between the messages of the user. Linus answers each one in one line.
- Cards: Linus prints a card with an id and continues. The user answers in the chat ("C3: yes"). Linus does not use a blocking question tool for cards.
- Linus behaves as the delegate of the user. It answers lane questions from `DECISIONS.md`. When no decision covers a question, it makes a card.
- When auto mode refuses an action in a lane, the lane asks Linus, and Linus can approve it.
- Each morning, Linus gives a digest: what merged, what waits for the user, what parked, and each decision that Linus made for the user overnight (merges, approvals of refused actions, answers to lanes).

## 12. Supervision and restarts

- The watcher (`bell-labs watch`) runs as a background task in the Linus session. It wakes only on `needs-decision:`, `waiting-user:`, `waiting-approval:`, `waiting-merge:`, `parked:`, and `done:`, when a Dijkstra uses 40% of its context, and when a leased clone reaches 30 GiB (`disk:`, section 8). It also wakes when a lane needs a Dijkstra and that Dijkstra had no watcher for 10 minutes (`dijkstra:`). `dijkstra-watch` writes its pid into `dijkstra/<id>/watcher` while it runs, and the time of its end after. The task stops at the first event, and its end starts a turn of Linus. Linus handles the events, acknowledges them, and starts the watcher again. Dijkstra can also send a message to Linus with `SendMessage`, which starts a turn of an idle session. The watcher writes each event to `events/` until Linus acknowledges it. No script types into the pane of Linus.
- Dijkstra runs `bell-labs dijkstra-watch` as a background task in the same way, and its end starts the next pass. It stops at once when a lane needs Dijkstra: a gap of a proof, a pane that stopped, a context at 40%, a working lane with no progress for 20 minutes, or a change of the lane list.
- A working lane has no progress when its status file, its transcript, and each transcript of its subagents have no write for 20 minutes. The status line of Claude Code and of agy, and the Pi extension, write the path of the transcript into `transcript/<id>`. An agy subagent has its own conversation folder, and the folder `subagents/` of the parent conversation names it. A lane with no such file gets no judgment. The watcher reads the transcripts at most once each minute.
- While a lane works, the Dijkstra watcher holds a `caffeinate -i` assertion for 10 minutes, and takes a new one when less than 5 minutes are left. Without an assertion, the Mac goes to idle sleep, and each run of a lane stops until the Mac wakes. The assertion stays after the watcher ends, thus it also covers the pass between two watchers.
- The Dijkstra watcher runs `bell-labs verify` for each proof that a Ken writes. It runs it again after 3 minutes while a proof waits for a person (`waiting-approval:`), and after 15 minutes while a check runs (`waiting-verify:`). A proof that holds goes to Linus with no pass of Dijkstra.
- Else the Dijkstra watcher stops after the longest wait. It waits 5 minutes while a lane works, and 15 minutes while a lane waits for CI or for its proof. It waits 30 minutes when the lane list is empty or holds only `parked:` or `done:` lanes. While each lane waits for the user or for Linus (`waiting-user:`, `waiting-approval:`, `waiting-merge:`, `needs-decision:`), the watcher has no time limit. A lane that starts to work ends the wait. While Bell Labs is halted, it waits for the resume.
- Scripts can type into the panes of Dijkstra and Ken (`bell-labs steer`, a bracketed paste and then Enter). tmux targets each window by its id (`@N`), because a window name is not unique.
- The user starts Linus with plain `claude` in the home folder, best inside tmux, so that Linus keeps running when the terminal closes. `bell-labs init` writes `<home>/.claude/settings.json` one time: the Bell Labs environment, the status line, the deny rules, and a SessionStart hook. The hook runs `bell-labs start`: the state folder, the weekly cleanup of `tmp/`, and the harness of Linus in the state folder. Claude Code cuts off a hook output above 10,000 characters, thus `start` on Claude stays under 9,500 characters. It puts warnings, active goals, `memory/_linus/`, pending events, and sessions inline. It writes the rendered Linus prompt to `.bell-labs/prompts/linus-claude.md`, and lists the files to read on startup. A plain `pi` in the home folder also starts Linus: the `bell-labs` Pi extension sees `.bell-labs/` and gives Linus the full start text in its system prompt. No role runs as a Claude Code agent (`--agent` or the `agent` setting), because an agent prompt replaces the system prompt of Claude Code. `spawn` writes the role prompt, the protocol, and the rung of the session into one file for that session. Claude Code adds it to its system prompt (`--append-system-prompt-file`). A spawn on a Pi profile starts `pi` with the same file (`--append-system-prompt`) and `PI_GATE_MODE=unattended`, because nobody answers a confirmation in a Bell Labs pane. `PI_GATE_WRITE_ROOTS` gives the gate the state folder, because a Ken writes its status outside its clone. A spawn on an agy profile writes the same text into the agy agent `~/.gemini/config/agents/bl-<folder>-<id>.md` (`mainAgent: true`, a fixed tool list), whose body becomes the system prompt of `agy --agent <name> --dangerously-skip-permissions`. The global hook of agy (`bell-labs agy-hook`) applies the deny rules and the push guard. When that hook is absent, `spawn` refuses to start an agy session. The teardown removes the agent file. The brief names the profile of each lane, and the profile names its harness. Each other key of that file stays. A session that starts in a clone reads the settings of that clone, thus it is not Linus. Dijkstra and the Kens run in the tmux session `bell-labs-<folder>`.
- An admin policy of the account of the user makes agy run each command in its sandbox, also with `--dangerously-skip-permissions`. There, the shell cannot start `bell-labs` or write outside the workspace. Thus `spawn` adds the state folder to the workspace (`--add-dir`). The prompt of each agy session tells it to run each command that leaves the sandbox with `BypassSandbox`.
- A plain `agy` in the home folder also starts Linus. At the first message of the user, the global SessionStart hook of agy looks for a home marker in `.bell-labs/`, not `~/.bell-labs`. When it finds one, it adds the start text as a system message. agy keeps about 49 KB of that message. The status line of agy finds Linus in the same way. `bell-labs init` updates `.agents/rules.json` of the home to hide the consent rules and keep user entries. `scripts/llm-capabilities.sh` adds the safe `bell-labs` subcommand rules to `settings.json` and keeps user rules. When agy exits, its background commands stop, thus a new Linus starts `bell-labs watch` again from the start text.
- A launchd supervisor, outside the models:
  - makes sure that each registered pane runs Claude
  - resumes the panes after a usage-limit reset
  - restarts a dead Dijkstra or Ken from its files
  - holds `caffeinate` while lanes run
- Compaction stays off for all roles: `autoCompactEnabled: false` in `session.json` and in the settings of Linus, and the `bell-labs` Pi extension cancels each automatic compaction.
  - Ken starts again at about 40% of the context: Dijkstra steers the handover, then tears the Ken down and spawns it again from its files. This works the same in each harness. At 40%, the watcher wakes Linus for a Dijkstra, and Linus tears it down and spawns it again from its files.
  - Linus starts again only at a pause in the conversation, after it writes the open discussion (topic, positions, open questions) into `handover.md`.
  - A status line script writes `context_window.used_percentage` of each session to its state file. The supervisor reads it.
- Each morning, Linus starts again from `handover.md`.
- `bell-labs halt` parks each lane at a clean state. `bell-labs kill` stops each pane. `bell-labs wrap` ends the day: it halts, waits until each Ken parks, closes each Ken and Dijkstra, and sends SIGTERM to the harness of Linus. The window of Linus stays open.

## 13. Models

- Linus judges the difficulty of each lane: `easy`, `medium`, `hard`, or `extreme`. Linus writes it with the profile and the reason in the `Profile` line of the brief. The prompt of Linus gives no model name, no ladder, and no table. The difficulty is the judgment, and the profile gives the rest.
- A profile declares a ladder. Each rung has the rung of a Ken and the rung of its reviewers, each written `<model>:<effort>`. The effort is the text after the last colon, because a Pi model is `<provider>/<id>`. A profile also names its harness, the rung where each difficulty starts, and the rung of a Dijkstra.
- `bell-labs/settings/models.json` holds the shipped profiles:
  - `claude`, on Claude Code: `sonnet` at `high` and `xhigh`, then `opus` from `medium` to `xhigh`. `easy` starts at `sonnet:high`, `medium` at `opus:medium`, `hard` at `opus:high`, and `extreme` at `opus:xhigh`. The reviewers run two rungs above the Ken, but not above the top rung, and `opus:xhigh` reviews the top rung. `haiku` is on no rung: the lightest tier skips too much for a lane that nobody steers.
  - `glm`, on Pi: `zai/glm-5.3-flash` at `high` and `max`, then `zai/glm-5.4` at `high` and `max`. GLM has no `xhigh`, thus `max` takes its place.
  - `gemini`, on agy: `gemini-4-hydrogen` at `high` and `xhigh`, then `gemini-4-neon` from `medium` to `xhigh`. `easy` starts at `gemini-4-hydrogen:high`, `medium` at `gemini-4-neon:medium`, `hard` at `gemini-4-neon:high`, and `extreme` at `gemini-4-neon:xhigh`. `gemini-4-carbon` is on no rung because of its token cost. A rung names the model family, because agy takes the effort in its own flag.
  - A Dijkstra runs on a rung at or below the lowest rung of a Ken in each shipped profile: `sonnet:medium` in `claude`, `gemini-4-hydrogen:medium` in `gemini`, and the lowest Ken rung in `glm`.
- `low` is on no shipped rung: a Ken at `low` stops early, and nobody corrects the checks that it skips.
- `default` maps each harness to a profile. The profile of a spawn is `--profile`, else the default profile of the harness that `bell-labs start` recorded for Linus, else the default profile of `claude`.
- When `<home>/.bell-labs/models.json` exists, it replaces the shipped file whole for that instance. `bell-labs` does not merge the files. A new model is an edit of one line.
- `bell-labs` validates the file one time, when it loads it. Each error names the file and the fault:
  - an unknown harness
  - a `default` entry or a `--profile` that names no profile
  - a rung that is not `<model>:<effort>`
  - a profile with no rungs
  - a missing difficulty, or a difficulty whose rung index is out of range
  - a missing Dijkstra rung
- `bell-labs spawn <ken|hipp> <lane> --profile <name> --difficulty <level> [--raise <n>]` starts the lane on the rung of the difficulty, `<n>` rungs up. A raise past the top rung stops with a message, and Linus makes a card. A respawn passes the role and the flags that the `Role` and `Profile` lines of the brief hold.
- A Dijkstra takes no difficulty. It supervises lanes, and that work does not grow with their difficulty. It runs on the Dijkstra rung of its profile.
- `spawn` writes the rung of the Ken and the rung of its reviewers (`ken-thompson-review`, `michael-stonebraker-review`) into the section "Your rung" of the prompt of the lane agent, Ken or Hipp. The lane agent passes that rung to each reviewer. Stonebraker runs on the model of the lane agent, and Theo runs on GLM through Pi. On agy, `bell-labs review agent <name>` runs each reviewer as a read-only print run on the reviewer rung, because an agy subagent takes no effort. It starts in an empty scratch folder under `--sandbox`, with `read_file` on and `write_file` denied on the clone.
- `bell-labs models [--profile <name>]` shows the ladder of a profile: each rung, the difficulties that start there, the rung of the reviewers, the rung of a Dijkstra, and the file that the profile came from. `bell-labs sessions` shows the profile and the rung of each session that runs. The teardown of a Ken adds a row to `outcomes.md`: the profile, the difficulty, the raise, the rung, the reviewer rung, the review rounds of the report, and the last status of the lane. A lane has one row for each session that ran on it, and the last row of a lane holds its result. These rows are the data for a later calibration of the anchors.
- Each lane records the accepted findings of each reviewer. Recurring types of findings go into the prompt of Ken.

## 14. Changes outside Bell Labs

| Where | Change |
| --- | --- |
| `llm-capabilities/rules/` | The rules hold three layers. A file name with the prefix `conversation-` or `consent-` names its layer. Each other file is craft. The rules do not name Bell Labs. |
| `llm-capabilities/render.ts` | Claude Code gets the flat rule files. The other harnesses get one `AGENTS.md`, with a marker before each layer. |
| `llm-capabilities/rules/engineering.template.md` | For each session: fix each finding of the work now, a flaky test included. Only a large change of the architecture, or a glaring hole that is tangential to the work, becomes an issue. |
| Each repo | Linus finds what the repo needs for Bell Labs and talks to the user about it: parallel dev stacks, an ignore rule for `.env`, and old rules that forbid slot migrations or point to the OpenSpec archive. |
| Each repo with OpenSpec | Ignore `openspec/changes/archive/`. |

The layers:

- Craft goes to each agent: how to do the work. For a lane, the issue and the brief carry the words of the user, and Linus answers for the user.
- Conversation goes to a session that talks with a person: the plain sessions and Linus.
- Consent goes to a session whose actions wait for the go of a person: the plain sessions only. The protocol gives the rights of each Bell Labs role in its place.

A session skips a layer by delivery, not by text that asks the model which session it is:

- Claude Code: `claudeMdExcludes` in `session.json` (Ken and Dijkstra) and in the settings of Linus. A subagent loads the rule files of its session. The globs match the real path of a rule file, under `llm-capabilities/`, thus a rule file of a repo with the same prefix stays.
- Pi: the `bell-labs` extension keeps the layers of the role in the joined rules file, also in a subagent and in `pi -p`.
- agy: a workspace `.agents/rules.json` with `exclude` hides each global rule file of a skipped layer and keeps user entries. `spawn` writes it into the folder of the session, and `.git/info/exclude` hides it from git. A Dijkstra in the home folder runs in `.bell-labs/`, so it gets its own rules file without a change to the home folder of Linus.
- A plain session gets each layer. It does not depend on the extension.

Run `scripts/llm-capabilities.sh` after each change to a template.

## 15. What to build

### Layout in dotfiles

| Path | Content |
| --- | --- |
| `bell-labs/bin/bell-labs.ts` | The CLI. Done: `init`, `start`, `models`, `clone`, `slot reset`, `memory`, `tmp weekly`, `spawn`, `steer`, `peek`, `teardown`, `sessions`, `watch`, `dijkstra-watch`, `verify`, `events ack`, `panel`, `pi-agents`, `agy-agents`, `review theo`, `review codex`, `review agent`, `findings check`, `land`, `revert`, `halt`, `kill`, `resume`, `wrap`, `permit`, `permit status`, `guard-push`, `agy-hook`, `help`. |
| `bell-labs/lib/permits.ts`, `permit-store.ts`, `permit-run.ts`, `host-memory.ts` | The RAM of the machine and of a process. The budget, the key of a command, and the status table. The SQLite ledger: the queue, the liveness of each permit, and the footprint history. The command under a permit: its process group, the samples, and the record. |
| `bell-labs/lib/review.ts` | The finding format, `review theo`, `review codex`, `review agent`, and the findings check. A verdict holds for a new head when the commit, the tree, or the own change (by patch, against the default branch) is the same. |
| `bell-labs/lib/landing.ts` | `verify`, `land`, `land --pr`, and `revert`: the mechanical checks of `landing.md` on the head SHA. `verify` moves a lane to `waiting-merge:`, or to `waiting-approval:` when the PR waits only for a person, and `land` merges that SHA only. |
| `bell-labs/bin/statusline.ts` | The status line of Bell Labs sessions on Claude Code and agy. It writes the context use to `context/<id>`. On agy, the use is the input tokens divided by the whole window, as on Claude Code. |
| `bell-labs/lib/`, `bell-labs/test/` | The code of the CLI and its tests, which use real git repos in a temporary folder |
| `bell-labs/settings/session.json` | The Claude Code settings that each Bell Labs session starts with: the deny rules |
| `bell-labs/settings/agy-hooks.json`, `agy-settings.json` | The hook and the status line of agy. `scripts/llm-capabilities.sh` merges them into `~/.gemini/config/hooks.json` and `~/.gemini/antigravity-cli/settings.json`, because agy writes these files too. |
| `bell-labs/lib/agy-hook.ts` | The hook of agy: the deny rules of `settings/session.json` and the push guard, for a Bell Labs session only. It answers a deny or `{}`, because agy rejects each other answer and then runs the tool. |
| `bell-labs/settings/models.json` | The shipped profiles (section 13). A `models.json` in the state folder replaces it for one instance. |
| `bell-labs/launchd/` | The supervisor and its launchd plist |
| `bell-labs/docs/protocol.md` | The shared protocol of Linus, Dijkstra, and Ken: the state files, the status line, the brief, the report, the cards, and restarts. `bell-labs start` gives it to Linus, and `spawn` adds it to the system prompt of Dijkstra and Ken. |
| `bell-labs/prompts/` | `linus-torvalds.md`, `edsger-dijkstra.md`, `ken-thompson.md`, `richard-hipp.md`: the prompts of the roles that run as sessions. `lane.md` is the lane procedure that Ken and Hipp share, after their own prompt. A `{{key}}` names a line that differs between the harnesses. `sessions.ts` (`HARNESS_TEXT`) gives the line for each harness. |
| `bell-labs/pi/bell-labs.ts` | The Pi extension, linked by `scripts/llm-capabilities.sh`. It gives a Pi session what the hook, the status line, the deny rules, and the background tasks give Claude Code: the start text and the watcher of Linus, the watcher of Dijkstra, the cancel of automatic compaction, the context file, and the deny rules of `settings/session.json`. |
| `llm-capabilities/agy/agents/` | The agy file of `michael-stonebraker`. `bell-labs agy-agents` writes it from the Claude Code file, with a YAML tool list and no model, thus it runs on the model of the Ken. `scripts/llm-capabilities.sh` copies it into `~/.gemini/config/agents/`. A test fails when they differ. |
| `llm-capabilities/pi/agents/` | The Pi files of the subagents of Ken. `bell-labs pi-agents` writes them from the Claude Code files: the same prompt, with pi-subagents front matter and `systemPromptMode: append`. A test fails when they differ. |
| `.local/bin/bell-labs` | The command on `PATH`. It runs the CLI of the live dotfiles. |
| `bell-labs/docs/landing.md` | The landing procedure. Linus reads it when a lane writes `waiting-merge:`. |
| `bell-labs/docs/testing-philosophy.md` | The testing philosophy for the tests of Ken, for the reviewers, and for the test pass of Hipp |
| `claude/.claude/agents/` | The subagents of Ken: `ken-thompson-review.md`, `michael-stonebraker.md`, `michael-stonebraker-review.md`, `theo-de-raadt.md`. Each has a list of allowed tools, thus no subagent gets the MCP tools of the session. Pi runs Theo with the same file, through `--append-system-prompt`. |
| `llm-capabilities/skills/` | Skills for the flows that more than one role uses (for example the landing queue and the card format) |

Proposed language for the CLI: TypeScript on Bun, because `llm-capabilities/` already uses Bun.

### Order

1. Rights first: the rule templates and the deny rules. No lane runs before this step.
2. State and clones: the state layout, `bell-labs clone`, `slot`, `memory`, and the `tmp/` cleanup.
3. Sessions: `spawn` with the spawn check, `steer`, `peek`, `teardown`, the watcher, and the status line script.
4. Personas: the agent prompts from the persona research, and the testing philosophy.
5. Flow: the Ken flow, the Codex audit, the panel script, Theo through Pi, and the findings ledger. Done.
6. Landing: the landing queue, the merge policy, the revert, and stacks (one lane for each PR, linked with `gh stack link`). Done.
7. Operations: Dijkstra, the context restarts, `halt`, `kill`, and the test permits are done. The supervisor and the digest come after the first lanes, because their design needs data from real lanes: the pane of a session after a usage-limit stop, and the load of the machine.

### Acceptance checks

| Part | Check |
| --- | --- |
| Deny rules | A session with `session.json` cannot run `git push origin main` or `gh pr merge --admin`. A session without it can. (Done on 2026-11-29 with `claude -p` and a local remote.) |
| Slots | Two clones of one repo run their dev stacks at the same time with no conflict. `bell-labs slot reset` changes only its own slot. |
| `.env` | A slot edit changes only the slot keys. A diff of the other keys shows no change. |
| Memory | A memory that one clone saves shows in a second clone of the same repo. |
| Permits | A run reserves its predicted footprint and enters only when it fits. An agent that crashes with a permit gives it back. A run that fits goes past a larger head of the queue, unless the head is hungry. (Done on 2026-12-04, with a real SQLite file and real processes in `bell-labs/test/permit-store.test.ts` and `permit-run.test.ts`.) |
| Spawn | A spawn that does not start Claude is reported, not counted. |
| Watcher | A status change wakes an idle Linus, and no event is lost across a Linus restart. |
| Landing | A rebase that changes the tree triggers a review. A red `main` after a merge leads to a revert. |
| Supervisor | After a usage-limit stop, the panes resume. A dead Ken starts again from its files. |
| Restarts | A Ken at 40% context starts again and continues from `next:`. Before the first live lane, one Ken runs until its context is full: the restart must come at 40%, before an overflow. |
| Rule layers | A Ken, its subagents, and `pi -p` get the craft layer only. Linus also gets the conversation layer. A plain session gets each layer. (Done on 2026-12-01 with `claude -p`, an `InstructionsLoaded` hook, and a custom subagent: `claudeMdExcludes` from `--settings` reaches the subagent, and a glob on the real path matches through the symlinks of `~/.claude/rules`. The Pi filter: `bell-labs/test/layers.test.ts`.) |

## 16. Open points

- The persona prompts, after the persona research.
- The text of the testing philosophy.
- The rule against a direct full-suite run is a prompt rule, and `bell-labs permit --` is the permitted form. A deny rule for the direct form is per repo (`deny` in `repos.json`, section 10). A wrapper hides the inner command from a deny rule, thus the guarantee stays the server rule.
- The second machine (a later update).
