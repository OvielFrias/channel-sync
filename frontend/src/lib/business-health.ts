export interface StockRunway {
  variantId: string;
  productTitle: string;
  variantTitle: string;
  sku: string | null;
  quantity: number | null;
  unitCost: string | null;
  fallbackUnitCost: string | null;
  variantLeadTimeDays: number | null;
  velocity30: number | null;
  velocity7: number | null;
  daysLeft: number | null;
  stockOutDate: string | null;
  leadTimeDays: number;
  belowLeadTime: boolean;
}

export type MarginStatus = 'READY' | 'NO_SHOPIFY' | 'HISTORY_UNAVAILABLE' | 'MIXED_CURRENCY' | 'UNAVAILABLE';

export interface BusinessHealthProfitTotals {
  netSales: string;
  cogs: string;
  shippingAndFulfilment: string;
  paymentFees: string;
  otherExpenses: string;
  contributionBeforeAds: string;
  adSpend: string | null;
  contributionAfterAds: string | null;
  fixedCosts: string;
  netProfit: string | null;
}

export interface BusinessHealthProfitPerOrder {
  orderCount: number;
  totals: BusinessHealthProfitTotals;
  perOrder: Record<keyof BusinessHealthProfitTotals, string | null>;
  daily: { day: string; orderCount: number; amounts: BusinessHealthProfitTotals }[];
  products: {
    productId: string | null;
    units: number;
    netSales: string;
    cogs: string;
    contributionBeforeAds: string;
    costCoverage: string | null;
  }[];
  unallocated: { netSales: string; contributionBeforeAds: string };
}

export interface BusinessHealthCac {
  newCustomers: number | null;
  guestOrdersExcluded: number;
  actualNewCustomerCac: string | null;
  maxAffordableCac: string | null;
  cohortSize: number | null;
  isFirstOrderFloor: boolean | null;
  reason: 'history_unavailable' | null;
}

export interface ClientBusinessHealth {
  clientId: string;
  from: string;
  to: string;
  computedAt: string | null;
  currency: string | null;
  hasShopify: boolean;
  hasMeta: boolean;
  inventoryAvailable: boolean;
  runwayAvailable: boolean;
  marginStatus: MarginStatus;
  breakEvenRoas: string | null;
  actualMetaRoas: string | null;
  metaRoasAvailable: boolean;
  comparisonAvailable: boolean;
  metaCurrencyMismatch: boolean;
  notReachable: boolean;
  costCoverage: string | null;
  isEstimate: boolean;
  belowBreakEven: boolean;
  fixedExpenses: string | null;
  stockRunway: StockRunway[];
  profitPerOrder: BusinessHealthProfitPerOrder | null;
  cac: BusinessHealthCac | null;
}

export const ExpenseLabels = {
  FIXED_MONTHLY: 'Monthly',
  PER_ORDER_FLAT: 'Per order',
  PER_ORDER_PERCENT: 'Percent of revenue',
} as const;

export type ExpenseType = keyof typeof ExpenseLabels;
export interface Expense {
  id: string;
  name: string;
  type: ExpenseType;
  amount: string;
  startDate: string;
  endDate: string | null;
}

export const variantName = (variant: StockRunway) => variant.variantTitle === 'Default Title'
  ? variant.productTitle : `${variant.productTitle} · ${variant.variantTitle}`;

export const missingUnitCost = (variant: StockRunway) => variant.unitCost == null && variant.fallbackUnitCost == null;

export interface BusinessHealthSignal {
  clientId: string;
  computedAt: string | null;
  runwayStatus: BusinessHealthCheckStatus;
  breakEvenStatus: BusinessHealthCheckStatus;
  belowBreakEven: boolean;
  isEstimate: boolean;
  lowRunwayCount: number;
}

type BusinessHealthCheckStatus = 'OK' | 'UNAVAILABLE' | 'STALE';
