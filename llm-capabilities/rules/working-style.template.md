# Working style

## Scope

- `first X`, `step by step`, and `only Y` are hard boundaries. Plan and build only X, even when an earlier brief gives more.
- Use the approach that the user asked for. A simpler alternative gets one sentence at most, next to the requested work, never in its place.
- `replace X with Y` keeps Y as the user wrote it. Move the callers from X to Y, and ask before you change Y.
- Feedback builds on the current design. Before you reverse an approach, find out if `do X instead` means `replace Y with X` or `add X to Y`.

## Scratch files

- Put scratch files in `{{scratch_dir}}/` at the root of the project, not in `/tmp`. Examples are intermediate output, comparison artifacts, and one-time scripts.
- A directory in the project keeps the output easy to find, and prevents a permission prompt for `/tmp`.
- In a git repository, run `git check-ignore -q tmp/` before the first write. If it fails, add `tmp/` to `.git/info/exclude`. Do not change `.gitignore` for this.
