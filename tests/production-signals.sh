#!/bin/sh
# Run with Linux /bin/sh (dash on the production image). Docker is stubbed only
# to pause at the stop boundary; the wrapper, journal and traps are real.
set -eu
WRAPPER=${1:-$(dirname "$0")/../scripts/production.sh}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' 0
mkdir "$TMP/bin" "$TMP/repo"
export CHANNELSYNC_REPO_ROOT=$TMP/repo
export CHANNELSYNC_PRODUCTION_STATE_DIR=$TMP/state
STATE=$TMP/state
PENDING=$STATE/selection.pending
export TEST_WAITING=$TMP/waiting
export PATH=$TMP/bin:$PATH
cat > "$TMP/bin/docker" <<'STUB'
#!/bin/sh
# With TEST_LOG set, record each call and report a running mcp container instead of pausing.
if [ -n "${TEST_LOG:-}" ]; then
  printf '%s\n' "$*" >> "$TEST_LOG"
  case " $* " in *' ps -q mcp '*) echo mcp-container;; esac
  exit 0
fi
for arg in "$@"; do
  if [ "$arg" = down ]; then touch "$TEST_WAITING"; sleep 2; fi
done
STUB
chmod +x "$TMP/bin/docker"
printf 'fixture snapshot\n' > "$TMP/snapshot.db"
fail() { echo "FAIL: $1" >&2; exit 1; }
reset_state() {
  rm -rf "$STATE" "$TEST_WAITING"; mkdir -p "$STATE"
  if [ -n "$1" ]; then printf '%s\n' "$1" > "$STATE/active.yml"; fi
  if [ -n "$2" ]; then printf '%s\n' "$2" > "$STATE/previous.yml"; fi
}
interrupt() { # signal, wrapper arguments...
  signal=$1; shift
  sh "$WRAPPER" "$@" > "$TMP/output" 2>&1 &
  pid=$!
  attempts=0
  until [ -f "$TEST_WAITING" ]; do
    attempts=$((attempts+1)); [ "$attempts" -lt 50 ] || fail "wrapper never reached down"
    sleep 0.1
  done
  kill -"$signal" "$pid"
  if wait "$pid"; then fail 'interrupted operation succeeded'; fi
  test ! -d "$STATE/operation.lock" || fail "$signal left the lock"
  test -f "$PENDING/ready" || fail "$signal left no ready journal"
}

for signal in HUP TERM; do
  reset_state active-before previous-before
  interrupt "$signal" rollback-volume
  # Simulate a stop between the two selector renames before recovery.
  cp "$PENDING/new-previous.yml" "$STATE/previous.yml"
  if sh "$WRAPPER" up > "$TMP/refused" 2>&1; then fail 'command ran with a pending journal'; fi
  sh "$WRAPPER" recover-selection >/dev/null
  test "$(cat "$STATE/active.yml")" = active-before || fail 'active not recovered'
  test "$(cat "$STATE/previous.yml")" = previous-before || fail 'previous not recovered'
  test ! -d "$PENDING" || fail 'journal not cleared'
done
echo 'PASS: dash HUP/TERM release the lock; interrupted selector pair recovers.'

# First restore (no selectors yet) interrupted after the active switch: recovery
# must return to the original volume, which is represented by absent selectors.
reset_state '' ''
interrupt HUP restore "$TMP/snapshot.db"
cp "$PENDING/new-active.yml" "$STATE/active.yml"
sh "$WRAPPER" recover-selection >/dev/null
test ! -f "$STATE/active.yml" && test ! -f "$STATE/previous.yml" || fail 'first restore not reverted to original'
echo 'PASS: interrupted first restore recovers the original selection.'

# Crash while preparing the journal (no ready marker): nothing changed yet.
reset_state active-before previous-before
mkdir "$PENDING"; printf 'partial' > "$PENDING/old-active.yml"
sh "$WRAPPER" recover-selection >/dev/null
test "$(cat "$STATE/active.yml")" = active-before && test ! -d "$PENDING" || fail 'unstarted switch changed selectors'

# Crash while clearing a completed switch: ready is removed first, so recovery
# keeps the new selectors instead of reading missing journal files as "absent".
reset_state active-new previous-new
mkdir "$PENDING"; printf 'active-before\n' > "$PENDING/old-previous.yml"
sh "$WRAPPER" recover-selection >/dev/null
test "$(cat "$STATE/active.yml")" = active-new && test "$(cat "$STATE/previous.yml")" = previous-new || fail 'completed switch was reverted'

# A ready journal missing an old selector record must fail closed, not delete it.
reset_state active-new previous-new
mkdir "$PENDING"; : > "$PENDING/ready"; : > "$PENDING/old-previous.none"
if sh "$WRAPPER" recover-selection > "$TMP/incomplete" 2>&1; then fail 'incomplete journal accepted'; fi
test "$(cat "$STATE/active.yml")" = active-new && test -d "$PENDING" || fail 'incomplete journal changed selectors'
test ! -d "$STATE/operation.lock" || fail 'failed recovery left the lock'
# Validate both records before changing either selector, including when only the
# second record is missing or contradictory.
for invalid in missing contradictory; do
  reset_state active-new previous-new
  mkdir "$PENDING"; : > "$PENDING/ready"
  printf 'active-before\n' > "$PENDING/old-active.yml"
  if [ "$invalid" = contradictory ]; then
    printf 'previous-before\n' > "$PENDING/old-previous.yml"
    : > "$PENDING/old-previous.none"
  fi
  if sh "$WRAPPER" recover-selection > "$TMP/incomplete" 2>&1; then fail 'invalid second journal record accepted'; fi
  test "$(cat "$STATE/active.yml")" = active-new && test "$(cat "$STATE/previous.yml")" = previous-new || fail 'invalid second record partially changed selectors'
  test -d "$PENDING" && test ! -d "$STATE/operation.lock" || fail 'invalid journal not retained safely'
done
echo 'PASS: unstarted, completed and incomplete journals are handled without losing selectors.'

reset_state active-before previous-before
mkdir "$STATE/operation.lock"
if sh "$WRAPPER" rollback-volume > "$TMP/contention" 2>&1; then fail 'lock contention ignored'; fi
if sh "$WRAPPER" up > "$TMP/contention" 2>&1; then fail 'command ran during an operation'; fi
test -d "$STATE/operation.lock" || fail 'contender removed the lock'
rmdir "$STATE/operation.lock"
echo 'PASS: lock contention refuses operations and ordinary commands.'

# mcp is behind a Compose profile, so a bare down leaves it running: rollback must stop it
# before down and start it again after the app is up.
reset_state active-before previous-before
TEST_LOG=$TMP/calls sh "$WRAPPER" rollback-volume > "$TMP/output" 2>&1 || fail 'rollback-volume with mcp running failed'
calls=$(sed 's/.*active\.yml //' "$TMP/calls" | tr '\n' ,)
test "$calls" = '--profile mcp ps -q mcp,--profile mcp rm -sf mcp,down,up -d --no-build --wait,--profile mcp up -d --no-build --no-deps mcp,' \
  || fail "mcp was not stopped before down and restarted after up: $calls"
echo 'PASS: rollback stops a running mcp before down and restarts it after up.'
