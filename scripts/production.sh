#!/bin/sh
# One entry point keeps every production command on the selected data volume.
set -eu
umask 077
ROOT=${CHANNELSYNC_REPO_ROOT:-$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)}
PROJECT=${CHANNELSYNC_PRODUCTION_PROJECT:-channelsync-production}
STATE=${CHANNELSYNC_PRODUCTION_STATE_DIR:-$ROOT/.production-state}
ACTIVE=$STATE/active.yml
PREVIOUS=$STATE/previous.yml
PENDING=$STATE/selection.pending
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
  trap 'rm -f "$candidate" "$previous"; rm -f "$STATE/operation.lock/pid"; rmdir "$STATE/operation.lock" 2>/dev/null || :' 0
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  printf '%s\n' "$$" > "$STATE/operation.lock/pid"
}
journal_old() {
  # Record absence explicitly so a partly deleted journal is never read as "absent".
  if [ -f "$1" ]; then cp "$1" "$PENDING/old-$2.yml"; else : > "$PENDING/old-$2.none"; fi
}
validate_old() {
  records=0
  if [ -f "$PENDING/old-$1.yml" ]; then records=$((records+1)); fi
  if [ -f "$PENDING/old-$1.none" ]; then records=$((records+1)); fi
  [ "$records" -eq 1 ] || { echo "Incomplete or contradictory selection journal ($1); inspect $PENDING before changing selectors" >&2; exit 1; }
}
restore_old() {
  if [ -f "$PENDING/old-$2.yml" ]; then cp "$PENDING/old-$2.yml" "$3"; mv "$3" "$1"
  elif [ -f "$PENDING/old-$2.none" ]; then rm -f "$1"
  else echo "Incomplete selection journal ($2); inspect $PENDING before changing selectors" >&2; exit 1
  fi
}
# mcp sits behind its Compose profile, so a bare down leaves it running and keeps the network in use.
# Stop it before the switch and start it again afterwards; MCP failing never fails the operation.
stop_mcp() {
  mcp_running=$(compose --profile mcp ps -q mcp)
  if [ -n "$mcp_running" ]; then compose --profile mcp rm -sf mcp; fi
}
start_mcp() {
  if [ -n "$mcp_running" ] && ! compose --profile mcp up -d --no-build --no-deps mcp; then
    echo 'Warning: the MCP server did not restart; the app is unaffected' >&2
  fi
}
switch_selection() {
  stop_mcp
  # Journal both old selectors before stopping; ready is written last. Recovery is repeatable.
  mkdir "$PENDING"
  journal_old "$ACTIVE" active
  journal_old "$PREVIOUS" previous
  cp "$candidate" "$PENDING/new-active.yml"
  cp "$previous" "$PENDING/new-previous.yml"
  : > "$PENDING/ready"
  compose down
  mv "$previous" "$PREVIOUS"
  mv "$candidate" "$ACTIVE"
  clear_pending
}
clear_pending() {
  # Remove ready first: without it the journal no longer claims a switch is in progress.
  rm -f "$PENDING/ready"
  rm -f "$PENDING"/old-*.yml "$PENDING"/old-*.none "$PENDING"/new-*.yml
  rmdir "$PENDING"
}

if [ -d "$PENDING" ] && [ "${1:-}" != recover-selection ]; then
  echo 'Interrupted volume selection; run recover-selection before other commands' >&2
  exit 1
fi
case "${1:-}" in
  recover-selection)
    [ "$#" -eq 1 ] && [ -d "$PENDING" ] || { echo 'No pending selection to recover' >&2; exit 1; }
    lock
    if [ -f "$PENDING/ready" ]; then
      validate_old active
      validate_old previous
      restore_old "$ACTIVE" active "$candidate"
      restore_old "$PREVIOUS" previous "$previous"
      clear_pending
      echo 'Pre-operation selectors restored.'
    else
      # Without ready, the switch either had not started or had already completed.
      clear_pending
      echo 'Unstarted or completed switch; selectors left unchanged.'
    fi
    if [ -f "$ACTIVE" ]; then echo "Active: $(sed -n 's/^ *name: //p' "$ACTIVE")"; else echo "Active: ${PROJECT}_production-data"; fi
    echo 'Run up -d --no-build --wait and verify health and data.'
    ;;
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
    switch_selection
    echo "Validated restore selected: $volume (previous selection retained)."
    compose up -d --no-build --wait
    start_mcp
    ;;
  rollback-volume)
    [ "$#" -eq 1 ] && [ -f "$PREVIOUS" ] || { echo 'No previous volume selection is recorded' >&2; exit 1; }
    lock
    cp "$PREVIOUS" "$candidate"
    cp "$ACTIVE" "$previous"
    switch_selection
    compose up -d --no-build --wait
    start_mcp
    ;;
  *)
    [ "$#" -gt 0 ] || { echo 'Usage: production.sh <compose arguments> | restore <snapshot.db> | rollback-volume | recover-selection' >&2; exit 1; }
    [ ! -d "$STATE/operation.lock" ] || { echo 'A production volume operation is in progress' >&2; exit 1; }
    if [ "$1" = down ]; then
      for argument in "$@"; do case "$argument" in -v|--volumes) echo 'Production volumes must be retained; down -v is refused' >&2; exit 1;; esac; done
    fi
    compose "$@"
    ;;
esac
