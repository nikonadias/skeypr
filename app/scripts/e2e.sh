#!/usr/bin/env bash
# End-to-end run: build for the simulator, install, seed a realistic day, and
# drive the app with Maestro, leaving screenshots behind to look at.
#
#   ./scripts/e2e.sh              # boot/reuse a simulator and run every flow
#   ./scripts/e2e.sh --no-build   # reuse the last simulator build
#   SKEYPR_SIM="iPad Pro 11-inch (M5)" ./scripts/e2e.sh --no-build   # the same flows on an iPad
#
# Requires: Xcode, a JDK (brew install openjdk), and Maestro (~/.maestro).
set -euo pipefail
cd "$(dirname "$0")/.."

SIM_NAME="${SKEYPR_SIM:-iPhone 17 Pro}"
APP_ID="com.skeypr.app"
BUILD=1
[[ "${1:-}" == "--no-build" ]] && BUILD=0

# Maestro is a JVM tool and macOS ships only a java stub.
if [[ -z "${JAVA_HOME:-}" ]] && command -v brew >/dev/null; then
  JH="$(brew --prefix openjdk 2>/dev/null)/libexec/openjdk.jdk/Contents/Home"
  [[ -x "$JH/bin/java" ]] && export JAVA_HOME="$JH"
fi
export PATH="${JAVA_HOME:+$JAVA_HOME/bin:}$HOME/.maestro/bin:$PATH"
command -v maestro >/dev/null || { echo "maestro not found — curl -Ls https://get.maestro.mobile.dev | bash"; exit 1; }

UDID=$(xcrun simctl list devices available -j \
  | python3 -c "import json,sys;d=json.load(sys.stdin)['devices'];print(next(x['udid'] for v in d.values() for x in v if x['name']=='$SIM_NAME'))")
echo "▸ simulator: $SIM_NAME ($UDID)"

xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1 || xcrun simctl boot "$UDID" 2>/dev/null || true

if [[ $BUILD -eq 1 ]]; then
  echo "▸ building Release for the simulator…"
  xcodebuild -workspace ios/Skeypr.xcworkspace -scheme Skeypr -configuration Release \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath ios/build \
    CODE_SIGNING_ALLOWED=NO build > /tmp/skeypr-e2e-build.log 2>&1 \
    || { echo "build failed — see /tmp/skeypr-e2e-build.log"; tail -20 /tmp/skeypr-e2e-build.log; exit 1; }
fi

APP=ios/build/Build/Products/Release-iphonesimulator/Skeypr.app
[[ -d "$APP" ]] || { echo "no simulator build at $APP — run without --no-build"; exit 1; }

echo "▸ installing + seeding…"
xcrun simctl terminate "$UDID" "$APP_ID" >/dev/null 2>&1 || true
xcrun simctl install "$UDID" "$APP"
# Seed AFTER install: a fresh install replaces the container's contents.
node scripts/seed-simulator.mjs "$UDID"

echo "▸ running flows…"
# Capture maestro's status and re-raise it AFTER printing the shots directory.
# Without this the trailing echo becomes the script's exit code, so `npm run
# e2e` reported success with a flow failing — which it did on 2026-08-30.
set +e
maestro --device "$UDID" test .maestro/
MAESTRO_STATUS=$?
set -e
echo "▸ screenshots: $(ls -dt "$HOME"/.maestro/tests/*/ | head -1)"
[[ $MAESTRO_STATUS -eq 0 ]] || echo "▸ FLOWS FAILED (maestro exit $MAESTRO_STATUS) — look at the shots above"
exit $MAESTRO_STATUS
