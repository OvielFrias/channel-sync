#!/bin/sh
# Runs scripts/deploy-api.sh against a temporary app folder with a stubbed Docker CLI (no containers):
# the MCP sign-in key it makes, the backend and Caddy recreates, re-running the running commit, and
# the steps that only warn. Run with /bin/sh; on Linux that is dash, as on the server.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' 0
APP=$TMP/app
ENV_FILE=$APP/.env.production
export CHANNELSYNC_APP_DIR=$APP
export CHANNELSYNC_RELEASES_DIR=$TMP/releases
export TEST_LOG=$TMP/calls
export COPYFILE_DISABLE=1
mkdir -p "$TMP/bin" "$APP/scripts" "$TMP/src/scripts" "$TMP/src/caddy"

# The key the deploy must write: the key line loads as a PKCS8 DER RSA key of at least 2048 bits,
# as backend/scripts/production-init.mjs loads it (which also takes PKCS1). Exits 1 if there is no key line.
cat > "$TMP/key-ok.mjs" <<'NODE'
import { readFileSync } from 'node:fs';
import { createPrivateKey } from 'node:crypto';
const line = readFileSync(process.argv[2], 'utf8').split('\n').find((l) => l.startsWith('MCP_OAUTH_SIGNING_KEY='));
let key;
try { key = createPrivateKey({ key: Buffer.from(line.slice(22).trim(), 'base64'), format: 'der', type: 'pkcs8' }); } catch {}
process.exit(key?.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048 ? 0 : 1);
NODE
export TEST_KEY_OK=$TMP/key-ok.mjs

# The stub records every call. Starting the backend fails, as production-init does, when the env file
# has a key line that fails that check. TEST_BACKEND_NO_KEY makes the running backend lack the key,
# TEST_FAIL_CADDY_VALIDATE makes the Caddyfile invalid and TEST_FAIL_CADDY makes the Caddy recreate fail.
cat > "$TMP/bin/docker" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >> "$TEST_LOG"
env_file=$CHANNELSYNC_APP_DIR/.env.production
case " $* " in
  *' up '*' backend '*)
    if grep -q '^MCP_OAUTH_SIGNING_KEY=' "$env_file" && ! node "$TEST_KEY_OK" "$env_file"; then exit 1; fi;;
  *' exec -T backend sh -c test -n '*) [ -z "${TEST_BACKEND_NO_KEY:-}" ] || exit 1;;
  *' caddy validate '*) [ -z "${TEST_FAIL_CADDY_VALIDATE:-}" ] || exit 1;;
  *' --force-recreate --wait caddy '*) [ -z "${TEST_FAIL_CADDY:-}" ] || exit 1;;
esac
exit 0
STUB
# flock is Linux-only; elsewhere a stub stands in. The lock is not under test here.
if ! command -v flock >/dev/null 2>&1; then printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/flock"; fi
chmod +x "$TMP/bin/"*
export PATH="$TMP/bin:$PATH"

cp "$ROOT/scripts/production.sh" "$APP/scripts/"
cp "$ROOT/scripts/production.sh" "$TMP/src/scripts/"
printf 'services: {}\n' > "$TMP/src/compose.prod.yml"
# The file ends without a newline, as a hand-edited one may.
printf 'JWT_SECRET=fixture\nCREDENTIAL_ENCRYPTION_KEY=fixture' > "$ENV_FILE"
chmod 644 "$ENV_FILE"

fail() { echo "FAIL: $1" >&2; [ ! -f "$TMP/output" ] || cat "$TMP/output" >&2; exit 1; }
caddyfile() { printf '%s\n' "$1" > "$TMP/src/caddy/Caddyfile.split"; tar -czf "$TMP/release.tar.gz" -C "$TMP/src" .; }
deploy() { # commit [PATH]
  : > "$TEST_LOG"
  PATH=${2:-$PATH} sh "$ROOT/scripts/deploy-api.sh" "$1" < "$TMP/release.tar.gz" > "$TMP/output" 2>&1
}
called() { grep -qE -- "$1" "$TEST_LOG"; }
said() { grep -qF -- "$1" "$TMP/output"; }
keys() { grep -c '^MCP_OAUTH_SIGNING_KEY=' "$ENV_FILE" || :; }
drop_key() { grep -v '^MCP_OAUTH_SIGNING_KEY=' "$ENV_FILE" > "$TMP/env" || :; cat "$TMP/env" > "$ENV_FILE"; }
no_leftovers() {
  test -z "$(find "$APP" "$TMP/releases" \( -name '.mcp-key.*' -o -name '*.der' \) -print)" || fail "$1 left the key's temporary files"
}
# The key must not show up in the deploy's output or in any argument passed to Docker.
key_hidden() {
  sed -n 's/^MCP_OAUTH_SIGNING_KEY=//p' "$ENV_FILE" > "$TMP/key"
  test "$(wc -c < "$TMP/key")" -gt 1000 || fail 'the key line is too short to be an RSA 2048 key'
  cut -c200-260 "$TMP/key" > "$TMP/key-part"
  if grep -qF -f "$TMP/key-part" "$TMP/output" "$TEST_LOG"; then fail "$1 printed the key or passed it to Docker"; fi
}
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
C=cccccccccccccccccccccccccccccccccccccccc
D=dddddddddddddddddddddddddddddddddddddddd
E=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
F=ffffffffffffffffffffffffffffffffffffffff
G=0000000000000000000000000000000000000000
H=1111111111111111111111111111111111111111
I=2222222222222222222222222222222222222222
J=3333333333333333333333333333333333333333
K=4444444444444444444444444444444444444444

# First deploy with no key: one key line, mode 600, a valid PKCS8 DER RSA key, never shown.
caddyfile 'first routes'
deploy "$A" || fail 'first deploy failed'
test "$(keys)" = 1 || fail 'the first deploy did not add exactly one key line'
grep -qx 'CREDENTIAL_ENCRYPTION_KEY=fixture' "$ENV_FILE" || fail 'the key was joined onto the last line'
test "$(ls -l "$ENV_FILE" | cut -c1-10)" = '-rw-------' || fail '.env.production is not mode 600'
node "$TEST_KEY_OK" "$ENV_FILE" || fail 'the key is not a PKCS8 DER RSA key of 2048 bits that the backend can load'
test "$(grep -c 'Created the MCP sign-in key' "$TMP/output")" = 1 || fail 'the deploy did not say once that it made a key'
key_hidden 'the first deploy'
no_leftovers 'the first deploy'
called ' up -d --wait --force-recreate backend frontend caddy$' || fail 'the backend was not recreated with the new key'
called ' run --rm -T --no-deps caddy caddy validate ' || fail 'the Caddyfile was not validated before the recreate'
called ' up -d --no-deps --force-recreate --wait caddy$' || fail 'Caddy was not recreated on the first deploy'
called ' --profile mcp up -d --no-deps --wait mcp$' || fail 'MCP was not started'
echo 'PASS: the first deploy makes one key, mode 600, never printed, and recreates the backend and Caddy.'

# The key check above rejects a PKCS#1 key (what `openssl genpkey -outform DER` writes), so the first deploy wrote PKCS8.
node -e "const {generateKeyPairSync}=require('crypto');process.stdout.write('MCP_OAUTH_SIGNING_KEY='+generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs1',format:'der'},publicKeyEncoding:{type:'spki',format:'der'}}).privateKey.toString('base64')+'\n')" > "$TMP/pkcs1.env"
if node "$TEST_KEY_OK" "$TMP/pkcs1.env"; then fail 'the key check accepted a PKCS#1 key'; fi
echo 'PASS: the key check rejects a PKCS#1 key.'

# The next deploy keeps the key and recreates nothing it does not need to.
cp "$ENV_FILE" "$TMP/env-before"
deploy "$B" || fail 'second deploy failed'
cmp -s "$ENV_FILE" "$TMP/env-before" || fail 'the second deploy changed .env.production'
if said 'Created the MCP sign-in key'; then fail 'the second deploy made another key'; fi
called ' up -d --wait backend frontend caddy$' || fail 'the second deploy did not start the app'
if called 'force-recreate'; then fail 'the second deploy forced a recreate with nothing changed'; fi
called ' --profile mcp up -d --no-deps --wait mcp$' || fail 'MCP was not started on the second deploy'
echo 'PASS: a later deploy leaves the key alone and does not recreate Caddy for unchanged Caddyfiles.'

# Sending the running commit again (re-running the workflow) skips the release and still finishes the setup.
deploy "$B" || fail 'redeploying the running commit failed'
said "Already running $B" || fail 'the redeploy did not say it was already running'
if called 'production-backup|build backend|force-recreate'; then fail 'the redeploy backed up, rebuilt or recreated'; fi
called ' --profile mcp up -d --no-deps --wait mcp$' || fail 'the redeploy did not start MCP'
echo 'PASS: redeploying the running commit skips the backup and release and still starts MCP.'

# The server ran the old script for this commit, so there is no key yet: the redeploy makes it and
# restarts only the backend, with the images it already has.
drop_key
deploy "$B" || fail 'redeploy without a key failed'
test "$(keys)" = 1 || fail 'the redeploy did not add the key'
said 'Created the MCP sign-in key' || fail 'the redeploy did not say it made a key'
called ' up -d --no-build --wait --force-recreate backend$' || fail 'the redeploy did not recreate the backend for the key'
if called 'production-backup|build backend'; then fail 'the redeploy backed up or rebuilt'; fi
key_hidden 'the redeploy'
no_leftovers 'the redeploy'
echo 'PASS: redeploying the running commit makes a missing key and recreates the backend to read it.'

# An earlier run added the key but never got the backend recreated (it failed or was cut off in
# between). The backend lacks the key, so it is recreated, on a redeploy and on a release.
cp "$ENV_FILE" "$TMP/env-before"
(export TEST_BACKEND_NO_KEY=1; deploy "$B") || fail 'redeploy with a key the backend lacks failed'
cmp -s "$ENV_FILE" "$TMP/env-before" || fail 'the redeploy changed .env.production'
called ' up -d --no-build --wait --force-recreate backend$' || fail 'the redeploy did not recreate a backend that lacks the key'
(export TEST_BACKEND_NO_KEY=1; deploy "$H") || fail 'deploy with a key the backend lacks failed'
called ' up -d --wait --force-recreate backend frontend caddy$' || fail 'the release did not recreate a backend that lacks the key'
echo 'PASS: a backend started without the key in .env.production is recreated to read it.'

# A key the backend refuses (here from an openssl whose pkcs8 step writes junk) is
# removed again and the backend is started without it, on a redeploy and on a failed release that
# is rolled back. The next deploy makes a good key.
mkdir "$TMP/junk-openssl"
cat > "$TMP/junk-openssl/openssl" <<'STUB'
#!/bin/sh
if [ "$1" = pkcs8 ]; then
  while [ "$#" -gt 0 ]; do case "$1" in -out) out=$2;; esac; shift; done
  printf "not a key" > "$out"; exit 0
fi
exec "$REAL_OPENSSL" "$@"
STUB
chmod +x "$TMP/junk-openssl/openssl"
REAL_OPENSSL=$(command -v openssl)
export REAL_OPENSSL
drop_key
deploy "$H" "$TMP/junk-openssl:$PATH" && fail 'a redeploy with a refused key reported success'
test "$(keys)" = 0 || fail 'the redeploy kept a key the backend refused'
said 'Removed the new MCP sign-in key' || fail 'the redeploy did not say it removed the key'
test "$(grep -c ' up -d --no-build --wait --force-recreate backend$' "$TEST_LOG")" = 2 || fail 'the backend was not started again without the key'
if said 'the API needs attention'; then fail 'the backend did not start again without the key'; fi
no_leftovers 'a refused key'
deploy "$I" "$TMP/junk-openssl:$PATH" && fail 'a release with a refused key reported success'
test "$(keys)" = 0 || fail 'the failed release kept a key the backend refused'
said "Putting back $H" || fail 'the failed release was not rolled back'
if said 'the API needs attention'; then fail 'the rollback did not start'; fi
test "$(cat "$TMP/releases/current")" = "$H" || fail 'the failed release changed the current commit'
deploy "$I" || fail 'the deploy after a refused key failed'
{ test "$(keys)" = 1 && node "$TEST_KEY_OK" "$ENV_FILE"; } || fail 'the deploy after a refused key did not make a good key'
echo 'PASS: a key the backend refuses is removed again and the backend runs without it until the next deploy.'

# A changed Caddyfile recreates Caddy. A failed recreate warns, keeps the release, and is tried again.
caddyfile 'second routes'
(export TEST_FAIL_CADDY=1; deploy "$C") || fail 'a failed Caddy recreate failed the deploy'
said 'Warning: Caddy was not recreated' || fail 'a failed Caddy recreate gave no warning'
test "$(cat "$TMP/releases/current")" = "$C" || fail 'a failed Caddy recreate did not keep the release'
called ' --profile mcp up -d --no-deps --wait mcp$' || fail 'MCP was not started after a failed Caddy recreate'
deploy "$D" || fail 'deploy after a failed Caddy recreate failed'
called ' up -d --no-deps --force-recreate --wait caddy$' || fail 'Caddy was not recreated again after a failure'
said 'Recreated Caddy' || fail 'the Caddy recreate was not reported'
deploy "$E" || fail 'deploy with unchanged Caddyfiles failed'
if called 'force-recreate'; then fail 'Caddy was recreated again for the same Caddyfiles'; fi
echo 'PASS: Caddy is recreated when its Caddyfiles change; a failure warns and is retried by the next deploy.'

# A Caddyfile that does not validate leaves the running Caddy alone, and the next deploy tries again.
caddyfile 'third routes'
(export TEST_FAIL_CADDY_VALIDATE=1; deploy "$J") || fail 'an invalid Caddyfile failed the deploy'
said 'the new Caddyfile did not validate' || fail 'an invalid Caddyfile gave no warning'
if called 'force-recreate --wait caddy'; then fail 'Caddy was recreated with an invalid Caddyfile'; fi
deploy "$K" || fail 'deploy after an invalid Caddyfile failed'
called ' up -d --no-deps --force-recreate --wait caddy$' || fail 'Caddy was not recreated once the Caddyfile validated'
echo 'PASS: an invalid Caddyfile is not loaded, and the next deploy tries again.'

# Without openssl the deploy carries on with sign-in off.
drop_key
mkdir "$TMP/no-openssl"
for tool in sh cat gzip mv mkdir rm tar rsync find cp basename dirname ls tail xargs grep chmod mktemp base64 tr cksum sleep docker flock; do
  ln -s "$(PATH="$TMP/bin:$PATH" command -v "$tool")" "$TMP/no-openssl/$tool"
done
if PATH=$TMP/no-openssl command -v openssl >/dev/null 2>&1; then fail 'the openssl-free PATH still has openssl'; fi
cp "$ENV_FILE" "$TMP/env-before"
deploy "$F" "$TMP/no-openssl" || fail 'the deploy failed without openssl'
said 'openssl is not installed' || fail 'no warning about the missing openssl'
cmp -s "$ENV_FILE" "$TMP/env-before" || fail '.env.production changed without openssl'
if called 'force-recreate'; then fail 'the backend was recreated with no new key'; fi
called ' --profile mcp up -d --no-deps --wait mcp$' || fail 'MCP was not started without openssl'
echo 'PASS: without openssl the deploy warns and continues with sign-in off.'

# openssl failing after writing part of the key file: the temporary files go, nothing is appended.
mkdir "$TMP/bad-openssl"
cat > "$TMP/bad-openssl/openssl" <<'STUB'
#!/bin/sh
while [ "$#" -gt 1 ]; do if [ "$1" = -out ]; then printf 'partial' > "$2"; fi; shift; done
exit 1
STUB
chmod +x "$TMP/bad-openssl/openssl"
deploy "$G" "$TMP/bad-openssl:$PATH" || fail 'the deploy failed when openssl failed'
said 'making the MCP sign-in key failed' || fail 'no warning about the failed key'
cmp -s "$ENV_FILE" "$TMP/env-before" || fail '.env.production changed when openssl failed'
no_leftovers 'a failed key'
echo 'PASS: a failed key leaves no DER file and no partial line, and the deploy continues.'

# An empty key line is left as it is, with a warning, so sign-in being off is not silent.
printf 'MCP_OAUTH_SIGNING_KEY=\n' >> "$ENV_FILE"
cp "$ENV_FILE" "$TMP/env-before"
deploy "$G" || fail 'the deploy failed with an empty key line'
said 'MCP_OAUTH_SIGNING_KEY is empty' || fail 'no warning about the empty key line'
cmp -s "$ENV_FILE" "$TMP/env-before" || fail '.env.production changed with an empty key line'
if called 'force-recreate'; then fail 'the backend was recreated for an empty key line'; fi
echo 'PASS: an empty key line is kept and reported.'
