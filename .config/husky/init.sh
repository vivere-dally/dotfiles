# shellcheck shell=sh disable=SC2154 # husky sets `s` before it sources this file.
# Each husky hook sources this file before it runs the hook file `$s`. Husky 9.0 names the hook `$h`, and 9.1 `$n`, thus the
# name comes from `$0`.
#
# The pre-commit hook of a repo can check the types of the whole repo, which takes as much RAM as a test run. Thus the
# hook of a Bell Labs lane waits for a permit. A permit refuses `git commit` itself, so it goes around the hook.
if [ -n "${BELL_LABS_ROLE-}" ] && [ "${0##*/}" = pre-commit ] && [ "${HUSKY-}" != 0 ]; then
  export PATH="node_modules/.bin:$PATH"
  exec bell-labs permit --key pre-commit -- sh -e "$s" "$@"
fi
