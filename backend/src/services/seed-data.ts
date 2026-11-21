import { prisma } from '../prisma.js';
import { hashPassword } from '../auth.js';
import { importMetrics, type MetricBatch } from './metric-import.js';
import { metaDailyBatch, type MetaDailyInput } from './meta-metric-mapping.js';
import { shopifyOrderBatch } from './shopify-metric-mapping.js';

function createPrng(seed: number) {
  let s = seed >>> 0;
  return function next() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

  // 5. Seed PROMO note for Urban Apparel Co lining up with the promo spike
  const urbanApparelClient = clients[1];
  const now = new Date();
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const promoStartDate = new Date(todayUtc.getTime() - 18 * 86_400_000);
  const promoEndDate = new Date(todayUtc.getTime() - 16 * 86_400_000 + 86_399_000);
  const promoTitle = 'End of Summer Flash Sale';
  const existingPromo = await prisma.clientNote.findFirst({
    where: { clientId: urbanApparelClient.id, title: promoTitle },
  });
  if (!existingPromo) {
    await prisma.clientNote.create({
      data: {
        clientId: urbanApparelClient.id,
        type: 'PROMO',
        title: promoTitle,
        body: 'Sitewide 20% discount promotion with scaled Meta ad spend.',
        startDate: promoStartDate,
        endDate: promoEndDate,
        status: 'COMPLETED',
        result: '+65% order volume with steady MER ~3.3x',
        createdBy: adminUser.id,
      },
    });
  }

  // 6. Integrations and 90-day realistic DTC metric history for each client
  const integrationsConfig = [
    {
      clientIndex: 0,
      clientName: 'Move Fwd Brand A',
      shopifyShop: 'move-fwd-brand-a.myshopify.com',
      metaAccount: 'act_1092837465',
    },
    {
      clientIndex: 1,
      clientName: 'Urban Apparel Co',
      shopifyShop: 'urban-apparel.myshopify.com',
      metaAccount: 'act_9928172635',
    },
    {
      clientIndex: 2,
      clientName: 'Keto Snacks Direct',
      shopifyShop: 'keto-snacks.myshopify.com',
      metaAccount: 'act_4472819203',
    },
  ];

  // Sunday to Saturday multipliers for weekly seasonality
  const DOW_MULTIPLIERS = [1.10, 0.95, 0.92, 0.95, 0.98, 1.05, 1.12];
  const TOTAL_DAYS = 90;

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

    // Replace, don't append: older seeds used different order/refund keys, and
    // leftover rows would be summed into the new history.
    await prisma.metric.deleteMany({ where: { integrationId: { in: [shopifyInt.id, metaInt.id] } } });

    const prng = createPrng(98765 + cfg.clientIndex * 4321);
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
    const shopifyRefundsList: Array<{
      id: string;
      createdAt: string;
      amount: string;
    }> = [];

    for (let i = TOTAL_DAYS - 1; i >= 0; i--) {
      const d = new Date(todayUtc.getTime() - i * 86_400_000);
      const dateStr = d.toISOString().slice(0, 10);
      const nextD = new Date(d.getTime() + 86_400_000);
      const periodStart = `${dateStr}T00:00:00Z`;
      const periodEnd = `${nextD.toISOString().slice(0, 10)}T00:00:00Z`;
      const dayOfWeek = d.getUTCDay();
      const dowFactor = DOW_MULTIPLIERS[dayOfWeek];

      let baseAov: number;
      let targetCpa: number;
      let targetMer: number;
      let baseOrders: number;
      let cpmBase: number;
      let ctrBase: number;
      let roasMultiplier: number;
      let isPromo = false;

      if (cfg.clientIndex === 1) {
        // Urban Apparel Co -> stable
        // Last 30D & Prev 30D: MER ~3.0-3.5x, blended CPA ~$22-28, AOV ~$75-90, steady.
        isPromo = i >= 16 && i <= 18;
        baseAov = 84.0;
        targetCpa = 25.0;
        targetMer = 3.32;
        baseOrders = isPromo ? 15 : 9;
        cpmBase = 17.50;
        ctrBase = 0.0155;
        roasMultiplier = 1.30;
      } else if (cfg.clientIndex === 0) {
        // Move Fwd Brand A -> warn
        // Last 30D (i < 30): healthy CPA (~$28-32), MER above 2x (~2.4x).
        // Prev 30D (i >= 30): MER was ~3.38x. Drop in MER >= 25% (ad fatigue).
        if (i < 30) {
          baseAov = 73.0;
          targetCpa = 29.8;
          targetMer = 2.40;
          baseOrders = 8;
          cpmBase = 19.50;
          ctrBase = 0.0130;
          roasMultiplier = 1.30;
        } else {
          baseAov = 84.0;
          targetCpa = 24.8;
          targetMer = 3.38;
          baseOrders = 9;
          cpmBase = 15.50;
          ctrBase = 0.0165;
          roasMultiplier = 1.30;
        }
      } else {
        // Keto Snacks Direct -> bad
        // Last 30D: MER ~1.6-1.9x (~1.72x), blended CPA ~$40-48 (~$44.0).
        baseAov = 76.5;
        targetCpa = 44.0;
        targetMer = 1.72;
        baseOrders = 8;
        cpmBase = 22.00;
        ctrBase = 0.0120;
        roasMultiplier = 1.34;
      }

      const dailyNoise = 0.94 + prng() * 0.12;
      const ordersToday = Math.max(8, Math.round(baseOrders * dowFactor * dailyNoise));

      // Daily orders and discounts
      for (let o = 1; o <= ordersToday; o++) {
        // Use padStart(2, '0') for day index up to 90
        const orderId = `${cfg.clientIndex + 1}${String(i).padStart(2, '0')}${String(o).padStart(2, '0')}`;
        const orderNoise = 0.92 + prng() * 0.16;
        const orderPrice = (baseAov * orderNoise).toFixed(2);
        const discount = isPromo ? (12 + prng() * 6).toFixed(2) : (3 + prng() * 4).toFixed(2);
        const hour = 8 + Math.floor((o / (ordersToday + 1)) * 14);
        const minute = Math.floor(prng() * 60);
        const createdAt = `${dateStr}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`;

        shopifyOrdersList.push({
          id: `gid://shopify/Order/${orderId}`,
          name: `#${orderId}`,
          createdAt,
          financialStatus: 'PAID',
          totalPrice: orderPrice,
          totalDiscounts: discount,
          currency: 'USD',
        });
      }

      // Occasional refund every 5 days
      if (i % 5 === (cfg.clientIndex + 1) % 5) {
        const refundId = `9${cfg.clientIndex + 1}${String(i).padStart(2, '0')}`;
        const refundAmount = (baseAov * (0.75 + prng() * 0.35)).toFixed(2);
        shopifyRefundsList.push({
          id: refundId,
          createdAt: `${dateStr}T19:30:00Z`,
          amount: refundAmount,
        });
      }

      // Meta ad metrics
      const dayRevenueTarget = ordersToday * baseAov;
      const expectedSpend = dayRevenueTarget / targetMer;
      const spendNoise = 0.97 + prng() * 0.06;
      const spend = (expectedSpend * spendNoise).toFixed(2);
      const cpm = cpmBase * (0.95 + prng() * 0.10);
      const impressions = Math.round((Number(spend) / cpm) * 1000);
      const ctr = ctrBase * (0.95 + prng() * 0.10);
      const clicks = Math.round(impressions * ctr);
      const metaRoas = targetMer * roasMultiplier * (0.98 + prng() * 0.04);
      const conversionValue = (Number(spend) * metaRoas).toFixed(2);
      const conversions = (clicks * 0.035 * (0.9 + prng() * 0.2)).toFixed(6);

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
    }

    // Import Meta metrics (both isMock: false and isMock: true, chunked into batches <= 500)
    for (const isMock of [false, true]) {
      for (let c = 0; c < metaDays.length; c += 45) {
        const chunk = metaDays.slice(c, c + 45);
        const metaBatch = metaDailyBatch(
          {
            integrationId: metaInt.id,
            sourceAccountId: metaInt.sourceAccountId,
            currency: 'USD',
            attributionKey: 'purchase:7d-click:1d-view:impression-time',
            isMock,
          },
          chunk,
        );
        await importMetrics(metaBatch);
      }
    }

    // Import Shopify order metrics in chunks of 100 orders (300 observations <= 500)
    for (const isMock of [false, true]) {
      for (let c = 0; c < shopifyOrdersList.length; c += 100) {
        const chunk = shopifyOrdersList.slice(c, c + 100);
        const shopifyBatch = shopifyOrderBatch(
          {
            integrationId: shopifyInt.id,
            sourceAccountId: shopifyInt.sourceAccountId,
            isMock,
          },
          chunk,
        );
        // Demo stores have no installation, so their writes name no token.
        await importMetrics({ ...shopifyBatch, shopifyToken: null });
      }

      // Import Shopify refunds in chunks <= 500
      if (shopifyRefundsList.length > 0) {
        for (let c = 0; c < shopifyRefundsList.length; c += 100) {
          const chunk = shopifyRefundsList.slice(c, c + 100);
          const refundBatch: MetricBatch = {
            integrationId: shopifyInt.id,
            sourceAccountId: shopifyInt.sourceAccountId,
            platform: 'shopify',
            isMock,
            observations: chunk.map(r => ({
              metricKey: 'refund_amount',
              granularity: 'event',
              sourceKey: `refund:${r.id}`,
              periodStart: r.createdAt,
              attributionKey: 'none',
              value: r.amount,
              currency: 'USD',
            })),
          };
          await importMetrics({ ...refundBatch, shopifyToken: null });
        }
      }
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
