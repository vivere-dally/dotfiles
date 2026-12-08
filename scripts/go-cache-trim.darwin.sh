#!/usr/bin/env bash
# Installs a launch agent that runs go-cache-trim.sh at each login and each hour.
set -euo pipefail

DOTFILES="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
LABEL=dotfiles.go-cache-trim
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
MAX_BYTES=$((20 * 1024 * 1024 * 1024))

mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$LABEL</string>
    <key>ProgramArguments</key>
    <array>
        <string>/bin/sh</string>
        <string>$DOTFILES/scripts/go-cache-trim.sh</string>
        <string>$MAX_BYTES</string>
        <string>$(go env GOCACHE)</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>StartInterval</key>
    <integer>3600</integer>
    <key>LowPriorityIO</key>
    <true/>
</dict>
</plist>
EOF

domain="gui/$(id -u)"
launchctl bootout "$domain/$LABEL" 2>/dev/null || true
launchctl bootstrap "$domain" "$PLIST"
