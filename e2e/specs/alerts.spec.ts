import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { demoClients } from '../support/env.mjs';
import { openNav, signIn } from '../support/auth';
import { clientAlertGroup, expectAlertsFeed } from '../support/locators';

// The demo seed's Keto Snacks Direct is deliberately under the agency defaults:
// MER ~1.7x against a 2.0x floor, and blended CPA ~$44.6 against the $35 ceiling.
// Move Fwd Brand A carries a MER drop warning. Those are data facts; the spec only
// asserts that a crossing reaches the alerts screen as readable text.

function rulesPanel(page: Page) {
  return page.getByRole('complementary').filter({ has: page.getByRole('heading', { name: 'Rules' }) });
}

test.describe('Alerts', () => {
  test('a ROAS (MER) floor crossing is visible and readable on the alerts view', async ({ page }) => {
    await signIn(page);
    await openNav(page, 'Alerts');
    await expectAlertsFeed(page);

    // Grouped under the client, the breach is named and quantified.
    const block = clientAlertGroup(page, demoClients.attention);
    await expect(block).toBeVisible();
    await expect(block.getByText('MER below floor', { exact: true })).toBeVisible();

    // The sentence stands on its own: a number, a unit and the threshold crossed.
    const message = block.getByText(/vs 2\.0x floor/);
    await expect(message).toHaveText(/^\d\.\d{2}x vs 2\.0x floor$/);
  });

  test('a CPA ceiling crossing is visible with the distance over the ceiling', async ({ page }) => {
    await signIn(page);
    await page.goto('/alerts');
    await expectAlertsFeed(page);

    const block = clientAlertGroup(page, demoClients.attention);
    await expect(block.getByText('CPA above ceiling', { exact: true })).toBeVisible();
    await expect(block.getByText(/\$\d+\.\d{2} vs \$35 ceiling/)).toBeVisible();
  });

  test('the rules summary names the breaching clients and matches the status table', async ({ page }) => {
    await signIn(page);
    await page.goto('/alerts');
    await expectAlertsFeed(page);

    const rules = rulesPanel(page);
    // MER floor and CPA ceiling both point at the attention client; the MER drop
    // warning points at the warning client.
    await expect(rules.getByText('Breaching now: Keto Snacks Direct', { exact: true })).toHaveCount(2);
    await expect(rules.getByText('Breaching now: Move Fwd Brand A', { exact: true })).toHaveCount(1);

    // The status table agrees with the feed: the attention client is marked, and
    // shows a per-unit distance over the CPA ceiling.
    const row = page
      .getByRole('table', { name: 'Client rule status' })
      .getByRole('row')
      .filter({ hasText: demoClients.attention });
    await expect(row.getByText('Needs attention')).toBeVisible();
    await expect(row.getByText(/^\d\.\d{2}x$/)).toBeVisible();
    await expect(row.getByText(/\+\$[\d.]+ over/)).toBeVisible();

    // A client inside the thresholds has no alert block.
    await expect(clientAlertGroup(page, demoClients.healthy)).toHaveCount(0);
  });

  test('a ROAS drop warning is reported against the previous period', async ({ page }) => {
    await signIn(page);
    await page.goto('/alerts');
    await expectAlertsFeed(page);

    const block = clientAlertGroup(page, demoClients.warning);
    await expect(block.getByText('MER dropped', { exact: true })).toBeVisible();
    await expect(block.getByText(/Down \d+% vs previous period/)).toBeVisible();
  });

  test('the alert links through to the client and repeats the reason there', async ({ page }) => {
    await signIn(page);
    await page.goto('/alerts');
    await expectAlertsFeed(page);

    await clientAlertGroup(page, demoClients.attention)
      .getByRole('link', { name: demoClients.attention, exact: true })
      .first()
      .click();

    await expect(page.getByRole('heading', { level: 1, name: demoClients.attention })).toBeVisible();
    await expect(page.getByText(/MER \d\.\dx is below the 2\.0x floor/)).toBeVisible();
    await expect(page.getByText(/Blended CPA \$[\d.]+ is above your \$35 ceiling/)).toBeVisible();
  });

  test('the range selector re-evaluates the alerts for the chosen window', async ({ page }) => {
    await signIn(page);
    await page.goto('/alerts');
    await expect(page.getByText(/alerts from the last 30 days/)).toBeVisible();

    await page.getByRole('group', { name: 'Date range' }).getByRole('button', { name: '7D' }).click();

    await expect(page).toHaveURL(/\?range=7d$/);
    await expect(page.getByText(/alerts from the last 7 days/)).toBeVisible();
    // The demo story holds for the shorter window too.
    await expect(
      clientAlertGroup(page, demoClients.attention).getByText('MER below floor', { exact: true }),
    ).toBeVisible();
  });
});
