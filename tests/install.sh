#!/bin/sh
# Runs scripts/install.sh non-interactively into a temp dir; needs openssl, not Docker.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' 0
export CHANNELSYNC_REPO_ROOT=$TMP
unset CHANNELSYNC_PRODUCTION_ENV_FILE
ENV=$TMP/.env.production
COMPOSE_ENV=$TMP/.env
install() { sh "$ROOT/scripts/install.sh" --no-start "$@"; }
mode_of() { ls -l "$1" | cut -c1-10; }
value() { sed -n "s/^$2=//p" "$1"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

# Single mode writes private env files with the expected keys and URLs.
install --domain App.Example.com --mode single > "$TMP/out.log" 2>&1
for file in "$ENV" "$COMPOSE_ENV"; do [ "$(mode_of "$file")" = -rw------- ] || fail "$file is not mode 600"; done
for key in JWT_SECRET CREDENTIAL_ENCRYPTION_KEY API_PUBLIC_URL FRONTEND_ORIGIN JWT_ACCESS_TTL JWT_REFRESH_TTL_DAYS; do
  [ -n "$(value "$ENV" $key)" ] || fail "$key missing from .env.production"
done
[ "$(value "$ENV" API_PUBLIC_URL)" = https://app.example.com ] || fail 'API_PUBLIC_URL wrong in single mode'
[ "$(value "$ENV" FRONTEND_ORIGIN)" = https://app.example.com ] || fail 'FRONTEND_ORIGIN wrong in single mode'
[ "$(value "$COMPOSE_ENV" CHANNELSYNC_MODE)" = single ] || fail 'CHANNELSYNC_MODE wrong'
[ "$(value "$COMPOSE_ENV" CHANNELSYNC_DOMAIN)" = app.example.com ] || fail 'CHANNELSYNC_DOMAIN wrong'
[ "$(value "$COMPOSE_ENV" COMPOSE_PROFILES)" = caddy ] || fail 'COMPOSE_PROFILES wrong'
[ "$(value "$COMPOSE_ENV" CHANNELSYNC_HTTP_PORT)" = 8080 ] || fail 'loopback frontend port not moved off 80'
jwt=$(value "$ENV" JWT_SECRET)
key=$(value "$ENV" CREDENTIAL_ENCRYPTION_KEY)
[ "${#jwt}" -ge 43 ] || fail 'JWT_SECRET shorter than 32 bytes'
[ "$(printf '%s' "$key" | openssl base64 -d -A | wc -c | tr -d ' ')" = 32 ] || fail 'CREDENTIAL_ENCRYPTION_KEY is not 32 base64 bytes'
echo 'PASS: single mode writes mode-600 env files with the expected keys.'

# Secrets never reach stdout or stderr.
for secret in "$jwt" "$key"; do
  if grep -qF -- "$secret" "$TMP/out.log"; then fail 'a secret was printed'; fi
done
grep -q 'https://app.example.com/meta/callback' "$TMP/out.log" || fail 'Meta redirect URI not printed'
grep -q 'bootstrap-admin' "$TMP/out.log" || fail 'admin bootstrap step not printed'
echo 'PASS: output contains the next steps and no secret values.'

# Existing files are never overwritten without --force.
cp "$ENV" "$TMP/before.env"
if install --domain other.example.com --mode single > "$TMP/refuse.log" 2>&1; then fail 'overwrote without --force'; fi
cmp -s "$TMP/before.env" "$ENV" || fail 'refused run still changed .env.production'
grep -q -- '--force' "$TMP/refuse.log" || fail 'refusal does not mention --force'
echo 'PASS: refuses to overwrite without --force.'

# --force rewrites the settings but keeps the existing secrets.
install --force --domain api.example.com --mode api --frontend-origin https://app.example.com > "$TMP/force.log" 2>&1
[ "$(value "$ENV" JWT_SECRET)" = "$jwt" ] || fail '--force rotated JWT_SECRET'
[ "$(value "$ENV" CREDENTIAL_ENCRYPTION_KEY)" = "$key" ] || fail '--force rotated CREDENTIAL_ENCRYPTION_KEY'
[ "$(value "$ENV" API_PUBLIC_URL)" = https://api.example.com ] || fail 'API_PUBLIC_URL wrong in api mode'
[ "$(value "$ENV" FRONTEND_ORIGIN)" = https://app.example.com ] || fail 'FRONTEND_ORIGIN wrong in api mode'
[ "$(value "$COMPOSE_ENV" CHANNELSYNC_MODE)" = api ] || fail 'CHANNELSYNC_MODE not api'
[ "$(mode_of "$ENV")" = -rw------- ] || fail '--force result is not mode 600'
for secret in "$jwt" "$key"; do
  if grep -qF -- "$secret" "$TMP/force.log"; then fail 'a secret was printed on --force'; fi
done
grep -q 'https://api.example.com/meta/callback' "$TMP/force.log" || fail 'api mode redirect URI not printed'
echo 'PASS: --force keeps secrets and api mode sets both origins.'

# Bad input is rejected before anything is written.
rm -f "$ENV" "$COMPOSE_ENV"
for args in "--domain https://x.example.com --mode single" "--domain localhost --mode single" "--domain app.example.com --mode both" \
  "--domain api.example.com --mode api --frontend-origin http://app.example.com" \
  "--domain api.example.com --mode api --frontend-origin https://app.example.com/path"; do
  # shellcheck disable=SC2086
  if install $args > /dev/null 2>&1; then fail "accepted invalid input: $args"; fi
done
[ ! -e "$ENV" ] && [ ! -e "$COMPOSE_ENV" ] || fail 'invalid input still wrote files'
if install --domain api.example.com --mode api > /dev/null 2>&1 < /dev/null; then fail 'api mode ran without a frontend origin'; fi
echo 'PASS: invalid input is rejected without writing files.'
