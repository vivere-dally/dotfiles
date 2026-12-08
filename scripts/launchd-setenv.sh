#!/bin/sh
# Loads each KEY=VALUE line of environment.d into launchd, the way systemd reads
# the folder on Linux. Each program that launchd starts after this run, also one
# that no shell starts (a Rex pane, a GUI app), gets the variables.
set -eu

dir=${1:-$HOME/.config/environment.d}
for file in "$dir"/*.conf; do
    [ -f "$file" ] || continue
    while IFS= read -r line || [ -n "$line" ]; do
        case $line in
            '' | '#'*) continue ;;
            *=*) launchctl setenv "${line%%=*}" "${line#*=}" ;;
        esac
    done < "$file"
done
