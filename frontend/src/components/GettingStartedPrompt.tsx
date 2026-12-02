import { useMemo, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@apollo/client/react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useDemoMode } from '@/context/DemoModeContext';
import { useOrganization } from '@/context/OrganizationContext';
import { GET_CLIENTS, GET_ONBOARDING_STATE, type OnboardingUpdate } from '@/lib/graphql';
import { ROUTES } from '@/lib/routes';
import { navigate, useRoute } from '@/lib/router';
import { useUpdateOnboarding } from '@/lib/use-update-onboarding';
import type { Client } from '@/types';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';

const TUTORIAL_STEPS = [
  {
    label: 'Overview',
    title: 'Start with the portfolio overview',
    description: 'Use the 7, 30, and 90 day ranges to see portfolio spend, revenue, orders, MER, and blended CPA. Changes compare with the previous period. Client rows are ordered by health so you can start with the accounts that need attention. A missing value usually means the data source or reporting history is unavailable, not that the value is zero.',
    href: ROUTES.home,
    destination: 'Open Overview',
    tip: 'The notification bell is a separate inbox for persisted updates. Open a notification to mark it read and jump to the related client; use View all alerts to reach the Alerts page.',
  },
  {
    label: 'Clients',
    title: 'Explore a client workspace',
    description: 'Search, filter, and sort the accounts you can access. Choose a client below to visit its tabs. The client header and KPI summary stay available while you move between channel data, business health, settings, and notes.',
    href: ROUTES.clients,
    destination: 'Open Clients',
    tip: 'If you do not have a client yet, add one if your role allows it or ask a workspace administrator for access. Connect its data sources in Settings → Connections; synced data then appears in that client’s tabs.',
  },
  {
    label: 'Trends',
    title: 'Compare performance over time',
    description: 'Choose the whole portfolio or one client, then compare 7, 30, or 90 days. The summary and daily chart help locate a change; the client breakdown shows how revenue and MER are distributed across accounts. MER is Shopify revenue divided by Meta ad spend, while Meta-reported ROAS uses Meta-attributed revenue.',
    href: ROUTES.trends,
    destination: 'Open Trends',
    tip: 'Use Trends to find when a change happened, then open the client and inspect Ads, Overview, or Notes for context.',
  },
  {
    label: 'Alerts',
    title: 'Turn signals into next steps',
    description: 'Review client rule breaches and low-stock alerts for the selected date range. MER floor, MER drop, and blended CPA thresholds evaluate performance data. Low-stock thresholds are configured separately and depend on Shopify inventory and the stock-check process.',
    href: ROUTES.alerts,
    destination: 'Open Alerts',
    tip: 'Follow a client link to investigate the underlying data. Rule editing and stock threshold controls depend on your workspace role.',
  },
] as const;

const CLIENT_TABS = [
  { key: 'overview', label: 'Overview', detail: 'Daily performance, channel breakdown, KPIs, and recent client notes.' },
  { key: 'inventory', label: 'Inventory', detail: 'Live Shopify stock, product search, stock filters, and reorder planning when sales history is available.' },
  { key: 'ads', label: 'Ads', detail: 'Meta campaign and ad performance for the selected client and reporting range.' },
  { key: 'email', label: 'Email', detail: 'Klaviyo or Omnisend campaign performance and email activity.' },
  { key: 'business-health', label: 'Business Health', detail: 'Break-even ROAS, profit per order, acquisition cost, and stock runway. Results depend on the available Shopify, Meta, cost, and expense data.' },
  { key: 'business-settings', label: 'Expenses & product settings', detail: 'Enter business expenses and review Shopify product costs or fallback costs; missing costs can make break-even results estimates.' },
  { key: 'notes', label: 'Notes', detail: 'Record promotions, site tests, outages, and outcomes against dates to explain performance changes.' },
] as const;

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

function activeDestination(path: string, search: string, clientId?: string) {
  if (path === ROUTES.home) return 'Overview';
  if (path === ROUTES.clients && !clientId) return 'Clients';
  if (path === ROUTES.trends) return 'Trends';
  if (path === ROUTES.alerts) return 'Alerts';
  if (path === ROUTES.connections) return 'Connections';
  const match = path.match(/^\/clients\/([^/]+)/);
  if (!match) return null;
  const tab = new URLSearchParams(search).get('tab') ?? 'overview';
  return CLIENT_TABS.find((item) => item.key === tab)?.label ?? 'Client workspace';
}

export function GettingStartedPrompt() {
  const { user } = useAuth();
  const { on: presenting } = useDemoMode();
  const { organizationId, loading: organizationLoading } = useOrganization();
  const { data } = useQuery(GET_ONBOARDING_STATE, { skip: !user || presenting });
  const { data: clientsData } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { organizationId },
    skip: !user || presenting || organizationLoading,
  });
  const onboarding = data?.onboardingState;

  if (!user || presenting || !onboarding || onboarding.dismissedAt || onboarding.completedAt) return null;
  const step = Math.max(0, Math.min(TUTORIAL_STEPS.length - 1, onboarding.lastStep));
  return <Tutorial key={user.id} step={step} clients={clientsData?.clients ?? []} />;
}

function Tutorial({ step, clients }: { step: number; clients: Client[] }) {
  const [expanded, setExpanded] = useState(false);
  const [updateOnboarding, { loading: saving, error }] = useUpdateOnboarding();
  const { path } = useRoute();
  const search = useSyncExternalStore(subscribeToUrl, getSearchSnapshot, () => '');
  const clientIdFromRoute = path.match(/^\/clients\/([^/]+)/)?.[1];
  const [selectedClientId, setSelectedClientId] = useState('');
  const selectedClient = clients.find((client) => client.id === selectedClientId)
    ?? clients.find((client) => client.id === clientIdFromRoute)
    ?? clients[0];
  const current = TUTORIAL_STEPS[step];
  const destinationLabel = activeDestination(path, search, selectedClient?.id);
  const clientHref = useMemo(
    () => selectedClient ? ROUTES.clientDetail(selectedClient.id) : ROUTES.clients,
    [selectedClient],
  );
  const save = (variables: OnboardingUpdate) => {
    if (!saving) void updateOnboarding({ variables }).catch(() => {});
  };
  const visit = (href: string) => navigate(href);

  return (
    <aside aria-label="Get Started Tutorial" className="mx-4 mt-4 shrink-0 rounded-lg border bg-muted/40 px-4 py-3 sm:mx-6 lg:mx-8">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Get Started Tutorial</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {expanded ? `Step ${step + 1} of ${TUTORIAL_STEPS.length} · ${current.title}` : 'Explore the main areas and learn how client data connects across ChannelSync.'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="icon-sm" aria-label={expanded ? 'Collapse tutorial' : 'Expand tutorial'} onClick={() => setExpanded((open) => !open)}>
            {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Dismiss getting started" disabled={saving}
            onClick={() => save({ dismissed: true })} className="text-muted-foreground">
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      </div>

      {!expanded ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={saving} onClick={() => setExpanded(true)}>
            {step === 0 ? 'Start tutorial' : 'Resume tutorial'}
          </Button>
          <Button variant="outline" size="sm" onClick={() => visit(ROUTES.connections)}>Connect data</Button>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-sm leading-relaxed text-muted-foreground">{current.description}</p>
          <p className="rounded-md border bg-background/70 px-3 py-2 text-xs leading-relaxed text-muted-foreground">{current.tip}</p>

          {step === 1 && (
            <div className="space-y-2 rounded-md border bg-background/70 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="tutorial-client" className="text-xs font-medium">Practice client</label>
                {clients.length > 0 ? (
                  <Select id="tutorial-client" className="h-8 min-w-40 flex-1" value={selectedClient?.id ?? ''} onChange={(event) => setSelectedClientId(event.target.value)}>
                    {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
                  </Select>
                ) : <span className="text-xs text-muted-foreground">No client accounts are available in this workspace yet.</span>}
                <Button type="button" variant="outline" size="sm" onClick={() => visit(ROUTES.clients)}>Open Clients</Button>
              </div>
              <div className="grid gap-1 sm:grid-cols-2">
                {CLIENT_TABS.map((tab) => (
                  <button key={tab.key} type="button" onClick={() => visit(`${clientHref}${tab.key === 'overview' ? '' : `?tab=${tab.key}`}`)}
                    className="rounded-md px-2.5 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                    <span className="block text-xs font-medium">{tab.label}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{tab.detail}</span>
                  </button>
                ))}
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={() => visit(ROUTES.connections)}>Open Settings → Connections</Button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground" role="status">
              {destinationLabel ? `You’re viewing ${destinationLabel}.` : 'Use the button to visit this area, then explore the page.'}
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" disabled={step === 0 || saving} onClick={() => save({ lastStep: step - 1 })}>Back</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => visit(current.href)}>{current.destination}</Button>
              {step === TUTORIAL_STEPS.length - 1 ? (
                <Button type="button" size="sm" disabled={saving} onClick={() => save({ completed: true, lastStep: step })}>Finish tutorial</Button>
              ) : (
                <Button type="button" size="sm" disabled={saving} onClick={() => save({ lastStep: step + 1 })}>Next</Button>
              )}
            </div>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-xs text-destructive">Couldn’t save your tutorial progress. Try again.</p>}
    </aside>
  );
}
