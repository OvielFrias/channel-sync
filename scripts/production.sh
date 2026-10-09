#!/bin/sh
# One entry point keeps every production command on the selected data volume.
set -eu
umask 077
ROOT=${CHANNELSYNC_REPO_ROOT:-$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)}
PROJECT=${CHANNELSYNC_PRODUCTION_PROJECT:-channelsync-production}
STATE=${CHANNELSYNC_PRODUCTION_STATE_DIR:-$ROOT/.production-state}
ACTIVE=$STATE/active.yml
PREVIOUS=$STATE/previous.yml
case "$PROJECT" in *[!a-z0-9_-]*|'') echo 'Invalid production project name' >&2; exit 1;; esac
cd "$ROOT"

native_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -am "$1"; else printf '%s\n' "$1"; fi
}
docker_cli() { MSYS_NO_PATHCONV=1 command docker "$@"; }
compose() {
  if [ -f "$ACTIVE" ]; then
    docker_cli compose --project-directory "$(native_path "$ROOT")" -p "$PROJECT" \
      -f "$(native_path "$ROOT/compose.prod.yml")" -f "$(native_path "$ACTIVE")" "$@"
  elif [ -f "$PREVIOUS" ]; then
    echo 'Saved active volume selection is missing; refusing to fall back to the original' >&2
    return 1
  else
    docker_cli compose --project-directory "$(native_path "$ROOT")" -p "$PROJECT" \
      -f "$(native_path "$ROOT/compose.prod.yml")" "$@"
  fi
}
selection() {
  printf 'volumes:\n  production-data:\n    external: true\n    name: %s\n' "$1"
}
lock() {
  mkdir -p "$STATE"
  if ! mkdir "$STATE/operation.lock" 2>/dev/null; then echo 'A production volume operation is already in progress' >&2; exit 1; fi
  candidate=$STATE/active.next.$$
  previous=$STATE/previous.next.$$
  trap 'rm -f "$candidate" "$previous"; rmdir "$STATE/operation.lock" 2>/dev/null || :' 0
}

case "${1:-}" in
  restore)
    [ "$#" -eq 2 ] || { echo 'Usage: production.sh restore <snapshot.db>' >&2; exit 1; }
    # Fail before stopping anything. --mount also refuses a vanished source file.
    [ -f "$2" ] && [ -s "$2" ] || { echo 'Snapshot must be an existing, nonempty file' >&2; exit 1; }
    snapshot=$(CDPATH= cd -- "$(dirname -- "$2")" && pwd)/$(basename -- "$2")
    case "$snapshot" in *,*) echo 'Snapshot paths containing commas are unsupported' >&2; exit 1;; esac
    lock
    container=$(compose ps -a -q backend)
    if [ -n "$container" ]; then image=$(docker_cli inspect --format '{{.Config.Image}}' "$container"); else image=$PROJECT-backend; fi
    docker_cli image inspect "$image" >/dev/null
    volume=$PROJECT-restore-$(date -u +%Y%m%dT%H%M%SZ)-$$
    docker_cli volume create --label channelsync.restore.project="$PROJECT" "$volume" >/dev/null
    # Validate the copied database before changing the active selection or stopping the app.
    docker_cli run --rm --user 0 --entrypoint sh \
      --mount "type=volume,src=$volume,dst=/data" \
      --mount "type=bind,src=$(native_path "$snapshot"),dst=/backup.db,readonly" \
      "$image" -c 'set -eu
        test -z "$(ls -A /data)"
        cp /backup.db /data/channel-sync.db
        node --input-type=module -e '\''import {createClient} from "@libsql/client";
          const db=createClient({url:"file:/data/channel-sync.db"});
          try { const result=await db.execute("PRAGMA quick_check");
            if(result.rows.length!==1 || Object.values(result.rows[0])[0]!=="ok") throw new Error("Snapshot quick_check failed");
            await db.execute("SELECT id FROM User LIMIT 1");
            await db.execute("SELECT migration_name FROM _prisma_migrations LIMIT 1");
          } finally {db.close();}'\''
        chown -R 1000:1000 /data
        chmod 700 /data
        chmod 600 /data/channel-sync.db'
    selection "$volume" > "$candidate"
    if [ -f "$ACTIVE" ]; then cp "$ACTIVE" "$previous"; else selection "${PROJECT}_production-data" > "$previous"; fi
    compose down
    mv "$previous" "$PREVIOUS"
    mv "$candidate" "$ACTIVE"
    echo "Validated restore selected: $volume (previous selection retained)."
    compose up -d --no-build --wait
    ;;
  rollback-volume)
    [ "$#" -eq 1 ] && [ -f "$PREVIOUS" ] || { echo 'No previous volume selection is recorded' >&2; exit 1; }
    lock
    cp "$PREVIOUS" "$candidate"
    cp "$ACTIVE" "$previous"
    compose down
    mv "$previous" "$PREVIOUS"
    mv "$candidate" "$ACTIVE"
    compose up -d --no-build --wait
    ;;
  *)
    [ "$#" -gt 0 ] || { echo 'Usage: production.sh <compose arguments> | restore <snapshot.db> | rollback-volume' >&2; exit 1; }
    [ ! -d "$STATE/operation.lock" ] || { echo 'A production volume operation is in progress' >&2; exit 1; }
    if [ "$1" = down ]; then
      for argument in "$@"; do case "$argument" in -v|--volumes) echo 'Production volumes must be retained; down -v is refused' >&2; exit 1;; esac; done
    fi
    compose "$@"
    ;;
esac
