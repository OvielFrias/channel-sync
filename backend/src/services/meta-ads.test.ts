import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { ApolloServer } from '@apollo/server';

// Own database file: node --test runs each test file in its own process.
const folder = process.env.CHANNELSYNC_TEST_DIR; if (!folder) throw new Error('Use npm test for an isolated database');
process.env.DATABASE_URL = 'file:' + path.join(folder, 'meta-ads.db').replaceAll('\\', '/');
process.env.JWT_SECRET = 'test-only-secret-not-for-production';
const sql = createClient({ url: process.env.DATABASE_URL, intMode: 'bigint' });
for (const migration of (await readdir('prisma/migrations')).filter(name => /^\d/.test(name)).sort()) {
  await sql.executeMultiple(await readFile(`prisma/migrations/${migration}/migration.sql`, 'utf8'));
}
sql.close();

const { prisma } = await import('../prisma.js');
const { resolvers } = await import('../resolvers.js');
const { typeDefs } = await import('../schema.js');

// The fixture query is scoped to viewers with at least one visible Meta account.
await prisma.user.create({ data: { id: 'test-user', email: 'test-user@example.test', passwordHash: 'x' } });
await prisma.organization.create({ data: { id: 'org-test', name: 'Test' } });
await prisma.organizationMembership.create({ data: { userId: 'test-user', organizationId: 'org-test', role: 'OWNER' } });
await prisma.client.create({ data: { id: 'client-test', organizationId: 'org-test', name: 'Test', reportingTimezone: 'UTC' } });
await prisma.integration.create({ data: {
  id: 'meta-test', clientId: 'client-test', platform: 'meta_ads',
  sourceAccountId: 'act_test', sourceTimezone: 'UTC',
} });
after(async () => { await prisma.$disconnect(); });

const insightsQuery = `
  query MetaAdsInsights {
    metaAdsInsights {
      date
      spend
      impressions
      clicks
      conversions
      conversionValue
      roas
      cpa
      isMock
    }
  }
`;

test('metaAdsInsights returns mock metrics through the authenticated GraphQL query', async (t) => {
  const server = new ApolloServer({ typeDefs, resolvers });
  await server.start();
  t.after(() => server.stop());

  const response = await server.executeOperation(
    { query: insightsQuery },
    { contextValue: { userId: 'test-user' } },
  );

  assert.equal(response.body.kind, 'single');
  if (response.body.kind !== 'single') throw new Error('Expected a single GraphQL response');
  assert.equal(response.body.singleResult.errors, undefined);

  const insights = response.body.singleResult.data?.metaAdsInsights as Array<{
    spend: number;
    conversions: number;
    conversionValue: number;
    roas: number;
    cpa: number;
    isMock: boolean;
  }>;
  assert.equal(insights.length, 7);
  for (const insight of insights) {
    assert.equal(insight.isMock, true);
    assert.equal(insight.roas, insight.conversionValue / insight.spend);
    assert.equal(insight.cpa, insight.spend / insight.conversions);
  }
});

test('metaAdsInsights rejects unauthenticated requests', async (t) => {
  const server = new ApolloServer({ typeDefs, resolvers });
  await server.start();
  t.after(() => server.stop());

  const response = await server.executeOperation(
    { query: insightsQuery },
    { contextValue: { userId: null } },
  );

  assert.equal(response.body.kind, 'single');
  if (response.body.kind !== 'single') throw new Error('Expected a single GraphQL response');
  assert.equal(response.body.singleResult.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
});
