import { prisma } from '../prisma.js';
import { hashPassword } from '../auth.js';
import { importMetrics } from './metric-import.js';
import { metaDailyBatch, type MetaDailyInput } from './meta-metric-mapping.js';
import { shopifyOrderBatch } from './shopify-metric-mapping.js';

export async function seedDemoEnvironment() {
  const demoOrganizationId = 'org-channelsync-demo';
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true') throw new Error('Demo seeding is disabled');
  // Never reset a real tenant's account to a public demo password or grant its
  // identity new demo authority. This check precedes all seeding writes.
  const identities = await prisma.user.findMany({
    where: { email: { in: ['admin@example.com', 'user@example.com'] } },
    select: { organizationMemberships: { select: { organizationId: true } },
      memberships: { select: { client: { select: { organizationId: true } } } } },
  });
  if (identities.some(user => !user.organizationMemberships.some(member => member.organizationId === demoOrganizationId)
    || user.organizationMemberships.some(member => member.organizationId !== demoOrganizationId)
    || user.memberships.some(member => member.client.organizationId !== demoOrganizationId))) {
    throw new Error('Demo identities belong to another organization; use a separate demo database');
  }
  // 1. Ensure admin user exists with known credentials: admin@example.com / admin1234
  const adminPasswordHash = await hashPassword('admin1234');
  let adminUser = await prisma.user.findUnique({ where: { email: 'admin@example.com' } });
  if (!adminUser) {
    adminUser = await prisma.user.create({
      data: { email: 'admin@example.com', passwordHash: adminPasswordHash, role: 'ADMIN' },
    });
  } else {
    adminUser = await prisma.user.update({
      where: { id: adminUser.id },
      data: { passwordHash: adminPasswordHash, role: 'ADMIN' },
    });
  }

  // 2. Ensure standard demo user exists: user@example.com / user1234
  const userPasswordHash = await hashPassword('user1234');
  let regularUser = await prisma.user.findUnique({ where: { email: 'user@example.com' } });
  if (!regularUser) {
    regularUser = await prisma.user.create({
      data: { email: 'user@example.com', passwordHash: userPasswordHash, role: 'USER' },
    });
  }

  const organization = await prisma.organization.upsert({
    where: { id: demoOrganizationId }, create: { id: demoOrganizationId, name: 'ChannelSync Demo' }, update: {},
  });
  for (const [userId, role] of [[adminUser.id, 'OWNER'], [regularUser.id, 'ANALYST']] as const) {
    await prisma.organizationMembership.upsert({
      where: { userId_organizationId: { userId, organizationId: organization.id } },
      create: { userId, organizationId: organization.id, role }, update: { role },
    });
  }

  // 3. Demo clients matching project proposal and reference prototype
  const clientConfigs = [
    { name: 'Move Fwd Brand A', timezone: 'UTC' },
    { name: 'Urban Apparel Co', timezone: 'UTC' },
    { name: 'Keto Snacks Direct', timezone: 'UTC' },
  ];

  const clients: Array<{ id: string; name: string }> = [];
  for (const cfg of clientConfigs) {
    let client = await prisma.client.findFirst({ where: { name: cfg.name, organizationId: organization.id } });
    if (!client) {
      client = await prisma.client.create({
        data: { name: cfg.name, reportingTimezone: cfg.timezone, organizationId: organization.id },
      });
    }
    clients.push(client);
  }

  // 4. Assign membership for regular user to Brand A and Urban Apparel Co
  for (const client of clients.slice(0, 2)) {
    await prisma.clientMembership.upsert({
      where: { userId_clientId: { userId: regularUser.id, clientId: client.id } },
      create: { userId: regularUser.id, clientId: client.id },
      update: {},
    });
  }

  // 5. Integrations for each client
  const integrationsConfig = [
    {
      clientIndex: 0,
      shopifyShop: 'move-fwd-brand-a.myshopify.com',
      metaAccount: 'act_1092837465',
      dailySpendBase: 440,
      dailyRevBase: 1500,
    },
    {
      clientIndex: 1,
      shopifyShop: 'urban-apparel.myshopify.com',
      metaAccount: 'act_9928172635',
      dailySpendBase: 360,
      dailyRevBase: 1250,
    },
    {
      clientIndex: 2,
      shopifyShop: 'keto-snacks.myshopify.com',
      metaAccount: 'act_4472819203',
      dailySpendBase: 650,
      dailyRevBase: 1100, // Lower ROAS (~1.7x), triggers action needed
    },
  ];

  const now = new Date();
  for (const cfg of integrationsConfig) {
    const client = clients[cfg.clientIndex];

    // Shopify integration
    let shopifyInt = await prisma.integration.findFirst({
      where: { platform: 'shopify', sourceAccountId: cfg.shopifyShop },
    });
    if (!shopifyInt) {
      shopifyInt = await prisma.integration.create({
        data: {
          clientId: client.id,
          platform: 'shopify',
          sourceAccountId: cfg.shopifyShop,
          sourceTimezone: 'UTC',
          enabled: true,
        },
      });
    }

    if (shopifyInt.clientId !== client.id) throw new Error('Demo Shopify account belongs to another client');

    // Meta Ads integration
    let metaInt = await prisma.integration.findFirst({
      where: { platform: 'meta_ads', sourceAccountId: cfg.metaAccount },
    });
    if (!metaInt) {
      metaInt = await prisma.integration.create({
        data: {
          clientId: client.id,
          platform: 'meta_ads',
          sourceAccountId: cfg.metaAccount,
          sourceTimezone: 'UTC',
          enabled: true,
        },
      });
    }

    if (metaInt.clientId !== client.id) throw new Error('Demo Meta account belongs to another client');

    // 6. Generate 14 days of realistic historical metrics
    const metaDays: MetaDailyInput[] = [];
    const shopifyOrdersList: Array<{
      id: string;
      name: string;
      createdAt: string;
      financialStatus: string;
      totalPrice: string;
      totalDiscounts: string;
      currency: string;
    }> = [];

    for (let i = 13; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
      const dateStr = d.toISOString().slice(0, 10);
      const nextD = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i + 1));
      const periodStart = `${dateStr}T00:00:00Z`;
      const periodEnd = `${nextD.toISOString().slice(0, 10)}T00:00:00Z`;

      // Fluctuation factor
      const factor = 0.85 + ((i * 17) % 30) / 100;
      const spend = (cfg.dailySpendBase * factor).toFixed(2);
      const impressions = Math.round(spend ? Number(spend) * 44 : 10000);
      const clicks = Math.round(impressions * 0.028);
      const conversions = (clicks * 0.045).toFixed(6);
      const conversionValue = (cfg.dailyRevBase * factor * 0.9).toFixed(2);

      metaDays.push({
        date: dateStr,
        periodStart,
        periodEnd,
        spend,
        impressions: String(impressions),
        clicks: String(clicks),
        conversions,
        conversionValue,
      });

      // 3 orders per day for Shopify
      for (let orderNum = 1; orderNum <= 3; orderNum++) {
        const orderId = `${cfg.clientIndex + 1}${14 - i}${orderNum}`;
        const orderAmount = ((cfg.dailyRevBase * factor) / 3).toFixed(2);
        const hour = 8 + orderNum * 4;
        shopifyOrdersList.push({
          id: `gid://shopify/Order/${orderId}`,
          name: `#${orderId}`,
          createdAt: `${dateStr}T${String(hour).padStart(2, '0')}:30:00Z`,
          financialStatus: 'PAID',
          totalPrice: orderAmount,
          totalDiscounts: '5.00',
          currency: 'USD',
        });
      }
    }

    // Import Meta metrics (both isMock: false and isMock: true so queries find them)
    for (const isMock of [false, true]) {
      const metaBatch = metaDailyBatch(
        {
          integrationId: metaInt.id,
          sourceAccountId: metaInt.sourceAccountId,
          currency: 'USD',
          attributionKey: 'purchase:7d-click:1d-view:impression-time',
          isMock,
        },
        metaDays,
      );
      await importMetrics(metaBatch);
    }

    // Import Shopify order metrics
    for (const isMock of [false, true]) {
      const shopifyBatch = shopifyOrderBatch(
        {
          integrationId: shopifyInt.id,
          sourceAccountId: shopifyInt.sourceAccountId,
          isMock,
        },
        shopifyOrdersList,
      );
      await importMetrics(shopifyBatch);
    }
  }

  // 7. Seed sample Dataset and AnalysisJob for Math Lab
  const existingDataset = await prisma.dataset.findFirst({ where: { userId: adminUser.id } });
  if (!existingDataset) {
    await prisma.dataset.create({
      data: {
        userId: adminUser.id,
        name: 'Weekly Meta Ad Spend vs Shopify Revenue',
        dataJson: JSON.stringify({
          spend: [412.5, 438.2, 395.75, 461.1, 447.6, 489.3, 472.8],
          revenue: [1320, 1575, 1088, 1840, 1490, 2075, 1760],
        }),
      },
    });
  }

  return { success: true, clientCount: clients.length };
}
