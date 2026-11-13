#!/bin/sh
# Server side of the main-branch deploy of the API and frontend (.github/workflows/deploy.yml).
#
# The deploy SSH key is restricted to this script in ~/.ssh/authorized_keys:
#   restrict,command="sh ~/channelsync/scripts/deploy-api.sh" ssh-ed25519 AAAA... channelsync-deploy
# The workflow sends the commit as the SSH command and a `git archive` tarball on stdin.
# The copy that runs is the one already on the server, from the previous deploy.
#
# Steps: back up the database, unpack the new code over ~/channelsync (keeping
# .env, .env.production and .production-state), rebuild and restart the API and
# frontend, and wait for their healthchecks. If the new release fails to start, the previous release is
# put back. Then start the MCP server, which only warns if it fails. Migrations the new release
# already applied are not undone; the backup taken first is the way back for data.
set -eu
umask 077

APP=${CHANNELSYNC_APP_DIR:-$HOME/channelsync}
RELEASES=${CHANNELSYNC_RELEASES_DIR:-$HOME/channelsync-releases}
KEEP_BACKUPS=${CHANNELSYNC_KEEP_BACKUPS:-14}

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
if [ "$previous" = "$commit" ]; then echo "Already running $commit"; exit 0; fi

production() { sh "$APP/scripts/production.sh" "$@"; }

echo "Backing up the database before $commit"
production exec -T backend node scripts/production-backup.mjs "/data/backups/before-$commit.db"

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
    && production up -d --wait backend frontend caddy
)

echo "Deploying $commit"
if release "$commit"; then
  printf '%s\n' "$commit" > "$RELEASES/current"
  printf '%s\n' "$commit" > "$APP/DEPLOYED_COMMIT"
else
  echo "Release $commit failed to start" >&2
  if [ -n "$previous" ] && [ -f "$RELEASES/$previous.tar.gz" ]; then
    echo "Putting back $previous. Its database backup is /data/backups/before-$commit.db" >&2
    release "$previous" || echo "Rollback to $previous also failed; the API needs attention" >&2
  fi
  exit 1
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
