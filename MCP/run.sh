#!/usr/bin/env bash
[ "${NODE_ENV:-}" != production ] || { echo 'MCP/run.sh is for local development and refuses NODE_ENV=production' >&2; exit 1; }
# Builds and runs the Apollo MCP Server against a backend running on this machine,
# listening on http://127.0.0.1:8000/mcp. `docker compose -f compose.dev.yml up` runs it too.
#
# Calls are unauthenticated unless MCP_DEV_TOKEN holds an access token you got by signing in
# locally. The token is passed to the container by name, never written to disk or argv.
#
# Usage:
#   ./run.sh                                   # backend on http://localhost:4000
#   MCP_DEV_TOKEN=... ./run.sh                 # send Authorization: Bearer $MCP_DEV_TOKEN
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="channelsync-mcp:local"
args=(--rm --name channelsync-mcp -p 127.0.0.1:8000:8000 --add-host host.docker.internal:host-gateway
  -e MCP_GRAPHQL_ENDPOINT=http://host.docker.internal:4000/ -e MCP_BIND_ADDRESS=0.0.0.0)

if [ -n "${MCP_DEV_TOKEN:-}" ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  { cat "$DIR/config.yaml"; printf '\nheaders:\n  Authorization: "Bearer ${env.MCP_DEV_TOKEN}"\n'; } > "$tmp/config.yaml"
  args+=(-v "$tmp/config.yaml:/data/config.yaml:ro" -e MCP_DEV_TOKEN)
fi

docker build -t "$IMAGE" "$DIR"
docker rm -f channelsync-mcp >/dev/null 2>&1 || true
docker run "${args[@]}" "$IMAGE"
