import { expect, test } from '../support/fixtures';
import { accounts, demoClients } from '../support/env.mjs';
import {
  dismissTutorialIfPresent,
  loginForm,
  openNav,
  portfolioClientNames,
  readSession,
  signIn,
  signOut,
  submitLogin,
  writeAccessToken,
} from '../support/auth';

test.describe('Authentication', () => {
  test('signs in with a demo account and shows the portfolio', async ({ page }) => {
    await signIn(page);

    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    await expect(page.getByText('Last 30 days across 3 clients.')).toBeVisible();
    expect(await portfolioClientNames(page)).toHaveLength(3);
    // The signed-in identity is shown in the sidebar.
    await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByText(accounts.admin.email)).toBeVisible();
  });

  test('keeps the session across a full page reload', async ({ page }) => {
    await signIn(page);
    const before = await readSession(page);
    expect(before.accessToken).toBeTruthy();
    expect(before.refreshToken).toBeTruthy();

    await page.reload();

    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    await expect(page).not.toHaveURL(/\/login/);
    // A reload reuses the stored pair; it never silently signs the user out.
    expect(await readSession(page)).toEqual(before);
  });

  test('logs out back to the login screen and forgets the tokens', async ({ page }) => {
    await signIn(page);
    await dismissTutorialIfPresent(page);

    await signOut(page);

    const after = await readSession(page);
    expect(after.accessToken).toBeNull();
    expect(after.refreshToken).toBeNull();

    // A protected route stays behind the login screen after signing out.
    await page.goto('/alerts');
    await expect(page).toHaveURL(/\/login\?next=%2Falerts$/);
    await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
  });

  test('shows an error for a bad password and stays on the login screen', async ({ page }) => {
    await submitLogin(page, accounts.admin.email, 'not-the-password');

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/invalid credentials/i);
    await expect(page).toHaveURL(/\/login/);
    expect((await readSession(page)).accessToken).toBeNull();
    // The form keeps the address so the person can correct the password.
    await expect(loginForm(page).email).toHaveValue(accounts.admin.email);
  });

  test('refreshes the session when the access token has expired', async ({ page }) => {
    await signIn(page);
    const initial = await readSession(page);
    expect(initial.refreshToken).toBeTruthy();

    const refreshCalls: string[] = [];
    page.on('request', (request) => {
      if ((request.postData() ?? '').includes('mutation Refresh')) refreshCalls.push(request.postData() ?? '');
    });

    // Drop the short-lived access token but keep the refresh token: exactly what
    // happens when the 15-minute JWT expires while the tab stays open, and the
    // person then reopens or reloads the app.
    await writeAccessToken(page, null);
    await page.reload();

    // The signed-in shell comes back without asking for the password, because the
    // stored refresh token was rotated into a new pair (frontend/src/lib/session.ts).
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect.poll(async () => (await readSession(page)).accessToken ?? '').not.toBe('');
    expect(refreshCalls.length).toBeGreaterThan(0);

    const after = await readSession(page);
    expect(after.accessToken).not.toBe(initial.accessToken);
    // Rotation replaces the refresh token as well.
    expect(after.refreshToken).toBeTruthy();
    expect(after.refreshToken).not.toBe(initial.refreshToken);

    // The new pair really works for later requests: navigating still loads data.
    await openNav(page, 'Alerts');
    await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Active alerts' })).toBeVisible();
    expect((await readSession(page)).refreshToken).toBe(after.refreshToken);
  });

  test('an unusable session brings the person back to the login screen', async ({ page }) => {
    await signIn(page);
    expect((await readSession(page)).accessToken).toBeTruthy();

    await page.evaluate(() => {
      window.localStorage.setItem('accessToken', 'not-a-jwt');
      window.localStorage.setItem('refreshToken', 'not-a-refresh-token');
    });

    await page.goto('/clients');

    await expect(page).toHaveURL(/\/login\?next=%2Fclients$/);
    await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
    expect((await readSession(page)).refreshToken).toBeNull();
  });

  test('a signed-in person visiting /login is sent back into the app', async ({ page }) => {
    await signIn(page);

    await page.goto('/login');

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    expect(await portfolioClientNames(page)).toContain(demoClients.attention);
  });
});
