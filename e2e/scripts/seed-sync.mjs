// Test-only fixture for sync.spec.ts: a separate organization with one Meta ad
// account, so the demo workspace's three-client story stays untouched.
//
// The Meta connection holds a placeholder token that is never sent anywhere: the
// spec only runs the backend's own sample-data sync (`isMock: true`). Its presence
// is what makes the integration's connection status "connected", so the Ads tab
// offers the "Sync to metrics" control.
import { prisma } from '../../backend/src/prisma.js';
import { encryptSecret } from '../../backend/src/services/secret-box.js';
import { hashPassword } from '../../backend/src/auth.js';
import { syncFixture } from '../support/env.mjs';

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed e2e fixtures in production');
  const passwordHash = await hashPassword(syncFixture.password);

  const organization = await prisma.organization.upsert({
    where: { id: syncFixture.organizationId },
    create: { id: syncFixture.organizationId, name: syncFixture.organizationName },
    update: { name: syncFixture.organizationName },
  });

  const owner = await prisma.user.upsert({
    where: { email: syncFixture.email },
    create: { email: syncFixture.email, passwordHash, role: 'ADMIN' },
    update: { passwordHash, role: 'ADMIN' },
  });
  await prisma.organizationMembership.upsert({
    where: { userId_organizationId: { userId: owner.id, organizationId: organization.id } },
    create: { userId: owner.id, organizationId: organization.id, role: 'OWNER' },
    update: { role: 'OWNER' },
  });

  await prisma.client.upsert({
    where: { id: syncFixture.clientId },
    create: {
      id: syncFixture.clientId,
      name: syncFixture.clientName,
      reportingTimezone: 'UTC',
      organizationId: organization.id,
    },
    update: { name: syncFixture.clientName, reportingTimezone: 'UTC', organizationId: organization.id },
  });

  await prisma.integration.upsert({
    where: { platform_sourceAccountId: { platform: 'meta_ads', sourceAccountId: syncFixture.sourceAccountId } },
    create: {
      id: syncFixture.integrationId,
      clientId: syncFixture.clientId,
      platform: 'meta_ads',
      sourceAccountId: syncFixture.sourceAccountId,
      sourceTimezone: 'UTC',
      currency: 'USD',
    },
    update: { clientId: syncFixture.clientId, enabled: true, currency: 'USD' },
  });

  await prisma.metaConnection.upsert({
    where: { organizationId: organization.id },
    create: {
      organizationId: organization.id,
      encryptedAccessToken: encryptSecret('placeholder-token-never-sent'),
      name: 'E2E system user',
      expiresAt: null,
    },
    update: { name: 'E2E system user', expiresAt: null },
  });

  // A sync run starts from a known state; a developer reusing the database may
  // have clicked sync already.
  await prisma.metric.deleteMany({ where: { integrationId: syncFixture.integrationId } });

  console.log(`[e2e] Sync fixture: "${syncFixture.clientName}" in "${organization.name}" (${syncFixture.email})`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
