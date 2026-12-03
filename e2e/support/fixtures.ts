import { test as base } from '@playwright/test';
import { accounts, perfAccount, syncFixture } from './env.mjs';

export type Role = 'admin' | 'manager' | 'perf' | 'syncOwner';

export function credentialsFor(role: Role): { email: string; password: string } {
  if (role === 'perf') return perfAccount;
  if (role === 'syncOwner') return { email: syncFixture.email, password: syncFixture.password };
  return accounts[role];
}

/**
 * A unique caller address per test. The backend rate-limits sign-in per client
 * address (30 attempts / 15 minutes, backend/src/rate-limit.ts). In the real app
 * every person arrives from their own address, so the suite models that rather
 * than letting one address's counter build up across reruns. It is a request
 * header only; the app's own limit logic is untouched.
 */
function callerAddress(seed: string, retry: number): string {
  let hash = 7;
  for (const character of `${seed}:${retry}`) hash = (hash * 31 + character.charCodeAt(0)) % 253;
  return `198.51.100.${hash + 1}`;
}

/**
 * The context fixture adds that header to every request the browser makes, so
 * each test signs in as the person it is simulating.
 */
export const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    await context.setExtraHTTPHeaders({
      'x-forwarded-for': callerAddress(testInfo.titlePath.join(' '), testInfo.retry),
    });
    await use(context);
  },
});

export { expect } from '@playwright/test';
