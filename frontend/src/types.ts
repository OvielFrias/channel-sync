import type { ShopifySetupStatus } from './lib/shopifySetup';

export interface User {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  createdAt: string;
}

export interface AuthPayload {
  accessToken: string;
  refreshToken: string;
  user: User;
}

export interface Client {
  id: string;
  organizationId?: string;
  name: string;
  reportingTimezone: string;
}

export type ClientNoteType = 'PROMO' | 'SITE_TEST' | 'OTHER';

export interface ClientNote {
  id: string;
  clientId: string;
  type: ClientNoteType;
  title: string;
  body: string;
  startDate: string;
  endDate: string | null;
  url: string | null;
  status: string | null;
  result: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Integration {
  id: string;
  clientId: string;
  platform: 'shopify' | 'meta_ads' | string;
  sourceAccountId: string;
  sourceTimezone: string;
  enabled: boolean;
}

export interface MetaConnection {
  connected: boolean;
  name: string | null;
  updatedAt: string | null;
  expiresAt: string | null;
}

export interface AppSettings {
  metaAppId: string | null;
  hasMetaAppSecret: boolean;
  metaRedirectUri: string | null;
}

export interface MetaAdAccount {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  linkedClientId: string | null;
}

export interface Metric {
  id: string;
  integrationId: string;
  metricKey: string;
  granularity: string;
  sourceKey: string;
  attributionKey: string;
  periodStart: string;
  periodEnd: string | null;
  valueScaled: string;
  scale: number;
  unit: string;
  currency: string;
  isMock: boolean;
  importedAt: string;
}

export interface MetaAdsInsight {
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number;
  roas: number;
  cpa: number;
  isMock: boolean;
}

// One day (day null = the whole range) summed in one currency. Null means no integration reported it.
export interface TrendPoint {
  day: string | null;
  metaSpend: number | null;
  metaLinkClicks: number | null;
  metaConversions: number | null;
  metaConversionValue: number | null;
  shopifyNetSales: number | null;
  shopifyOrders: number | null;
  roas: number | null;
  mer: number | null;
  cpa: number | null;
}

export interface TrendSeries {
  currency: string | null;
  days: TrendPoint[];
  total: TrendPoint;
}

export interface ShopifyOrder {
  id: string;
  name: string;
  createdAt: string;
  financialStatus: string | null;
  totalPrice: string;
  totalDiscounts: string;
  currency: string;
}

export interface ShopifyInventoryItem {
  productId: string;
  productTitle: string;
  variantId: string;
  variantTitle: string;
  sku: string | null;
  tracked: boolean;
  quantity: number | null;
}

export interface ShopifyInventoryPage {
  items: ShopifyInventoryItem[];
  nextCursor: string | null;
}

export interface ShopifySetupValues {
  appUrl: string | null;
  redirectUrl: string | null;
  scopes: string;
}

export interface ShopifyStoreSetup extends ShopifySetupValues {
  integrationId: string;
  shopDomain: string;
  sourceTimezone: string;
  status: ShopifySetupStatus;
  grantedScopes: string | null;
  installUrl: string | null;
}

export interface ShopifyDailySync {
  daysSynced: number;
  metricsImported: number;
  refundsImported: number;
}

export interface ShopifyOrderSync {
  ordersSynced: number;
  metricsImported: number;
}

export interface StatsResult {
  n: number;
  mean: number;
  median: number;
  variance: number;
  stddev: number;
  min: number;
  max: number;
}

export interface RegressionResult {
  slope: number;
  intercept: number;
  r2: number;
  n: number;
}

export interface MarkovResult {
  states: string[];
  matrix: number[][];
  nextFromLast: string;
}

export interface Dataset {
  id: string;
  name: string;
  dataJson: string;
  createdAt: string;
}

export interface AnalysisJob {
  id: string;
  type: string;
  inputJson: string;
  outputJson: string;
  createdAt: string;
}

export interface ThresholdRules {
  roasDrop: number; // e.g. 20 (percent drop trigger)
  cpaCeiling: number; // e.g. 35 (max acceptable CPA in $)
  stockDays: number; // e.g. 14 (warning runway days)
}

export type HealthStatus = 'stable' | 'warn' | 'bad';

export interface AlertItem {
  id: string;
  title: string;
  clientName: string;
  time: string;
  severity: 'good' | 'warn' | 'bad';
  message: string;
}

export type TimeRange = '7' | '14' | '30' | 'ytd';
export type ActiveTab =
  | 'overview'
  | 'clients'
  | 'trends'
  | 'meta-ads'
  | 'shopify'
  | 'metrics-explorer'
  | 'rules'
  | 'math-lab'
  | 'access'
  | 'settings';
