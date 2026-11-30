# Landing a PR

Linus reads this file when a lane writes `waiting-merge:`. Linus owns one landing queue for each repo, and lands one PR of a repo at a time.

## Before the merge

1. Find the line `Verified by <dijkstra>` for the current head SHA in the report of the lane. If the line is not there, or names an older head SHA, steer the Ken to write `waiting-verify: <PR URL>` again, and acknowledge the event. Dijkstra checks the proof again.
2. Read the merge policy of the repo in `REPOS.md`:
   - Self: Linus merges, unless a trigger applies.
   - Human approval: Dijkstra writes `waiting-merge:` only after the approval. Run `gh pr view <pr> --json reviewDecision` again. If it is not `APPROVED` (for example, a new push dismissed the approval), steer the Ken to write `waiting-verify: <PR URL>` again, and acknowledge the event.
3. Make a card, and wait for the answer, when one of these triggers applies:
   - a migration that changes or deletes data
   - auth and permission code
   - a Theo finding that Ken rejected
   - a change to a public API contract
   - CI/CD or infrastructure files
   - new dependencies
   - a version bump, or another change that starts a release
   - a decision that you made for the user in this PR
   - a change that you want the user to see
4. Read the findings table in the report, the test output, and the diff of each file that a trigger names. If you cannot explain the change, it does not merge.

## The merge

1. Make sure that the branch is up to date with the default branch: `gh pr view <pr> --json mergeStateStatus,headRefOid`. If it is behind, steer the Ken: "Rebase on a fresh origin/<default>, push with a lease, and give me the new head SHA." If the rebase changed the tree beyond the base commits, the Ken gets a review of the difference first.
2. Wait for green CI on that head SHA.
3. Run `gh pr merge <pr> --rebase --delete-branch --match-head-commit <sha>`. The SHA is the head that CI and the reviews passed.
4. Read the result back: `gh pr view <pr> --json state,mergedAt`. The state must be `MERGED`.
5. Write `done: <PR URL> merged` into the status of the lane. Then run `bell-labs teardown <lane>` and `bell-labs clone release <clone> --lane <lane>`, and move the item in `PIPELINE.md`.

## After the merge

Watch the CI of the default branch: `gh run list --branch <default> --limit 3`, then `gh run watch <id>`.

- Green: the landing is complete.
- Red because of the merge: revert first with `gh pr revert <pr>`, land the revert, then start a fix lane. Tell the user in the digest.
- Red because of the CI runners (a timeout, an outage, a failure in no changed code): that is not a reason to revert. Run the job again one time, and tell the user if it fails again.

## Stacks

A PR stack merges from the bottom up. After each merge, steer the Ken that owns the stack: "Run gh stack sync, push with a lease, and give me the new head SHA of the next PR."
