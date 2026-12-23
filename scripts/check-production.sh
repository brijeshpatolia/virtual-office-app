#!/usr/bin/env bash
# Checks a server that runs in production mode: scripts/check-production.sh <address> <CLIENT_ORIGIN>
# CI runs it against the Docker image. It sends no mail and changes no data.
set -euo pipefail
address=$1
origin=$2
fail() { echo "FAILED: $1" >&2; exit 1; }

for _ in $(seq 1 60); do
  curl --silent --fail --output /dev/null "$address/__healthcheck" && break
  sleep 1
done
[ "$(curl --silent --fail "$address/api/health")" = '{"ok":true}' ] || fail 'the database does not answer (/api/health)'

page=$(curl --silent --fail --include "$address/office/some-office")
grep --quiet '<div id="root">' <<<"$page" || fail 'a page address does not answer the client'
for header in content-security-policy strict-transport-security x-content-type-options referrer-policy; do
  grep --quiet --ignore-case "^$header:" <<<"$page" || fail "the header $header is missing"
done
script=$(grep --only-matching '/assets/index-[A-Za-z0-9_-]*\.js' <<<"$page" | head -1)
curl --silent --fail --output /dev/null "$address$script" || fail 'the client script is missing'
curl --silent --fail --output /dev/null "$address/assets/map/map.json" || fail 'the map is missing'

config=$(curl --silent --fail "$address/api/config")
grep --quiet '"media":' <<<"$config" || fail '/api/config does not answer'
[ "$(curl --silent --output /dev/null --write-out '%{http_code}' "$address/api/me")" = 401 ] || fail '/api/me is open without a sign-in'
# Only the public address may call the API with cookies.
status=$(curl --silent --output /dev/null --write-out '%{http_code}' --request POST --header 'origin: https://evil.example' \
  --header 'content-type: application/json' --data '{}' "$address/api/companies")
[ "$status" = 403 ] || fail "another origin gets $status instead of 403"
status=$(curl --silent --output /dev/null --write-out '%{http_code}' --request POST --header "origin: $origin" \
  --header 'content-type: application/json' --data '{}' "$address/colyseus/matchmake/joinOrCreate/office")
[ "$status" -ge 400 ] && [ "$status" != 404 ] && [ "$status" != 502 ] || fail "matchmaking without a token gets $status"
echo "Production check passed: $address ($config)"
