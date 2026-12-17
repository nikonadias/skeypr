#!/bin/bash
# Deploy skeypr-relay to Cloudflare Workers.
#
# Idempotent: safe to re-run. It will
#   1. create the PAIRINGS KV namespace (or reuse an existing one) and patch
#      its real id into wrangler.toml,
#   2. generate a strong TOKEN_SECRET and store it as a Worker secret — only
#      if one is not already set, so re-running never silently rotates every
#      issued token out from under paired devices,
#   3. run the tests, then deploy.
#
# DRY_RUN stays "true" (from wrangler.toml) unless you change it there, so the
# first deploy composes digests and logs them without sending any pushes.
#
#   ./deploy.sh              deploy
#   ./deploy.sh --dry-run    show what it would do, change nothing
set -euo pipefail
cd "$(dirname "$0")"

DRY=false
[ "${1:-}" = "--dry-run" ] && DRY=true

run() {
  if [ "$DRY" = true ]; then echo "   would run: $*"; else "$@"; fi
}

echo "==> Cloudflare account"
npx wrangler whoami 2>&1 | grep -iE "logged in|Account Name|[0-9a-f]{32}" | head -3 || true

# --- 1. KV namespace ---------------------------------------------------------
echo "==> KV namespace PAIRINGS"
CURRENT_ID="$(grep -oE 'id = "[^"]+"' wrangler.toml | head -1 | sed 's/id = "//; s/"//')"

if [ "$CURRENT_ID" = "local-dev-pairings-placeholder" ] || [ -z "$CURRENT_ID" ]; then
  # Reuse a namespace named skeypr-relay-PAIRINGS if a previous run made one.
  EXISTING="$(npx wrangler kv namespace list 2>/dev/null \
    | grep -B2 '"title": "skeypr-relay-PAIRINGS"' \
    | grep -oE '"id": "[0-9a-f]{32}"' | head -1 | grep -oE '[0-9a-f]{32}' || true)"

  if [ -n "$EXISTING" ]; then
    echo "   reusing existing namespace $EXISTING"
    NEW_ID="$EXISTING"
  elif [ "$DRY" = true ]; then
    echo "   would run: npx wrangler kv namespace create PAIRINGS"
    NEW_ID="<new-namespace-id>"
  else
    OUT="$(npx wrangler kv namespace create PAIRINGS 2>&1)"
    echo "$OUT"
    NEW_ID="$(echo "$OUT" | grep -oE '[0-9a-f]{32}' | head -1)"
    [ -n "$NEW_ID" ] || { echo "could not parse the new namespace id" >&2; exit 1; }
  fi

  echo "   patching wrangler.toml id -> $NEW_ID"
  if [ "$DRY" = false ]; then
    # macOS sed needs the empty -i argument.
    sed -i '' "s/id = \"local-dev-pairings-placeholder\"/id = \"$NEW_ID\"/" wrangler.toml
  fi
else
  echo "   already configured: $CURRENT_ID"
fi

# --- 2. TOKEN_SECRET ---------------------------------------------------------
echo "==> TOKEN_SECRET"
if npx wrangler secret list 2>/dev/null | grep -q '"name": "TOKEN_SECRET"'; then
  echo "   already set — leaving it alone (rotating would invalidate live tokens)"
elif [ "$DRY" = true ]; then
  echo "   would run: openssl rand -base64 48 | npx wrangler secret put TOKEN_SECRET"
else
  # Generated here and never printed: nothing needs to read it back. The phone
  # and desktop only ever hold tokens signed BY it, never the secret itself.
  openssl rand -base64 48 | tr -d '\n' | npx wrangler secret put TOKEN_SECRET
  echo "   generated and stored"
fi

# --- 2b. PAIR_SECRET ---------------------------------------------------------
# Gates POST /pair/new so only this Mac can mint sessions. Unlike TOKEN_SECRET,
# the desktop must HOLD this one, so a copy is saved to ~/.skeypr/pair-secret
# (0600) where `npm run pair` in skeypr-desk picks it up automatically.
echo "==> PAIR_SECRET"
PAIR_FILE="$HOME/.skeypr/pair-secret"
if npx wrangler secret list 2>/dev/null | grep -q '"name": "PAIR_SECRET"'; then
  if [ -s "$PAIR_FILE" ]; then
    echo "   already set, local copy present at $PAIR_FILE"
  else
    echo "   WARNING: the Worker has a PAIR_SECRET but $PAIR_FILE is missing."
    echo "   Nothing can read a Worker secret back. To pair a new desktop, rotate it:"
    echo "     openssl rand -base64 32 | tee >(tr -d '\\n' > $PAIR_FILE) | npx wrangler secret put PAIR_SECRET"
  fi
elif [ "$DRY" = true ]; then
  echo "   would generate one, store it as a Worker secret, and save a copy to $PAIR_FILE"
else
  mkdir -p "$(dirname "$PAIR_FILE")"
  PAIR_VALUE="$(openssl rand -base64 32 | tr -d '\n')"
  printf '%s' "$PAIR_VALUE" > "$PAIR_FILE"
  chmod 600 "$PAIR_FILE"
  printf '%s' "$PAIR_VALUE" | npx wrangler secret put PAIR_SECRET
  unset PAIR_VALUE
  echo "   generated, stored as a Worker secret, and saved to $PAIR_FILE (0600)"
fi

# --- 2c. Model keys ----------------------------------------------------------
# The managed model proxy's key. Unlike the two secrets above this one cannot be
# generated — it is your Google AI Studio key (from a project with billing
# enabled). Without it, /ai/generate returns 503 and the rest of the relay
# works normally, so deploying before you set it is safe. The key is yours to
# type; nothing here reads or stores it.
echo "==> Model key (managed model proxy)"
SECRETS="$(npx wrangler secret list 2>/dev/null || true)"
if echo "$SECRETS" | grep -q '"name": "ANTHROPIC_API_KEY"'; then
  echo "   ANTHROPIC_API_KEY set — /ai/agent (the Add sheet agent) is live on Claude"
else
  echo "   ANTHROPIC_API_KEY NOT set — /ai/agent answers 503 and the app falls back to the parser:"
  echo "     npx wrangler secret put ANTHROPIC_API_KEY"
fi
if echo "$SECRETS" | grep -q '"name": "GEMINI_API_KEY"'; then
  echo "   GEMINI_API_KEY set — /ai/generate is live on Google's Gemini API"
elif echo "$SECRETS" | grep -q '"name": "OPENROUTER_API_KEY"'; then
  echo "   only OPENROUTER_API_KEY set — /ai/generate answers via OpenRouter (alternate); set GEMINI_API_KEY for the configuration"
else
  echo "   NO model key — /ai/generate will answer 503 ai_disabled until you run:"
  echo "     npx wrangler secret put GEMINI_API_KEY     (https://aistudio.google.com/apikey)"
fi

# --- 2d. App Store Server API (Skeypr Plus) ----------------------------------
# /billing/verify asks Apple whether a transaction is a live subscription. It
# needs an In-App Purchase key from App Store Connect › Users and Access ›
# Integrations › In-App Purchase. Without it, purchases cannot be verified and
# every account stays on the free tier — the app still works.
echo "==> App Store Server API (Skeypr Plus)"
if echo "$SECRETS" | grep -q '"name": "ASC_IAP_PRIVATE_KEY"'; then
  echo "   ASC_IAP_PRIVATE_KEY set"
else
  echo "   NOT set — run when the key exists:"
  echo "     npx wrangler secret put ASC_IAP_PRIVATE_KEY   (paste the .p8 contents)"
  echo "   and put ASC_ISSUER_ID / ASC_IAP_KEY_ID in wrangler.toml [vars]"
fi

# --- 3. Test + deploy --------------------------------------------------------
echo "==> Tests"
run npx vitest run

echo "==> Deploy"
if [ "$DRY" = true ]; then
  echo "   would run: npx wrangler deploy"
else
  # Capture the deploy output: it is the only place the live URL is printed
  # in a stable form. `wrangler deployments list` does not carry it.
  LOG="$(mktemp)"
  trap 'rm -f "$LOG"' EXIT
  npx wrangler deploy 2>&1 | tee "$LOG"
  URL="$(grep -oE 'https://[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev' "$LOG" | head -1 || true)"

  echo
  echo "==> Smoke test"
  if [ -z "$URL" ]; then
    echo "   (could not detect the workers.dev URL — check the deploy output above)"
  else
    # A freshly created workers.dev subdomain takes a couple of minutes to get
    # its TLS cert; until then curl fails the handshake outright. Retry rather
    # than report a working deploy as broken.
    OK=false
    for i in $(seq 1 20); do
      if curl -fsS -m 10 "$URL/health" >/dev/null 2>&1; then OK=true; break; fi
      [ "$i" = 1 ] && echo "   $URL/health not answering yet (new subdomains need a TLS cert) — retrying"
      sleep 15
    done
    if [ "$OK" = true ]; then
      echo "   GET $URL/health"
      curl -fsS "$URL/health" && echo
    else
      echo "   still not answering after ~5 min. If the subdomain is new, give it"
      echo "   longer and retry:  curl $URL/health"
    fi
  fi

  echo
  echo "Deployed with DRY_RUN=true: digests are composed and logged, never sent."
  echo "Set DRY_RUN=\"false\" in wrangler.toml and redeploy when you want real pushes."
fi
