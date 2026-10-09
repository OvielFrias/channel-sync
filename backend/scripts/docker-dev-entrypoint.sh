#!/usr/bin/env bash
# Dev container startup: Prisma client, migrations, demo seed, then hot reload.
set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$BACKEND_DIR"

PRISMA_CLI="$BACKEND_DIR/node_modules/prisma/build/index.js"

bun run prisma:generate
bun "$PRISMA_CLI" migrate deploy
bun scripts/seed-demo.ts
exec bun --watch src/index.ts
