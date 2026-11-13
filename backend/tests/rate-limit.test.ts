import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TRACKED_KEYS, retryAfter } from '../src/rate-limit.js';

test('the rate-limit map is capped: a flood of distinct keys starts it over instead of growing it', () => {
  const now = Date.now();
  assert.equal(retryAfter('held', 1, 60_000, now), 0);
  assert.ok(retryAfter('held', 1, 60_000, now) > 0);
  for (let i = 0; i < MAX_TRACKED_KEYS; i++) retryAfter('flood:' + i, 1, 60_000, now);
  // The map reached its cap and was cleared, so the held key counts from zero again.
  assert.equal(retryAfter('held', 1, 60_000, now), 0);
});
