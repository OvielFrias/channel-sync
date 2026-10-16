import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApolloServer } from '@apollo/server';
import { resolvers } from '../resolvers.js';
import { typeDefs } from '../schema.js';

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
