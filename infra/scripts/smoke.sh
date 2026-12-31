#!/usr/bin/env bash
# Smoke test of a deployed (or local) identity-services Worker.
#
#   infra/scripts/smoke.sh <base-url> [--email-start]
#
# Checks:
#   1. GET /api/health answers 200 JSON with db "connected" and status "healthy".
#   2. GET /api/vouch/key answers {keyId: "did:key:" + publicKeyMultibase} with
#      an Ed25519 multikey (z6Mk…) that is NOT the public dev/test key.
#   3. With --email-start: POST /api/vouch/email/start without a captcha token
#      answers 400 captcha-required. The Worker reads its settings first, so this
#      proves that vouching, mail and the captcha are configured. No mail leaves.
#   4. With SMOKE_CAPTCHA_PAGE=<origin>: that origin serves the widget page, only
#      <base-url> may frame it, and <base-url> does not serve it.
#
# Retries each check for up to SMOKE_TIMEOUT seconds (default 90), since a new
# deployment can take a moment to reach every edge.
set -euo pipefail

BASE_URL="${1:?usage: smoke.sh <base-url> [--email-start]}"
BASE_URL="${BASE_URL%/}"
EMAIL_START="${2:-}"
TIMEOUT="${SMOKE_TIMEOUT:-90}"
# The identity store's TEST vouching key (public): a deployment must never sign with it.
DEV_MULTIKEY="z6MkkerCtVWDv6pzz5RYY8QW953r8ifCBtQ9m9QxkTcNQ9q2"

body="$(mktemp)"
trap 'rm -f "$body"' EXIT

# fetch METHOD PATH [JSON] → sets $status, body in $body
fetch() {
  local method="$1" path="$2" data="${3:-}"
  local args=(-s -o "$body" -w '%{http_code}' -X "$method" --max-time 20)
  if [[ -n "$data" ]]; then
    args+=(-H 'Content-Type: application/json' --data "$data")
  fi
  : >"$body"
  # curl writes 000 itself when it cannot connect.
  status="$(curl "${args[@]}" "$BASE_URL$path")" || true
}

# retry NAME FUNCTION: run FUNCTION until it succeeds or TIMEOUT passes.
retry() {
  local name="$1" check="$2" deadline=$((SECONDS + TIMEOUT))
  until "$check"; do
    if ((SECONDS >= deadline)); then
      echo "FAIL $name: HTTP $status: $(head -c 500 "$body")" >&2
      return 1
    fi
    sleep 5
  done
  echo "ok   $name"
}

check_health() {
  fetch GET /api/health
  [[ "$status" == 200 ]] || return 1
  jq -e '.db == "connected" and .status == "healthy"' "$body" >/dev/null
}

check_key() {
  fetch GET /api/vouch/key
  [[ "$status" == 200 ]] || return 1
  jq -e '(.publicKeyMultibase | test("^z6Mk[1-9A-HJ-NP-Za-km-z]{44}$"))
         and .keyId == ("did:key:" + .publicKeyMultibase)' "$body" >/dev/null || return 1
}

check_email_start() {
  fetch POST /api/vouch/email/start \
    '{"email":"smoke-test@example.invalid","did":"did:scid:coasys:1:zQmSmokeTest"}'
  [[ "$status" == 400 ]] && jq -e '.error == "captcha-required"' "$body" >/dev/null
}

check_captcha_page() {
  local headers
  status="$(curl -s -o "$body" -w '%{http_code}' --max-time 20 "$SMOKE_CAPTCHA_PAGE/")" || true
  [[ "$status" == 200 ]] || return 1
  headers="$(curl -s -o /dev/null -D - --max-time 20 "$SMOKE_CAPTCHA_PAGE/" | tr -d '\r')"
  grep -qiF "frame-ancestors $BASE_URL;" <<<"$headers" || return 1
  curl -s --max-time 20 "$BASE_URL/" >"$body" || true
  ! grep -qF 'challenges.cloudflare.com' "$body"
}

retry "GET /api/health" check_health
retry "GET /api/vouch/key" check_key
key="$(jq -r .publicKeyMultibase "$body")"
if [[ "$key" == "$DEV_MULTIKEY" && "${SMOKE_ALLOW_DEV_KEY:-}" != 1 ]]; then
  echo "FAIL vouching key is the public dev/test key; set VOUCH_SIGNING_KEY (see coasys/ops runbooks/identity-services-keys.md)" >&2
  exit 1
fi
echo "     vouching key $key"
if [[ "$EMAIL_START" == --email-start ]]; then
  retry "POST /api/vouch/email/start" check_email_start
fi
if [[ -n "${SMOKE_CAPTCHA_PAGE:-}" ]]; then
  retry "captcha page $SMOKE_CAPTCHA_PAGE" check_captcha_page
fi
echo "smoke test passed: $BASE_URL"
