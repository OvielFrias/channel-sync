// Run with: npm test (node --experimental-strip-types --test)
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};
// Node's global is not an EventTarget; stand in for window's.
const events = new EventTarget();
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.dispatchEvent = events.dispatchEvent.bind(events);
let expiredEvents = 0;
globalThis.addEventListener('channelsync:session-expired', () => { expiredEvents += 1; });

const { refreshSession, hasUnauthenticated, getAccessToken } = await import('./session.ts');

const reply = body => ({ status: 200, json: async () => body });
const pair = (n = 1) => reply({ data: { refresh: { accessToken: `access-${n}`, refreshToken: `refresh-${n}` } } });

beforeEach(() => { store.clear(); expiredEvents = 0; });

test('a valid refresh token is swapped for a new pair and stored', async () => {
  store.set('accessToken', 'old-access'); store.set('refreshToken', 'old-refresh');
  let sent;
  const ok = await refreshSession('https://api.test/graphql', async (_url, init) => { sent = JSON.parse(init.body); return pair(); });
  assert.equal(ok, true);
  assert.equal(sent.variables.refreshToken, 'old-refresh');
  assert.equal(getAccessToken(), 'access-1');
  assert.equal(store.get('refreshToken'), 'refresh-1');
  assert.equal(expiredEvents, 0);
});

test('concurrent callers share one refresh request, since the server rotates the token', async () => {
  store.set('refreshToken', 'old-refresh');
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const fetchImpl = async () => { calls += 1; await gate; return pair(); };
  const all = Promise.all([1, 2, 3].map(() => refreshSession('https://api.test/graphql', fetchImpl)));
  release();
  assert.deepEqual(await all, [true, true, true]);
  assert.equal(calls, 1);
});

test('a rejected refresh clears both tokens and announces the expired session', async () => {
  store.set('accessToken', 'old-access'); store.set('refreshToken', 'revoked');
  const ok = await refreshSession('https://api.test/graphql', async () => reply({ errors: [{ message: 'Invalid refresh token' }] }));
  assert.equal(ok, false);
  assert.equal(store.size, 0);
  assert.equal(expiredEvents, 1);
});

test('a network failure is treated as an expired session, not success', async () => {
  store.set('refreshToken', 'old-refresh');
  const ok = await refreshSession('https://api.test/graphql', async () => { throw new Error('offline'); });
  assert.equal(ok, false);
  assert.equal(expiredEvents, 1);
});

test('with no refresh token stored, no request is made', async () => {
  let calls = 0;
  assert.equal(await refreshSession('https://api.test/graphql', async () => { calls += 1; return pair(); }), false);
  assert.equal(calls, 0);
});

test('only UNAUTHENTICATED errors count as an expired login', () => {
  assert.equal(hasUnauthenticated([{ extensions: { code: 'UNAUTHENTICATED' } }]), true);
  assert.equal(hasUnauthenticated([{ extensions: { code: 'FORBIDDEN' } }]), false);
  assert.equal(hasUnauthenticated(undefined), false);
});
