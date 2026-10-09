#!/bin/sh
# First-time production setup: writes the env files, then starts the stack through production.sh.
# Usage: install.sh [--domain <host>] [--mode single|api] [--frontend-origin <https://origin>] [--force] [--no-start]
set -eu
umask 077
ROOT=${CHANNELSYNC_REPO_ROOT:-$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)}
ENV_FILE=${CHANNELSYNC_PRODUCTION_ENV_FILE:-$ROOT/.env.production}
COMPOSE_ENV=$ROOT/.env
domain= mode= origin= force=0 start=1

die() { echo "$*" >&2; exit 1; }
usage() { die 'Usage: install.sh [--domain <host>] [--mode single|api] [--frontend-origin <https://origin>] [--force] [--no-start]'; }
need_value() { [ "$#" -ge 2 ] || usage; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --domain) need_value "$@"; domain=$2; shift 2;;
    --mode) need_value "$@"; mode=$2; shift 2;;
    --frontend-origin) need_value "$@"; origin=$2; shift 2;;
    --force) force=1; shift;;
    --no-start) start=0; shift;;
    *) usage;;
  esac
done

ask() {
  [ -t 0 ] || die "Missing $1; pass it as a flag when running non-interactively"
  printf '%s' "$2" >&2
  read -r answer
  printf '%s\n' "$answer"
}
[ -n "$domain" ] || domain=$(ask --domain 'Domain that will serve ChannelSync (for example app.example.com): ')
[ -n "$mode" ] || mode=$(ask --mode 'Mode, single (one domain serves app and API) or api (API only): ')
domain=$(printf '%s' "$domain" | tr 'A-Z' 'a-z')
case "$domain" in
  ''|*[!a-z0-9.-]*|.*|*.|-*|*..*|*.-*|*-.*) die 'Domain must be a bare hostname such as app.example.com (no scheme, port or path)';;
  *.*) ;;
  *) die 'Domain must contain a dot, such as app.example.com';;
esac
case "$mode" in
  single) origin=https://$domain;;
  api)
    [ -n "$origin" ] || origin=$(ask --frontend-origin 'Frontend origin that will call this API (for example https://app.example.com): ')
    case "$origin" in
      https://*/*|https://|https://*[[:space:]]*) die 'Frontend origin must look like https://app.example.com (no path or trailing slash)';;
      https://*) ;;
      *) die 'Frontend origin must start with https://';;
    esac;;
  *) die 'Mode must be single or api';;
esac

if [ "$force" -ne 1 ]; then
  for file in "$ENV_FILE" "$COMPOSE_ENV"; do
    [ ! -e "$file" ] || die "$file already exists; rerun with --force to rewrite it (existing secrets are kept)"
  done
fi
command -v openssl >/dev/null 2>&1 || die 'openssl is required to generate secrets'
if [ "$start" -eq 1 ]; then command -v docker >/dev/null 2>&1 || die 'Docker is required (or pass --no-start)'; fi

# Rewriting must not rotate the encryption key: stored Shopify and Meta credentials would become unreadable.
existing() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1 || :; }
jwt=$(existing JWT_SECRET)
key=$(existing CREDENTIAL_ENCRYPTION_KEY)
[ -n "$jwt" ] || jwt=$(openssl rand -hex 32)
[ -n "$key" ] || key=$(openssl rand -base64 32)

write_private() {
  tmp=$1.tmp.$$
  cat > "$tmp"
  mv "$tmp" "$1"
}
write_private "$ENV_FILE" <<EOF
JWT_SECRET=$jwt
CREDENTIAL_ENCRYPTION_KEY=$key
API_PUBLIC_URL=https://$domain
FRONTEND_ORIGIN=$origin
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL_DAYS=30
EOF
# Compose interpolation file: selects the Caddy profile and moves the loopback frontend port off 80.
write_private "$COMPOSE_ENV" <<EOF
COMPOSE_PROFILES=caddy
CHANNELSYNC_DOMAIN=$domain
CHANNELSYNC_MODE=$mode
CHANNELSYNC_HTTP_PORT=8080
EOF
echo "Wrote $ENV_FILE and $COMPOSE_ENV (mode 600). Back up the encryption key with your database backups."

if [ "$start" -eq 1 ]; then
  if [ "$mode" = api ]; then services='backend caddy'; else services=; fi
  # shellcheck disable=SC2086
  sh "$ROOT/scripts/production.sh" up -d --wait $services
fi

cat <<EOF

Next steps
1. Sign up for an account at $origin, then find its user id (see SELF_HOSTING.md, "Make yourself admin").
2. Promote it to admin:
   sh scripts/production.sh exec backend node dist/scripts/bootstrap-admin.js <user-id> <exact-email>
3. In your Meta app, add this to Valid OAuth Redirect URIs:
   https://$domain/meta/callback
4. In ChannelSync, open Settings and enter the Meta app ID and secret.
EOF
