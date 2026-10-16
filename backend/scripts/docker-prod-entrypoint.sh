#!/bin/sh
set -eu
umask 077
node scripts/production-init.mjs
node node_modules/prisma/build/index.js migrate deploy
exec node dist/src/index.js
