#!/bin/sh
# Fails unless the Apollo MCP config makes /mcp ask for an access token and forwards nothing else:
# transport.auth with servers, audiences and scopes, no static headers, and mutation_mode explicit.
# The mcp, deploy and images workflows run it, so a config without sign-in cannot be built or deployed.
#   sh scripts/mcp-auth-gate.sh [MCP/config.yaml]
set -eu

file=${1:-$(dirname "$0")/../MCP/config.yaml}
[ -r "$file" ] || { echo "mcp-auth-gate: cannot read $file" >&2; exit 1; }

# One line per setting: its dotted path, then its value. A list item gets its list's path plus [].
settings=$(awk '
  function path(n,   i, out) { for (i = 1; i <= n; i++) out = out (i > 1 ? "." : "") keys[i]; return out }
  /^[ \t]*(#|$)/ { next }
  {
    line = $0
    sub(/[ \t]+#.*$/, "", line)
    indent = match(line, /[^ ]/) - 1
    text = substr(line, indent + 1)
    if (text ~ /^-( |$)/) {
      # An item may sit at the same indent as the key of its list.
      while (depth > 0 && indents[depth] > indent) depth--
      print path(depth) "[] " substr(text, 3)
      next
    }
    while (depth > 0 && indents[depth] >= indent) depth--
    key = text; sub(/[ \t]*:.*$/, "", key)
    value = text; sub(/^[^:]*:[ \t]*/, "", value)
    depth++; indents[depth] = indent; keys[depth] = key
    print path(depth) " " value
  }
' "$file")

has() { printf '%s\n' "$settings" | grep -Eq "$1"; }
failed=0
fail() { echo "mcp-auth-gate: $file: $1" >&2; failed=1; }

for list in servers audiences scopes; do
  has "^transport\.auth\.$list\[\] [^ ]" || fail "transport.auth.$list needs at least one entry"
done
if has '(^|\.)headers '; then fail 'headers is set: no static headers may be sent to the backend'; fi
has '^overrides\.mutation_mode explicit$' || fail 'overrides.mutation_mode must be explicit'

[ "$failed" -eq 0 ] || exit 1
echo "mcp-auth-gate: $file requires a token on /mcp"
