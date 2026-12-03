import { useCallback, useMemo } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS, GET_CLIENTS_OVERVIEW, GET_STOCK_ALERTS } from '@/lib/graphql';
import { computeDateRange, parseRangePreset, type DateRangePreset } from '@/lib/date-range';
import { evaluateHealth, type ClientHealthItem } from '@/lib/client-health';
import { useFollowedPages } from '@/lib/paged-query';
import { useRules } from '@/context/RulesContext';
import { useOrganization } from '@/context/OrganizationContext';
import type { Client, ClientOverviewSummary, ClientOverviewTotals, Notification, ThresholdRules } from '@/types';

/** Clients per page: what the server answers by default, and the most it answers at once. */
const PAGE_SIZE = 500;
/** The client list answers at most 100 rows per call, so its pages are smaller. */
const CLIENT_LIST_PAGE_SIZE = 100;

export interface UseClientsHealthOptions {
  skip?: boolean;
  rules?: ThresholdRules;
}

export interface UseClientsHealthResult {
  items: ClientHealthItem[];
  /** Persisted, still-open alerts for the same clients; empty while they load or when none exist. */
  stockAlerts: Notification[];
  loading: boolean;
  error?: Error;
  refetch: () => Promise<void>;
}

export function useClientsHealth(
  range?: DateRangePreset | { from: string; to: string } | string,
  options?: UseClientsHealthOptions,
): UseClientsHealthResult {
  const { rules: contextRules } = useRules();
  const rules = options?.rules ?? contextRules;
  const skip = options?.skip ?? false;
  const { organizationId, loading: organizationLoading } = useOrganization();

  const { from, to } = useMemo(() => {
    if (typeof range === 'object' && range !== null && 'from' in range && 'to' in range) {
      return range;
    }
    const preset = parseRangePreset(typeof range === 'string' ? range : undefined);
    return computeDateRange(preset);
  }, [range]);

  const enabled = !skip && !organizationLoading;

  // clients() pages at 100 by default, and its first page names only the first 100. Follow it too,
  // so a name is available for every summary the overview returns.
  const {
    data: clientsData,
    loading: clientsLoading,
    error: clientsError,
    refetch: refetchClients,
    client: apollo,
  } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { organizationId, limit: CLIENT_LIST_PAGE_SIZE },
    skip: !enabled,
  });

  const {
    data: overviewData,
    loading: overviewLoading,
    error: overviewError,
    refetch: refetchOverview,
  } = useQuery<{ clientsOverview: ClientOverviewSummary[] }>(GET_CLIENTS_OVERVIEW, {
    variables: { organizationId, from, to, limit: PAGE_SIZE },
    skip: !enabled,
  });

  // Low-stock alerts are opened by the backend check, so the dashboard only reads them.
  const {
    data: stockAlertData,
    refetch: refetchStockAlerts,
  } = useQuery<{ stockAlerts: Notification[] }>(GET_STOCK_ALERTS, {
    variables: {},
    skip: !enabled,
  });

  const resetKey = `${organizationId ?? ''}|${from}|${to}`;
  const clientCursor = useCallback((row: Client) => row.id, []);
  const summaryCursor = useCallback((row: ClientOverviewSummary) => row.clientId, []);

  const clients = useFollowedPages<Client>({
    enabled,
    resetKey,
    firstPage: clientsData?.clients,
    pageSize: CLIENT_LIST_PAGE_SIZE,
    cursorOf: clientCursor,
    fetchPage: async after => (await apollo!.query<{ clients: Client[] }>({
      query: GET_CLIENTS,
      variables: { organizationId, limit: CLIENT_LIST_PAGE_SIZE, after },
      fetchPolicy: 'network-only',
    })).data?.clients ?? [],
  });

  const summaries = useFollowedPages<ClientOverviewSummary>({
    enabled,
    resetKey,
    firstPage: overviewData?.clientsOverview,
    pageSize: PAGE_SIZE,
    cursorOf: summaryCursor,
    fetchPage: async after => (await apollo!.query<{ clientsOverview: ClientOverviewSummary[] }>({
      query: GET_CLIENTS_OVERVIEW,
      variables: { organizationId, from, to, limit: PAGE_SIZE, after },
      fetchPolicy: 'network-only',
    })).data?.clientsOverview ?? [],
  });

  const items = useMemo<ClientHealthItem[]>(() => {
    if (skip) return [];

    const clientsList = clients.rows;
    const clientMap = new Map(clientsList.map((client) => [client.id, client]));

    const result: ClientHealthItem[] = [];
    const seenClientIds = new Set<string>();

    for (const summary of summaries.rows) {
      const client = clientMap.get(summary.clientId) ?? {
        id: summary.clientId,
        name: summary.clientId,
        reportingTimezone: 'UTC',
      };
      seenClientIds.add(summary.clientId);
      const health = evaluateHealth(summary, rules);
      result.push({ client, summary, health });
    }

    for (const client of clientsList) {
      if (!seenClientIds.has(client.id)) {
        const emptyTotals: ClientOverviewTotals = {
          spend: 0,
          revenue: 0,
          orders: 0,
          metaRevenue: 0,
          metaConversions: 0,
          impressions: 0,
          clicks: 0,
          sessions: null,
          mer: null,
          blendedCpa: null,
          aov: null,
          metaRoas: null,
          ctr: null,
          cpm: null,
          conversionRate: null,
        };
        const fallbackSummary: ClientOverviewSummary = {
          clientId: client.id,
          currency: 'USD',
          mixedCurrency: false,
          isMock: false,
          hasShopify: false,
          hasMeta: false,
          lastDataAt: null,
          totals: emptyTotals,
          previousTotals: emptyTotals,
        };
        result.push({
          client,
          summary: fallbackSummary,
          health: evaluateHealth(fallbackSummary, rules),
        });
      }
    }

    return result;
  }, [skip, clients.rows, summaries.rows, rules]);

  const stockAlerts = useMemo(() => stockAlertData?.stockAlerts ?? [], [stockAlertData?.stockAlerts]);

  const loading = enabled && (clientsLoading || overviewLoading || clients.loading || summaries.loading);
  const error = clientsError || overviewError || clients.error || summaries.error;

  const refetch = async () => {
    clients.restart();
    summaries.restart();
    await Promise.all([
      refetchClients?.(),
      refetchOverview?.(),
      refetchStockAlerts?.(),
    ]);
  };

  return {
    items,
    stockAlerts,
    loading,
    error,
    refetch,
  };
}
