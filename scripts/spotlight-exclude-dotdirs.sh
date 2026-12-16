#!/usr/bin/env bash
# Adds each hidden folder of the home folder (~/.claude, ~/.cache, ...) to the
# Spotlight exclusions. Spotlight takes only literal paths, no pattern, thus a new
# hidden folder needs one more run. The exclusions live in a plist that only root
# can write, the same file that System Settings > Spotlight > Search Privacy writes.
#
#   usage: scripts/spotlight-exclude-dotdirs.sh [--dry-run]
set -euo pipefail

readonly PLIST=/System/Volumes/Data/.Spotlight-V100/VolumeConfiguration.plist
readonly BUDDY=/usr/libexec/PlistBuddy

[[ $(uname -s) == Darwin ]] || {
    echo "spotlight-exclude-dotdirs.sh: macOS only" >&2
    exit 1
}

dry_run=false
home=
while (($#)); do
    case $1 in
        --dry-run) dry_run=true ;;
        --home) home=$2; shift ;;
        *) echo "usage: spotlight-exclude-dotdirs.sh [--dry-run]" >&2; exit 2 ;;
    esac
    shift
done

# sudo resets HOME and can drop variables, thus the home folder of the user goes in as an argument.
if [[ $EUID -ne 0 ]]; then
    args=(--home "$HOME")
    $dry_run && args+=(--dry-run)
    exec sudo "$0" "${args[@]}"
fi
[[ -n $home ]] || { echo "run this script as your user, not with sudo" >&2; exit 1; }

current=$("$BUDDY" -c "Print :Exclusions" "$PLIST" 2>/dev/null | sed -n 's/^ *\(\/.*\)$/\1/p')

missing=()
for dir in "$home"/.[!.]*/; do
    dir=${dir%/}
    [[ -L $dir ]] && continue
    grep -qxF "$dir" <<<"$current" || missing+=("$dir")
done

if ((${#missing[@]} == 0)); then
    echo "Each hidden folder of $home is already excluded from Spotlight."
    exit 0
fi

printf 'Exclude from Spotlight:\n'
printf '  %s\n' "${missing[@]}"
$dry_run && exit 0

cp -p "$PLIST" "$PLIST.backup-$(date +%Y%m%d-%H%M%S)"
"$BUDDY" -c "Print :Exclusions" "$PLIST" >/dev/null 2>&1 || "$BUDDY" -c "Add :Exclusions array" "$PLIST"
for dir in "${missing[@]}"; do
    "$BUDDY" -c "Add :Exclusions: string $dir" "$PLIST"
done

# The metadata server reads the exclusions at its start, and launchd starts it again at once.
killall mds 2>/dev/null || true
echo "Added ${#missing[@]} folders. The backup of the old list is next to $PLIST."
