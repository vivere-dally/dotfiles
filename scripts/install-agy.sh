#!/usr/bin/env bash
# Installs the Antigravity CLI (agy) into ~/.local/bin, as the official installer
# (https://antigravity.google/cli/install.sh) does, but without `agy install`.
# That step appends a PATH line to ~/.zshrc, ~/.zprofile, and ~/.profile, and the
# first two are files of this repository. .zshrc already puts ~/.local/bin on PATH.
# After the first install, agy updates itself in the background.
set -euo pipefail

readonly MANIFESTS=https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests
readonly TARGET_DIR=${AGY_INSTALL_DIR:-$HOME/.local/bin}

fail() {
    echo "install-agy.sh: $*" >&2
    exit 1
}

for command_name in curl jq tar; do
    command -v "$command_name" >/dev/null 2>&1 || fail "$command_name is required"
done

if [[ -x $TARGET_DIR/agy ]]; then
    echo "agy is already installed at $TARGET_DIR/agy ($("$TARGET_DIR/agy" --version 2>/dev/null || echo unknown version)). It updates itself."
    exit 0
fi

case $(uname -s) in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "unsupported system: $(uname -s)" ;;
esac
case $(uname -m) in
    x86_64 | amd64) arch=amd64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "unsupported architecture: $(uname -m)" ;;
esac
platform=${os}_${arch}
if [[ $os == linux ]] && { [[ -f /lib/libc.musl-x86_64.so.1 || -f /lib/libc.musl-aarch64.so.1 ]] || ldd /bin/ls 2>&1 | grep -q musl; }; then
    platform=${platform}_musl
fi

manifest=$(curl -fsSL "$MANIFESTS/$platform.json") || fail "cannot get the manifest for $platform"
url=$(jq -er .url <<<"$manifest") || fail "the manifest has no url"
sha512=$(jq -er .sha512 <<<"$manifest") || fail "the manifest has no sha512"

staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
payload=$staging/payload
curl -fsSL -o "$payload" "$url" || fail "cannot download $url"

if command -v sha512sum >/dev/null 2>&1; then
    actual=$(sha512sum "$payload" | cut -d' ' -f1)
else
    actual=$(shasum -a 512 "$payload" | cut -d' ' -f1)
fi
[[ $actual == "$sha512" ]] || fail "the SHA-512 of the download does not match the manifest"

binary=$payload
if [[ $url == *.tar.gz* ]]; then
    tar -xzf "$payload" -C "$staging" antigravity || fail "cannot extract the archive"
    binary=$staging/antigravity
fi

mkdir -p "$TARGET_DIR"
install -m 0755 "$binary" "$TARGET_DIR/agy"
if [[ $os == darwin ]]; then
    xattr -d com.apple.quarantine "$TARGET_DIR/agy" 2>/dev/null || true
fi
echo "agy $(jq -r '.version // "?"' <<<"$manifest") installed at $TARGET_DIR/agy. Run 'agy login', then scripts/llm-capabilities.sh."
