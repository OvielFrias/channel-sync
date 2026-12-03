import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { signInAs } from '../support/auth';
import { apiUrl, syncFixture } from '../support/env.mjs';
import { sectionByHeading } from '../support/locators';

// The fixture organization has a Meta ad account and a placeholder token, but
// nothing is sent to Meta: the Ads tab's sync uses the backend's own sample-data
// path (`syncMetaInsights(isMock: true)`), which reads the built-in fixture set
// instead of the Graph API. See scripts/seed-sync.mjs and backend/src/meta-resolvers.ts.
//
// The sample set is a fixed week in late September, so the 90-day window is used
// to see it. Re-running the sync replaces those same day rows rather than adding
// new ones, which is what the second half of the first test checks.

// A 90-day window covers the sample week whatever day the suite runs.
const ADS_URL = `/clients/${syncFixture.clientId}?tab=ads&range=90d`;

function syncStatus(page: Page) {
  return page.getByRole('status').filter({ hasText: /Imported \d+ metrics into the database\./ });
}

async function dailyTotalsSnapshot(page: Page) {
  const totals = sectionByHeading(page, 'Daily totals');
  await expect(totals.getByRole('row').nth(1)).toBeVisible();
  return {
    rows: await totals.getByRole('row').count(),
    firstRow: (await totals.getByRole('row').nth(1).innerText()).trim(),
    body: (await totals.innerText()).trim(),
  };
}

test.describe('Sync triggers', () => {
  test('syncing a client from the UI reports success and leaves the metrics unchanged on a second run', async ({ page }) => {
    const syncRequests: string[] = [];
    page.on('request', (request) => {
      if ((request.postData() ?? '').includes('mutation SyncMetaInsights')) syncRequests.push(request.postData() ?? '');
    });

    await signInAs(page, 'syncOwner');
    await page.goto(ADS_URL);

    await expect(page.getByRole('heading', { level: 1, name: syncFixture.clientName })).toBeVisible();
    const syncButton = page.getByRole('button', { name: 'Sync to metrics' });
    await expect(syncButton).toBeEnabled();

    await syncButton.click();

    // The UI reports the sync's outcome in the person's own words.
    const status = syncStatus(page);
    await expect(status).toBeVisible();
    const firstMessage = (await status.innerText()).trim();
    const firstImported = Number(firstMessage.match(/Imported (\d+)/)?.[1] ?? 0);
    expect(firstImported).toBeGreaterThan(0);
    expect(syncRequests).toHaveLength(1);

    // Reload so the tab reads what the sync wrote, then record every shown value.
    await page.reload();
    const afterFirst = await dailyTotalsSnapshot(page);

    // Run the same sync again. It replaces those observations instead of adding
    // rows, so neither the reported count nor the shown metrics change.
    await page.getByRole('button', { name: 'Sync to metrics' }).click();
    const secondStatus = syncStatus(page);
    await expect(secondStatus).toBeVisible();
    expect((await secondStatus.innerText()).trim()).toBe(firstMessage);
    expect(syncRequests).toHaveLength(2);

    await page.reload();
    const afterSecond = await dailyTotalsSnapshot(page);
    expect(afterSecond.rows).toBe(afterFirst.rows);
    expect(afterSecond.firstRow).toBe(afterFirst.firstRow);
    expect(afterSecond.body).toBe(afterFirst.body);
  });

  test('the sync writes a stable set of day rows', async ({ page, request }) => {
    await signInAs(page, 'syncOwner');
    await page.goto(ADS_URL);
    const syncButton = page.getByRole('button', { name: 'Sync to metrics' });
    const status = syncStatus(page);

    await syncButton.click();
    await expect(status).toBeVisible();
    const imported = Number((await status.innerText()).match(/Imported (\d+)/)?.[1] ?? 0);

    // The sample week is seven days of five metrics; a re-sync replaces them.
    expect(imported).toBe(35);
    const before = await countSpendRows(page, request);
    expect(before).toBe(7);

    await syncButton.click();
    await expect(status).toHaveText(new RegExp(`Imported ${imported} metrics`));
    expect(await countSpendRows(page, request)).toBe(before);
  });

  test('the sync control is only offered to administrators', async ({ page }) => {
    // The demo manager is an analyst: it can read the Ads tab of an assigned
    // client, but must not be offered the admin-only sync action.
    await signInAs(page, 'manager');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Clients', exact: true }).click();
    await page.getByRole('link', { name: 'Urban Apparel Co', exact: true }).first().click();
    await page.getByRole('tab', { name: /^Ads/ }).click();

    await expect(page.getByRole('heading', { level: 1, name: 'Urban Apparel Co' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sync to metrics' })).toHaveCount(0);
  });
});

/** Stored ad-spend day rows for the fixture's ad account, read straight from the API. */
async function countSpendRows(page: Page, request: import('@playwright/test').APIRequestContext): Promise<number> {
  const token = await page.evaluate(() => window.localStorage.getItem('accessToken'));
  const response = await request.post(apiUrl, {
    headers: { authorization: `Bearer ${token}` },
    data: {
      query: `query SpendRows($integrationId: ID!, $from: String!, $to: String!) {
        metrics(integrationId: $integrationId, metricKey: "ad_spend", granularity: "day",
          attributionKey: "none", currency: "USD",
          from: $from, to: $to, isMock: true, limit: 500) { id sourceKey }
      }`,
      variables: {
        integrationId: syncFixture.integrationId,
        from: '2000-01-01T00:00:00.000Z',
        to: '2100-01-01T00:00:00.000Z',
      },
    },
  });
  const body = (await response.json()) as { data?: { metrics: unknown[] } };
  return body.data?.metrics.length ?? -1;
}
