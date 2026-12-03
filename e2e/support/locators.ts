import { expect, type Locator, type Page } from '@playwright/test';

/**
 * A page section by the heading it shows. The app's sections are `<section>`
 * elements titled by an `<h2>`, without a landmark name, so this reaches them by
 * their visible heading rather than by any class or test attribute.
 */
export function sectionByHeading(page: Page, heading: string): Locator {
  return page.locator('section').filter({ has: page.getByRole('heading', { name: heading, exact: true }) });
}

/** The alerts feed's per-client block, found by the client name link it contains. */
export function clientAlertGroup(page: Page, clientName: string): Locator {
  return page
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: clientName, exact: true }) })
    .first();
}

/** Asserts the alerts page has loaded its feed. */
export async function expectAlertsFeed(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Active alerts' })).toBeVisible();
}
