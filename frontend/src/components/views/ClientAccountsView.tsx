import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { ChevronRight, Plus } from 'lucide-react';
import { CREATE_CLIENT, GET_CLIENTS, GET_INTEGRATIONS } from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { useRules } from '@/context/RulesContext';
import { evaluateClients } from '@/lib/client-health';
import { navigate } from '@/lib/router';
import { formatCurrency } from '@/lib/utils';
import type { Client, HealthStatus, Integration } from '@/types';
import { BarList } from '@/components/ui/bar-list';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Page, PageBody } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Section } from '@/components/ui/section';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { StatStrip } from '@/components/ui/stat-strip';
import { StatusDot } from '@/components/ui/status-dot';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Link } from '@/components/ui/link';
import { PortfolioMix } from '@/components/PortfolioMix';

const TIMEZONES = [
  { value: 'America/Denver', label: 'America/Denver (Mountain)' },
  { value: 'America/New_York', label: 'America/New_York (Eastern)' },
  { value: 'America/Chicago', label: 'America/Chicago (Central)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (Pacific)' },
  { value: 'UTC', label: 'UTC' },
];

const NO_CLIENTS: Client[] = [];

function Notice({ text }: { text: string }) {
  return (
    <p role="status" className="text-sm text-success">
      {text}
    </p>
  );
}

/** A status breakdown bar row: coloured dot, then the status label. */
function StatusLabel({ status, label }: { status: HealthStatus; label: string }) {
  return (
    <span className="flex items-center gap-2">
      <StatusDot status={status} dotOnly />
      {label}
    </span>
  );
}

function NewClientDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('America/Denver');
  const [error, setError] = useState<string | null>(null);
  const [createClient, { loading }] = useMutation(CREATE_CLIENT);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      await createClient({ variables: { name: name.trim(), reportingTimezone: timezone } });
      onSaved('Client created.');
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New client account</DialogTitle>
          <DialogDescription>
            Add a brand to ChannelSync to track cross-platform marketing metrics.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <p className="text-sm text-destructive">Error: {error}</p>}
          <div className="space-y-1.5">
            <Label htmlFor="client-name">Client name</Label>
            <Input
              id="client-name"
              placeholder="e.g. Acme Apparel Co"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="client-new-tz">Reporting timezone</Label>
            <Select id="client-new-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? 'Creating…' : 'Create client'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Connected platforms for a client row — kept as its own query so the list stays a single query. */
function PlatformNames({ clientId }: { clientId: string }) {
  const { data } = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId },
  });
  const platforms = Array.from(new Set((data?.integrations ?? []).map((i) => i.platform)));
  if (platforms.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="whitespace-nowrap text-xs text-muted-foreground">
      {platforms.map((platform) => platform.replace('_', ' ')).join(', ')}
    </span>
  );
}

export function ClientAccountsView() {
  const { isAdmin } = useAuth();
  const { rules } = useRules();
  const [notice, setNotice] = useState<string | null>(null);
  const [showNewClient, setShowNewClient] = useState(false);

  const { data, loading, refetch } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { limit: 100 },
  });
  const clients = data?.clients ?? NO_CLIENTS;
  const health = useMemo(() => evaluateClients(clients, rules), [clients, rules]);

  const summary = useMemo(() => {
    const spend = health.reduce((acc, entry) => acc + entry.spend, 0);
    const revenue = health.reduce((acc, entry) => acc + entry.revenue, 0);
    return {
      needsAttention: health.filter((entry) => entry.status !== 'stable').length,
      spend,
      revenue,
      roas: spend > 0 ? revenue / spend : 0,
    };
  }, [health]);

  const statusCounts = useMemo(() => {
    const counts: Record<HealthStatus, number> = { bad: 0, warn: 0, stable: 0 };
    for (const entry of health) counts[entry.status] += 1;
    return counts;
  }, [health]);

  const handleNewClientDialogClosed = async (message?: string) => {
    setShowNewClient(false);
    if (message) {
      setNotice(message);
      await refetch();
    }
  };

  return (
    <Page>
      {showNewClient && (
        <NewClientDialog
          onClose={() => setShowNewClient(false)}
          onSaved={handleNewClientDialogClosed}
        />
      )}

      <PageHeader
        title="Clients"
        description="Every account, checked against your alert rules."
        actions={
          isAdmin ? (
            <Button size="sm" onClick={() => setShowNewClient(true)}>
              <Plus className="size-4" />
              New client
            </Button>
          ) : undefined
        }
      />

      {!loading && clients.length > 0 && (
        <StatStrip
          items={[
            { label: 'Clients', value: health.length },
            { label: 'Needs attention', value: summary.needsAttention },
            { label: 'Ad spend', value: formatCurrency(summary.spend) },
            { label: 'Store revenue', value: formatCurrency(summary.revenue) },
            { label: 'Blended ROAS', value: `${summary.roas.toFixed(2)}x` },
          ]}
        />
      )}

      {notice && <Notice text={notice} />}

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : clients.length === 0 ? (
        <EmptyState
          title="No clients yet"
          description={isAdmin ? 'Add your first client to start tracking metrics.' : 'No clients are shared with you.'}
          action={
            isAdmin ? (
              <Button size="sm" onClick={() => setShowNewClient(true)}>
                <Plus className="size-4" />
                New client
              </Button>
            ) : undefined
          }
        />
      ) : (
        <PageBody
          aside={
            <>
              <Section title="Status">
                <BarList
                  items={[
                    {
                      key: 'bad',
                      label: <StatusLabel status="bad" label="Needs attention" />,
                      value: statusCounts.bad,
                    },
                    {
                      key: 'warn',
                      label: <StatusLabel status="warn" label="Stock warning" />,
                      value: statusCounts.warn,
                    },
                    {
                      key: 'stable',
                      label: <StatusLabel status="stable" label="On track" />,
                      value: statusCounts.stable,
                    },
                  ]}
                />
              </Section>

              <div className="hidden fhd:contents">
                <Section title="Portfolio mix">
                  <PortfolioMix health={health} />
                </Section>
              </div>
            </>
          }
        >
          <Section fill title="All clients">
            <ul className="divide-y sm:hidden">
              {health.map((entry) => {
                const href = `/clients/${entry.client.id}`;
                return (
                  <li key={entry.client.id}>
                    <Link
                      href={href}
                      className="flex items-center gap-3 py-2 transition-colors hover:bg-muted/50"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-foreground">{entry.client.name}</div>
                        <StatusDot status={entry.status} className="mt-1" />
                        <p className="mt-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                          ROAS {entry.roas.toFixed(2)}x · CPA {formatCurrency(entry.cpa, 2)}
                        </p>
                      </div>
                      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                );
              })}
            </ul>
            <div className="hidden sm:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">ROAS</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">CPA</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">Spend</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">Revenue</TableHead>
                    <TableHead className="w-8">
                      <span className="sr-only">Open</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {health.map((entry) => {
                    const href = `/clients/${entry.client.id}`;
                    return (
                      <TableRow
                        key={entry.client.id}
                        className="cursor-pointer"
                        onClick={() => navigate(href)}
                      >
                        <TableCell className="p-2 font-medium text-foreground">
                          <div className="min-w-0">
                            <div className="truncate">{entry.client.name}</div>
                            <PlatformNames clientId={entry.client.id} />
                          </div>
                        </TableCell>
                        <TableCell className="p-2">
                          <StatusDot status={entry.status} />
                        </TableCell>
                        <TableCell className="p-2 text-right font-mono tabular-nums">{entry.roas}x</TableCell>
                        <TableCell className="hidden p-2 text-right font-mono tabular-nums text-muted-foreground sm:table-cell">
                          {formatCurrency(entry.cpa, 2)}
                        </TableCell>
                        <TableCell className="hidden p-2 text-right font-mono tabular-nums text-muted-foreground sm:table-cell">
                          {formatCurrency(entry.spend)}
                        </TableCell>
                        <TableCell className="hidden p-2 text-right font-mono tabular-nums sm:table-cell">
                          {formatCurrency(entry.revenue)}
                        </TableCell>
                        <TableCell className="p-2 text-right">
                          <ChevronRight aria-hidden className="ml-auto size-4 text-muted-foreground" />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </Section>
        </PageBody>
      )}
    </Page>
  );
}
