import { cn } from '@/lib/utils';
import type { Client, HealthStatus } from '@/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';

export interface ClientDataCard {
  client: Client;
  status: HealthStatus;
  roas: number;
  cpa: number;
  spend: number;
  revenue: number;
  note: string;
}

interface ClientHealthGridProps {
  clients: ClientDataCard[];
  selectedClientId: string | null;
  onSelectClient: (clientId: string) => void;
}

const STATUS_ORDER: Record<HealthStatus, number> = { bad: 0, warn: 1, stable: 2 };

function formatCurrency(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(n);
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-mono text-sm tabular-nums">{value}</dd>
    </div>
  );
}

export function ClientHealthGrid({
  clients,
  selectedClientId,
  onSelectClient,
}: ClientHealthGridProps) {
  const sorted = [...clients].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Clients</CardTitle>
        <CardDescription>Sorted worst-first. Select a client to scope the chart below.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border">
          {sorted.map(({ client, status, roas, cpa, spend, revenue, note }) => {
            const isSelected = selectedClientId === client.id;
            return (
              <li key={client.id}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => onSelectClient(client.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelectClient(client.id);
                    }
                  }}
                  className={cn(
                    'w-full cursor-pointer rounded-lg px-3 py-3 text-left transition-colors',
                    isSelected ? 'bg-muted ring-1 ring-ring' : 'hover:bg-muted/50',
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <span className="truncate text-sm font-medium">{client.name}</span>
                    <StatusBadge status={status} />
                  </div>
                  {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                    <Metric label="ROAS" value={roas > 0 ? `${roas.toFixed(2)}x` : '—'} />
                    <Metric label="CPA" value={cpa > 0 ? `$${cpa.toFixed(2)}` : '—'} />
                    <Metric label="Spend" value={formatCurrency(spend)} />
                    <Metric label="Revenue" value={formatCurrency(revenue)} />
                  </dl>
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
