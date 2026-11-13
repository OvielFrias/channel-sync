import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TRACKED_KEYS, retryAfter, throttleLogin } from '../src/rate-limit.js';

const blocked = (email: string) => {
  try { throttleLogin(email); return false; } catch { return true; }
};

test('the rate-limit map is capped: a flood of distinct keys starts it over instead of growing it', () => {
  const now = Date.now();
  assert.equal(retryAfter('held', 1, 60_000, now), 0);
  assert.ok(retryAfter('held', 1, 60_000, now) > 0);
  for (let i = 0; i < MAX_TRACKED_KEYS; i++) retryAfter('flood:' + i, 1, 60_000, now);
  // The map reached its cap and was cleared, so the held key counts from zero again.
  assert.equal(retryAfter('held', 1, 60_000, now), 0);
});

test('a flood of address keys does not reset the sign-in count of an email address', () => {
  for (let i = 0; i < 10; i++) assert.equal(blocked('target@example.test'), false);
  assert.equal(blocked('target@example.test'), true);
  for (let i = 0; i <= MAX_TRACKED_KEYS; i++) retryAfter('register:ip:' + i, 10, 60_000);
  assert.equal(blocked('Target@example.test'), true);
});

test('the email counts are capped on their own', () => {
  for (let i = 0; i < 11; i++) blocked('capped@example.test');
  assert.equal(blocked('capped@example.test'), true);
  for (let i = 0; i < MAX_TRACKED_KEYS; i++) blocked(`guess-${i}@example.test`);
  assert.equal(blocked('capped@example.test'), false);
});
