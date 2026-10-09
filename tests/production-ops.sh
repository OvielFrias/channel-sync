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
native_path() { if command -v cygpath >/dev/null 2>&1; then cygpath -am "$1"; else printf '%s\n' "$1"; fi; }
docker_cli() { MSYS_NO_PATHCONV=1 command docker "$@"; }
ops() { sh "$ROOT/scripts/production.sh" "$@"; }
cleanup() {
  ops down >/dev/null 2>&1 || :
  for volume in $(docker_cli volume ls -q --filter "label=channelsync.restore.project=$PROJECT"); do docker_cli volume rm "$volume" >/dev/null; done
  original=${PROJECT}_production-data
  owner=$(docker_cli volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "$original" 2>/dev/null || :)
  if [ "$owner" = "$PROJECT" ]; then docker_cli volume rm "$original" >/dev/null; fi
  # Keep diagnostics in the temporary directory for a failed run.
}
trap cleanup 0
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
for file in "$TMP/missing.db" "$TMP/empty.db" "$TMP/corrupt.db"; do
  if ops restore "$file" > "$TMP/failure.log" 2>&1; then echo 'Invalid snapshot was accepted' >&2; exit 1; fi
  test ! -f "$TMP/state/active.yml"
  test "$before" = "$(ops ps -q frontend)"
done
echo 'PASS: invalid snapshots never change selection or restart the application.'
ops exec -T backend node scripts/production-backup.mjs /data/backups/first.db >/dev/null
ops cp backend:/data/backups/first.db "$(native_path "$TMP/first.db")" >/dev/null
ops restore "$TMP/first.db" >/dev/null
cp "$TMP/state/active.yml" "$TMP/first-selection.yml"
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
