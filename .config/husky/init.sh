# shellcheck shell=sh disable=SC2154 # husky sets `n` and `s` before it sources this file.
# Each husky hook sources this file before it runs the hook file `$s`, whose name is `$n`.
#
# The pre-commit hook of a repo can check the types of the whole repo, which takes as much RAM as a test run. Thus the
# hook of a Bell Labs lane waits for a permit. A permit refuses `git commit` itself, so it goes around the hook.
if [ -n "${BELL_LABS_ROLE-}" ] && [ "$n" = pre-commit ] && [ "${HUSKY-}" != 0 ]; then
  export PATH="node_modules/.bin:$PATH"
  exec bell-labs permit --key pre-commit -- sh -e "$s" "$@"
fi
