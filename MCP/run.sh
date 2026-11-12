#!/usr/bin/env bash
# Builds and runs the Apollo MCP Server against the local ChannelSync backend.
#
# Logs in as the demo admin to mint an access token, then passes it to the
# container as MCP_TOKEN so the server can authenticate its GraphQL calls.
#
# Usage:
#   ./run.sh                 # backend on http://localhost:4000
#   ./run.sh http://localhost:4000
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API="${1:-http://localhost:4000}"
IMAGE="channelsync-mcp:local"

TOKEN="$(curl -fsS "$API/" -H 'content-type: application/json' \
  -d '{"query":"mutation { login(email:\"admin@example.com\", password:\"admin1234\") { accessToken } }"}' \
  | sed -E 's/.*"accessToken":"([^"]+)".*/\1/')"

case "$TOKEN" in
  eyJ*) ;;
  *) echo "Failed to obtain an access token from $API" >&2; exit 1 ;;
esac

docker build -t "$IMAGE" "$DIR"
docker rm -f channelsync-mcp >/dev/null 2>&1 || true
exec docker run --rm --name channelsync-mcp -p 127.0.0.1:8000:8000 -e MCP_TOKEN="$TOKEN" "$IMAGE"
