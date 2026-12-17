#!/bin/bash
# channels.sh: what production has, what the test build has, and what sits between them.
# Read only. Run from the repo root on the Mac: bash scripts/channels.sh
set -u
cd "$(dirname "$0")/.."
APP_ID=6756876182

echo "== Apple (live read) =="
ruby scripts/asc-store.rb "$APP_ID" 2>&1 | grep -E "^(version|  build attached|review submission|build )" | head -12

echo
echo "== Test only features (EARLY_FEATURES in src/lib/releaseChannel.ts) =="
grep -E "^export const EARLY_FEATURES" src/lib/releaseChannel.ts | grep -oE "'[a-zA-Z]+'" | tr -d "'" | sed 's/^/  /'
echo "  plus Apple Health linked into the binary (store and device lanes strip it)"

row() { grep -E "^\| [0-9]+ \| $1 \|" docs/RELEASES.md | tail -1; }
STORE=$(row store); BETA=$(row beta)
SC=$(echo "$STORE" | awk -F'|' '{gsub(/ /,"",$5); print $5}')
BC=$(echo "$BETA" | awk -F'|' '{gsub(/ /,"",$5); print $5}')
echo
echo "== Last uploads (docs/RELEASES.md) =="
echo "  production: $STORE"
echo "  test:       $BETA"

echo
echo "== In the code now, not yet in the production build ($SC..HEAD) =="
git log --format='  %h %ad %s' --date=short "$SC..HEAD" | grep -v "Store build\|Device build\|Build [0-9]" || true
echo
echo "== In the production build, not in the last TestFlight test build ($BC..$SC) =="
git log --format='  %h %ad %s' --date=short "$BC..$SC" | head -40
echo "  ($(git rev-list --count "$BC..$SC") commits)"
