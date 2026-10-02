#!/usr/bin/env bash
# ==============================================================================
# ChannelSync - sets up both services.
#
# Runs backend/scripts/setupenv.sh then frontend/scripts/setupenv.sh. Aborts on
# the first failure so a broken database never gets a frontend pointed at it.
# Safe to re-run; both scripts report "skip" for work already done.
# ==============================================================================
set -euo pipefail

# Lives in proto/scripts/, so the proto root is one level up.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ -t 1 ]; then
  C_TITLE=$'\033[1m'; C_ERR=$'\033[31m'; C_OFF=$'\033[0m'
else
  C_TITLE=''; C_ERR=''; C_OFF=''
fi

section() { printf '\n%s==> %s%s\n' "$C_TITLE" "$1" "$C_OFF"; }

section "Backend"
bash "$ROOT/backend/scripts/setupenv.sh"

section "Frontend"
bash "$ROOT/frontend/scripts/setupenv.sh"

section "Setup complete"
cat <<EOF
  UI       http://localhost:5173
  API      http://localhost:4000/

  Admin    admin@example.com / admin1234
  User     user@example.com / user1234

  Start both services:  make run
EOF