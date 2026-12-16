#!/usr/bin/env bash
# Installs the Antigravity CLI (agy) into ~/.local/bin with the official installer.
# Its last step, `agy install`, appends a PATH line to the shell profiles of $HOME,
# and ~/.zshrc and ~/.zprofile are files of this repository. Thus the installer runs
# with a temporary HOME, and only the binary reaches the real ~/.local/bin.
# .zshrc already puts ~/.local/bin on PATH. After the install, agy updates itself.
set -euo pipefail

readonly INSTALLER=https://antigravity.google/cli/install.sh
readonly TARGET_DIR=${AGY_INSTALL_DIR:-$HOME/.local/bin}

command -v curl >/dev/null 2>&1 || {
    echo "install-agy.sh: curl is required" >&2
    exit 1
}

scratch_home=$(mktemp -d)
trap 'rm -rf "$scratch_home"' EXIT
mkdir -p "$TARGET_DIR"
curl -fsSL "$INSTALLER" | HOME="$scratch_home" bash -s -- --dir "$TARGET_DIR"
"$TARGET_DIR/agy" --version >/dev/null
echo "agy is at $TARGET_DIR/agy. Run 'agy login', then scripts/llm-capabilities.sh."
