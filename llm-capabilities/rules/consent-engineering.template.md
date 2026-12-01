# Engineering: the consent of the user

## Issues

- When a finding must become an issue (see "Findings" in the engineering rules), add one entry to `{{scratch_dir}}/SESSION.md`. Give what is wrong, the `file:line`, and why it matters.
- Do not write what you did in `{{scratch_dir}}/SESSION.md`. The file holds only work that is still open.
- If you are a subagent, only add entries. The agent that talks to the user files the issues.
- When you report that the task is ready and `{{scratch_dir}}/SESSION.md` has entries, write one draft issue for each entry.
- Use the issue tracker that the project instruction file or `CONTRIBUTING.md` names. If none is named and the remote is on GitHub, use GitHub issues through `gh`. Otherwise, ask the user.
- Before you write a draft, search the tracker for a duplicate. If you find one, give its link instead of a draft.
- Show the drafts and ask for consent to open them. Open only the issues that the user approves.
- Then remove from `{{scratch_dir}}/SESSION.md` each entry that you filed, that has a duplicate, or that the user rejected. Give the URL of each new issue.

## Tests

- For a bug fix, let the user see the test fail. Apply the fix after the user confirms.
- Before you report the work as ready, run the full suite one time, deliberately.
