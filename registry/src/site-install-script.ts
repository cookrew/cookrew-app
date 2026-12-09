/**
 * cookrew.dev/install.sh — COOKREW ON A MAC IN ONE LINE.
 *
 *   curl -fsSL https://cookrew.dev/install.sh | sh
 *
 * Without an Apple Developer ID the app cannot be notarized, and macOS stops a
 * downloaded app it cannot check ("Apple could not verify…"). A browser marks
 * what it downloads for that check (com.apple.quarantine); curl does not, so an
 * app this script installs opens at once. What makes that safe is here: the
 * zip comes from the release the update feed names, and its SHA-512 must match
 * the feed's (latest-mac.yml, the same file the app's own updater trusts).
 *
 * It installs the build for the hardware (Apple silicon or Intel, even from a
 * shell under Rosetta), refuses a Mac older than the bundle's floor, never
 * replaces a Cookrew that is running (that one updates itself), and puts the
 * app in ~/Applications when /Applications is not writable.
 *
 * For tests: COOKREW_APP_DIR (where), COOKREW_NO_OPEN=1 (do not launch).
 */

/** The oldest macOS the bundle runs on (electron-builder.yml · mac.minimumSystemVersion). */
export const INSTALL_MACOS_FLOOR = '13.5'

export function installScript(repo: string): string {
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error(`not a GitHub repository: ${repo}`)
  return `#!/bin/sh
# Cookrew for macOS. Usage: curl -fsSL https://cookrew.dev/install.sh | sh
# What it does: https://cookrew.dev/install
set -eu

REPO="${repo}"
FLOOR="${INSTALL_MACOS_FLOOR}"

say() { printf '%s\\n' "$*" >&2; }
die() { say "cookrew install: $*"; exit 1; }

# 1 when version $1 is at least $2 (dotted numbers).
at_least() {
  awk -v a="$1" -v b="$2" 'BEGIN { split(a, x, "."); split(b, y, "."); for (i = 1; i <= 3; i++) { if ((x[i] + 0) > (y[i] + 0)) exit 0; if ((x[i] + 0) < (y[i] + 0)) exit 1 } exit 0 }'
}

main() {
  [ "$(uname -s)" = Darwin ] || die "this installer is for macOS. Windows and Linux: https://cookrew.dev/install"
  os=$(sw_vers -productVersion)
  at_least "$os" "$FLOOR" || die "Cookrew needs macOS $FLOOR or later; this Mac runs $os."

  # The hardware's architecture, not the shell's: a Terminal under Rosetta says x86_64.
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; kind="Apple silicon"; else arch=x64; kind="Intel"; fi

  feed=$(curl -fsSL "https://github.com/$REPO/releases/latest/download/latest-mac.yml") || die "could not read the release feed"
  version=$(printf '%s\\n' "$feed" | sed -n 's/^version: *//p' | head -n 1)
  printf '%s' "$version" | grep -Eq '^[0-9]+\\.[0-9]+\\.[0-9]+$' || die "the release feed names no version"
  # The zip for this architecture: Apple silicon's is named arm64, Intel's is not.
  name=$(printf '%s\\n' "$feed" | awk -v a="$arch" '$1 == "-" && $2 == "url:" && $3 ~ /\\.zip$/ { if ((a == "arm64") == ($3 ~ /arm64/)) { print $3; exit } }')
  printf '%s' "$name" | grep -Eq '^Cookrew-[0-9.]+(-arm64)?-mac\\.zip$' || die "release $version has no $kind build"
  want=$(printf '%s\\n' "$feed" | awk -v n="$name" '$2 == "url:" { hit = ($3 == n); next } hit && $1 == "sha512:" { print $2; exit }')
  [ -n "$want" ] || die "the release feed gives no checksum for $name"

  dest=\${COOKREW_APP_DIR:-/Applications}
  if [ -z "\${COOKREW_APP_DIR:-}" ] && [ ! -w "$dest" ]; then dest="$HOME/Applications"; fi
  mkdir -p "$dest"
  app="$dest/Cookrew.app"
  # A Cookrew that is running updates itself; replacing it under its feet would break it.
  if pgrep -f "^$app/Contents/MacOS/" >/dev/null 2>&1; then
    die "Cookrew is running from $app. It keeps itself up to date; to reinstall, quit it first."
  fi

  tmp=$(mktemp -d "\${TMPDIR:-/tmp}/cookrew-install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT INT TERM
  say "Downloading Cookrew \${version} for \${kind}..."
  curl -fL --progress-bar -o "$tmp/cookrew.zip" "https://github.com/$REPO/releases/download/v$version/$name" || die "the download failed"
  got=$(openssl dgst -sha512 -binary "$tmp/cookrew.zip" | base64 | tr -d '\\n')
  [ "$got" = "$want" ] || die "the download does not match the release's checksum; nothing was installed"
  ditto -x -k "$tmp/cookrew.zip" "$tmp/x"
  [ -d "$tmp/x/Cookrew.app" ] || die "the download holds no Cookrew.app"

  if [ -e "$app" ]; then mv "$app" "$tmp/previous.app"; fi
  if ! mv "$tmp/x/Cookrew.app" "$app"; then
    [ -e "$tmp/previous.app" ] && mv "$tmp/previous.app" "$app"
    die "could not write $app"
  fi
  # curl sets no quarantine; one left on an earlier copy goes too.
  xattr -dr com.apple.quarantine "$app" 2>/dev/null || true

  say "Cookrew $version is installed in $dest."
  if [ "\${COOKREW_NO_OPEN:-}" != 1 ]; then open "$app"; fi
}

main "$@"
`
}
