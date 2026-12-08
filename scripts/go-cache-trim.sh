#!/bin/sh
# Deletes the least recently used entries of the Go build cache until it holds at
# most MAX_BYTES. Go has no size limit: it only deletes entries unused for 5 days.
# Go sets the mtime of an entry each time it uses the entry (at most once per hour),
# thus the oldest mtime is the least recently used entry.
set -eu

[ $# -ge 1 ] || { echo "usage: go-cache-trim.sh MAX_BYTES [GOCACHE]" >&2; exit 2; }
max=$1
dir=${2:-$(go env GOCACHE)}
[ -d "$dir" ] || exit 0

list=$(mktemp)
trap 'rm -f "$list"' EXIT

# Only the two-hex-digit subdirectories hold entries. README and trim.txt stay.
find "$dir" -type f -path "$dir/[0-9a-f][0-9a-f]/*" -exec stat -f '%m %z %N' {} + |
    sort -n > "$list"

total=$(awk '{ s += $2 } END { printf "%d", s }' "$list")
[ "$total" -gt "$max" ] || exit 0

awk -v excess=$((total - max)) '
    freed >= excess { exit }
    { freed += $2; print substr($0, index($0, $3)) }
' "$list" | tr '\n' '\0' | xargs -0 rm -f
