#!/usr/bin/env bash
# Keeps this Mac reachable when nobody is at it: on AC power the system never goes to
# idle sleep, and the Mac starts again after a power failure. The display still sleeps.
# Use -c, not -a: on a laptop, -a also stops idle sleep on battery.
set -euo pipefail

sudo pmset -c sleep 0 autorestart 1
pmset -g | grep -E '^ (sleep|autorestart) '
