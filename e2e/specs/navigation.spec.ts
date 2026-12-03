import { expect, test } from '../support/fixtures';
import { accounts, demoClients } from '../support/env.mjs';
import { dismissTutorialIfPresent, openNav, signIn } from '../support/auth';
import { clientAlertGroup } from '../support/locators';

test.describe('Navigation', () => {
  test('portfolio → client → alerts → settings, each with its expected heading', async ({ page }) => {
    await signIn(page);
    await dismissTutorialIfPresent(page);

    // 1. Portfolio overview: portfolio totals and the ranked client table.
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    await expect(page.getByText('Ad spend', { exact: true })).toBeVisible();
    await expect(page.getByText('MER (blended ROAS)', { exact: true })).toBeVisible();

    // 2. Client detail, opened from the overview table by the client's name.
    await page.getByRole('table', { name: 'Client performance' })
      .getByRole('link', { name: demoClients.healthy, exact: true })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: demoClients.healthy })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Daily performance' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Channel breakdown' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute('data-state', 'active');

    // 3. Alerts, from the main navigation.
    await openNav(page, 'Alerts');
    await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Active alerts' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Rules' })).toBeVisible();

    // 4. Settings, from the sidebar gear.
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();

    // A settings section change keeps the sidebar's settings nav.
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Members' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();

    // And back to the portfolio through the wordmark.
    await page.getByRole('link', { name: 'ChannelSync' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  });

  test('the client page keeps its tab in the URL and restores it on reload', async ({ page }) => {
    await signIn(page);
    await openNav(page, 'Clients');
    await expect(page.getByRole('heading', { level: 1, name: 'Clients' })).toBeVisible();
    await page.getByRole('link', { name: demoClients.warning, exact: true }).first().click();

    await page.getByRole('tab', { name: /^Ads/ }).click();
    await expect(page).toHaveURL(/\?tab=ads$/);
    await expect(page.getByRole('heading', { name: 'Daily totals' })).toBeVisible();

    // A reload restores the same tab.
    await page.reload();
    await expect(page.getByRole('tab', { name: /^Ads/ })).toHaveAttribute('data-state', 'active');

    // Back to the overview tab, which the URL represents by its absence.
    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    await expect(page).toHaveURL(/\/clients\/[^?]+$/);
    await expect(page.getByRole('heading', { name: 'Daily performance' })).toBeVisible();
  });

  test('the date range control changes the portfolio window and survives a reload', async ({ page }) => {
    await signIn(page);
    await expect(page.getByText('Last 30 days across 3 clients.')).toBeVisible();

    await page.getByRole('group', { name: 'Date range' }).getByRole('button', { name: '90D' }).click();
    await expect(page.getByText('Last 90 days across 3 clients.')).toBeVisible();
    await expect(page).toHaveURL(/\?range=90d$/);

    await page.reload();
    await expect(page.getByText('Last 90 days across 3 clients.')).toBeVisible();
    await expect(page.getByRole('button', { name: '90D' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the overview investigation queue links through to alerts and to a client', async ({ page }) => {
    await signIn(page);

    await page.getByRole('link', { name: 'View alerts' }).click();
    await expect(page).toHaveURL(/\/alerts/);
    await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();

    // Opening the client an alert is about keeps the client's own page.
    await clientAlertGroup(page, demoClients.attention)
      .getByRole('link', { name: demoClients.attention, exact: true })
      .first()
      .click();
    await expect(page.getByRole('heading', { level: 1, name: demoClients.attention })).toBeVisible();
  });

  test('browser back and forward move between the pages visited', async ({ page }) => {
    await signIn(page);
    await openNav(page, 'Trends');
    await expect(page.getByRole('heading', { level: 1, name: 'Trends' })).toBeVisible();

    await openNav(page, 'Alerts');
    await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();

    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'Trends' })).toBeVisible();

    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();

    await page.goForward();
    await expect(page.getByRole('heading', { level: 1, name: 'Trends' })).toBeVisible();
  });

  test('the signed-in account is named in the sidebar', async ({ page }) => {
    await signIn(page);
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar.getByText(accounts.admin.email)).toBeVisible();
    await expect(sidebar.getByText('Administrator')).toBeVisible();
  });
});
