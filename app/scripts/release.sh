#!/bin/bash
# Skeypr build lanes. Docs: docs/RELEASES.md.
#   scripts/release.sh device <build>   store build, on the iPhone only
#   scripts/release.sh test <build>     early features on, on the iPhone only
#   scripts/release.sh beta <build>     early features on, uploaded for TestFlight
#   scripts/release.sh store <build>    early features off, uploaded for the App Store
# Signing needs the Mac desktop session: over ssh, open a .command that calls this.
set -uo pipefail
LANE="${1:-}"; BUILD="${2:-}"
case "$LANE" in device|test|beta|store) ;; *) echo "lane: device, test, beta or store"; exit 2 ;; esac
[[ "$BUILD" =~ ^[0-9]+$ ]] || { echo "build number required"; exit 2; }

export PATH=/opt/homebrew/bin:/opt/homebrew/opt/ruby/bin:$PATH
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
. ~/.appstoreconnect/asc.env
KEY="$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8"
AUTH=(-allowProvisioningUpdates -authenticationKeyPath "$KEY" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
ASC=~/dev/ios-release/_tools/asc-api.rb
PHONE=295A03C0-F0CD-5A65-A373-1B2C688F9C9B
B=~/Documents/SKeypr/build
LOG="$B/release-$BUILD.log"; OUT="$B/release-$BUILD.out"; AR="$B/Skeypr-$BUILD.xcarchive"; EX="$B/export-$BUILD"
rm -f "$OUT"
say() { echo "$1" | tee -a "$OUT"; }
fail() { say "RELEASE_FAILED $1"; exit 1; }

# Once a week to Apple (Eli 2026-11-05: "limit the pushes we do to apple to once a
# week"). Shared with C:\FleetMind\scripts\ios-release.sh: ~/.appstoreconnect/uploads/<bundle>
# holds the last upload epoch; a one shot <bundle>.override, made only on Eli's word,
# lets one more through and is consumed.
STAMPS="$HOME/.appstoreconnect/uploads"; mkdir -p "$STAMPS"
if [ "$LANE" = beta ] || [ "$LANE" = store ]; then
  LAST=$(cat "$STAMPS/com.skeypr.app" 2>/dev/null || echo 0); NOW=$(date +%s)
  if [ $((NOW - LAST)) -lt 604800 ]; then
    if [ -f "$STAMPS/com.skeypr.app.override" ]; then rm -f "$STAMPS/com.skeypr.app.override"; say "WEEKLY_GATE override used"
    else fail "WEEKLY_GATE: last upload $(date -r "$LAST"), next allowed $(date -r $((LAST + 604800)))"; fi
  fi
fi

if [ "$LANE" = test ] || [ "$LANE" = beta ]; then CHANNEL=beta; else CHANNEL=store; fi
export EXPO_PUBLIC_RELEASE_CHANNEL="$CHANNEL"

if [ "$LANE" = beta ] || [ "$LANE" = store ]; then
  # test files carry known type noise, app code must be clean.
  ./node_modules/.bin/tsc --noEmit > "$LOG.tsc" 2>&1
  grep "^src/.*error TS" "$LOG.tsc" | grep -v -E "__redteam__|__tests__|\.test\." && fail tsc
  ./node_modules/.bin/jest --silent >> "$LOG" 2>&1 || fail tests
fi
grep -q "^| $BUILD |" docs/RELEASES.md && fail "build $BUILD already in docs/RELEASES.md"

/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD" ios/Skeypr/Info.plist || fail plist
sed -i '' -E "s/\"buildNumber\": \"[0-9]+\"/\"buildNumber\": \"$BUILD\"/" app.json

# The store channel carries no HealthKit at all (Eli 2026-11-17: "remove the
# healthkit request off of this build. so off of prod"). App Review 2026-11-06
# (2.5.1) rejected build 52 for LINKING the framework with the switch hidden, so
# hiding is not enough: the pod is left out (react-native.config.js reads
# SKEYPR_NO_HEALTHKIT), and the entitlement and both usage strings come out for
# the archive. Everything is put back on exit, so beta and test builds, and the
# working tree, keep Apple Health. `health` is in EARLY_FEATURES to match.
ENT=ios/Skeypr/Skeypr.entitlements
PL=ios/Skeypr/Info.plist
restore_health() {
  cp "$LOG.entitlements" "$ENT"
  /usr/libexec/PlistBuddy -c "Add :NSHealthShareUsageDescription string $(cat "$LOG.healthshare")" "$PL" 2>/dev/null
  /usr/libexec/PlistBuddy -c "Add :NSHealthUpdateUsageDescription string $(cat "$LOG.healthupdate")" "$PL" 2>/dev/null
  (cd ios && pod install) >> "$LOG" 2>&1 || say "PODS_RESTORE_FAILED run pod install in ios/"
  cmp -s "$LOG.Podfile.lock" ios/Podfile.lock || say "PODS_RESTORE_DIFF ios/Podfile.lock differs from before the build"
}
if [ "$CHANNEL" = store ]; then
  cp "$ENT" "$LOG.entitlements"
  cp ios/Podfile.lock "$LOG.Podfile.lock"
  /usr/libexec/PlistBuddy -c "Print :NSHealthShareUsageDescription" "$PL" > "$LOG.healthshare" || fail plist-health
  /usr/libexec/PlistBuddy -c "Print :NSHealthUpdateUsageDescription" "$PL" > "$LOG.healthupdate" || fail plist-health
  trap restore_health EXIT
  /usr/libexec/PlistBuddy -c "Delete :com.apple.developer.healthkit" "$ENT" || fail entitlements
  /usr/libexec/PlistBuddy -c "Delete :NSHealthShareUsageDescription" "$PL" || fail plist-health
  /usr/libexec/PlistBuddy -c "Delete :NSHealthUpdateUsageDescription" "$PL" || fail plist-health
  (cd ios && SKEYPR_NO_HEALTHKIT=1 pod install) >> "$LOG" 2>&1 || fail pods
  say PODS_WITHOUT_HEALTHKIT
fi

rm -rf "$AR"
xcodebuild -workspace ios/Skeypr.xcworkspace -scheme Skeypr -configuration Release -destination "generic/platform=iOS" -archivePath "$AR" DEVELOPMENT_TEAM="$ASC_TEAM_ID" CODE_SIGN_STYLE=Automatic PROVISIONING_PROFILE_SPECIFIER= PROVISIONING_PROFILE= CODE_SIGN_IDENTITY="Apple Development" "${AUTH[@]}" archive >> "$LOG" 2>&1 || fail archive
say ARCHIVE_OK

# Proof, not trust: a store archive that still links HealthKit, carries its
# entitlement or its usage strings never leaves this Mac.
if [ "$CHANNEL" = store ]; then
  BUILT="$AR/Products/Applications/Skeypr.app"
  { otool -L "$BUILT/Skeypr"; find "$BUILT/Frameworks" -type f -perm +111 -exec otool -L {} \; 2>/dev/null; } | grep -qi "HealthKit" && fail healthkit-still-linked
  codesign -d --entitlements :- "$BUILT" 2>/dev/null | grep -qi "healthkit" && fail healthkit-entitlement
  /usr/libexec/PlistBuddy -c "Print" "$BUILT/Info.plist" | grep -q "NSHealth" && fail healthkit-usage-strings
  say NO_HEALTHKIT_VERIFIED
fi

STATE=installed
if [ "$LANE" = beta ] || [ "$LANE" = store ]; then
  ruby "$ASC" profile com.skeypr.app "Skeypr App Store Distribution" >> "$LOG" 2>&1 || fail profile
  OPTS="$B/ExportOptions-$BUILD.plist"
  cat > "$OPTS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>$ASC_TEAM_ID</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  <key>provisioningProfiles</key><dict><key>com.skeypr.app</key><string>Skeypr App Store Distribution</string></dict>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
  rm -rf "$EX"
  xcodebuild -exportArchive -archivePath "$AR" -exportOptionsPlist "$OPTS" -exportPath "$EX" "${AUTH[@]}" >> "$LOG" 2>&1 || fail upload
  say UPLOAD_OK
  date +%s > "$STAMPS/com.skeypr.app"
  STATE=uploaded
fi

APP="$AR/Products/Applications/Skeypr.app"
if xcrun devicectl device install app --device "$PHONE" "$APP" >> "$LOG" 2>&1; then say DEVICE_INSTALL_OK; else say DEVICE_INSTALL_FAILED; fi

# The channel is written down, because App Store Connect cannot show it.
if [ "$LANE" = beta ] || [ "$LANE" = store ]; then
  echo "| $BUILD | $CHANNEL | $(date -u +%FT%TZ) | $(git rev-parse --short HEAD) | $STATE |" >> docs/RELEASES.md
fi
say "RELEASE_DONE $LANE $BUILD"
