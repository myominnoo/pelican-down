#!/usr/bin/env bash
# Build, sign and (optionally) notarize Pelican Down for macOS:
#
#   dist/pelican-down-<version>-macos-<arch>.dmg   both apps on a drag-to-Applications disk image
#
# Usage: packaging/macos/package.sh [--arch universal|aarch64|x86_64] [--skip-build]
# --skip-build skips the Rust build; the Safari companion is always built.
#
# Signing (env):
#   MACOS_SIGN_IDENTITY  codesign identity. Default "-" = ad-hoc: runs on this Mac only;
#                        Gatekeeper blocks it on others.
#   MACOS_DEVELOPMENT_TEAM  Xcode signing team. Defaults to the team in the Safari project.
# Notarization (env; all three, and a real identity):
#   APPLE_ID, APPLE_PASSWORD (app-specific password), APPLE_TEAM_ID
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/packaging/macos"
APP_NAME="Pelican Down"
VERSION="${PELICAN_DOWN_VERSION:-$(sed -n 's/^version *= *"\(.*\)"/\1/p' "$ROOT/Cargo.toml" | head -1)}"
SHORT_VERSION="${VERSION%%-*}"
DIST="${DIST:-$ROOT/dist}"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/target}"
mkdir -p "$DIST"

ARCH=universal
SKIP_BUILD=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) ARCH="$2"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$ARCH" in
  universal) TARGETS=(aarch64-apple-darwin x86_64-apple-darwin) ;;
  aarch64) TARGETS=(aarch64-apple-darwin) ;;
  x86_64) TARGETS=(x86_64-apple-darwin) ;;
  *) echo "unknown --arch $ARCH" >&2; exit 2 ;;
esac
SAFARI_ARCHS=()
for t in "${TARGETS[@]}"; do
  case "$t" in
    aarch64-apple-darwin) SAFARI_ARCHS+=(arm64) ;;
    x86_64-apple-darwin) SAFARI_ARCHS+=(x86_64) ;;
  esac
done

export MACOSX_DEPLOYMENT_TARGET=11.0 # keep in step with LSMinimumSystemVersion
IDENTITY="${MACOS_SIGN_IDENTITY:--}"
DEVELOPMENT_TEAM="${MACOS_DEVELOPMENT_TEAM:-63T2Q5K857}"
NOTARIZE=0
if [[ "$IDENTITY" != "-" && -n "${APPLE_ID:-}" && -n "${APPLE_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]]; then
  NOTARIZE=1
fi
echo "==> $APP_NAME $VERSION for macOS ($ARCH), identity: $IDENTITY, notarize: $NOTARIZE"

if [[ "$SKIP_BUILD" = 0 ]]; then
  args=()
  for t in "${TARGETS[@]}"; do args+=(--target "$t"); done
  (cd "$ROOT" && cargo build --release --locked "${args[@]}")
fi

WORK="$TARGET_DIR/macos-package"
APP="$WORK/$APP_NAME.app"
SAFARI_NAME="Pelican Down for Safari"
SAFARI_PROJECT="$ROOT/build/PelicanDownSafariProbe/Pelican Down Safari Probe/Pelican Down Safari Probe.xcodeproj"
SAFARI_SCHEME="Pelican Down Safari Probe"
SAFARI_DERIVED="$WORK/safari-derived"
SAFARI_BUILT_APP="$SAFARI_DERIVED/Build/Products/Release/Pelican Down Safari Probe.app"
SAFARI_APP="$WORK/$SAFARI_NAME.app"
rm -rf "$WORK"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

# Build and sign the containing app and its embedded Safari extension with the same identity.
xcodebuild -project "$SAFARI_PROJECT" -scheme "$SAFARI_SCHEME" -configuration Release \
  -destination 'generic/platform=macOS' -derivedDataPath "$SAFARI_DERIVED" \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="$IDENTITY" DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" \
  MARKETING_VERSION="$SHORT_VERSION" CURRENT_PROJECT_VERSION="$SHORT_VERSION" \
  "ARCHS=${SAFARI_ARCHS[*]}" build
ditto "$SAFARI_BUILT_APP" "$SAFARI_APP"
codesign --verify --strict --deep --verbose=2 "$SAFARI_APP"

# One binary for Apple silicon and Intel.
inputs=()
for t in "${TARGETS[@]}"; do inputs+=("$TARGET_DIR/$t/release/pelican-down"); done
lipo -create -output "$APP/Contents/MacOS/pelican-down" "${inputs[@]}"
lipo -info "$APP/Contents/MacOS/pelican-down"

# Icon: the 1024 px picture scaled into an .iconset, then iconutil.
ICONSET="$WORK/pelican-down.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$HERE/AppIcon-1024.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z "$d" "$d" "$HERE/AppIcon-1024.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/pelican-down.icns"

sed -e "s/@VERSION@/$VERSION/g" -e "s/@SHORT_VERSION@/$SHORT_VERSION/g" "$HERE/Info.plist.in" >"$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist"
printf 'APPL????' >"$APP/Contents/PkgInfo"
xattr -cr "$APP"

sign() {
  local ts=(--timestamp)
  [[ "$IDENTITY" = "-" ]] && ts=(--timestamp=none)
  codesign --force --sign "$IDENTITY" "${ts[@]}" "$@"
}
notarize() {
  echo "==> notarizing $(basename "$1")"
  xcrun notarytool submit "$1" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" --wait --timeout 1h
}

# Inside out: the executable, then the bundle.
sign --options runtime --entitlements "$HERE/entitlements.plist" "$APP/Contents/MacOS/pelican-down"
sign --options runtime --entitlements "$HERE/entitlements.plist" "$APP"
codesign --verify --strict --deep --verbose=2 "$APP"
if [[ "$NOTARIZE" = 1 ]]; then
  NOTARIZE_STAGE="$WORK/notarize"
  mkdir -p "$NOTARIZE_STAGE"
  ditto "$APP" "$NOTARIZE_STAGE/$APP_NAME.app"
  ditto "$SAFARI_APP" "$NOTARIZE_STAGE/$SAFARI_NAME.app"
  ditto -c -k --keepParent "$NOTARIZE_STAGE" "$WORK/notarize.zip"
  notarize "$WORK/notarize.zip"
  xcrun stapler staple "$APP"
  xcrun stapler staple "$SAFARI_APP"
fi

# ---- DMG ----
DMG="$DIST/pelican-down-$VERSION-macos-$ARCH.dmg"
STAGE="$WORK/dmg"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/$APP_NAME.app"
ditto "$SAFARI_APP" "$STAGE/$SAFARI_NAME.app"
ln -s /Applications "$STAGE/Applications"
rm -f "$DMG"
for try in 1 2 3; do # hdiutil fails now and then on CI ("Resource busy")
  hdiutil create -srcfolder "$STAGE" -volname "$APP_NAME" -fs HFS+ -format UDZO -ov "$DMG" && break
  [[ "$try" = 3 ]] && exit 1
  sleep $((try * 10))
done
sign "$DMG"
if [[ "$NOTARIZE" = 1 ]]; then
  notarize "$DMG"
  xcrun stapler staple "$DMG"
fi
ls -lh "$DMG"
