#!/usr/bin/env bash
# Checks a deployed widget without starting a conversation, so it spends nothing.
#
# Usage: scripts/smoke-test.sh <widget origin> <site key> <site origin> [noindex]
# Example: scripts/smoke-test.sh https://chat.test.nathanreed.dev pk_test_portfolio https://test.nathanreed.dev noindex
set -euo pipefail

if (( $# < 3 )); then
  echo "Usage: $0 <widget origin> <site key> <site origin> [noindex]" >&2
  exit 2
fi
widget_origin=$1
site_key=$2
site_origin=$3
expect_noindex=${4:-}

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}
pass() {
  echo "ok: $*"
}

# Prints the status line and headers of a response, lowercased names, CRs removed.
headers() {
  curl --silent --show-error --max-time 20 --dump-header - --output /dev/null "$@" | tr -d '\r'
}

status_of() {
  head -n 1 <<<"$1" | awk '{print $2}'
}

header_value() {
  grep -i "^$2:" <<<"$1" | head -n 1 | cut -d ' ' -f 2- || true
}

check_common() {
  local response=$1 label=$2
  if [[ -z "$(header_value "$response" strict-transport-security)" ]]; then
    fail "$label has no Strict-Transport-Security"
  fi
  local robots
  robots=$(header_value "$response" x-robots-tag)
  if [[ -n "$expect_noindex" && "$robots" != "noindex" ]]; then
    fail "$label has X-Robots-Tag '$robots', expected noindex"
  fi
}

loader=$(headers "$widget_origin/v1/loader.js")
if [[ "$(status_of "$loader")" == "200" ]]; then pass "loader.js is served"; else fail "loader.js returned $(status_of "$loader")"; fi
check_common "$loader" "loader.js"

frame_query="siteKey=$site_key&agent=portfolio-guide&host=$site_origin"
frame=$(headers "$widget_origin/v1/frame.html?$frame_query")
if [[ "$(status_of "$frame")" == "200" ]]; then pass "frame.html is served"; else fail "frame.html returned $(status_of "$frame")"; fi
check_common "$frame" "frame.html"
frame_policy=$(header_value "$frame" content-security-policy)
if [[ "$frame_policy" == *"frame-ancestors $site_origin"* ]]; then
  pass "frame.html may be framed by $site_origin"
else
  fail "frame.html policy does not allow $site_origin: $frame_policy"
fi

unknown=$(headers "$widget_origin/v1/frame.html?siteKey=pk_unknown")
if [[ "$(header_value "$unknown" content-security-policy)" == *"frame-ancestors 'none'"* ]]; then
  pass "frame.html may not be framed for an unknown site key"
else
  fail "frame.html policy for an unknown site key: $(header_value "$unknown" content-security-policy)"
fi

# A foreign Origin is refused before any charge, which shows the route reaches the Session API.
body=$(printf '{"siteKey":"%s","agent":"portfolio-guide","hostOrigin":"%s"}' "$site_key" "$site_origin")
api_status=$(curl --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' \
  --request POST --header 'Content-Type: application/json' --header 'Origin: https://example.com' \
  --data "$body" "$widget_origin/api/session")
if [[ "$api_status" == "403" ]]; then
  pass "the Session API refuses a foreign origin"
else
  fail "the Session API returned $api_status for a foreign origin, expected 403"
fi

if (( failures > 0 )); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "All checks passed"
