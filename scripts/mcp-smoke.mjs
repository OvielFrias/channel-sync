// Smoke test for a running Apollo MCP Server and the backend Claude signs in through, used by
// .github/workflows/mcp.yml. The backend must allow signup, so not NODE_ENV=production.
//   node scripts/mcp-smoke.mjs [http://127.0.0.1:8000/mcp] [http://127.0.0.1:4000]
// The MCP URL must be the backend's MCP_PUBLIC_URL. Checks that /mcp refuses no token and an app
// login token, checks that a completion URL opened without the consent cookie ends its sign-in, signs in
// the way Claude does (register, PKCE, consent, completion in the browser that started it, token), then
// checks initialize,
// the tool list, the two prompts (prompts/list and prompts/get), execute calls through to the backend (including `me`, which proves the token
// reached it), the ListClients and TagEmails tools, that a field off the backend's allowlist is refused,
// that execute refuses a mutation written by hand, even tagEmailActivities, which the backend allows,
// and the Origin allowlist. Prints no tokens.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

const url = process.argv[2] ?? 'http://127.0.0.1:8000/mcp';
const backend = process.argv[3] ?? 'http://127.0.0.1:4000';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const initialize = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'channelsync-smoke', version: '1' } };
let session;
let bearer;
let lastId = 0;

function post(body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      ...(bearer ? { authorization: 'Bearer ' + bearer } : {}), ...(session ? { 'mcp-session-id': session } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', ...body }),
  });
}

/** Sends one request and returns the JSON-RPC reply, whether it is a result or an error. */
async function send(method, params) {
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
  return reply;
}

async function call(method, params) {
  const reply = await send(method, params);
  assert.equal(reply.error, undefined, `${method}: ${JSON.stringify(reply.error)}`);
  return reply.result;
}

async function graphql(query, variables, token) {
  const response = await fetch(backend + '/', {
    method: 'POST', body: JSON.stringify({ query, variables }),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
  });
  const result = await response.json();
  assert.equal(result.errors, undefined, `GraphQL: ${JSON.stringify(result.errors?.map(error => error.message))}`);
  return result.data;
}

const initializeRequest = () => ({ id: ++lastId, method: 'initialize', params: initialize });

// No token: 401, pointing Claude at the protected-resource metadata.
const anonymous = await post(initializeRequest());
assert.equal(anonymous.status, 401, `no token got HTTP ${anonymous.status}`);
assert.match(anonymous.headers.get('www-authenticate') ?? '', /resource_metadata/);

// The app's own login token is not a token for /mcp.
const email = `smoke-${randomBytes(6).toString('hex')}@example.test`;
const password = randomBytes(18).toString('base64url');
const SIGNUP = 'mutation($email: String!, $password: String!) { signup(email: $email, password: $password) { accessToken } }';
const appToken = (await graphql(SIGNUP, { email, password })).signup.accessToken;
const appLogin = await post(initializeRequest(), { authorization: 'Bearer ' + appToken });
assert.equal(appLogin.status, 401, `an app login token got HTTP ${appLogin.status}`);

// Sign in the way Claude does, approving on the consent page as the user.
const registered = await fetch(backend + '/oauth/register', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Smoke test', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }),
});
assert.equal(registered.status, 201, `register: HTTP ${registered.status}`);
const { client_id } = await registered.json();
const verifier = randomBytes(32).toString('base64url');
/** Starts a sign-in in a new browser and approves it as the user: the completion URL and that browser's cookie. */
async function approvedSignIn() {
  const authorize = await fetch(backend + '/oauth/authorize?' + new URLSearchParams({
    response_type: 'code', client_id, redirect_uri: CALLBACK, state: 'smoke', resource: url, scope: 'mcp',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }), { redirect: 'manual' });
  assert.equal(authorize.status, 302, `authorize: HTTP ${authorize.status}`);
  const requestId = new URL(authorize.headers.get('location')).searchParams.get('request');
  assert.ok(requestId, 'authorize did not send the browser to the consent page');
  // The consent cookie: only the browser that started the sign-in can complete it.
  const cookie = authorize.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie, 'authorize did not set the consent cookie');
  const { consentToken } = (await graphql('query($id: ID!) { oauthAuthorizationRequest(id: $id) { consentToken } }', { id: requestId }, appToken))
    .oauthAuthorizationRequest;
  const completion = (await graphql('mutation($id: ID!, $token: String!) { approveOAuthAuthorization(id: $id, consentToken: $token) }',
    { id: requestId, token: consentToken }, appToken)).approveOAuthAuthorization;
  return { completion, cookie };
}
const completeIn = (completion, cookie) => fetch(completion, { redirect: 'manual', headers: cookie ? { cookie } : {} });
// A completion URL opened without the cookie ends its sign-in, so the browser with the cookie cannot finish it after.
const leaked = await approvedSignIn();
const elsewhere = await completeIn(leaked.completion);
assert.equal(elsewhere.status, 403, `completion without the consent cookie: HTTP ${elsewhere.status}`);
const afterLeak = await completeIn(leaked.completion, leaked.cookie);
assert.equal(afterLeak.status, 403, `completion with the cookie after a cookie-less attempt: HTTP ${afterLeak.status}`);
const signIn = await approvedSignIn();
const completed = await completeIn(signIn.completion, signIn.cookie);
assert.equal(completed.status, 302, `completion: HTTP ${completed.status}`);
const back = new URL(completed.headers.get('location'));
assert.equal(back.origin + back.pathname, CALLBACK, 'completion did not send the browser back to Claude');
const exchanged = await fetch(backend + '/oauth/token', {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: CALLBACK, client_id, code_verifier: verifier, resource: url,
  }),
});
const tokens = await exchanged.json();
assert.equal(exchanged.status, 200, `token: HTTP ${exchanged.status} ${tokens.error ?? ''}`);
bearer = tokens.access_token;

await call('initialize', initialize);
assert.ok((await post({ method: 'notifications/initialized' })).ok);

const tools = (await call('tools/list', {})).tools.map(tool => tool.name);
for (const name of ['ListClients', 'InvestigationQueue', 'ClientOverview', 'InventoryStatus', 'EmailInsights', 'ListEmails', 'GetEmail', 'GetEmailHtml', 'EmailTagOptions',
  'TagEmails', 'introspect', 'search', 'validate', 'execute']) {
  assert.ok(tools.includes(name), `tools/list is missing ${name}: ${tools.join(', ')}`);
}

// Apollo loads MCP/prompts/*.md, and the image has them only if the Dockerfile copies them in.
const prompts = (await call('prompts/list', {})).prompts.map(prompt => prompt.name);
for (const name of ['review_emails', 'email_test_ideas']) {
  assert.ok(prompts.includes(name), `prompts/list is missing ${name}: ${prompts.join(', ')}`);
}
const rendered = JSON.stringify((await call('prompts/get', { name: 'review_emails', arguments: { client: 'Smoke Client' } })).messages);
assert.match(rendered, /Smoke Client/, 'prompts/get did not fill in the client argument');
assert.doesNotMatch(rendered, /\{\{/, 'prompts/get left a placeholder unfilled');
assert.match(rendered, /TagEmails/, 'prompts/get did not return the review_emails text');

const executed = await call('tools/call', { name: 'execute', arguments: { query: '{ __typename }' } });
assert.notEqual(executed.isError, true, JSON.stringify(executed));
assert.match(JSON.stringify(executed.content), /Query/, 'execute did not reach the backend');

// me is null unless the backend resolved a user from the bearer token Apollo forwarded.
const whoami = await call('tools/call', { name: 'execute', arguments: { query: '{ me { email } }' } });
assert.notEqual(whoami.isError, true, JSON.stringify(whoami));
assert.ok(JSON.stringify(whoami.content).includes(email), 'execute { me } did not return the signed-in user');

const listed = await call('tools/call', { name: 'ListClients', arguments: {} });
assert.notEqual(listed.isError, true, JSON.stringify(listed));
assert.match(JSON.stringify(listed.content), /clients/, 'ListClients did not answer');

// The one write tool reaches the backend: the smoke user has no emails, so the email is rejected.
const TAG = { items: [{ activityId: 'smoke-missing', productIds: [] }], mode: 'SUGGEST' };
const tagged = await call('tools/call', { name: 'TagEmails', arguments: TAG });
assert.notEqual(tagged.isError, true, JSON.stringify(tagged));
assert.match(JSON.stringify(tagged.content), /REJECTED/, 'TagEmails did not reach the backend');

// A field off the backend's allowlist is refused by the backend, and Claude is told which field.
const offList = await call('tools/call', { name: 'execute', arguments: { query: '{ connectedApps { id } }' } });
assert.match(JSON.stringify(offList), /Not available to Claude: connectedApps/, 'execute reached a field off the allowlist');

// mutation_mode: explicit makes Apollo refuse a mutation written by hand. The backend would refuse it
// too, with 'Not available to Claude', so that text here would mean Apollo passed the mutation on.
const ORGANIZATIONS = '{ organizations { id name } }';
const before = await graphql(ORGANIZATIONS, {}, appToken);
const mutation = await send('tools/call', { name: 'execute', arguments: { query: 'mutation { createOrganization(name: "smoke") { id } }' } });
const refusal = JSON.stringify(mutation.error ?? mutation.result);
assert.ok(mutation.error || mutation.result.isError === true, `execute ran a mutation: ${refusal}`);
assert.doesNotMatch(refusal, /Not available to Claude/, 'Apollo passed an ad hoc mutation on to the backend');
const after = await graphql(ORGANIZATIONS, {}, appToken);
assert.deepEqual(after, before, 'the refused mutation changed the organizations');
assert.ok(!after.organizations.some(organization => organization.name === 'smoke'), 'the refused mutation created an organization');

// The backend allows tagEmailActivities for Claude, so a REJECTED status here would mean Apollo ran a hand-written mutation.
const adHocTag = await send('tools/call', { name: 'execute', arguments: {
  query: 'mutation { tagEmailActivities(items: [{ activityId: "smoke-missing", productIds: [] }], mode: SUGGEST) { status } }' } });
const adHocRefusal = JSON.stringify(adHocTag.error ?? adHocTag.result);
assert.ok(adHocTag.error || adHocTag.result.isError === true, `execute ran tagEmailActivities: ${adHocRefusal}`);
assert.doesNotMatch(adHocRefusal, /REJECTED/, 'Apollo passed an ad hoc tagEmailActivities on to the backend');

session = undefined;
const foreign = await post(initializeRequest(), { origin: 'https://attacker.example' });
assert.equal(foreign.status, 403, `a foreign Origin got HTTP ${foreign.status}`);
const claude = await post(initializeRequest(), { origin: 'https://claude.ai' });
assert.equal(claude.status, 200, `Origin https://claude.ai got HTTP ${claude.status}`);

console.log(`MCP smoke test passed. Tools: ${tools.join(', ')}`);
