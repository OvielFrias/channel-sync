#!/bin/sh
# Server side of the main-branch deploy of the API and frontend (.github/workflows/deploy.yml).
#
# The deploy SSH key is restricted to this script in ~/.ssh/authorized_keys:
#   restrict,command="sh ~/channelsync/scripts/deploy-api.sh" ssh-ed25519 AAAA... channelsync-deploy
# The workflow sends the commit as the SSH command and a `git archive` tarball on stdin.
# The copy that runs is the one already on the server, from the previous deploy.
#
# Steps: make the MCP sign-in key if .env.production has none, back up the database, unpack the
# new code over ~/channelsync (keeping .env, .env.production and .production-state), rebuild and
# restart the API and frontend, and wait for their healthchecks. If the new release fails to start,
# the previous release is put back. Then recreate Caddy if its Caddyfiles changed and start the MCP
# server; both only warn if they fail. Migrations the new release already applied are not undone;
# the backup taken first is the way back for data. Sending the running commit again skips the
# backup and the release and runs the rest, so a re-run finishes the setup.
set -eu
umask 077

APP=${CHANNELSYNC_APP_DIR:-$HOME/channelsync}
RELEASES=${CHANNELSYNC_RELEASES_DIR:-$HOME/channelsync-releases}
KEEP_BACKUPS=${CHANNELSYNC_KEEP_BACKUPS:-14}
ENV_FILE=$APP/.env.production

commit=${SSH_ORIGINAL_COMMAND:-${1:-}}
case "$commit" in
  *[!0-9a-f]*|'') echo 'Expected a commit hash as the command' >&2; exit 2;;
esac
[ "${#commit}" -eq 40 ] || { echo 'Expected a full 40-character commit hash' >&2; exit 2; }

mkdir -p "$RELEASES"
exec 9>"$RELEASES/deploy.lock"
flock -n 9 || { echo 'Another deploy is running' >&2; exit 1; }

incoming="$RELEASES/$commit.tar.gz"
cat > "$incoming.part"
gzip -t "$incoming.part"
mv "$incoming.part" "$incoming"

previous=$(cat "$RELEASES/current" 2>/dev/null || true)

production() { sh "$APP/scripts/production.sh" "$@"; }

# Claude sign-in needs MCP_OAUTH_SIGNING_KEY in .env.production. A deploy that finds no such line
# makes a key, as backend/docs/mcp-oauth-keys.md describes, before any app container is recreated.
# The key only goes through files, pipes and redirects: it is never printed, logged or passed as an
# argument. The updated file is written with mode 600 and renamed over the old one. An existing
# key line is never replaced.
make_signing_key() (
  umask 077
  dir=$(mktemp -d "$APP/.mcp-key.XXXXXX") || exit 1
  trap 'rm -rf "$dir"' 0
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # genpkey -outform DER writes PKCS1 for RSA on OpenSSL 3.0, so convert to the PKCS8 the backend reads.
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$dir/key.pem" 2>/dev/null \
    && openssl pkcs8 -topk8 -nocrypt -in "$dir/key.pem" -outform DER -out "$dir/key.der" 2>/dev/null \
    && { printf '\nMCP_OAUTH_SIGNING_KEY='; base64 < "$dir/key.der" | tr -d '\n'; printf '\n'; } > "$dir/line" \
    && grep -q '^MCP_OAUTH_SIGNING_KEY=.' "$dir/line" \
    && cat "$ENV_FILE" "$dir/line" > "$dir/env" \
    && mv "$dir/env" "$ENV_FILE"
)
key_set() { grep -q '^MCP_OAUTH_SIGNING_KEY=.*[^[:space:]]' "$ENV_FILE"; }
key_added=
if [ ! -f "$ENV_FILE" ]; then
  echo "Warning: $ENV_FILE is missing, so no MCP sign-in key was made" >&2
elif key_set; then
  :
elif grep -q '^MCP_OAUTH_SIGNING_KEY=' "$ENV_FILE"; then
  echo 'Warning: MCP_OAUTH_SIGNING_KEY is empty in .env.production, so Claude sign-in stays off. Delete that line and deploy again to make a key.' >&2
elif ! command -v openssl >/dev/null 2>&1; then
  echo 'Warning: openssl is not installed, so no MCP sign-in key was made; Claude sign-in stays off' >&2
elif make_signing_key; then
  key_added=1
  echo 'Created the MCP sign-in key in .env.production'
else
  echo 'Warning: making the MCP sign-in key failed; Claude sign-in stays off' >&2
fi
# Only a key created by this run can be removed. Write the replacement privately and rename it
# over the original, just as when adding a key. grep returns 1 if no lines remain.
drop_new_key() (
  [ -n "$key_added" ] || exit 0
  dir=$(mktemp -d "$APP/.mcp-key.XXXXXX") || exit 1
  trap 'rm -rf "$dir"' 0
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  status=0
  grep -v '^MCP_OAUTH_SIGNING_KEY=' "$ENV_FILE" > "$dir/env" || status=$?
  [ "$status" -le 1 ] && mv "$dir/env" "$ENV_FILE" || exit 1
  echo 'Removed the new MCP sign-in key. The next deploy makes another.' >&2
)

# Recreate a backend that lacks the key, including when an earlier deploy wrote it and stopped.
backend_has_key() { production exec -T backend sh -c 'test -n "${MCP_OAUTH_SIGNING_KEY:-}"' 2>/dev/null; }
recreate=
if [ -n "$key_added" ] || { [ -f "$ENV_FILE" ] && key_set && ! backend_has_key; }; then
  recreate=--force-recreate
fi

release() (
  # The images copy these files in and run as a non-root user, so code must stay world-readable.
  umask 022
  staging="$RELEASES/staging"
  rm -rf "$staging" && mkdir -p "$staging" && tar -xzf "$RELEASES/$1.tar.gz" -C "$staging" || exit 1
  # Tracked folders are mirrored so deleted files go too (a stale source file breaks the build).
  # Top-level files are copied over, which leaves .env.production and .production-state alone.
  # Called from an `if`, where set -e is off, so every step is chained explicitly.
  for dir in "$staging"/*/ "$staging"/.github/; do
    if [ -d "$dir" ]; then rsync -a --delete "$dir" "$APP/$(basename "$dir")/" || exit 1; fi
  done
  find "$staging" -maxdepth 1 -type f -exec cp -p {} "$APP/" \; \
    && production build backend frontend \
    && production up -d --wait $recreate backend frontend caddy
)

if [ "$previous" = "$commit" ]; then
  echo "Already running $commit"
  if [ -n "$recreate" ] && ! production up -d --no-build --wait --force-recreate backend; then
    echo 'The backend did not start again with the MCP sign-in key' >&2
    if [ -n "$key_added" ]; then
      if drop_new_key; then
        production up -d --no-build --wait --force-recreate backend \
          || echo 'The backend did not start without the key either. The API needs attention.' >&2
      else
        echo "Warning: the new MCP sign-in key could not be removed from $ENV_FILE" >&2
      fi
    fi
    exit 1
  fi
else
  echo "Backing up the database before $commit"
  production exec -T backend node scripts/production-backup.mjs "/data/backups/before-$commit.db"

  echo "Deploying $commit"
  if release "$commit"; then
    printf '%s\n' "$commit" > "$RELEASES/current"
    printf '%s\n' "$commit" > "$APP/DEPLOYED_COMMIT"
  else
    echo "Release $commit failed to start" >&2
    key_removed=
    if [ -n "$key_added" ]; then
      if drop_new_key; then
        key_removed=1
      else
        echo "Warning: the new MCP sign-in key could not be removed from $ENV_FILE" >&2
      fi
    fi
    if [ -n "$previous" ] && [ -f "$RELEASES/$previous.tar.gz" ]; then
      echo "Putting back $previous. Its database backup is /data/backups/before-$commit.db" >&2
      release "$previous" || echo "Rollback to $previous also failed; the API needs attention" >&2
    elif [ -n "$key_removed" ]; then
      production up -d --no-build --wait --force-recreate backend \
        || echo 'The backend did not start without the key either. The API needs attention.' >&2
    fi
    exit 1
  fi
fi

# Caddy mounts its Caddyfile as a single file. The release replaces that file and the running
# container keeps reading the old one, so Caddy is recreated whenever the Caddyfiles differ from
# the ones it was last recreated with. A failure only warns. The checksum is saved only on success,
# so the next deploy tries again. Caddy goes first because MCP reaches the issuer through it.
caddy_sum=$(cat "$APP"/caddy/Caddyfile.* 2>/dev/null | cksum)
if [ "$caddy_sum" != "$(cat "$RELEASES/caddyfile.cksum" 2>/dev/null || :)" ]; then
  if production up -d --no-deps --force-recreate --wait caddy; then
    printf '%s\n' "$caddy_sum" > "$RELEASES/caddyfile.cksum"
    echo 'Recreated Caddy to load the new Caddyfile'
  else
    echo "Warning: Caddy was not recreated for $commit; check that the site answers" >&2
  fi
fi

# The MCP server is a separate step after the app is healthy: its failure is reported, never fatal,
# and never rolls the app back. It sits behind the mcp profile, so it is named explicitly.
# --wait cannot catch a crash loop (no healthcheck, restart: unless-stopped), so probe it from the
# backend container: any HTTP reply, even a 403 from host validation, means it is listening.
mcp_listening() {
  for attempt in 1 2 3 4 5; do
    sleep 2
    production exec -T backend node -e "fetch('http://mcp:8000/mcp').then(()=>process.exit(0),()=>process.exit(1))" && return 0
  done
  return 1
}
if ! { production --profile mcp build mcp && production --profile mcp up -d --no-deps --wait mcp && mcp_listening; }; then
  echo "Warning: the MCP server did not start for $commit; the app release is unaffected" >&2
fi

# Keep the running and previous tarballs, and the newest database backups.
ls -t "$RELEASES"/*.tar.gz | tail -n +3 | xargs rm -f
production exec -T backend sh -c "ls -t /data/backups/before-*.db 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs rm -f"
echo "Deployed $commit"
