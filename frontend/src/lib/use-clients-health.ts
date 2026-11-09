import { useMemo } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_CLIENTS, GET_CLIENTS_OVERVIEW, GET_STOCK_ALERTS } from '@/lib/graphql';
import { computeDateRange, parseRangePreset, type DateRangePreset } from '@/lib/date-range';
import { evaluateHealth, type ClientHealthItem } from '@/lib/client-health';
import { useRules } from '@/context/RulesContext';
import { useOrganization } from '@/context/OrganizationContext';
import type { Client, ClientOverviewSummary, ClientOverviewTotals, Notification, ThresholdRules } from '@/types';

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

  const {
    data: clientsData,
    loading: clientsLoading,
    error: clientsError,
    refetch: refetchClients,
  } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { organizationId },
    skip: skip || organizationLoading,
  });

  const {
    data: overviewData,
    loading: overviewLoading,
    error: overviewError,
    refetch: refetchOverview,
  } = useQuery<{ clientsOverview: ClientOverviewSummary[] }>(GET_CLIENTS_OVERVIEW, {
    variables: { organizationId, from, to },
    skip: skip || organizationLoading,
  });

  // Low-stock alerts are opened by the backend check, so the dashboard only reads them.
  const {
    data: stockAlertData,
    refetch: refetchStockAlerts,
  } = useQuery<{ stockAlerts: Notification[] }>(GET_STOCK_ALERTS, {
    variables: {},
    skip: skip || organizationLoading,
  });

  const items = useMemo<ClientHealthItem[]>(() => {
    if (skip) return [];

    const clientsList = clientsData?.clients ?? [];
    const clientMap = new Map(clientsList.map((c) => [c.id, c]));
    const summaries = overviewData?.clientsOverview ?? [];

    const result: ClientHealthItem[] = [];
    const seenClientIds = new Set<string>();

    for (const summary of summaries) {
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
  }, [skip, clientsData?.clients, overviewData?.clientsOverview, rules]);

  const stockAlerts = useMemo(() => stockAlertData?.stockAlerts ?? [], [stockAlertData?.stockAlerts]);

  const loading = !skip && (organizationLoading || clientsLoading || overviewLoading);
  const error = clientsError || overviewError;

  const refetch = async () => {
    await Promise.all([
      refetchClients?.(),
      refetchOverview?.({ organizationId, from, to }),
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
