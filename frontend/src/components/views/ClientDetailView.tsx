import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import {
  GET_CLIENTS,
  GET_CLIENT_NOTES,
  GET_INTEGRATIONS,
  GET_META_INSIGHTS,
  SET_INTEGRATION_ENABLED,
  SYNC_META_INSIGHTS,
  UPDATE_CLIENT,
  DELETE_CLIENT_NOTE,
} from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { useRules } from '@/context/RulesContext';
import { evaluateClients, type ClientHealth } from '@/lib/client-health';
import { cn, formatCurrency } from '@/lib/utils';
import type { Client, ClientNote, Integration, MetaAdsInsight } from '@/types';
import type { DailyPoint } from '@/components/TrendOverlayChart';
import { TrendOverlayChart } from '@/components/TrendOverlayChart';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Link } from '@/components/ui/link';
import { Page, PageBody } from '@/components/ui/page-layout';
import { PageHeader } from '@/components/ui/page-header';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';
import { StatStrip } from '@/components/ui/stat-strip';
import { StatusDot } from '@/components/ui/status-dot';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { NoteDialog, NOTES_FROM, NOTES_TO } from '@/components/views/clients/note-dialog';
import { ConnectPlatformDialog } from '@/components/views/clients/connect-platform-dialog';

const NO_CLIENTS: Client[] = [];
const NO_INSIGHTS: MetaAdsInsight[] = [];

const NOTE_TYPE_LABEL: Record<ClientNote['type'], string> = {
  PROMO: 'Promo',
  SITE_TEST: 'Site test',
  OTHER: 'Other',
};

function Notice({ text }: { text: string }) {
  return (
    <p role="status" className={cn('text-sm', text.startsWith('Error:') ? 'text-destructive' : 'text-success')}>
      {text}
    </p>
  );
}

function Switch({
  checked,
  onCheckedChange,
  label,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onCheckedChange(!checked)}
      className={cn('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors', checked ? 'bg-primary' : 'bg-input')}
    >
      <span className={cn('size-4 rounded-full bg-background transition-transform', checked ? 'translate-x-4' : 'translate-x-0.5')} />
    </button>
  );
}

/** Daily points for one client, scoped the same way TrendsView scopes a single client. */
function useClientDailyPoints(client: Client | undefined, clients: Client[], insights: MetaAdsInsight[]): DailyPoint[] {
  return useMemo(() => {
    if (!client || insights.length === 0) return [];
    const idx = clients.findIndex((c) => c.id === client.id);
    const multiplier = idx === 1 ? 0.8 : idx === 2 ? 1.4 : 1.0;
    return insights.map((d) => {
      const spend = Number((d.spend * multiplier).toFixed(2));
      const revenue = Number((d.conversionValue * 1.15 * multiplier).toFixed(2));
      const label = new Date(d.date + 'T00:00:00Z').toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });
      return { date: d.date, label, spend, revenue, roas: spend > 0 ? Number((revenue / spend).toFixed(2)) : 0 };
    });
  }, [client, clients, insights]);
}

function nextStep(health: ClientHealth): string {
  if (health.breaches.roas) return 'Refresh ad creative and rebalance campaigns to lift ROAS back above the floor.';
  if (health.breaches.cpa) return 'Reallocate spend away from the campaigns driving CPA above the ceiling.';
  return 'Reorder the low-stock product before it sells out.';
}

export function ClientDetailView({ clientId }: { clientId: string }) {
  const { isAdmin } = useAuth();
  const { rules } = useRules();
  const [notice, setNotice] = useState<string | null>(null);

  // Client picker + scoped data
  const clientsQuery = useQuery<{ clients: Client[] }>(GET_CLIENTS);
  const clients = clientsQuery.data?.clients ?? NO_CLIENTS;
  const healthList = useMemo(() => evaluateClients(clients, rules), [clients, rules]);
  const client = clients.find((c) => c.id === clientId);
  const health = healthList.find((h) => h.client.id === clientId);

  const integrationsQuery = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId },
  });
  const integrations = integrationsQuery.data?.integrations ?? [];

  const notesQuery = useQuery<{ clientNotes: ClientNote[] }>(GET_CLIENT_NOTES, {
    variables: { clientId, from: NOTES_FROM, to: NOTES_TO },
  });
  const notes = notesQuery.data?.clientNotes ?? [];

  const insightsQuery = useQuery<{ metaAdsInsights: MetaAdsInsight[] }>(GET_META_INSIGHTS);
  const dailyPoints = useClientDailyPoints(
    client,
    clients,
    insightsQuery.data?.metaAdsInsights ?? NO_INSIGHTS,
  );

  // Mutations
  const [updateClient] = useMutation(UPDATE_CLIENT);
  const [setIntegrationEnabled] = useMutation(SET_INTEGRATION_ENABLED);
  const [syncMeta] = useMutation<{ syncMetaInsights: number }>(SYNC_META_INSIGHTS);
  const [deleteNote] = useMutation(DELETE_CLIENT_NOTE);

  // Dialogs and transient UI state
  const [connectOpen, setConnectOpen] = useState(false);
  const [noteDialog, setNoteDialog] = useState<{ note: ClientNote | null } | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // Settings form
  const [editTz, setEditTz] = useState('');
  const [savingTz, setSavingTz] = useState(false);

  const handleSyncMeta = async (integrationId: string) => {
    try {
      setSyncingId(integrationId);
      const res = await syncMeta({ variables: { integrationId, isMock: false } });
      setNotice(`Stored ${res.data?.syncMetaInsights ?? 0} daily Meta metrics.`);
    } catch (err: any) {
      setNotice(`Error: ${err.message}`);
    } finally {
      setSyncingId(null);
    }
  };

  const handleToggleIntegration = async (id: string, currentEnabled: boolean) => {
    try {
      await setIntegrationEnabled({ variables: { id, enabled: !currentEnabled } });
      await integrationsQuery.refetch();
    } catch (err: any) {
      setNotice(`Error: ${err.message}`);
    }
  };

  const handleDeleteNote = async (id: string) => {
    try {
      await deleteNote({ variables: { id } });
      await notesQuery.refetch();
    } catch (err: any) {
      setNotice(`Error: ${err.message}`);
    }
  };

  const handleSaveTimezone = async () => {
    if (!client) return;
    setSavingTz(true);
    try {
      await updateClient({
        variables: {
          id: client.id,
          name: client.name,
          reportingTimezone: editTz.trim() || client.reportingTimezone,
        },
      });
      setEditTz('');
      setNotice('Client updated.');
      await clientsQuery.refetch();
    } catch (err: any) {
      setNotice(`Error: ${err.message}`);
    } finally {
      setSavingTz(false);
    }
  };

  if (clientsQuery.loading) {
    return (
      <Page>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }

  if (!client || !health) {
    return (
      <Page>
        <EmptyState
          title="Client not found"
          description="This account doesn't exist or isn't shared with you."
          action={<Link href="/clients" className="text-sm text-accent-blue underline-offset-4 hover:underline">Back to Clients</Link>}
        />
      </Page>
    );
  }

  return (
    <Page>
      {notice && <Notice text={notice} />}

      <PageHeader
        back={{ href: '/clients', label: 'Clients' }}
        title={client.name}
        actions={
          <span className="flex items-center gap-2">
            <StatusDot status={health.status} />
            <span aria-hidden className="text-muted-foreground">
              ·
            </span>
            <span className="text-xs text-muted-foreground">{client.reportingTimezone}</span>
          </span>
        }
      />

      {health.status !== 'stable' && (
        <div className="rounded-md border px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusDot status={health.status} dotOnly />
            <span>{health.reasons.join(' · ')}</span>
            <span className="text-muted-foreground">
              <span className="font-medium text-foreground">Next step:</span> {nextStep(health)}
            </span>
          </div>
        </div>
      )}

      <StatStrip
        items={[
          { label: 'ROAS', value: `${health.roas}x` },
          { label: 'CPA', value: formatCurrency(health.cpa, 2) },
          { label: 'Spend', value: formatCurrency(health.spend) },
          { label: 'Revenue', value: formatCurrency(health.revenue) },
          { label: 'Stock runway', value: `${health.stockDays} days` },
        ]}
      />

      <PageBody
        aside={
          <>
            <Section
              fill
              title="Notes"
              action={
                <Button size="sm" variant="outline" onClick={() => setNoteDialog({ note: null })}>
                  <Plus className="size-4" />
                  Add note
                </Button>
              }
            >
              {notes.length === 0 ? (
                <p className="text-sm text-muted-foreground">No notes yet.</p>
              ) : (
                <div className="divide-y">
                  {notes.map((note) => (
                    <article key={note.id} className="flex items-start justify-between gap-4 py-2">
                      <div className="min-w-0">
                        <div className="text-xs text-muted-foreground">
                          {NOTE_TYPE_LABEL[note.type]} ·{' '}
                          {new Date(note.startDate).toLocaleDateString()}
                          {note.endDate && ` – ${new Date(note.endDate).toLocaleDateString()}`}
                          {note.status && ` · ${note.status}`}
                        </div>
                        <h3 className="mt-1 text-sm font-medium">{note.title}</h3>
                        <p className="mt-1 text-sm text-muted-foreground">{note.body}</p>
                        {note.result && <p className="mt-1 text-xs">Result: {note.result}</p>}
                        {note.url && (
                          <a
                            href={note.url}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-1 inline-block break-all text-xs text-accent-blue underline-offset-4 hover:underline"
                          >
                            {note.url}
                          </a>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button variant="ghost" size="icon-sm" aria-label="Edit note" onClick={() => setNoteDialog({ note })}>
                          <Pencil className="size-4" />
                        </Button>
                        <Button variant="ghost" size="icon-sm" aria-label="Delete note" onClick={() => handleDeleteNote(note.id)}>
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </Section>

            {isAdmin && (
              <Section title="Settings">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveTimezone();
                  }}
                  className="flex items-end gap-2"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Label htmlFor="client-tz">Reporting timezone</Label>
                    <Input
                      id="client-tz"
                      value={editTz !== '' ? editTz : client.reportingTimezone}
                      onChange={(e) => setEditTz(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="sm" variant="outline" disabled={savingTz}>
                    {savingTz ? 'Saving…' : 'Save'}
                  </Button>
                </form>
              </Section>
            )}

            <div className="hidden fhd:contents">
              <Section fill title="Daily">
                {dailyPoints.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No daily metrics yet.</p>
                ) : (
                  <Table className="text-xs [&_td]:px-2 [&_td]:py-1.5 [&_th]:h-8 [&_th]:px-2">
                    <TableHeader className="sticky top-0 bg-background">
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead className="text-right">Spend</TableHead>
                        <TableHead className="text-right">Revenue</TableHead>
                        <TableHead className="text-right">ROAS</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {[...dailyPoints].reverse().map((d) => (
                        <TableRow key={d.date}>
                          <TableCell className="whitespace-nowrap font-medium">{d.label}</TableCell>
                          <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                            {formatCurrency(d.spend, 2)}
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums">
                            {formatCurrency(d.revenue, 2)}
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums">{d.roas}x</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Section>
            </div>
          </>
        }
      >
        <Section
          title="Spend vs revenue"
          description="Meta ad spend and Shopify revenue for this client."
        >
          <TrendOverlayChart data={dailyPoints} />
        </Section>

        <Section
          title="Integrations"
          action={
            isAdmin ? (
              <Button size="sm" variant="outline" onClick={() => setConnectOpen(true)}>
                <Plus className="size-4" />
                Connect platform
              </Button>
            ) : undefined
          }
        >
          {integrations.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No platforms connected yet.
              {isAdmin
                ? ' Use "Connect platform" to add Shopify or Meta Ads.'
                : ' An admin can connect Shopify or Meta Ads.'}
            </p>
          ) : (
            <div className="divide-y">
              {integrations.map((intg) => (
                <div key={intg.id} className="flex items-center justify-between gap-4 py-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium capitalize">{intg.platform.replace('_', ' ')}</div>
                    <div className="truncate font-mono text-xs text-muted-foreground" title={intg.sourceAccountId}>
                      {intg.sourceAccountId}
                    </div>
                    <div className="text-xs text-muted-foreground">{intg.sourceTimezone}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {isAdmin && intg.platform === 'meta_ads' && intg.enabled && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={syncingId === intg.id}
                        onClick={() => handleSyncMeta(intg.id)}
                      >
                        {syncingId === intg.id ? 'Syncing…' : 'Sync last 7 days'}
                      </Button>
                    )}
                    {isAdmin ? (
                      <Switch
                        checked={intg.enabled}
                        onCheckedChange={() => handleToggleIntegration(intg.id, intg.enabled)}
                        label={intg.enabled ? 'Disable integration' : 'Enable integration'}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">{intg.enabled ? 'Enabled' : 'Disabled'}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>

      </PageBody>

      {connectOpen && (
        <ConnectPlatformDialog
          client={client}
          onClose={() => setConnectOpen(false)}
          onSaved={async (message) => {
            setConnectOpen(false);
            setNotice(message);
            await integrationsQuery.refetch();
          }}
        />
      )}

      {noteDialog && (
        <NoteDialog
          clientId={client.id}
          note={noteDialog.note}
          onClose={() => setNoteDialog(null)}
          onSaved={() => {
            setNoteDialog(null);
            notesQuery.refetch();
          }}
        />
      )}
    </Page>
  );
}
