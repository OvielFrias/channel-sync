#!/bin/sh
# Real Docker regression checks; uses a unique project and disposable fixture data.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d)
export CHANNELSYNC_REPO_ROOT="$ROOT"
export CHANNELSYNC_PRODUCTION_PROJECT=channelsync-ops-test-$(date -u +%Y%m%d%H%M%S)-$$
export CHANNELSYNC_PRODUCTION_STATE_DIR=$TMP/state
export CHANNELSYNC_HTTP_PORT=0
PROJECT=$CHANNELSYNC_PRODUCTION_PROJECT
# Compose images default to the published GHCR names; keep this run on unique local tags.
export CHANNELSYNC_BACKEND_IMAGE=$PROJECT-backend
export CHANNELSYNC_FRONTEND_IMAGE=$PROJECT-frontend
native_path() { if command -v cygpath >/dev/null 2>&1; then cygpath -am "$1"; else printf '%s\n' "$1"; fi; }
docker_cli() { MSYS_NO_PATHCONV=1 command docker "$@"; }
ops() { sh "$ROOT/scripts/production.sh" "$@"; }
project_label=label=com.docker.compose.project=$PROJECT
cleanup() {
  status=$?
  # Bypass the wrapper's selector/lock checks; remove only this unique project's resources.
  docker_cli compose --project-directory "$(native_path "$ROOT")" -p "$PROJECT" -f "$(native_path "$ROOT/compose.prod.yml")" down >/dev/null 2>&1 || :
  for container in $(docker_cli ps -aq --filter "$project_label"); do docker_cli rm -f "$container" >/dev/null 2>&1 || :; done
  for network in $(docker_cli network ls -q --filter "$project_label"); do docker_cli network rm "$network" >/dev/null 2>&1 || :; done
  for volume in $(docker_cli volume ls -q --filter "label=channelsync.restore.project=$PROJECT"); do docker_cli volume rm "$volume" >/dev/null 2>&1 || :; done
  original=${PROJECT}_production-data
  owner=$(docker_cli volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "$original" 2>/dev/null || :)
  if [ "$owner" = "$PROJECT" ]; then docker_cli volume rm "$original" >/dev/null 2>&1 || :; fi
  # Tags are unique to this project; untagging leaves shared cached images intact.
  docker_cli image rm "$PROJECT-backend" "$PROJECT-frontend" >/dev/null 2>&1 || :
  leftovers=$(docker_cli ps -aq --filter "$project_label"; docker_cli network ls -q --filter "$project_label"
    docker_cli volume ls -q --filter "label=channelsync.restore.project=$PROJECT"; docker_cli volume ls -q --filter "$project_label"
    docker_cli image ls -q "$PROJECT-backend"; docker_cli image ls -q "$PROJECT-frontend")
  if [ -n "$leftovers" ]; then echo "FAIL: cleanup left resources for $PROJECT" >&2; status=1; fi
  # Keep diagnostics for a failed run; fixture files are removed after success.
  if [ "$status" -eq 0 ]; then
    rm -rf "$TMP"; echo 'PASS: cleanup removed project containers, networks, volumes and image tags.'
  else echo "Diagnostics kept in $TMP" >&2; fi
  exit "$status"
}
trap cleanup 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -p "$TMP/state"
cat > "$TMP/test.env" <<'ENV'
JWT_SECRET=fixture-only-secret-not-for-a-real-deployment
CREDENTIAL_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
SHOPIFY_OAUTH_PUBLIC_URL=
ENV
export CHANNELSYNC_PRODUCTION_ENV_FILE=$(native_path "$TMP/test.env")
if [ -n "${CHANNELSYNC_OPS_BACKEND_IMAGE:-}" ]; then
  docker_cli image tag "$CHANNELSYNC_OPS_BACKEND_IMAGE" "$PROJECT-backend"
  docker_cli image tag "$CHANNELSYNC_OPS_FRONTEND_IMAGE" "$PROJECT-frontend"
else
  ops build
fi
ops up -d --no-build --wait >/dev/null
ops exec -T backend node --input-type=module -e 'import {prisma} from "./dist/src/prisma.js";
  await prisma.user.create({data:{id:"ops-user",email:"ops@example.test",passwordHash:"fixture"}});
  await prisma.dataset.create({data:{id:"ops-data",userId:"ops-user",name:"original",dataJson:"[]"}});
  await prisma.$disconnect();'
before=$(ops ps -q frontend)
: > "$TMP/empty.db"
printf 'not a SQLite database\n' > "$TMP/corrupt.db"
ops exec -T backend node --input-type=module -e 'import {createClient} from "@libsql/client";const db=createClient({url:"file:/data/no-schema.db"});await db.execute("CREATE TABLE unrelated(id INTEGER)");db.close();'
ops cp backend:/data/no-schema.db "$(native_path "$TMP/no-schema.db")" >/dev/null
for file in "$TMP/missing.db" "$TMP/empty.db" "$TMP/corrupt.db" "$TMP/no-schema.db"; do
  if ops restore "$file" > "$TMP/failure.log" 2>&1; then echo 'Invalid snapshot was accepted' >&2; exit 1; fi
  test ! -f "$TMP/state/active.yml"
  test "$before" = "$(ops ps -q frontend)"
done
echo 'PASS: invalid snapshots never change selection or restart the application.'
ops exec -T backend node scripts/production-backup.mjs /data/backups/first.db >/dev/null
ops cp backend:/data/backups/first.db "$(native_path "$TMP/first.db")" >/dev/null
ops restore "$TMP/first.db" >/dev/null
cp "$TMP/state/active.yml" "$TMP/first-selection.yml"
ops exec -T backend sh -c 'test "$(stat -c %u:%g:%a /data/channel-sync.db)" = 1000:1000:600'
ops rollback-volume >/dev/null
ops exec -T backend node --input-type=module -e 'import {prisma} from "./dist/src/prisma.js";if(await prisma.dataset.count({where:{id:"ops-data"}})!==1) throw new Error("Original volume lost");await prisma.$disconnect();'
ops rollback-volume >/dev/null
cmp -s "$TMP/first-selection.yml" "$TMP/state/active.yml"
ops exec -T backend node --input-type=module -e 'import {prisma} from "./dist/src/prisma.js";
  await prisma.dataset.create({data:{id:"restored-marker",userId:"ops-user",name:"first restore only",dataJson:"[42]"}});
  await prisma.$disconnect();'
ops exec -T backend node scripts/production-backup.mjs /data/backups/second.db >/dev/null
ops cp backend:/data/backups/second.db "$(native_path "$TMP/second.db")" >/dev/null
ops restore "$TMP/second.db" >/dev/null
cmp -s "$TMP/first-selection.yml" "$TMP/state/previous.yml"
ops rollback-volume >/dev/null
cmp -s "$TMP/first-selection.yml" "$TMP/state/active.yml"
ops exec -T backend node --input-type=module -e 'import {prisma} from "./dist/src/prisma.js";
  if(await prisma.dataset.count({where:{id:"restored-marker"}})!==1) throw new Error("Wrong rollback volume");
  await prisma.$disconnect();'
echo 'PASS: repeat restore and rollback keep the prior restored volume.'
mv "$TMP/state/active.yml" "$TMP/state/active.saved.yml"
if ops up -d --no-build > "$TMP/missing-selector.log" 2>&1; then echo 'Lost selection silently fell back' >&2; exit 1; fi
mv "$TMP/state/active.saved.yml" "$TMP/state/active.yml"
cp "$ROOT/scripts/production.sh" "$TMP/state/maintenance.sh"
sh "$TMP/state/maintenance.sh" stop frontend backend >/dev/null
sh "$TMP/state/maintenance.sh" run --rm --no-deps --entrypoint node backend scripts/production-backup.mjs /data/backups/offline.db >/dev/null
sh "$TMP/state/maintenance.sh" cp backend:/data/backups/offline.db "$(native_path "$TMP/offline.db")" >/dev/null
docker_cli run --rm --user 0 --entrypoint node --mount "type=bind,src=$(native_path "$TMP/offline.db"),dst=/snapshot.db,readonly" \
  "$PROJECT-backend" --input-type=module -e 'import {createClient} from "@libsql/client";const db=createClient({url:"file:/snapshot.db"});
    if((await db.execute("SELECT count(*) AS n FROM Dataset WHERE id=\u0027restored-marker\u0027")).rows[0].n!==1) throw new Error("Backup used wrong volume");db.close();'
echo 'PASS: lost selector fails closed; offline maintenance backup uses the selected restored volume.'
# Exercise cleanup while the active selector is missing: the wrapper would refuse down.
mv "$TMP/state/active.yml" "$TMP/state/active.saved.yml"
