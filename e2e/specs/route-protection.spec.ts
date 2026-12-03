import { expect, test } from '../support/fixtures';
import { accounts, apiUrl, demoClients, managerClientNames } from '../support/env.mjs';
import { portfolioClientNames, signIn, signInAs, signOut, submitLogin } from '../support/auth';

test.describe('Route protection', () => {
  test('a signed-out visitor is sent to the login screen and back again', async ({ page }) => {
    const protectedPaths = ['/', '/clients', '/trends', '/alerts', '/settings/connections', '/developer'];
    for (const path of protectedPaths) {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(path)}$`));
      await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
    }

    // The query string travels with the return path, so the person resumes exactly
    // where they were headed.
    await page.goto('/alerts?range=90d');
    await expect(page).toHaveURL(/\/login\?next=%2Falerts%3Frange%3D90d$/);
    await submitLogin(page, accounts.admin.email, accounts.admin.password);
    await expect(page).toHaveURL(/\/alerts\?range=90d$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
  });

  test('a client page the analyst cannot see shows a not-found state', async ({ page }) => {
    await signInAs(page, 'manager');

    await page.goto('/clients');
    await expect(page.getByRole('link', { name: demoClients.healthy, exact: true })).toBeVisible();
    // Keto Snacks Direct belongs to the demo organization but is not assigned to the manager.
    await expect(page.getByRole('link', { name: demoClients.attention, exact: true })).toHaveCount(0);

    // Guessing the URL does not help: the page reports the client as unavailable.
    await page.goto('/clients/keto-snacks-direct-by-guess');
    await expect(page.getByText('Client not found')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to Clients' })).toBeVisible();
  });

  test('the limited analyst sees only assigned clients and no admin-only screens', async ({ page }) => {
    await signInAs(page, 'manager');

    // The portfolio lists exactly the two assigned clients.
    expect(new Set(await portfolioClientNames(page))).toEqual(new Set(managerClientNames));
    await expect(page.getByText('Last 30 days across 2 clients.')).toBeVisible();

    // The admin-only Developer entry is absent from the sidebar.
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar.getByRole('link', { name: 'Developer', exact: true })).toHaveCount(0);

    // Settings → Meta app is a platform-admin page: a manager is sent to the
    // settings fallback (Presentation) instead of being shown the form.
    await page.goto('/settings/meta');
    await expect(page.getByRole('heading', { level: 1, name: 'Presentation' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Meta app' })).toHaveCount(0);

    // Members is owner/admin-of-organization only, so an analyst gets the fallback too.
    await page.goto('/settings/members');
    await expect(page.getByRole('heading', { level: 1, name: 'Presentation' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toHaveCount(0);

    // The API refuses the admin-only directory for the same account, so the hiding
    // above is not merely cosmetic.
    const refusal = await page.evaluate(async (url) => {
      const token = window.localStorage.getItem('accessToken');
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: 'query Users { users { id email } }' }),
      });
      return response.json();
    }, apiUrl);
    expect(refusal.errors?.[0]?.extensions?.code).toBe('FORBIDDEN');
  });

  test('an owner sees the whole portfolio and every admin-only page', async ({ page }) => {
    await signIn(page);

    expect(new Set(await portfolioClientNames(page))).toEqual(
      new Set([demoClients.warning, demoClients.healthy, demoClients.attention]),
    );
    await expect(page.getByText('Last 30 days across 3 clients.')).toBeVisible();

    await page.goto('/settings/meta');
    await expect(page.getByRole('heading', { level: 1, name: 'Meta app' })).toBeVisible();

    await page.goto('/settings/members');
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();

    await page.goto('/developer');
    await expect(page.getByRole('heading', { level: 1, name: 'Developer' })).toBeVisible();
  });

  test('after signing out every protected route lands back on login', async ({ page }) => {
    await signIn(page);
    await signOut(page);

    for (const path of ['/clients', '/trends', '/alerts', '/settings']) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login\?next=/);
      await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
    }
  });
});
