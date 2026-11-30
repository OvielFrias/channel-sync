import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import {
  GET_CLIENTS,
  GET_CLIENT_BUSINESS_HEALTH,
  GET_CLIENT_NOTES,
  GET_CLIENT_OVERVIEW,
  GET_CLIENTS_OVERVIEW,
  GET_INTEGRATIONS,
  GET_ORGANIZATIONS,
  DELETE_CLIENT,
  DELETE_CLIENT_NOTE,
} from '@/lib/graphql';
import { clientRemovalNotes, managesOrganization } from '@/lib/removal';
import { ROUTES } from '@/lib/routes';
import { navigate, replaceNavigate } from '@/lib/router';
import { closedDateRange, formatDateIso, formatRangeLabel, parseCustomRange, reportingToday, type DateRangeValue } from '@/lib/date-range';
import { useAuth } from '@/context/AuthContext';
import { useRules } from '@/context/RulesContext';
import { useOrganization } from '@/context/OrganizationContext';
import { evaluateHealth } from '@/lib/client-health';
import { parseInvestigationFocus } from '@/lib/investigations';
import { InvestigationContext } from '@/components/InvestigationContext';
import type { ClientBusinessHealth } from '@/lib/business-health';
import { BusinessHealthTab } from '@/components/views/clients/detail/BusinessHealthTab';
import { BusinessSettingsTab } from '@/components/views/clients/detail/BusinessSettingsTab';
import { cn } from '@/lib/utils';
import type { Client, ClientNote, ClientOverview, HealthStatus, Integration, Organization } from '@/types';
import { ConfirmRemoveDialog } from '@/components/ConfirmRemoveDialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Link } from '@/components/ui/link';
import { Page } from '@/components/ui/page-layout';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { NoteDialog, NOTES_FROM, NOTES_TO } from '@/components/views/clients/note-dialog';
import { ConnectPlatformDialog } from '@/components/views/clients/connect-platform-dialog';
import {
  AdsTab,
  EmailTab,
  InventoryTab,
  needsConnectionSetup,
} from '@/components/views/clients/channels';
import type { DateRangeSelection } from '@/components/views/clients/detail/DateRangePicker';
import {
  ClientHeader,
  KpiStrip,
  NotesTab,
  OverviewTab,
  TimezoneDialog,
  computeDateRange,
  parseRangePreset,
} from '@/components/views/clients/detail';

const NO_CLIENTS: Client[] = [];
const VALID_TABS = ['overview', 'inventory', 'ads', 'email', 'notes', 'business-health', 'business-settings'] as const;
type TabKey = (typeof VALID_TABS)[number];

/** Warning dot plus screen-reader text on a tab whose connection needs setup. */
function SetupMarker({ label }: { label: string }) {
  return (
    <>
      <span aria-hidden title={label} className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="sr-only">{label}</span>
    </>
  );
}

function subscribeToUrl(listener: () => void) {
  window.addEventListener('popstate', listener);
  window.addEventListener('channel-sync:navigate', listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener('channel-sync:navigate', listener);
  };
}

function getSearchSnapshot() {
  return window.location.search;
}

function Notice({ text }: { text: string }) {
  return (
    <p
      role="status"
      className={cn('text-sm', text.startsWith('Error:') ? 'text-destructive' : 'text-success')}
    >
      {text}
    </p>
  );
}

/**
 * The tab bar fills the page width. On narrow screens it scrolls sideways: the selected tab is scrolled into view
 * and each edge fades while tabs are hidden past it.
 */
function ClientTabsList({ activeTab, children }: { activeTab: TabKey; children: ReactNode }) {
  const listRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState({ left: false, right: false });

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const active = list.querySelector<HTMLElement>('[data-state=active]');
    if (active) list.scrollLeft = active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2;
    const update = () => {
      const left = list.scrollLeft > 1;
      const right = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
      setHidden((was) => (was.left === left && was.right === right ? was : { left, right }));
    };
    update();
    list.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      list.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [activeTab]);

  return (
    <TabsList ref={listRef} aria-label="Client data tabs"
      className={cn('w-full overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        hidden.left && hidden.right && '[mask-image:linear-gradient(to_right,transparent,black_15%,black_85%,transparent)]',
        hidden.left && !hidden.right && '[mask-image:linear-gradient(to_right,transparent,black_15%)]',
        !hidden.left && hidden.right && '[mask-image:linear-gradient(to_right,black_85%,transparent)]')}>
      {children}
    </TabsList>
  );
}

export function ClientDetailView({ clientId }: { clientId: string }) {
  const { isAdmin } = useAuth();
  const { rules } = useRules();
  const [notice, setNotice] = useState<string | null>(null);

  // URL State via replaceNavigate
  const search = useSyncExternalStore(subscribeToUrl, getSearchSnapshot, () => '');
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);

  const rawTab = (searchParams.get('tab') ?? '').toLowerCase();
  const activeTab: TabKey = VALID_TABS.includes(rawTab as TabKey) ? (rawTab as TabKey) : 'overview';

  // Performance reports use custom days or the selected preset (30 days by default).
  const activeRange = parseRangePreset(searchParams.get('range'));
  const customFrom = searchParams.get('from');
  const customTo = searchParams.get('to');
  const range: DateRangeValue = useMemo(() => {
    const custom = parseCustomRange(customFrom, customTo);
    return custom ? { ...custom, preset: null } : { ...computeDateRange(activeRange), preset: activeRange };
  }, [activeRange, customFrom, customTo]);
  const { from, to } = range;
  const rangeLabel = formatRangeLabel(range);
  const investigationFocus = parseInvestigationFocus(searchParams.get('investigate'));

  const updateSearch = (changes: { tab?: string; range?: DateRangeSelection; missingCost?: boolean; variant?: string | null; reorderOnly?: boolean }) => {
    const params = new URLSearchParams(window.location.search);
    if (changes.tab !== undefined) {
      if (changes.tab === 'overview') {
        params.delete('tab');
      } else {
        params.set('tab', changes.tab);
      }
    }
    if (changes.range !== undefined) {
      params.delete('range');
      params.delete('from');
      params.delete('to');
      if ('from' in changes.range) {
        params.set('from', changes.range.from);
        params.set('to', changes.range.to);
      } else if (changes.range.preset !== '30d') {
        params.set('range', changes.range.preset);
      }
    }
    if (changes.missingCost === true) params.set('missingCost', '1');
    if (changes.missingCost === false || (changes.tab && changes.tab !== 'business-settings')) params.delete('missingCost');
    // A variant link opens one tab on that variant; any other tab switch drops it.
    if (changes.variant) params.set('variant', changes.variant);
    else if (changes.variant === null || changes.tab !== undefined) params.delete('variant');
    if (changes.reorderOnly) params.set('reorder', '1');
    else if (changes.reorderOnly === false || changes.tab !== undefined) params.delete('reorder');
    const qs = params.toString();
    replaceNavigate(`${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const closeInvestigation = () => {
    const params = new URLSearchParams(window.location.search);
    params.delete('investigate');
    replaceNavigate(`${window.location.pathname}${params.size ? `?${params}` : ''}`);
  };

  // Queries
  const { organizationId, loading: organizationLoading } = useOrganization();
  const clientsQuery = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { organizationId },
    skip: organizationLoading,
  });
  const clients = clientsQuery.data?.clients ?? NO_CLIENTS;
  const client = clients.find((c) => c.id === clientId);

  const integrationsQuery = useQuery<{ integrations: Integration[] }>(GET_INTEGRATIONS, {
    variables: { clientId },
  });
  const integrations = integrationsQuery.data?.integrations ?? [];
  const shopifyIntegrations = integrations.filter((i) => i.platform === 'shopify');
  const metaIntegrations = integrations.filter((i) => i.platform === 'meta_ads');

  const overviewQuery = useQuery<{ clientOverview: ClientOverview }>(GET_CLIENT_OVERVIEW, {
    variables: { clientId, from, to },
    skip: !client,
  });
  const overview = overviewQuery.data?.clientOverview;
  const today = client ? reportingToday(client.reportingTimezone) : to;
  // Presets read closed reporting days (the 30-day one is the nightly snapshot); custom ranges are used as picked.
  const healthRange = range.preset ? closedDateRange(range.preset, today) : { from, to };
  const businessHealthQuery = useQuery<{ clientBusinessHealth: ClientBusinessHealth }>(GET_CLIENT_BUSINESS_HEALTH, {
    variables: { clientId, ...healthRange },
    skip: !client || (activeTab !== 'business-health' && activeTab !== 'business-settings'),
    fetchPolicy: 'cache-and-network',
  });
  const businessHealth = businessHealthQuery.data?.clientBusinessHealth;

  const notesQuery = useQuery<{ clientNotes: ClientNote[] }>(GET_CLIENT_NOTES, {
    variables: { clientId, from: NOTES_FROM, to: NOTES_TO },
    skip: !client,
  });
  const notes = notesQuery.data?.clientNotes ?? [];

  const { data: orgsData } = useQuery<{ organizations: Organization[] }>(GET_ORGANIZATIONS);
  const canDelete = managesOrganization(orgsData?.organizations, client?.organizationId);

  // Mutations
  const [deleteNote] = useMutation(DELETE_CLIENT_NOTE);
  // The portfolio summaries also list the client, so they are refetched too (the Clients page, Overview and alert count).
  const [deleteClient] = useMutation(DELETE_CLIENT, { refetchQueries: [GET_CLIENTS, GET_CLIENTS_OVERVIEW], awaitRefetchQueries: true });

  // Dialogs
  const [connectOpen, setConnectOpen] = useState(false);
  const [timezoneOpen, setTimezoneOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [noteDialog, setNoteDialog] = useState<{ note: ClientNote | null } | null>(null);

  // Health evaluation derived from real totals using shared rules
  const healthEvaluation = useMemo(() => {
    if (!overview) return null;
    return evaluateHealth(overview, rules);
  }, [overview, rules]);

  const healthStatus: HealthStatus = healthEvaluation?.status ?? 'stable';
  const healthReasons = healthEvaluation?.reasons ?? [];

  const handleDeleteNote = async (id: string) => {
    try {
      await deleteNote({ variables: { id } });
      setNotice('Note deleted.');
      await notesQuery.refetch();
      await overviewQuery.refetch();
    } catch (err: any) {
      setNotice(`Error: ${err.message}`);
    }
  };

  const handleDeleteClient = async () => {
    if (!client) return;
    await deleteClient({
      variables: { id: client.id, confirmName: client.name },
      update: (cache) => {
        cache.evict({ id: cache.identify({ __typename: 'Client', id: client.id }) });
        cache.gc();
      },
    });
    navigate(ROUTES.clients);
  };

  // Loading skeleton
  if ((clientsQuery.loading && !client) || (activeTab === 'overview' && overviewQuery.loading && !overview)) {
    return (
      <Page className="gap-5 lg:h-full lg:min-h-0">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-10 w-full max-w-96" />
        <Skeleton className="h-72 w-full flex-1" />
      </Page>
    );
  }

  if (!client && clientsQuery.error) {
    return (
      <Page>
        <EmptyState
          title="Could not load client details"
          description="The client list could not be loaded. Try again to open this client."
          action={<Button size="sm" variant="outline" onClick={() => void clientsQuery.refetch().catch(() => {})}>Retry</Button>}
        />
      </Page>
    );
  }

  // Not found
  if (!client && !clientsQuery.loading) {
    return (
      <Page>
        <EmptyState
          title="Client not found"
          description="This account doesn't exist or isn't shared with you."
          action={
            <Link href="/clients" className="text-sm text-accent-blue underline-offset-4 hover:underline">
              Back to Clients
            </Link>
          }
        />
      </Page>
    );
  }

  // Fallback if client exists but overview hasn't returned yet
  if (!client) return null;

  const shopifyNeedsSetup =
    !integrationsQuery.loading && needsConnectionSetup(shopifyIntegrations);
  const metaNeedsSetup = !integrationsQuery.loading && needsConnectionSetup(metaIntegrations);

  return (
    <Page className="gap-5 lg:h-full lg:min-h-0">
      {notice && <Notice text={notice} />}

      {/* Header */}
      <ClientHeader
        client={client}
        healthStatus={healthStatus}
        healthNoData={healthEvaluation?.noData ?? false}
        healthReasons={healthReasons}
        integrations={integrations}
        isAdmin={isAdmin}
        range={range}
        today={formatDateIso(new Date())}
        onSelectRange={(selection) => updateSearch({ range: selection })}
        onSelectTab={(tab) => updateSearch({ tab })}
        onConnectPlatform={() => setConnectOpen(true)}
        onOpenTimezone={() => setTimezoneOpen(true)}
        canDelete={canDelete}
        onDeleteClient={() => setDeleteOpen(true)}
      />

      {/* Inline overview errors */}
      {overviewQuery.error && (activeTab === 'overview' || overview) && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
          <p className="text-destructive">Could not load performance overview.</p>
          <Button size="sm" variant="outline" onClick={() => void overviewQuery.refetch().catch(() => {})}>Retry</Button>
        </div>
      )}

      {/* KPI Strip */}
      {overview && investigationFocus && (
        <InvestigationContext client={client} overview={overview} rules={rules} focus={investigationFocus} range={range.preset ?? '30d'} rangeLabel={rangeLabel} onClose={closeInvestigation} />
      )}
      {overview && (
        <KpiStrip
          overview={overview}
          investigationFocus={investigationFocus}
          onConnectPlatform={isAdmin ? () => setConnectOpen(true) : undefined}
        />
      )}

      {/* Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(tab) => updateSearch({ tab })}
        className="flex min-h-0 flex-1 flex-col gap-4"
      >
        <ClientTabsList activeTab={activeTab}>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="inventory" className="inline-flex items-center gap-1.5">
            Inventory
            {shopifyNeedsSetup && <SetupMarker label="Needs Shopify connection" />}
          </TabsTrigger>
          <TabsTrigger value="ads" className="inline-flex items-center gap-1.5">
            Ads
            {metaNeedsSetup && <SetupMarker label="Needs Meta connection" />}
          </TabsTrigger>
          <TabsTrigger value="email">Email</TabsTrigger>
          <TabsTrigger value="business-health">Business Health</TabsTrigger>
          <TabsTrigger value="business-settings">Expenses &amp; product settings</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
        </ClientTabsList>

        <TabsContent value="overview" className="mt-0 flex min-h-0 flex-1 flex-col">
          {overview ? (
            <OverviewTab
              overview={overview}
              notes={notes}
              integrations={integrations}
              rangeLabel={rangeLabel}
              onSelectTab={(tab) => updateSearch({ tab })}
              onAddNote={() => setNoteDialog({ note: null })}
            />
          ) : !overviewQuery.error && <Skeleton aria-label="Loading performance data" className="h-40 w-full" />}
        </TabsContent>

        <TabsContent value="inventory" className="mt-0 flex min-h-0 flex-1 flex-col">
          <InventoryTab integrations={shopifyIntegrations} focusVariant={searchParams.get('variant')}
            stockPlanning={{
              reorderOnly: searchParams.get('reorder') === '1',
              setReorderOnly: (reorderOnly) => updateSearch({ reorderOnly, variant: null }),
            }}
            openProductSettings={(variant) => updateSearch({ tab: 'business-settings', variant })}
            clearFocus={() => updateSearch({ variant: null })} />
        </TabsContent>

        <TabsContent value="ads" className="mt-0 flex min-h-0 flex-1 flex-col">
          <AdsTab integrations={metaIntegrations} from={from} to={to} />
        </TabsContent>

        <TabsContent value="email" className="mt-0 flex min-h-0 flex-1 flex-col">
          <EmailTab clientId={client.id} from={from} to={to} />
        </TabsContent>

        <TabsContent value="business-health" className="mt-0 min-h-0 flex-1 overflow-y-auto">
          {businessHealthQuery.error ? <EmptyState title="Could not load Business Health"
            action={<Button size="sm" variant="outline" onClick={() => void businessHealthQuery.refetch().catch(() => {})}>Retry</Button>} />
            : businessHealth ? <BusinessHealthTab health={businessHealth} today={today}
              openInventory={() => updateSearch({ tab: 'inventory', reorderOnly: true })}
              openSettings={(missingCost) => updateSearch({ tab: 'business-settings', missingCost })} />
            : <Skeleton className="h-40 w-full" />}
        </TabsContent>

        <TabsContent value="business-settings" className="mt-0 min-h-0 flex-1 overflow-y-auto">
          {businessHealthQuery.error && <p role="alert" className="mb-2 text-sm text-destructive">Could not load Shopify product data.</p>}
          <BusinessSettingsTab key={clientId} clientId={clientId} today={today} canWrite={canDelete}
            health={businessHealth} healthLoading={businessHealthQuery.loading} missingCost={searchParams.get('missingCost') === '1'}
            setMissingCost={(missingCost) => updateSearch({ missingCost })}
            refreshHealth={() => businessHealthQuery.refetch()} focusVariant={searchParams.get('variant')}
            openStock={(variant) => updateSearch({ tab: 'inventory', variant })} />
        </TabsContent>

        <TabsContent value="notes" className="mt-0 flex min-h-0 flex-1 flex-col">
          {notesQuery.error && <p role="alert" className="mb-3 text-sm text-destructive">Could not load client notes.</p>}
          {notesQuery.loading && !notesQuery.data ? <Skeleton aria-label="Loading notes" className="h-28 w-full" />
            : (!notesQuery.error || notesQuery.data) && (
              <NotesTab
                notes={notes}
                onAddNote={() => setNoteDialog({ note: null })}
                onEditNote={(note) => setNoteDialog({ note })}
                onDeleteNote={handleDeleteNote}
              />
            )}
        </TabsContent>
      </Tabs>

      {/* Dialogs */}
      {connectOpen && (
        <ConnectPlatformDialog
          client={client}
          integrations={integrations}
          onClose={() => setConnectOpen(false)}
          onSaved={async (message) => {
            setConnectOpen(false);
            setNotice(message);
            await integrationsQuery.refetch();
            await overviewQuery.refetch();
          }}
        />
      )}

      {timezoneOpen && (
        <TimezoneDialog
          client={client}
          onClose={() => setTimezoneOpen(false)}
          onSaved={async (message) => {
            if (message) setNotice(message);
            await clientsQuery.refetch();
            await overviewQuery.refetch();
          }}
        />
      )}

      {deleteOpen && (
        <ConfirmRemoveDialog
          title={`Delete ${client.name}?`}
          notes={clientRemovalNotes(integrations.length, shopifyIntegrations.length > 0)}
          confirmLabel="Delete client"
          typeToConfirm={client.name}
          onConfirm={handleDeleteClient}
          onClose={() => setDeleteOpen(false)}
        />
      )}

      {noteDialog && (
        <NoteDialog
          clientId={client.id}
          note={noteDialog.note}
          onClose={() => setNoteDialog(null)}
          onSaved={async () => {
            setNoteDialog(null);
            await notesQuery.refetch();
            await overviewQuery.refetch();
          }}
        />
      )}
    </Page>
  );
}
