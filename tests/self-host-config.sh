#!/bin/sh
# Validates compose.prod.yml in every mode and profile and the Caddyfiles, then runs Caddy and the
# frontend's nginx in front of a stub backend to check what they forward and the consent page's
# headers; requires Docker.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d)
NET=channelsync-proxy-check-$$
cleanup() {
  docker rm -f "cs-backend-$$" "cs-frontend-$$" "cs-caddy-$$" >/dev/null 2>&1 || :
  docker network rm "$NET" >/dev/null 2>&1 || :
  rm -rf "$TMP"
}
trap cleanup 0
command -v docker >/dev/null 2>&1 || { echo 'FAIL: Docker is required for this check' >&2; exit 1; }
# The compose defaults are what is checked below, not whatever the calling shell sets.
unset MCP_ISSUER_URL MCP_PUBLIC_URL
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

# Claude sign-in: Apollo checks tokens against the backend's issuer byte for byte, so both services
# get the same issuer and audience, derived from CHANNELSYNC_DOMAIN.
rendered=$(CHANNELSYNC_DOMAIN=api.example.com compose --profile mcp config)
for setting in 'MCP_ISSUER_URL: "?https://api\.example\.com"?' 'MCP_PUBLIC_URL: "?https://api\.example\.com/mcp"?'; do
  test "$(printf '%s\n' "$rendered" | grep -cE "^      $setting\$")" = 2 \
    || { echo "FAIL: the backend and mcp do not both get $setting" >&2; exit 1; }
done
echo 'PASS: the backend and the MCP server get the same issuer and audience.'

# The mcp service has memory, CPU and pid limits. Compose normalizes values (256m becomes bytes, numbers get quoted).
mcp_service=$(printf '%s\n' "$rendered" | awk '/^  mcp:$/ {on = 1; next} /^  [^ ]/ {on = 0} on')
for limit in 'mem_limit: "?(256m|268435456)"?' 'cpus: "?0?\.5"?' 'pids_limit: "?128"?'; do
  printf '%s\n' "$mcp_service" | grep -qE "^    $limit\$" || { echo "FAIL: the mcp service does not set $limit" >&2; exit 1; }
done
echo 'PASS: the mcp service has memory, CPU and pid limits.'

# The mcp container reaches the issuer at CHANNELSYNC_DOMAIN through Caddy's alias on the Compose
# network, not through the host's public address.
caddy_service=$(CHANNELSYNC_MODE=split CHANNELSYNC_DOMAIN=api.example.com CHANNELSYNC_APP_DOMAIN=web.example.com \
  compose --profile caddy config | awk '/^  caddy:$/ {on = 1; next} /^  [^ ]/ {on = 0} on')
printf '%s\n' "$caddy_service" | awk '/^    networks:$/ {n = 1; next} /^    [^ ]/ {n = 0} n' \
  | grep -qE '^ +- "?api\.example\.com"?$' || { echo 'FAIL: caddy has no network alias for CHANNELSYNC_DOMAIN' >&2; exit 1; }
echo 'PASS: caddy answers to CHANNELSYNC_DOMAIN inside the Compose network.'

# The proxies, run for real. A stub backend answers every request with its path and the
# X-Forwarded-For it received. Requests are sent from inside the stub's own container.
docker network create "$NET" >/dev/null
docker run -d --name "cs-backend-$$" --network "$NET" --network-alias backend node:24-alpine node -e '
  const http = require("http");
  const answer = (req, res) => res.end(req.url + " " + (req.headers["x-forwarded-for"] || "-"));
  http.createServer(answer).listen(4000);
  http.createServer(answer).listen(4001);' >/dev/null
docker run -d --name "cs-frontend-$$" --network "$NET" --network-alias frontend \
  -v "$ROOT/frontend/nginx.conf:/etc/nginx/conf.d/default.conf:ro" nginx:stable-alpine >/dev/null
CLIENT=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" "cs-backend-$$")
fetch() { docker exec "cs-backend-$$" wget -q -T 5 -O - "$@" 2>&1 || :; }
ready() {
  for attempt in $(seq 30); do
    if docker exec "cs-backend-$$" wget -q -T 2 -O /dev/null "$1" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "FAIL: $1 never answered" >&2
  exit 1
}
expect() {
  [ "$2" = "$3" ] || { echo "FAIL: $1: expected '$3', got '$2'" >&2; exit 1; }
}

# The frontend's nginx takes the caller from the X-Forwarded-For its proxy added (the last entry) and
# forwards only that address, so per-address rate limits do not lump every user under the proxy.
ready http://frontend/healthz
expect 'nginx /graphql' "$(fetch --header 'X-Forwarded-For: 198.51.100.9, 203.0.113.7' http://frontend/graphql)" '/ 203.0.113.7'
expect 'nginx /shopify/' "$(fetch --header 'X-Forwarded-For: 203.0.113.8' http://frontend/shopify/install)" '/shopify/install 203.0.113.8'
expect 'nginx /meta/' "$(fetch --header 'X-Forwarded-For: 203.0.113.9' http://frontend/meta/callback)" '/meta/callback 203.0.113.9'
echo 'PASS: nginx forwards one client address from its proxy to the backend.'

# The MCP consent page is never framed and never passes its URL on as a referrer.
consent=$(docker exec "cs-backend-$$" wget -S -T 5 -O /dev/null http://frontend/consent 2>&1 || :)
# The page sends the full app CSP; it must forbid framing.
printf '%s\n' "$consent" | grep -i 'Content-Security-Policy:' | grep -qF "frame-ancestors 'none'" \
  || { echo "FAIL: nginx /consent does not send a Content-Security-Policy with frame-ancestors 'none'" >&2; exit 1; }
for header in 'X-Frame-Options: DENY' 'Referrer-Policy: no-referrer'; do
  printf '%s\n' "$consent" | grep -qiF "$header" || { echo "FAIL: nginx /consent does not send $header" >&2; exit 1; }
done
echo 'PASS: nginx sends frame-ancestors none, X-Frame-Options DENY and no-referrer on /consent.'

# Every Caddy mode sends Claude's sign-in paths to the backend. In split mode the app domain goes
# Caddy, then nginx, then the backend, which must still see the caller's own address alone.
for mode in single api split; do
  docker run -d --name "cs-caddy-$$" --network "$NET" --network-alias api.test --network-alias web.test \
    -e CHANNELSYNC_DOMAIN=http://api.test -e CHANNELSYNC_APP_DOMAIN=http://web.test \
    -v "$ROOT/caddy/Caddyfile.$mode:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null
  ready http://api.test/oauth/jwks
  for path in /oauth/jwks /oauth/authorize /oauth/complete /.well-known/oauth-authorization-server; do
    expect "$mode mode $path" "$(fetch "http://api.test$path")" "$path $CLIENT"
  done
  # A caller cannot pick its own address: Caddy replaces the X-Forwarded-For it sent.
  expect "$mode mode spoofed X-Forwarded-For" "$(fetch --header 'X-Forwarded-For: 198.51.100.9' http://api.test/oauth/token)" "/oauth/token $CLIENT"
  expect "$mode mode spoofed X-Forwarded-For on /graphql" "$(fetch --header 'X-Forwarded-For: 198.51.100.9' http://api.test/graphql)" "/ $CLIENT"
  if [ "$mode" = split ]; then
    expect 'split mode app domain /graphql' "$(fetch http://web.test/graphql)" "/ $CLIENT"
    expect 'split mode app domain spoofed X-Forwarded-For' "$(fetch --header 'X-Forwarded-For: 198.51.100.9' http://web.test/graphql)" "/ $CLIENT"
    # The app domain sends HSTS like the API domain does.
    docker exec "cs-backend-$$" wget -S -T 5 -O /dev/null http://web.test/ 2>&1 | grep -qiF 'Strict-Transport-Security: max-age=31536000' \
      || { echo 'FAIL: split mode app domain does not send Strict-Transport-Security' >&2; exit 1; }
  fi
  docker rm -f "cs-caddy-$$" >/dev/null
done
echo 'PASS: Caddy routes /oauth/* and the authorization server metadata to the backend in every mode.'
echo 'PASS: in split mode the backend sees the caller, not Caddy, behind nginx.'
echo 'PASS: Caddy replaces a client-written X-Forwarded-For in every mode.'
