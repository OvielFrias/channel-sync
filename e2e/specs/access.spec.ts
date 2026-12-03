import { expect, test } from '../support/fixtures';
import { accounts, demoClients, managerClientNames } from '../support/env.mjs';
import { portfolioClientNames, signIn, signInAs, signOut } from '../support/auth';
import { graphql, login } from '../support/api';

// The "restrict an analyst to two clients" acceptance task, run through the
// admin screens: grant the manager access to a third client, confirm the
// manager sees it, then revoke it and confirm the analyst is back to two.
// The demo seed deliberately starts with the manager on two of the three
// clients, so this spec leaves the workspace exactly as it found it.

const analyst = accounts.manager;

/** Teardown only: undo a grant through the API if the UI flow did not finish. */
async function revokeViaApi(clientName: string, userEmail: string): Promise<void> {
  const admin = await login(accounts.admin.email, accounts.admin.password);
  const ids = await graphql<{ clients: Array<{ id: string; name: string }>; users: Array<{ id: string; email: string }> }>(
    `query AccessDirectory { clients(limit: 500) { id name } users { id email } }`,
    {},
    admin.accessToken,
  );
  const clientId = ids.data?.clients.find((client) => client.name === clientName)?.id;
  const userId = ids.data?.users.find((user) => user.email === userEmail)?.id;
  if (!clientId || !userId) return;
  await graphql(
    `mutation Revoke($clientId: ID!, $userId: ID!, $assigned: Boolean!) {
      setClientMembership(clientId: $clientId, userId: $userId, assigned: $assigned)
    }`,
    { clientId, userId, assigned: false },
    admin.accessToken,
  );
}

test.describe('Client access', () => {
  test('an administrator can grant and revoke one client for an analyst', async ({ page }) => {
    test.slow();
    let granted = false;
    try {
      await signIn(page);

      // The admin's portfolio is the whole workspace.
      expect(new Set(await portfolioClientNames(page))).toEqual(
        new Set([demoClients.warning, demoClients.healthy, demoClients.attention]),
      );

      // Grant the manager the client it was not assigned.
      await page.goto('/developer/access');
      await expect(page.getByRole('heading', { level: 1, name: 'Developer' })).toBeVisible();
      await page.getByLabel('User', { exact: true }).selectOption({ label: analyst.email });
      await page.getByLabel('Client', { exact: true }).selectOption({ label: demoClients.attention });
      granted = true;
      await page.getByRole('button', { name: 'Grant access' }).click();
      await expect(page.getByRole('status').filter({ hasText: `Granted access for ${analyst.email}.` })).toBeVisible();

      // The manager now sees all three clients, including the newly granted one.
      await signOut(page);
      await signInAs(page, 'manager');
      expect(new Set(await portfolioClientNames(page))).toEqual(
        new Set([...managerClientNames, demoClients.attention]),
      );
      await page.goto('/clients');
      await page.getByRole('link', { name: demoClients.attention, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: demoClients.attention })).toBeVisible();

      // Revoke it again from the admin screens.
      await signOut(page);
      await signIn(page);
      await page.goto('/developer/access');
      await page.getByLabel('User', { exact: true }).selectOption({ label: analyst.email });
      await page.getByLabel('Client', { exact: true }).selectOption({ label: demoClients.attention });
      await page.getByRole('button', { name: 'Revoke access' }).click();
      await expect(page.getByRole('status').filter({ hasText: `Revoked access for ${analyst.email}.` })).toBeVisible();
      granted = false;

      // The manager is back to two clients, and the revoked client is unreachable.
      await signOut(page);
      await signInAs(page, 'manager');
      expect(new Set(await portfolioClientNames(page))).toEqual(new Set(managerClientNames));
      await page.goto('/clients');
      await expect(page.getByRole('link', { name: demoClients.attention, exact: true })).toHaveCount(0);
    } finally {
      // Leave the demo workspace as the seed made it, even when the flow above failed.
      if (granted) await revokeViaApi(demoClients.attention, analyst.email);
    }
  });

  test('a manager cannot change client access, only read their own', async ({ page }) => {
    await signInAs(page, 'manager');
    // The Access & roles directory is an admin-only query, so the page reports
    // that the directory could not be loaded rather than showing controls.
    await page.goto('/developer/access');
    await expect(page.getByText(/only administrators can change memberships/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Grant access' })).toBeDisabled();
  });
});
