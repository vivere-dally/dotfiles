#!/bin/sh
# Sends a notification when the disk that holds HOME is at or above PERCENT, then
# again each hour while it stays there.
set -eu

[ $# -eq 1 ] || { echo "usage: disk-alert.sh PERCENT" >&2; exit 2; }
limit=$1
stamp="$HOME/.cache/disk-alert.stamp"

usage=$(df -Pk "$HOME" | awk 'NR == 2 { sub("%", "", $5); print $5, int($4 / 1048576) }')
percent=${usage% *}
free=${usage#* }

if [ "$percent" -lt "$limit" ]; then
    rm -f "$stamp"
    exit 0
fi
[ -z "$(find "$stamp" -mmin -60 2>/dev/null)" ] || exit 0

osascript -e 'on run argv' \
    -e 'display notification (item 1 of argv) with title "Rex" subtitle "Disk space"' \
    -e 'end run' \
    "The disk is $percent% full, with $free GiB free. Run disk-hogs to see what uses it."
mkdir -p "$(dirname "$stamp")"
touch "$stamp"
