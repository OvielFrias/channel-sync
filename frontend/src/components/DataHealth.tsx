import { useMemo } from 'react';
import { useQuery } from '@apollo/client/react';
import type { ClientHealthItem } from '@/lib/client-health';
import { platformLabel } from '@/lib/connection-label';
import { GET_ALL_INTEGRATIONS } from '@/lib/graphql';
import { formatAgo, isStale } from '@/lib/relative-time';
import { ROUTES } from '@/lib/routes';
import type { Integration } from '@/types';
import { Link } from '@/components/ui/link';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';

const MAX_ROWS = 5;

interface Issue {
  id: string;
  clientId: string;
  clientName: string;
  reason: string;
}

const PLATFORM_NOUNS: Record<string, { brand: string; label: string }> = {
  shopify: { brand: 'Shopify', label: 'Shopify store' },
  meta_ads: { brand: 'Meta', label: 'Meta ad account' },
};

function platformNouns(platform: string) {
  const brand = platformLabel(platform);
  return PLATFORM_NOUNS[platform] ?? { brand, label: brand };
}

/** Connection, sync and channel gaps that make the portfolio numbers less trustworthy. */
function buildIssues(items: ClientHealthItem[], integrations: Integration[]): Issue[] {
  const names = new Map(items.map((item) => [item.client.id, item.client.name]));
  const issues: Issue[] = [];

  for (const integration of integrations) {
    const clientName = names.get(integration.clientId);
    if (!integration.enabled || !clientName) continue;
    const { brand, label } = platformNouns(integration.platform);
    if (integration.connectionStatus === 'awaiting_install') {
      issues.push({
        id: `install:${integration.id}`,
        clientId: integration.clientId,
        clientName,
        reason: `${brand} install not finished`,
      });
    } else if (integration.connectionStatus === 'not_registered') {
      issues.push({
        id: `register:${integration.id}`,
        clientId: integration.clientId,
        clientName,
        reason: `${label} not registered`,
      });
    }
  }

  for (const item of items) {
    if (!isStale(item.summary.lastDataAt)) continue;
    const ago = formatAgo(item.summary.lastDataAt);
    if (!ago) continue;
    issues.push({
      id: `stale:${item.client.id}`,
      clientId: item.client.id,
      clientName: item.client.name,
      reason: `No new data for ${ago.replace(' ago', '')}`,
    });
  }

  const platforms = new Map<string, Set<string>>();
  for (const integration of integrations) {
    const known = platforms.get(integration.clientId) ?? new Set<string>();
    known.add(integration.platform);
    platforms.set(integration.clientId, known);
  }

  for (const item of items) {
    const connected = platforms.get(item.client.id);
    if (!item.summary.hasShopify && !connected?.has('shopify')) {
      issues.push({
        id: `missing-shopify:${item.client.id}`,
        clientId: item.client.id,
        clientName: item.client.name,
        reason: 'No Shopify store — revenue and MER are missing',
      });
    }
    if (!item.summary.hasMeta && !connected?.has('meta_ads')) {
      issues.push({
        id: `missing-meta:${item.client.id}`,
        clientId: item.client.id,
        clientName: item.client.name,
        reason: 'No Meta ad account — spend, MER and CPA are missing',
      });
    }
  }

  return issues;
}

/** One row per client, its reasons joined in priority order, so a client with two broken connections reads once. */
function groupByClient(issues: Issue[]): Issue[] {
  const byClient = new Map<string, Issue>();
  for (const issue of issues) {
    const row = byClient.get(issue.clientId);
    if (row) row.reason = `${row.reason} · ${issue.reason}`;
    else byClient.set(issue.clientId, { ...issue, id: issue.clientId });
  }
  return [...byClient.values()];
}

/** Most recent `lastDataAt` across clients, for the all-clear line. */
function latestUpdate(items: ClientHealthItem[]): string | null {
  let latest: string | null = null;
  let latestTime = -Infinity;
  for (const item of items) {
    const value = item.summary.lastDataAt;
    if (!value) continue;
    const time = Date.parse(value);
    if (Number.isNaN(time) || time <= latestTime) continue;
    latest = value;
    latestTime = time;
  }
  return latest;
}

/** Compact right-column panel listing connections, syncs and channels that need a look. */
export function DataHealth({ items }: { items: ClientHealthItem[] }) {
  const { data, loading, error } = useQuery<{ allIntegrations: Integration[] }>(GET_ALL_INTEGRATIONS);

  const issues = useMemo(
    () => groupByClient(buildIssues(items, data?.allIntegrations ?? [])),
    [items, data],
  );

  const latestAgo = formatAgo(latestUpdate(items));
  const visible = issues.slice(0, MAX_ROWS);

  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          Data health
          {issues.length > 0 && (
            <span className="rounded-full bg-warning/10 px-1.5 text-xs font-medium tabular-nums text-warning">
              {issues.length}
            </span>
          )}
        </span>
      }
      action={
        <Link
          href={ROUTES.connections}
          className="text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          Connections
        </Link>
      }
    >
      {loading && !data ? (
        <div className="space-y-1" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : error ? (
        <p className="text-sm text-muted-foreground">Couldn&apos;t load connection status.</p>
      ) : issues.length === 0 ? (
        <p className="flex items-center gap-2.5 py-2 text-sm">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
          All connections are syncing.{latestAgo && ` Last update ${latestAgo}.`}
        </p>
      ) : (
        <>
          <ul className="divide-y">
            {visible.map((issue) => (
              <li key={issue.id}>
                <Link
                  href={ROUTES.clientDetail(issue.clientId)}
                  className="-mx-2 flex items-start gap-2.5 rounded-md px-2 py-2 transition-colors hover:bg-muted/50"
                >
                  <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-warning" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{issue.clientName}</span>
                    <span className="block text-xs text-muted-foreground">{issue.reason}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {issues.length > MAX_ROWS && (
            <Link
              href={ROUTES.connections}
              className="mt-2 inline-block text-xs text-muted-foreground hover:text-foreground"
            >
              {issues.length - MAX_ROWS} more
            </Link>
          )}
        </>
      )}
    </Section>
  );
}
