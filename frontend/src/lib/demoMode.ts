// Presentation mode: while on, every GraphQL operation is answered from sample data in the browser
// and never reaches the server, so no real client data can appear and no demo click can change it.
// Only the sign-in operations go to the server, and the signed-in user's id and email are masked.
// Kept free of React and Apollo (only rxjs) so it can be tested on its own.

import { map, of, type Observable } from 'rxjs';
import type { DocumentNode, FieldNode, OperationDefinitionNode, ValueNode } from 'graphql';
import {
  DEMO_MCP_CONNECTOR_URL, demoBusinessHealth, demoAllIntegrations, demoAlertRules, demoAppSettings, demoClientExpenses, demoClientNotes,
  demoClientOverview, demoClients, demoClientsOverview, demoConnectedApps, demoDatasets, demoIntegrations, demoInventoryPage, demoJobs,
  demoMetaAdAccounts, demoMetaConnection, demoMetaDailyStats, demoMetaInsights, demoMetrics, demoOrganizationInvites,
  demoOrganizationMembers, demoOrganizations, demoShopifyDailyStats, demoShopifyOrders, demoShopifySetup,
  demoNotifications, demoStockAlertRules, demoStockAlerts, demoUsers,
} from './demoData';
import { demoEmailContent, demoEmailInsights, demoEmailPerformance, demoShopifyProducts } from './demoEmail';

import { closedDateRange, reportingToday } from './date-range';

export const DEMO_MODE_KEY = 'channelsync:presentation-mode';
export const DEMO_BLOCKED_EVENT = 'channelsync:presentation-blocked';
export const DEMO_BLOCKED_MESSAGE = 'Turn off presentation mode to make changes.';

export const isDemoMode = () => globalThis.localStorage?.getItem(DEMO_MODE_KEY) === 'on';
export function storeDemoMode(on: boolean) {
  if (on) localStorage.setItem(DEMO_MODE_KEY, 'on');
  else localStorage.removeItem(DEMO_MODE_KEY);
}

// Sign-in still talks to the server so the presenter stays logged in.
const AUTH_FIELDS = new Set(['me', 'login', 'signup', 'refresh']);

type Args = Record<string, any>;
const today = () => new Date().toISOString().slice(0, 10);
// Root field -> [GraphQL type of the answer, sample answer].
export const FIXTURES: Record<string, [string, (args: Args) => unknown]> = {
  // A standalone session check is forwarded and masked. Mixed queries stay local.
  me: ['User', () => null],
  clients: ['Client', () => demoClients],
  users: ['UserSummary', () => demoUsers],
  alertRules: ['AlertRules', () => demoAlertRules],
  clientBusinessHealth: ['ClientBusinessHealth', args => demoBusinessHealth(args.clientId, args.from, args.to)],
  clientsBusinessHealthSignals: ['ClientBusinessHealthSignal', () => demoClients.map(({ id: clientId, reportingTimezone }) => {
    const range = closedDateRange('30d', reportingToday(reportingTimezone));
    const health = demoBusinessHealth(clientId, range.from, range.to);
    return {
      clientId, computedAt: health.computedAt, belowBreakEven: health.belowBreakEven, isEstimate: health.isEstimate,
      runwayStatus: health.runwayAvailable ? 'OK' : 'UNAVAILABLE',
      breakEvenStatus: health.comparisonAvailable ? 'OK' : 'UNAVAILABLE',
      lowRunwayCount: health.stockRunway.filter(row => row.belowLeadTime).length,
    };
  })],
  clientExpenses: ['ClientExpense', args => demoClientExpenses(args.clientId)],
  clientProductSettings: ['ProductSetting', args => demoBusinessHealth(args.clientId, today(), today()).stockRunway.flatMap(row =>
    row.fallbackUnitCost == null && row.variantLeadTimeDays == null ? [] : [{
      id: `${args.clientId}-setting-${row.variantId}`, clientId: args.clientId, productKey: row.variantId,
      fallbackUnitCost: row.fallbackUnitCost, leadTimeDays: row.variantLeadTimeDays,
    }],
  )],
  clientBusinessHealthAlertRules: ['BusinessHealthAlertRule', () => [
    { type: 'STOCK_RUNWAY', enabled: true }, { type: 'BREAK_EVEN_ROAS', enabled: true },
  ]],
  clientBusinessDefaults: ['ClientBusinessDefaults', args => ({ clientId: args.clientId, defaultLeadTimeDays: 14 })],
  clientOverview: ['ClientOverview', args => demoClientOverview(args.clientId, args.from, args.to)],
  clientsOverview: ['ClientOverviewSummary', args => demoClientsOverview(args.from, args.to)],
  clientNotes: ['ClientNote', args => demoClientNotes(args.clientId, args.from, args.to)],
  integrations: ['Integration', args => demoIntegrations(args.clientId)],
  allIntegrations: ['Integration', () => demoAllIntegrations()],
  clientEmailPerformance: ['EmailPerformance', args => demoEmailPerformance(args.clientId, args.from, args.to)],
  clientEmailInsights: ['EmailInsights', args => demoEmailInsights(args.clientId, args.metric ?? undefined)],
  clientShopifyProducts: ['ShopifyProduct', args => demoShopifyProducts(args.clientId)],
  emailActivityContent: ['String', args => demoEmailContent(args.activityId)],
  // Sample only: presentation mode shows no data request alerts, so nothing offers this download.
  // Sample only: the open-requests list is hidden while presenting, like the download.
  openShopifyDataRequests: ['ShopifyDataRequestPage', () => ({ total: 1, items: demoClients.slice(0, 1).map(client => ({
    requestKey: `${client.id}-shopify:1001`, clientId: client.id, clientName: client.name, receivedAt: `${today()}T00:00:00.000Z`,
    dueAt: new Date(Date.parse(`${today()}T00:00:00Z`) + 30 * 86_400_000).toISOString(), exportedAt: null, customerUnidentified: false,
  })) })],
  shopifyDataRequestDownload: ['ShopifyDataRequestDownload', args => ({
    file: JSON.stringify({ requestId: String(args.requestKey).split(':').pop(), customerId: null, orders: [], exportRevision: 'demo' }),
    exportRevision: 'demo', ordersToReview: ['gid://shopify/Order/1002'],
  })],
  shopifySetup: ['ShopifySetup', () => demoShopifySetup],
  metrics: ['Metric', args => demoMetrics(args)],
  organizations: ['Organization', () => demoOrganizations],
  organizationMembers: ['OrganizationMember', () => demoOrganizationMembers],
  organizationInvites: ['OrganizationInvite', () => demoOrganizationInvites()],
  invitation: ['InvitationPreview', () => null],
  datasets: ['Dataset', () => demoDatasets],
  jobs: ['AnalysisJob', () => demoJobs],
  metaAdsInsights: ['MetaAdsInsight', args => demoMetaInsights(args.integrationId ?? null)],
  appSettings: ['AppSettings', () => demoAppSettings],
  metaConnection: ['MetaConnection', () => demoMetaConnection()],
  metaAdAccounts: ['MetaAdAccount', () => demoMetaAdAccounts],
  metaDailyStats: ['MetaDayStats', args => demoMetaDailyStats(args.integrationId, args.from, args.to)],
  metaTodayInsights: ['MetaDayStats', args => demoMetaDailyStats(args.integrationId, today(), today())[0] ?? null],
  shopifyOrders: ['ShopifyOrder', args => demoShopifyOrders(args.integrationId, args.first ?? 25)],
  shopifyDailyStats: ['ShopifyDayStats', args => demoShopifyDailyStats(args.integrationId, args.from, args.to)],
  shopifyInventory: ['ShopifyInventoryPage', args => demoInventoryPage({ ...args, integrationId: args.integrationId })],
  stockAlerts: ['Notification', args => demoStockAlerts(args.clientId ?? null)],
  notifications: ['NotificationPage', args => {
    const nodes = demoNotifications(args.filter).slice(0, args.first ?? 25);
    return { edges: nodes.map(node => ({ cursor: node.id, node })), pageInfo: { hasNextPage: false, endCursor: nodes.at(-1)?.id ?? null } };
  }],
  notificationUnreadCount: ['Int', args => demoNotifications(args.filter).filter(notification => !notification.read).length],
  // The presenter has finished the tour, so it does not open over the sample data.
  onboardingState: ['OnboardingState', () => ({ tutorialVersion: 1, dismissedAt: null, completedAt: '2026-01-01T00:00:00.000Z', restartedAt: null, lastStep: 0 })],
  stockAlertRules: ['StockAlertRule', args => demoStockAlertRules(args.clientId)],
  // A sample Claude connection is listed; no real sign-in request can be shown or approved here.
  oauthAuthorizationRequest: ['OAuthAuthorizationRequest', () => null],
  connectedApps: ['ConnectedApp', () => demoConnectedApps()],
  mcpConnectorUrl: ['String', () => DEMO_MCP_CONNECTOR_URL],
};
const TOTALS = { totals: 'ClientOverviewTotals', previousTotals: 'ClientOverviewTotals' };
const NESTED: Record<string, Record<string, string>> = {
  ClientBusinessHealth: { stockRunway: 'BusinessHealthStockRunway', profitPerOrder: 'BusinessHealthProfitPerOrder', cac: 'BusinessHealthCac' },
  BusinessHealthProfitPerOrder: { perOrder: 'BusinessHealthProfitAverages' },
  ClientOverview: { ...TOTALS, days: 'ClientOverviewDay', channels: 'ClientChannelSummary', emailCampaigns: 'OverviewEmailSend' },
  EmailPerformance: { campaigns: 'EmailActivityStats', automations: 'EmailActivityStats' },
  EmailInsights: { groups: 'EmailInsightGroup', winningCombinations: 'EmailInsightRow', untriedCombinations: 'EmailUntriedCombination' },
  EmailInsightGroup: { rows: 'EmailInsightRow' },
  ClientOverviewSummary: TOTALS,
  ShopifyInventoryPage: { items: 'ShopifyInventoryItem' },
  ShopifyInventoryItem: { stockPlan: 'ShopifyInventoryStockPlan' },
  NotificationPage: { edges: 'NotificationEdge', pageInfo: 'NotificationPageInfo' },
  NotificationEdge: { node: 'Notification' },
  Notification: { destination: 'NotificationDestination' },
};

/** Adds __typename the way a server would, so the Apollo cache stores sample objects like real ones. */
function withTypename(value: unknown, type: string): unknown {
  if (Array.isArray(value)) return value.map(item => withTypename(item, type));
  if (!value || typeof value !== 'object') return value;
  const tagged: Record<string, unknown> = { ...value, __typename: type };
  for (const [field, nestedType] of Object.entries(NESTED[type] ?? {})) {
    if (field in tagged) tagged[field] = withTypename(tagged[field], nestedType);
  }
  return tagged;
}

function literal(node: ValueNode, variables: Args): unknown {
  switch (node.kind) {
    case 'Variable': return variables[node.name.value];
    case 'IntValue': case 'FloatValue': return Number(node.value);
    case 'StringValue': case 'EnumValue': case 'BooleanValue': return node.value;
    case 'ListValue': return node.values.map(item => literal(item, variables));
    case 'ObjectValue': return Object.fromEntries(node.fields.map(f => [f.name.value, literal(f.value, variables)]));
    default: return null;
  }
}

export type DemoAnswer = { forward: true } | { forward: false; result: { data?: Record<string, unknown> | null; errors?: { message: string; extensions?: Args }[] } };

/** Decides what presentation mode does with one operation: forward it (sign-in only) or answer it here. */
export function demoAnswer(query: DocumentNode, variables: Args = {}): DemoAnswer {
  const op = query.definitions.find((d): d is OperationDefinitionNode => d.kind === 'OperationDefinition');
  const selections = op?.selectionSet.selections ?? [];
  const fields = selections.filter((s): s is FieldNode => s.kind === 'Field' && s.name.value !== '__typename');
  // A root fragment could hide any field, so it is never forwarded and never answered.
  const plain = selections.every(s => s.kind === 'Field');
  if (plain && fields.length && fields.every(f => AUTH_FIELDS.has(f.name.value))) return { forward: true };
  if (op?.operation !== 'query' || !plain) {
    return { forward: false, result: { data: null, errors: [{ message: DEMO_BLOCKED_MESSAGE, extensions: { code: 'PRESENTATION_MODE' } }] } };
  }
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    const fixture = FIXTURES[field.name.value];
    if (!fixture) return { forward: false, result: { data: null, errors: [{ message: `${field.name.value} has no sample data in presentation mode.` }] } };
    const args = Object.fromEntries((field.arguments ?? []).map(a => [a.name.value, literal(a.value, variables)]));
    data[field.alias?.value ?? field.name.value] = withTypename(fixture[1](args), fixture[0]);
  }
  return { forward: false, result: { data } };
}

/** Hides the presenter's real id and email; the role stays so admin screens still render. */
function maskUser(result: any) {
  const me = result?.data?.me;
  return me ? { ...result, data: { ...result.data, me: { ...me, id: 'demo-presenter', email: 'presenter@example.com' } } } : result;
}

/**
 * The body of the Apollo link. Off: forward untouched. On: answer locally; mutations are refused
 * and DEMO_BLOCKED_EVENT fires so the banner can say why.
 */
export function handleDemoOperation<T>(
  operation: { query: DocumentNode; variables?: Args },
  forward: (operation: any) => Observable<T>,
  on = isDemoMode(),
): Observable<T> {
  if (!on) return forward(operation);
  const answer = demoAnswer(operation.query, operation.variables);
  if (answer.forward) return forward(operation).pipe(map(maskUser));
  if (answer.result.errors?.[0]?.message === DEMO_BLOCKED_MESSAGE) globalThis.dispatchEvent?.(new Event(DEMO_BLOCKED_EVENT));
  return of(answer.result as T);
}
