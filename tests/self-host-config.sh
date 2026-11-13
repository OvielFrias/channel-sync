#!/bin/sh
# Validates compose.prod.yml in every mode and profile, and the Caddyfiles; requires Docker.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' 0
command -v docker >/dev/null 2>&1 || { echo 'FAIL: Docker is required for this check' >&2; exit 1; }
cat > "$TMP/prod.env" <<'ENV'
JWT_SECRET=fixture-only-secret-not-for-a-real-deployment
CREDENTIAL_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
ENV
export CHANNELSYNC_PRODUCTION_ENV_FILE=$TMP/prod.env
compose() { docker compose --project-directory "$ROOT" -f "$ROOT/compose.prod.yml" "$@"; }

compose config -q
test "$(compose config --services | sort | tr '\n' ' ')" = 'backend frontend ' || { echo 'FAIL: caddy or mcp is active without its profile' >&2; exit 1; }
echo 'PASS: compose validates with the caddy and mcp profiles off.'
compose --profile mcp config -q
compose --profile mcp config --services | grep -qx mcp
echo 'PASS: compose validates with the mcp profile.'
for mode in single api split; do
  CHANNELSYNC_MODE=$mode CHANNELSYNC_DOMAIN=app.example.com compose --profile caddy config -q
  compose --profile caddy config --services | grep -qx caddy
done
echo 'PASS: compose validates with the caddy profile in single, api and split modes.'
for mode in single api split; do
  docker run --rm -e CHANNELSYNC_DOMAIN=app.example.com -e CHANNELSYNC_APP_DOMAIN=web.example.com \
    -v "$ROOT/caddy/Caddyfile.$mode:/etc/caddy/Caddyfile:ro" caddy:2-alpine \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
done
echo 'PASS: all three Caddyfiles validate.'
