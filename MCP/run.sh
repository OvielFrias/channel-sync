#!/usr/bin/env bash
# Builds and runs the Apollo MCP Server against a backend running on this machine,
# listening on http://127.0.0.1:8000/mcp. `docker compose -f compose.dev.yml up` runs it too.
#
# Calls need a token from the backend's OAuth server, so add the URL above to Claude as a connector
# and sign in. The container uses the host network, so http://localhost:4000 is the same backend for
# your browser and for Apollo; on Docker Desktop, turn on host networking in Settings > Resources.
# The backend must use the same issuer and audience (MCP_ISSUER_URL and MCP_PUBLIC_URL below).
#
# Usage:
#   ./run.sh                                   # backend on http://localhost:4000
set -euo pipefail
[ "${NODE_ENV:-}" != production ] || { echo 'MCP/run.sh is for local development and refuses NODE_ENV=production' >&2; exit 1; }

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="channelsync-mcp:local"

docker build -t "$IMAGE" "$DIR"
docker rm -f channelsync-mcp >/dev/null 2>&1 || true
# Host networking publishes no ports; Apollo itself listens on 127.0.0.1 (MCP_BIND_ADDRESS in config.yaml).
exec docker run --rm --name channelsync-mcp --network host \
  -e MCP_GRAPHQL_ENDPOINT=http://localhost:4000/ -e MCP_ISSUER_URL=http://localhost:4000 \
  -e MCP_PUBLIC_URL=http://localhost:8000/mcp "$IMAGE"
