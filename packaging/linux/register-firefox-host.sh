#!/usr/bin/env bash
# Register (or remove) the Pelican Down Firefox native messaging host manifest on Linux.
# Writes Firefox-compliant JSON (`allowed_extensions`, never `allowed_origins`) to:
#   - ~/.mozilla/native-messaging-hosts/io.github.myominnoo.pelican_down.link.json
#   - ~/.var/app/org.mozilla.firefox/.mozilla/native-messaging-hosts/... (if Flatpak Firefox exists)
#   - ${XDG_DATA_HOME:-~/.local/share}/pelican-down/native-host-firefox.json
set -euo pipefail

HOST_NAME="io.github.myominnoo.pelican_down.link"
ADDON_ID="pelican-down@myominnoo.github.io"
UNINSTALL=0
BIN_ARG=""

usage() {
  cat <<'EOF'
Usage: register-firefox-host.sh [--bin /path/to/pelican-down] [--uninstall] [-h|--help]

Registers the Firefox native messaging host manifest for Pelican Down.
  --bin <path>   Explicit path to the pelican-down executable
  --uninstall    Remove registered Firefox native messaging host manifests
  -h, --help     Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bin)
      [[ $# -ge 2 ]] || { echo "error: --bin requires a path" >&2; exit 2; }
      BIN_ARG="$2"
      shift 2
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -z "$BIN_ARG" ]]; then
        BIN_ARG="$1"
        shift
      else
        echo "error: unexpected argument: $1" >&2
        usage >&2
        exit 2
      fi
      ;;
  esac
done

HOME_DIR="${HOME:-}"
[[ -n "$HOME_DIR" ]] || { echo "error: HOME is not set" >&2; exit 1; }

DATA_BASE="${XDG_DATA_HOME:-$HOME_DIR/.local/share}"
case "$DATA_BASE" in
  /*) ;;
  *) DATA_BASE="$HOME_DIR/.local/share" ;;
esac
STATE_MANIFEST="$DATA_BASE/pelican-down/native-host-firefox.json"

TARGETS=("$HOME_DIR/.mozilla/native-messaging-hosts/$HOST_NAME.json")
FLATPAK_ROOT="$HOME_DIR/.var/app/org.mozilla.firefox"
if [[ -d "$FLATPAK_ROOT" ]]; then
  TARGETS+=("$FLATPAK_ROOT/.mozilla/native-messaging-hosts/$HOST_NAME.json")
fi

if [[ "$UNINSTALL" -eq 1 ]]; then
  for t in "${TARGETS[@]}" "$STATE_MANIFEST"; do
    if [[ -e "$t" || -L "$t" ]]; then
      rm -f "$t"
      echo "Removed: $t"
    fi
  done
  exit 0
fi

resolve_bin() {
  local cand="$1"
  if command -v readlink >/dev/null 2>&1; then
    readlink -f -- "$cand"
  elif command -v realpath >/dev/null 2>&1; then
    realpath -- "$cand"
  else
    printf '%s\n' "$cand"
  fi
}

BIN_PATH=""
if [[ -n "$BIN_ARG" ]]; then
  BIN_PATH="$(resolve_bin "$BIN_ARG")"
else
  for cand in "$(command -v pelican-down 2>/dev/null || true)" /usr/bin/pelican-down /usr/local/bin/pelican-down "$HOME_DIR/.local/bin/pelican-down"; do
    if [[ -n "$cand" && -f "$cand" && -x "$cand" ]]; then
      BIN_PATH="$(resolve_bin "$cand")"
      break
    fi
  done
fi

if [[ -z "$BIN_PATH" || ! -f "$BIN_PATH" || ! -x "$BIN_PATH" ]]; then
  echo "error: executable pelican-down binary not found. Pass --bin /path/to/pelican-down." >&2
  exit 1
fi

case "$BIN_PATH" in
  /*) ;;
  *)
    echo "error: executable path must be absolute: $BIN_PATH" >&2
    exit 1
    ;;
esac

if printf '%s' "$BIN_PATH" | LC_ALL=C grep -q '[[:cntrl:]]'; then
  echo "error: executable path contains control characters" >&2
  exit 1
fi

ESCAPED_PATH="${BIN_PATH//\\/\\\\}"
ESCAPED_PATH="${ESCAPED_PATH//\"/\\\"}"

MANIFEST_JSON=$(cat <<EOF
{
  "name": "$HOST_NAME",
  "description": "Starts Pelican Down",
  "path": "$ESCAPED_PATH",
  "type": "stdio",
  "allowed_extensions": [
    "$ADDON_ID"
  ]
}
EOF
)

write_atomic() {
  local dest="$1"
  local dir
  dir="$(dirname "$dest")"
  mkdir -p "$dir"
  local tmp
  tmp="$(mktemp "$dir/.pelican-down-host.XXXXXX")"
  printf '%s\n' "$MANIFEST_JSON" >"$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$dest"
  echo "Wrote: $dest"
}

for target in "${TARGETS[@]}"; do
  write_atomic "$target"
done
write_atomic "$STATE_MANIFEST"

echo ""
echo "Registered Firefox native messaging host '$HOST_NAME' -> $BIN_PATH"
echo "Next step: reload the Pelican Down add-on in Firefox (about:addons or about:debugging) and test 'Wake desktop app'."
