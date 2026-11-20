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

/** A pending MCP sign-in shown on the consent page. clientName is self-chosen, so unverified. */
export interface OAuthAuthorizationRequest {
  clientName: string;
  redirectHost: string;
  scopes: string[];
  expiresAt: string;
  consentToken: string;
}

/** An app (Claude) the user let act as them through MCP sign-in. */
export interface ConnectedApp {
  id: string;
  clientName: string;
  redirectHost: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface Client {
  id: string;
  /** Selected by GET_CLIENTS; mutation results leave it out. */
  organizationId?: string;
  name: string;
  reportingTimezone: string;
  /** Alerts currently open for this client, e.g. low stock. Selected by GET_CLIENTS only. */
  openAlertCount?: number;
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

export type IntegrationConnectionStatus =
  | 'connected'
  | 'awaiting_install'
  | 'not_registered'
  | 'disabled';

export interface Integration {
  id: string;
  clientId: string;
  platform: 'shopify' | 'meta_ads' | 'klaviyo' | 'omnisend' | string;
  sourceAccountId: string;
  sourceTimezone: string;
  enabled: boolean;
  /** Server-computed state, including whether the merchant finished the OAuth install. */
  connectionStatus: IntegrationConnectionStatus;
  /** Shopify install link for admins; null unless the store is registered and the OAuth URL is set. */
  installUrl: string | null;
  /** Klaviyo or Omnisend account name; the API key is never returned. */
  accountName?: string | null;
}

/** Admin-only Shopify app configuration surfaced on Settings → Connections. */
export interface ShopifySetup {
  platformAppConfigured: boolean;
  oauthPublicUrl: string | null;
  appUrl: string | null;
  redirectUrl: string | null;
  webhookUrl: string | null;
}

export interface MetaConnection {
  connected: boolean;
  name: string | null;
  updatedAt: string | null;
  /** When the stored token stops working; null for tokens that do not expire. */
  expiresAt: string | null;
}

/** Platform-admin Meta app settings. The App Secret is write-only. */
export interface AppSettings {
  metaAppId: string | null;
  hasMetaAppSecret: boolean;
  metaRedirectUri: string | null;
}

export type OrganizationRole = 'OWNER' | 'ADMIN' | 'ANALYST';

export interface Organization {
  id: string;
  name: string;
  createdAt: string;
  myRole: OrganizationRole | null;
  memberCount: number;
  clientCount: number;
}

export interface OrganizationMember {
  userId: string;
  email: string;
  role: OrganizationRole;
  createdAt: string;
}

export interface OrganizationInvite {
  id: string;
  email: string;
  role: OrganizationRole;
  expiresAt: string;
  createdAt: string;
}

export interface InvitationPreview {
  organizationName: string;
  email: string;
  role: OrganizationRole;
  expiresAt: string;
  accountExists: boolean;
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

/** Email-attributed revenue and orders; amounts are decimal text in the account currency. */
export interface EmailActivityStats {
  id: string;
  name: string | null;
  revenue: string;
  orders: string;
  /** Null when the provider did not report them. opens and clicks are unique opens and clicks. */
  recipients: string | null;
  opens: string | null;
  clicks: string | null;
  /** Stored row to tag; null until the sync has stored it. */
  activityId: string | null;
  sentAt: string | null;
  /** List and segment names (campaigns only). */
  audiences: string[];
  /** /products/<handle> handles linked from the email. */
  linkHandles: string[];
  suggestedFormat: string | null;
  suggestedIntent: string | null;
  /** rules (guessed from the content) or claude; null when nothing is suggested. */
  suggestedBy: string | null;
  /** Products Claude suggested. */
  suggestedProductIds: string[];
  /** Approved tags. productIds are Shopify product GIDs. */
  format: string | null;
  intent: string | null;
  productIds: string[];
  reviewed: boolean;
  /** The last tag write, which on a reviewed email is the approval: app or claude, and the user's email address. */
  taggedVia: string | null;
  taggedBy: string | null;
}

export interface ShopifyProduct {
  id: string;
  title: string;
  handle: string;
}

export interface EmailPerformance {
  integrationId: string;
  platform: 'klaviyo' | 'omnisend' | string;
  accountName: string | null;
  currency: string | null;
  /** Closed days in the account timezone, inclusive, that revenue and orders cover: the requested range, or the synced window. */
  from: string;
  to: string;
  /** The synced window that each campaign and automation row's numbers cover. */
  windowFrom: string;
  windowTo: string;
  /** Null until the first sync. */
  revenue: string | null;
  orders: string | null;
  lastSyncedAt: string | null;
  campaigns: EmailActivityStats[];
  /** Klaviyo flows and Omnisend automations. */
  automations: EmailActivityStats[];
}

export type EmailInsightMetric = 'REVENUE_PER_RECIPIENT' | 'CONVERSION_RATE' | 'CLICK_RATE' | 'REVENUE';
export type EmailInsightGrouping = 'MONTH' | 'TYPE' | 'FORMAT' | 'INTENT' | 'PRODUCT' | 'SEGMENT';

export interface EmailInsightRow { key: string; sends: number; value: number | null }

/** One email account's insights, computed on the server so the tab and Claude show the same numbers. */
export interface EmailInsights {
  integrationId: string;
  /** The synced window the insights cover, inclusive. */
  from: string;
  to: string;
  groups: { by: EmailInsightGrouping; rows: EmailInsightRow[] }[];
  winningCombinations: EmailInsightRow[];
  untriedCombinations: { key: string; firstSends: number; secondSends: number }[];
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

export interface ShopifyOrder {
  id: string;
  name: string;
  createdAt: string;
  financialStatus: string | null;
  totalPrice: string;
  totalDiscounts: string;
  currency: string;
}

export interface ShopifyInventoryStockPlan {
  velocity30: number | null;
  daysLeft: number | null;
  stockOutDate: string | null;
  leadTimeDays: number;
  belowLeadTime: boolean;
  reorderBy: string | null;
  reorderNow: boolean;
  needsReorder: boolean;
  suggestedOrder: number | null;
}

export interface ShopifyInventoryItem {
  productId: string;
  productTitle: string;
  variantId: string;
  variantTitle: string;
  sku: string | null;
  tracked: boolean;
  quantity: number | null;
  stockPlan?: ShopifyInventoryStockPlan | null;
}

export interface ShopifyInventoryPage {
  items: ShopifyInventoryItem[];
  nextCursor: string | null;
  totalCount: number | null;
  filteredCount: number | null;
  needsReorderCount: number | null;
  nextStockOut: string | null;
  truncated: boolean | null;
  runwayAvailable: boolean | null;
  computedAt: string | null;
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

export interface StockAlertRule {
  id: string;
  clientId: string;
  /** Shopify product or variant id; "" is the client-wide default every variant falls back to. */
  productKey: string;
  thresholdUnits: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StockAlertCheckResult {
  clientsChecked: number;
  opened: number;
  refreshed: number;
  resolved: number;
  failed: number;
}

export type NotificationSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

/** A persisted threshold event. Stock alerts use metricType "inventory". */
export interface Notification {
  id: string;
  clientId: string;
  clientName: string;
  severity: NotificationSeverity;
  title: string;
  message: string;
  metricType: string;
  metricKey: string;
  /** The series subject inside metricKey, e.g. the Shopify variant id of a stock alert. */
  subjectKey: string | null;
  /** Scaled BigInt values are decimal strings on the wire. */
  currentValue: string | null;
  previousValue?: string | null;
  thresholdValue: string | null;
  valueScale: number;
  currency?: string | null;
  thresholdOperator: string | null;
  sourceAt: string;
  createdAt: string;
  /** Set once the condition no longer holds; null while the alert is open. */
  resolvedAt: string | null;
  read?: boolean;
  readAt?: string | null;
  dismissed?: boolean;
  destination?: { clientId: string; path: string };
}

export interface ThresholdRules {
  roasDrop: number; // e.g. 20 (percent drop trigger)
  merFloor: number; // e.g. 2 (MER below this needs attention)
  cpaCeiling: number; // e.g. 35 (max acceptable CPA in $)
  stockDays: number; // e.g. 14 (warning runway days)
}

export type HealthStatus = 'stable' | 'warn' | 'bad';

/** One breached rule for one client; there are no synthetic or "all good" items. */
export interface AlertItem {
  /** Changes when the rule or the breaching value changes, so the bell can re-notify. */
  id: string;
  clientId: string;
  clientName: string;
  title: string;
  /** Actual value against the rule threshold, e.g. "1.68x vs 2.0x floor". */
  message: string;
  severity: 'warn' | 'bad';
  /** Latest data timestamp for the client's summary; null when it has never synced. */
  lastDataAt: string | null;
}

export type ActiveTab =
  | 'overview'
  | 'clients'
  | 'trends'
  | 'meta-ads'
  | 'shopify'
  | 'metrics-explorer'
  | 'rules'
  | 'math-lab'
  | 'access';

export interface ClientOverviewDay {
  date: string;
  spend: number;
  metaRevenue: number;
  metaConversions: number;
  impressions: number;
  clicks: number;
  revenue: number;
  orders: number;
  sessions: number | null;
  /** Email-attributed revenue that day; null (or absent in older fixtures) when not reported. */
  emailRevenue?: number | null;
  emailOrders?: number | null;
  /** Campaigns sent that day in the reporting timezone; null without an email integration. */
  emailSends?: number | null;
}

/** A campaign send inside the overview range. */
export interface OverviewEmailSend {
  /** YYYY-MM-DD in the client's reporting timezone. */
  date: string;
  name: string | null;
  activityId: string;
}

export interface ClientOverviewTotals {
  spend: number;
  revenue: number;
  orders: number;
  metaRevenue: number;
  metaConversions: number;
  impressions: number;
  clicks: number;
  sessions: number | null;
  mer: number | null;
  blendedCpa: number | null;
  aov: number | null;
  metaRoas: number | null;
  ctr: number | null;
  cpm: number | null;
  conversionRate: number | null;
  emailRevenue?: number | null;
  emailOrders?: number | null;
}

export interface ClientOverviewChannel {
  integrationId: string;
  platform: 'shopify' | 'meta_ads' | string;
  sourceAccountId: string;
  spend: number;
  revenue: number;
  orders: number;
  lastDataAt: string | null;
}

export interface ClientOverview {
  clientId: string;
  from: string;
  to: string;
  currency: string | null;
  mixedCurrency: boolean;
  isMock: boolean;
  hasShopify: boolean;
  hasMeta: boolean;
  /** True when the client has an enabled Klaviyo or Omnisend integration. */
  hasEmail?: boolean;
  days: ClientOverviewDay[];
  /** Campaigns sent in the range, oldest first. */
  emailCampaigns?: OverviewEmailSend[];
  totals: ClientOverviewTotals;
  previousTotals: ClientOverviewTotals;
  channels: ClientOverviewChannel[];
}

export interface ClientOverviewSummary {
  clientId: string;
  currency: string | null;
  mixedCurrency: boolean;
  isMock: boolean;
  hasShopify: boolean;
  hasMeta: boolean;
  lastDataAt: string | null;
  totals: ClientOverviewTotals;
  previousTotals: ClientOverviewTotals;
}
