import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { accounts, apiUrl, demoClients, perfAccount, perfClientCount } from '../support/env.mjs';
import { portfolioClientNames, signInAs } from '../support/auth';
import { clientTotals, login } from '../support/api';

// Measured against the large dataset scripts/seed-perf.ts writes: 52 clients x 90
// days of metrics in their own organization. The budget is deliberately generous
// (CI runners are slow and shared, and this runs against the Vite dev server): a
// regression that makes the dashboard wait on per-client work still blows past it,
// while normal variance does not.
const RENDER_BUDGET_MS = 8_000;
const API_BUDGET_MS = 8_000;

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

/** Milliseconds until the ranked portfolio table has a data row. */
async function timePortfolio(page: Page, navigate: () => Promise<unknown>): Promise<number> {
  const started = Date.now();
  await navigate();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  // A data row (not the header row) means the portfolio really arrived.
  await expect(page.getByRole('table', { name: 'Client performance' }).getByRole('row').nth(1)).toBeVisible({
    timeout: RENDER_BUDGET_MS + 20_000,
  });
  return Date.now() - started;
}

test.describe('Performance', () => {
  test('the dashboard renders a 50+ client portfolio within budget', async ({ page }) => {
    await signInAs(page, 'perf');
    // Warm the dev-server module graph, then measure a real dashboard load.
    await expect(page.getByRole('table', { name: 'Client performance' }).getByRole('row').nth(1)).toBeVisible();

    const elapsed = await timePortfolio(page, () => page.reload());
    console.log(`[perf] Overview with ${perfClientCount} clients rendered in ${elapsed} ms (budget ${RENDER_BUDGET_MS} ms)`);

    expect(elapsed).toBeLessThan(RENDER_BUDGET_MS);
    // Every client in the large workspace is on the page, not a truncated first page.
    expect(await portfolioClientNames(page)).toHaveLength(perfClientCount);
    await expect(page.getByText(`Last 30 days across ${perfClientCount} clients.`)).toBeVisible();

    // The wider 90-day window aggregates three times the stored history.
    const rangeStart = Date.now();
    await page.getByRole('group', { name: 'Date range' }).getByRole('button', { name: '90D' }).click();
    await expect(page.getByText(`Last 90 days across ${perfClientCount} clients.`)).toBeVisible({
      timeout: RENDER_BUDGET_MS + 20_000,
    });
    const rangeElapsed = Date.now() - rangeStart;
    console.log(`[perf] 90-day range for ${perfClientCount} clients rendered in ${rangeElapsed} ms`);
    expect(rangeElapsed).toBeLessThan(RENDER_BUDGET_MS);
  });

  test('the portfolio read behind the dashboard is served within budget', async ({ request }) => {
    const session = await login(perfAccount.email, perfAccount.password);

    const started = Date.now();
    const response = await request.post(apiUrl, {
      headers: { authorization: `Bearer ${session.accessToken}` },
      data: {
        query: `query PerfPortfolio($from: String!, $to: String!) {
          clients(limit: 500) { id name }
          clientsOverview(from: $from, to: $to) { clientId totals { spend revenue orders mer blendedCpa } }
        }`,
        variables: { from: isoDay(-89), to: isoDay(0) },
      },
      timeout: API_BUDGET_MS + 30_000,
    });
    const elapsed = Date.now() - started;
    console.log(`[perf] Portfolio GraphQL read for ${perfClientCount} clients in ${elapsed} ms (budget ${API_BUDGET_MS} ms)`);

    expect(response.ok()).toBe(true);
    const body = (await response.json()) as {
      errors?: Array<{ message: string }>;
      data?: { clientsOverview: Array<{ totals: { spend: number; mer: number | null } }> };
    };
    expect(body.errors?.map((error) => error.message).join('; ')).toBeUndefined();
    expect(body.data?.clientsOverview).toHaveLength(perfClientCount);
    // Real aggregates, so the timing is of a real read rather than an empty answer.
    expect(body.data?.clientsOverview.every((row) => row.totals.mer != null && row.totals.spend > 0)).toBe(true);
    expect(elapsed).toBeLessThan(API_BUDGET_MS);
  });

  test('a client with 90 days of data opens within budget and agrees with the API', async ({ page }) => {
    await signInAs(page, 'perf');

    const started = Date.now();
    await page.getByRole('table', { name: 'Client performance' })
      .getByRole('link', { name: 'Perf Client 01', exact: true })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Perf Client 01' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Daily performance' })).toBeVisible({
      timeout: RENDER_BUDGET_MS + 20_000,
    });
    const elapsed = Date.now() - started;
    console.log(`[perf] Client detail with 90 days of metrics rendered in ${elapsed} ms`);
    expect(elapsed).toBeLessThan(RENDER_BUDGET_MS);

    // The page's revenue tile matches the API for the same 30-day window.
    const session = await login(perfAccount.email, perfAccount.password);
    const clientId = await page.evaluate(() => window.location.pathname.split('/').pop() ?? '');
    const totals = await clientTotals(session.accessToken, { clientId, from: isoDay(-29), to: isoDay(0) });
    expect(totals.revenue).toBeGreaterThan(0);
    expect(totals.mer).toBeGreaterThan(2);
    const revenueText = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    }).format(totals.revenue);
    await expect(page.getByText(revenueText, { exact: true }).first()).toBeVisible();
  });

  test('the large dataset does not leak into the demo workspace', async ({ page }) => {
    await signInAs(page, 'admin');
    await expect(page.getByText('Last 30 days across 3 clients.')).toBeVisible();
    expect(new Set(await portfolioClientNames(page))).toEqual(
      new Set([demoClients.warning, demoClients.healthy, demoClients.attention]),
    );
    await expect(page.getByText(accounts.admin.email)).toBeVisible();
  });
});
