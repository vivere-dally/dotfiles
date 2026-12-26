# Landing a PR

Linus reads this file when a lane writes `waiting-merge:`. Linus owns one landing queue for each repo, and lands one PR of a repo at a time.

## Before the merge

1. Run `bell-labs land <lane> --dry-run`. It names each gap of the mechanical checks (see "The merge"). Act on each gap before you continue.
2. The merge policy of the repo is `mergePolicy` in `repos.json`:
   - `self`: Linus merges, unless a trigger applies.
   - `approval`: a person must approve the PR. `bell-labs land` names a missing approval as a gap. If a new push dismissed the approval, steer the Ken to write `waiting-verify: <PR URL>` again, and acknowledge the event.
3. Make a card, and wait for the answer, when one of these triggers applies. Give one sentence on each merge card that states what building block this PR adds and where it fits in the epic:
   - a migration that changes or deletes data
   - auth and permission code
   - a Theo finding that Ken rejected
   - a waived reviewer verdict (`waived: <reason>`)
   - a change to a public API contract
   - CI/CD or infrastructure files
   - new dependencies
   - a version bump, or another change that starts a release
   - a decision that you made for the user in this PR
   - a change that you want the user to see
4. Read the findings ledger (`lanes/<lane>/findings.md`), the test output, and the diff of each file that a trigger names. If you cannot explain the change, it does not merge.

## The merge

The landing frees the clone, and the release deletes `tmp/` and `target/` of the clone. First copy each file of `tmp/` that you must keep.

Run `bell-labs land <lane>`. It merges only when each check holds on the head SHA of the PR:

- The PR is open, it is not a draft, and its base is the default branch.
- GitHub gives a clean merge state. When the branch is behind, steer the Ken: "Rebase on a fresh origin/<default>, push with a lease, and give me the new head SHA."
- Each check on the head passed.
- Where the merge policy is `approval`, a person approved the PR. A repo with no merge policy needs an approval too.
- `bell-labs findings check` passes on the head. A rebase that changed the change itself needs a review of the difference first.

Then it runs `gh pr merge --rebase --delete-branch --match-head-commit <head>`, reads the state back, writes `done: <PR URL> merged`, tears the session down, and frees the clone. Move the item in `PIPELINE.md`.

## After the merge

Watch the CI of the default branch: `gh run list --branch <default> --limit 3`, then `gh run watch <id>`.

- Green: the landing is complete.
- Red because of the merge: revert first. `bell-labs revert <PR URL>` opens the revert PR. When its checks pass, land it with `bell-labs land --pr <revert PR URL>`. Then start a fix lane, and tell the user in the digest.
- Red because of the CI runners (a timeout, an outage, a failure in no changed code): that is not a reason to revert. Run the job again one time, and tell the user if it fails again.

## Stacks

A stack has one lane for each PR, and it lands from the bottom up. `bell-labs land` refuses a PR whose base is not the default branch. Before `bell-labs land` merges a PR, it moves each open PR whose base is the head branch of that PR to the base of that PR. The merge deletes the branch, and GitHub closes each PR that still targets it. `land` names each moved PR in its notes. Steer the Ken of each such lane: "Rebase on a fresh origin/<default>, push with a lease, and write `waiting-verify:` again." The findings check accepts the old verdicts when the own change of the lane stays the same.
