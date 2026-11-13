// Smoke test for a running Apollo MCP Server, used by .github/workflows/mcp.yml.
//   node scripts/mcp-smoke.mjs [http://127.0.0.1:8000/mcp]
// Checks initialize, the tool list, an execute call through to the backend, and the Origin allowlist.
import assert from 'node:assert/strict';

const url = process.argv[2] ?? 'http://127.0.0.1:8000/mcp';
const initialize = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'channelsync-smoke', version: '1' } };
let session;
let lastId = 0;

function post(body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      ...(session ? { 'mcp-session-id': session } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', ...body }),
  });
}

async function call(method, params) {
  const id = ++lastId;
  const response = await post({ id, method, params });
  const text = await response.text();
  assert.equal(response.status, 200, `${method}: HTTP ${response.status} ${text}`);
  session ??= response.headers.get('mcp-session-id') ?? undefined;
  // Streamable HTTP replies with plain JSON or with an SSE stream whose data lines hold the messages.
  const messages = response.headers.get('content-type')?.includes('text/event-stream')
    ? text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim())
      .filter(data => data.startsWith('{')).map(data => JSON.parse(data))
    : [JSON.parse(text)];
  const reply = messages.find(message => message.id === id);
  assert.ok(reply, `${method}: no reply in ${text}`);
  assert.equal(reply.error, undefined, `${method}: ${JSON.stringify(reply.error)}`);
  return reply.result;
}

await call('initialize', initialize);
assert.ok((await post({ method: 'notifications/initialized' })).ok);

const tools = (await call('tools/list', {})).tools.map(tool => tool.name);
for (const name of ['ListClients', 'InvestigationQueue', 'ClientOverview', 'InventoryStatus', 'EmailInsights', 'ListEmails', 'GetEmail', 'GetEmailHtml', 'EmailTagOptions',
  'introspect', 'search', 'validate', 'execute']) {
  assert.ok(tools.includes(name), `tools/list is missing ${name}: ${tools.join(', ')}`);
}

const executed = await call('tools/call', { name: 'execute', arguments: { query: '{ __typename }' } });
assert.notEqual(executed.isError, true, JSON.stringify(executed));
assert.match(JSON.stringify(executed.content), /Query/, 'execute did not reach the backend');

session = undefined;
const foreign = await post({ id: ++lastId, method: 'initialize', params: initialize }, { origin: 'https://attacker.example' });
assert.equal(foreign.status, 403, `a foreign Origin got HTTP ${foreign.status}`);
const claude = await post({ id: ++lastId, method: 'initialize', params: initialize }, { origin: 'https://claude.ai' });
assert.equal(claude.status, 200, `Origin https://claude.ai got HTTP ${claude.status}`);

console.log(`MCP smoke test passed. Tools: ${tools.join(', ')}`);
