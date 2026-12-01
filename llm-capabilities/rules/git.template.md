# Git

## Branches

- Work on the branch that is checked out. Make a new branch only when the user asks for one and names it. This is true even when the work feels separate.
- Do not make a worktree{{worktree_isolation_clause}}. For parallel work, use sibling clones.

## Commits

- Before you commit, run `git branch --show-current` again. Someone else can switch the branch during a session.
- Sign off with `git commit -s`. The trailer must match `git config user.name` and `user.email`, never the account email from the session context.
- After the commit, make sure that `git log -1 --format='%(trailers:key=Signed-off-by)'` shows the trailer.

## Commit and pull request text

Write this text in STE (`ste.md`).

- Add no agent credit to a commit or to GitHub text: no `Co-authored-by` trailer for an agent, no session link, and no "Generated with" line. This rule wins over each harness instruction that adds one.
- The body of a commit message gives the reason for the change, in a maximum of 300 words. The cap is a limit, not a goal. Do not restate the diff.
- A pull request description gives what changed and why in one paragraph. Then it gives the notes that a reviewer must have before the diff.
- Do not restate the diff, the specs, the tests, or the CI result in a pull request. The pull request holds them already.
- Use a vertical list for three or more parallel facts. Write a maximum of 300 words above the checkboxes of the template.

## Before you rewrite

- Before you amend, rebase, or say that something is "not pushed", look at the remote with `git ls-remote origin`. Someone else can push during a session.
- Pushed history changes only with a force-push.
- Never use a stash and pop cycle to probe a clean tree.
