type Day = `${number}-${number}-${number}`;
type Money = string;

interface OrderLine {
  id: string;
  productId: string;
  variantId: string;
  units: number;
  netSales: Money;
  storedUnitCost: Money | null;
  costSource: 'shopify_at_sync' | 'shopify_backfill' | 'none';
}

interface Order {
  id: string;
  day: Day;
  customerId: string | null;
  isTest?: boolean;
  isCancelled?: boolean;
  lines: readonly OrderLine[];
}

type Refund = { day: Day; orderId: string; netSalesReduction: Money } & (
  | { kind: 'line'; lineId: string; units: number }
  | { kind: 'standalone' }
);

type Expense = { startDate: Day; endDate: Day | null } & (
  | { category: 'shippingAndFulfilment' | 'paymentFees' | 'otherExpenses'; type: 'PER_ORDER_FLAT'; amount: Money }
  | { category: 'shippingAndFulfilment' | 'paymentFees' | 'otherExpenses'; type: 'PERCENT_REVENUE'; percent: string }
  | { category: 'fixedCosts'; type: 'FIXED_MONTHLY'; amount: Money }
);

export interface BusinessHealthFixtureInput {
  range: { from: Day; to: Day };
  orders: readonly Order[];
  refunds: readonly Refund[];
  expenses: readonly Expense[];
  metaByDay: readonly { day: Day; spend: Money; attributedPurchaseValue: Money }[];
  settings: {
    currency: string;
    reportingTimezone: string;
    fullOrderHistoryStored: boolean;
    oldestShopOrderDay: Day;
    paybackDays?: 30 | 60 | 90 | 180 | 365;
    fallbackUnitCostByVariant?: Readonly<Record<string, Money>>;
  };
}

type ProfitAmounts = Record<
  'netSales' | 'cogs' | 'shippingAndFulfilment' | 'paymentFees' | 'otherExpenses' |
  'contributionBeforeAds' | 'adSpend' | 'contributionAfterAds' | 'fixedCosts' | 'netProfit',
  Money
>;

interface BusinessHealthFixture {
  input: BusinessHealthFixtureInput;
  expected: {
    profitPerOrder?: {
      orderCount: number;
      totals: ProfitAmounts;
      perOrder: { [Key in keyof ProfitAmounts]: Money | null };
      daily: readonly { day: Day; orderCount: number; amounts: ProfitAmounts }[];
      products?: readonly {
        productId: string;
        units: number;
        netSales: Money;
        cogs: Money;
        contributionBeforeAds: Money;
        costCoverage: string | null;
      }[];
      unallocated?: { netSales: Money; contributionBeforeAds: Money };
    };
    breakEven?: {
      netSales: Money;
      contributionBeforeAds: Money;
      breakEvenRoas: string | null;
      notReachable: boolean;
      actualMetaRoas: string | null;
    };
    coverage?: { positiveSales: Money; knownCostSales: Money; costCoverage: string | null; isEstimate: boolean };
    cac?: {
      newCustomers: number | null;
      guestOrdersExcluded: number;
      actualNewCustomerCac: Money | null;
      maxAffordableCac: Money | null;
      cohortSize: number | null;
      isFirstOrderFloor: boolean | null;
      reason: 'history_unavailable' | null;
    };
  };
}

interface StockRunwayFixture {
  input: {
    today: Day;
    available: number | null;
    units30: number;
    units7: number;
    variantLeadTime: number | null;
    clientLeadTime: number | null;
  };
  expected: {
    velocity30: number;
    velocity7: number;
    daysLeft: number | null;
    stockOutDate: Day | null;
    leadTimeDays: number;
    belowLeadTime: boolean;
  };
}

export const stockRunwayFixtures = {
  sellingVariant: {
    input: { today: '2026-04-03', available: 21, units30: 60, units7: 21, variantLeadTime: null, clientLeadTime: null },
    expected: { velocity30: 2, velocity7: 3, daysLeft: 10.5, stockOutDate: '2026-04-13', leadTimeDays: 14, belowLeadTime: true },
  },
  noRecentSales: {
    input: { today: '2026-04-03', available: 21, units30: 0, units7: 0, variantLeadTime: null, clientLeadTime: 10 },
    expected: { velocity30: 0, velocity7: 0, daysLeft: null, stockOutDate: null, leadTimeDays: 10, belowLeadTime: false },
  },
  untrackedInventory: {
    input: { today: '2026-04-03', available: null, units30: 60, units7: 21, variantLeadTime: 7, clientLeadTime: 10 },
    expected: { velocity30: 2, velocity7: 3, daysLeft: null, stockOutDate: null, leadTimeDays: 7, belowLeadTime: false },
  },
} satisfies Record<string, StockRunwayFixture>;

const settings = {
  currency: 'USD',
  reportingTimezone: 'America/Denver',
  fullOrderHistoryStored: true,
  oldestShopOrderDay: '2025-01-01',
} as const;

const oldestOrder: Order = {
  id: 'historical', day: '2025-01-01', customerId: 'historical',
  lines: [{ id: 'historical-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '60.00', storedUnitCost: '20.00', costSource: 'shopify_backfill' }],
};

const partialMonthWithRefunds: BusinessHealthFixtureInput = {
  range: { from: '2026-04-01', to: '2026-04-02' },
  settings: { ...settings, fallbackUnitCostByVariant: { 'blue-mug': '15.00' } },
  orders: [
    oldestOrder,
    {
      id: 'mature', day: '2026-01-01', customerId: 'mature',
      lines: [{ id: 'mature-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '60.00', storedUnitCost: '20.00', costSource: 'shopify_backfill' }],
    },
    {
      id: 'march-guest', day: '2026-03-31', customerId: null,
      lines: [{ id: 'march-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '50.00', storedUnitCost: '20.00', costSource: 'shopify_at_sync' }],
    },
    {
      id: 'april-first', day: '2026-04-01', customerId: 'april-customer',
      lines: [
        { id: 'april-white', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '40.00', storedUnitCost: '15.00', costSource: 'shopify_at_sync' },
        { id: 'april-blue', productId: 'mug', variantId: 'blue-mug', units: 1, netSales: '40.00', storedUnitCost: null, costSource: 'none' },
        { id: 'april-pouch', productId: 'pouch', variantId: 'canvas-pouch', units: 1, netSales: '20.00', storedUnitCost: null, costSource: 'none' },
      ],
    },
    {
      id: 'april-guest', day: '2026-04-02', customerId: null,
      lines: [{ id: 'april-guest-mug', productId: 'mug', variantId: 'white-mug', units: 2, netSales: '100.00', storedUnitCost: '20.00', costSource: 'shopify_at_sync' }],
    },
  ],
  refunds: [
    { kind: 'line', day: '2026-04-02', orderId: 'march-guest', lineId: 'march-mug', units: 1, netSalesReduction: '50.00' },
    { kind: 'standalone', day: '2026-04-02', orderId: 'april-first', netSalesReduction: '10.00' },
  ],
  expenses: [
    { category: 'shippingAndFulfilment', type: 'PER_ORDER_FLAT', amount: '10.00', startDate: '2026-04-01', endDate: null },
    { category: 'paymentFees', type: 'PERCENT_REVENUE', percent: '5', startDate: '2026-04-01', endDate: null },
    { category: 'otherExpenses', type: 'PER_ORDER_FLAT', amount: '6.50', startDate: '2026-04-01', endDate: null },
    { category: 'fixedCosts', type: 'FIXED_MONTHLY', amount: '300.00', startDate: '2026-04-01', endDate: null },
  ],
  metaByDay: [
    { day: '2026-04-01', spend: '15.00', attributedPurchaseValue: '50.00' },
    { day: '2026-04-02', spend: '10.00', attributedPurchaseValue: '25.00' },
  ],
};

const oneDay = { from: '2026-04-01', to: '2026-04-01' } as const;
const zeroAmounts: ProfitAmounts = {
  netSales: '0.00', cogs: '0.00', shippingAndFulfilment: '0.00', paymentFees: '0.00', otherExpenses: '0.00',
  contributionBeforeAds: '0.00', adSpend: '0.00', contributionAfterAds: '0.00', fixedCosts: '0.00', netProfit: '0.00',
};

const youngStore: BusinessHealthFixtureInput = {
  range: oneDay,
  settings: { ...settings, oldestShopOrderDay: '2026-04-01', paybackDays: 90 },
  orders: [{
    id: 'opening-sale', day: '2026-04-01', customerId: 'first-customer',
    lines: [{ id: 'opening-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '60.00', storedUnitCost: '20.00', costSource: 'shopify_at_sync' }],
  }],
  refunds: [],
  expenses: [],
  metaByDay: [{ day: '2026-04-01', spend: '12.00', attributedPurchaseValue: '36.00' }],
};

// Thirty distinct customers with the same order pattern keep the cohort input small.
const cohort = Array.from({ length: 30 }, (_, index) => {
  const customerId = `cohort-${index + 1}`;
  const first: Order = {
    id: customerId + '-first', day: '2026-01-01', customerId,
    lines: [{ id: customerId + '-first-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '60.00', storedUnitCost: '20.00', costSource: 'shopify_backfill' }],
  };
  const repeat: Order = {
    id: customerId + '-repeat', day: '2026-02-01', customerId,
    lines: [{ id: customerId + '-repeat-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '50.00', storedUnitCost: '20.00', costSource: 'shopify_at_sync' }],
  };
  const refund: Refund = {
    kind: 'standalone', day: '2026-02-02', orderId: repeat.id, netSalesReduction: '10.00',
  };
  return { first, repeat, refund };
});

export const businessHealthFixtures: Readonly<Record<string, BusinessHealthFixture>> = {
  partialMonthWithRefunds: {
    input: partialMonthWithRefunds,
    expected: {
      profitPerOrder: {
        orderCount: 2,
        totals: {
          netSales: '140.00', cogs: '50.00', shippingAndFulfilment: '20.00', paymentFees: '7.00', otherExpenses: '13.00',
          contributionBeforeAds: '50.00', adSpend: '25.00', contributionAfterAds: '25.00', fixedCosts: '20.00', netProfit: '5.00',
        },
        perOrder: {
          netSales: '70.00', cogs: '25.00', shippingAndFulfilment: '10.00', paymentFees: '3.50', otherExpenses: '6.50',
          contributionBeforeAds: '25.00', adSpend: '12.50', contributionAfterAds: '12.50', fixedCosts: null, netProfit: null,
        },
        daily: [
          { day: '2026-04-01', orderCount: 1, amounts: {
            netSales: '100.00', cogs: '30.00', shippingAndFulfilment: '10.00', paymentFees: '5.00', otherExpenses: '6.50',
            contributionBeforeAds: '48.50', adSpend: '15.00', contributionAfterAds: '33.50', fixedCosts: '10.00', netProfit: '23.50',
          } },
          { day: '2026-04-02', orderCount: 1, amounts: {
            netSales: '40.00', cogs: '20.00', shippingAndFulfilment: '10.00', paymentFees: '2.00', otherExpenses: '6.50',
            contributionBeforeAds: '1.50', adSpend: '10.00', contributionAfterAds: '-8.50', fixedCosts: '10.00', netProfit: '-18.50',
          } },
        ],
        products: [
          { productId: 'mug', units: 4, netSales: '130.00', cogs: '50.00', contributionBeforeAds: '43.80', costCoverage: '100' },
          { productId: 'pouch', units: 1, netSales: '20.00', cogs: '0.00', contributionBeforeAds: '15.70', costCoverage: '0' },
        ],
        unallocated: { netSales: '-10.00', contributionBeforeAds: '-9.50' },
      },
      breakEven: { netSales: '140.00', contributionBeforeAds: '50.00', breakEvenRoas: '2.8', notReachable: false, actualMetaRoas: '3' },
      coverage: { positiveSales: '200.00', knownCostSales: '180.00', costCoverage: '90', isEstimate: true },
      cac: {
        newCustomers: 1, guestOrdersExcluded: 1, actualNewCustomerCac: '25.00',
        maxAffordableCac: '39.00', cohortSize: 1, isFirstOrderFloor: true, reason: null,
      },
    },
  },
  matureCohort: {
    input: {
      range: oneDay, settings: { ...settings, paybackDays: 90 },
      orders: [
        oldestOrder,
        ...cohort.flatMap(({ first, repeat }) => [first, repeat]),
        ...youngStore.orders,
        {
          id: 'cohort-after-window', day: '2026-04-01', customerId: 'cohort-1',
          lines: [{ id: 'after-window-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '60.00', storedUnitCost: '20.00', costSource: 'shopify_at_sync' }],
        },
      ],
      refunds: cohort.map(({ refund }) => refund),
      expenses: [],
      metaByDay: youngStore.metaByDay,
    },
    expected: { cac: {
      newCustomers: 1, guestOrdersExcluded: 0, actualNewCustomerCac: '12.00',
      maxAffordableCac: '60.00', cohortSize: 30, isFirstOrderFloor: false, reason: null,
    } },
  },
  youngStore: {
    input: youngStore,
    expected: { cac: {
      newCustomers: 1, guestOrdersExcluded: 0, actualNewCustomerCac: '12.00',
      maxAffordableCac: '40.00', cohortSize: 1, isFirstOrderFloor: true, reason: null,
    } },
  },
  historyUnavailable: {
    input: { ...youngStore, settings: { ...settings, fullOrderHistoryStored: false } },
    expected: { cac: {
      newCustomers: null, guestOrdersExcluded: 0, actualNewCustomerCac: null,
      maxAffordableCac: null, cohortSize: null, isFirstOrderFloor: null, reason: 'history_unavailable',
    } },
  },
  zeroMargin: {
    input: {
      ...youngStore, metaByDay: [],
      orders: [{
        id: 'at-cost', day: '2026-04-01', customerId: null,
        lines: [{ id: 'at-cost-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '50.00', storedUnitCost: '50.00', costSource: 'shopify_at_sync' }],
      }],
    },
    expected: { breakEven: {
      netSales: '50.00', contributionBeforeAds: '0.00', breakEvenRoas: null, notReachable: true, actualMetaRoas: null,
    } },
  },
  negativeMargin: {
    input: {
      ...youngStore, metaByDay: [],
      orders: [{
        id: 'below-cost', day: '2026-04-01', customerId: null,
        lines: [{ id: 'below-cost-mug', productId: 'mug', variantId: 'white-mug', units: 1, netSales: '50.00', storedUnitCost: '60.00', costSource: 'shopify_at_sync' }],
      }],
    },
    expected: { breakEven: {
      netSales: '50.00', contributionBeforeAds: '-10.00', breakEvenRoas: null, notReachable: true, actualMetaRoas: null,
    } },
  },
  emptyRange: {
    input: { range: oneDay, settings, orders: [], refunds: [], expenses: [], metaByDay: [] },
    expected: {
      profitPerOrder: {
        orderCount: 0, totals: zeroAmounts,
        perOrder: {
          netSales: null, cogs: null, shippingAndFulfilment: null, paymentFees: null, otherExpenses: null,
          contributionBeforeAds: null, adSpend: null, contributionAfterAds: null, fixedCosts: null, netProfit: null,
        },
        daily: [{ day: '2026-04-01', orderCount: 0, amounts: zeroAmounts }],
      },
      breakEven: { netSales: '0.00', contributionBeforeAds: '0.00', breakEvenRoas: null, notReachable: true, actualMetaRoas: null },
      coverage: { positiveSales: '0.00', knownCostSales: '0.00', costCoverage: null, isEstimate: false },
      cac: {
        newCustomers: 0, guestOrdersExcluded: 0, actualNewCustomerCac: null,
        maxAffordableCac: null, cohortSize: 0, isFirstOrderFloor: true, reason: null,
      },
    },
  },
};
