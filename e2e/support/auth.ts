import { expect, type Page } from '@playwright/test';
import { accounts } from './env.mjs';
import { credentialsFor, type Role } from './fixtures';

export function loginForm(page: Page) {
  return {
    email: page.getByLabel('Email address'),
    password: page.getByLabel('Password', { exact: true }),
    submit: page.getByRole('button', { name: 'Sign in to workspace' }),
  };
}

/** Fills and submits the login form. Asserts nothing about where it lands. */
export async function submitLogin(page: Page, email: string, password: string): Promise<void> {
  // Going through /login by URL would drop a ?next= the app already added.
  if (!/\/login(\?|$)/.test(new URL(page.url()).pathname + new URL(page.url()).search)) {
    await page.goto('/login');
  }
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
  const form = loginForm(page);
  await form.email.fill(email);
  await form.password.fill(password);
  await form.submit.click();
}

/** Signs in through the real login form and waits for the workspace. */
export async function signInAs(page: Page, role: Role): Promise<void> {
  const credentials = credentialsFor(role);
  await submitLogin(page, credentials.email, credentials.password);
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
}

/** The admin demo account; the common case. */
export async function signIn(page: Page): Promise<void> {
  await signInAs(page, 'admin');
  await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByText(accounts.admin.email)).toBeVisible();
}

/** Signs out from the desktop sidebar, then confirms the login screen. */
export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
}

/** The portfolio table on the overview page. */
export function portfolioTable(page: Page) {
  return page.getByRole('table', { name: 'Client performance' });
}

/** Names in the overview table, in the order the page ranks them (most urgent first). */
export async function portfolioClientNames(page: Page): Promise<string[]> {
  const table = portfolioTable(page);
  await expect(table).toBeVisible();
  return table
    .getByRole('row')
    .locator('a')
    .evaluateAll((links) =>
      links.map((link) => link.textContent?.trim() ?? '').filter((text) => text.length > 0),
    );
}

/** Dismisses the first-run tutorial card so it never overlaps a click target. */
export async function dismissTutorialIfPresent(page: Page): Promise<void> {
  const dismiss = page.getByRole('button', { name: 'Dismiss getting started' });
  if (await dismiss.isVisible().catch(() => false)) {
    await dismiss.click();
    await expect(page.getByRole('complementary', { name: 'Get Started Tutorial' })).toHaveCount(0);
  }
}

/** The stored session tokens, the app's documented refresh contract (README, "GraphQL session behavior"). */
export async function readSession(page: Page): Promise<{ accessToken: string | null; refreshToken: string | null }> {
  return page.evaluate(() => ({
    accessToken: window.localStorage.getItem('accessToken'),
    refreshToken: window.localStorage.getItem('refreshToken'),
  }));
}

export async function writeAccessToken(page: Page, value: string | null): Promise<void> {
  await page.evaluate((token) => {
    if (token === null) window.localStorage.removeItem('accessToken');
    else window.localStorage.setItem('accessToken', token);
  }, value);
}

/**
 * Navigates within the app the way the sidebar does. Alert links carry their
 * count in the accessible name ("Alerts 2"), so the match is a prefix.
 */
export async function openNav(page: Page, name: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: new RegExp(`^${name}(\\s|$)`) })
    .click();
}
