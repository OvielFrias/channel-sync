import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { ChevronDown, Plus } from 'lucide-react';
import { GET_ALL_INTEGRATIONS, GET_CLIENTS, GET_META_CONNECTION, GET_ORGANIZATIONS } from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { useOrganization } from '@/context/OrganizationContext';
import { navigate, replaceNavigate } from '@/lib/router';
import { ROUTES } from '@/lib/routes';
import { metaTokenExpiry } from '@/lib/meta-connection';
import { managesOrganization } from '@/lib/removal';
import { cn } from '@/lib/utils';
import type { Client, Integration, MetaConnection, Organization } from '@/types';
import { Button } from '@/components/ui/button';
import { MetaConnectionSection } from '@/components/MetaConnectionSection';
import { ConnectPlatformDialog } from '@/components/views/clients/connect-platform-dialog';
import { IntegrationConnectionsTable } from './IntegrationConnectionsTable';
import { ShopifyAppPanel } from './ShopifyAppPanel';

interface Banner {
  tone: 'success' | 'error';
  text: string;
}

/** Human-readable message for each `?shopify=error&reason=` code. */
function shopifyErrorMessage(reason: string): string {
  switch (reason) {
    case 'not_registered':
      return 'This store has no app credentials yet. Use Finish setup to create a new install link.';
    case 'invalid_state':
      return 'The install link expired or was already used. Create a new install link and try again.';
    case 'invalid_signature':
      return 'Shopify’s response could not be verified. Check the app client ID and secret, then create a new install link.';
    case 'missing_scopes':
      return 'The app is missing required permissions. Add the scopes in the Shopify Dev Dashboard, then try the install again.';
    case 'failed':
      return 'Shopify could not finish the install. Create a new install link and try again.';
    default:
      return 'Shopify could not finish the install. Create a new install link and try again.';
  }
}

/** Human-readable message for each `?meta=error&reason=` code. */
function metaErrorMessage(reason: string): string {
  switch (reason) {
    case 'state':
      return 'The Facebook sign-in link expired or was already used. Try Connect with Facebook again.';
    case 'denied':
      return 'Facebook sign-in was cancelled or the permissions were declined. Try again and allow ads access.';
    case 'exchange':
      return 'Meta did not accept the sign-in. Check the App ID and App Secret in Settings → Meta app, then try again.';
    default:
      return 'Meta could not finish connecting. Try Connect with Facebook again.';
  }
}

/** Banner derived from an OAuth return query string, before it is stripped. */
function bannerFromLocation(): Banner | null {
  const params = new URLSearchParams(window.location.search);
  const meta = params.get('meta');
  if (meta === 'connected') return { tone: 'success', text: 'Meta connected. Ad data will sync on the next run.' };
  if (meta) return { tone: 'error', text: metaErrorMessage(params.get('reason') ?? '') };

  const result = params.get('shopify');
  if (!result) return null;

  if (result === 'connected') {
    const shop = params.get('shop');
    return {
      tone: 'success',
      text: `Shopify connected${shop ? `: ${shop}` : ''}. Data will sync on the next run.`,
    };
  }

  return { tone: 'error', text: shopifyErrorMessage(params.get('reason') ?? 'failed') };
}

interface DialogState {
  client?: Client;
  shop?: string;
}

/**
 * Settings → Connections: agency setup plus one row per client connection.
 * This is a configuration screen; Shopify and Meta data live on each client's
 * detail page.
 */
export function ConnectionsView() {
  const { isAdmin } = useAuth();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [banner, setBanner] = useState<Banner | null>(bannerFromLocation);
  const handledReturn = useRef(false);

  const { organization, organizationId, loading: organizationLoading, manages } = useOrganization();
  const { data: clientsData, loading: clientsLoading, error: clientsError } = useQuery<{
    clients: Client[];
  }>(GET_CLIENTS, { variables: { organizationId, limit: 500 }, skip: organizationLoading });
  const {
    data: integrationsData,
    loading: integrationsLoading,
    error: integrationsError,
    refetch: refetchIntegrations,
  } = useQuery<{ allIntegrations: Integration[] }>(GET_ALL_INTEGRATIONS, {
    variables: { organizationId },
    skip: organizationLoading,
  });

  const { data: orgsData } = useQuery<{ organizations: Organization[] }>(GET_ORGANIZATIONS);
  const { data: metaData } = useQuery<{ metaConnection: MetaConnection }>(GET_META_CONNECTION, {
    variables: { organizationId },
    skip: !manages,
  });

  const clients = clientsData?.clients ?? [];
  const integrations = useMemo(() => integrationsData?.allIntegrations ?? [], [integrationsData]);

  // A merchant may finish the Shopify install in another tab; refresh on return.
  useEffect(() => {
    const refresh = () => {
      void refetchIntegrations();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refetchIntegrations]);

  // The banner was derived on mount; refetch once and drop the query string.
  useEffect(() => {
    if (handledReturn.current) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.get('shopify') && !params.get('meta')) return;
    handledReturn.current = true;
    void refetchIntegrations();
    replaceNavigate(ROUTES.connections);
  }, [refetchIntegrations]);

  const needsAction = integrations.filter(
    (integration) => integration.connectionStatus !== 'connected',
  ).length;
  const allConnected = integrations.length > 0 && needsAction === 0;
  const metaExpiring = metaTokenExpiry(metaData?.metaConnection) !== null;
  const organizationOf = new Map(clients.map((client) => [client.id, client.organizationId]));
  const canRemove = (integration: Integration) =>
    managesOrganization(orgsData?.organizations, organizationOf.get(integration.clientId));

  const handleSaved = (message: string) => {
    setDialog(null);
    setBanner({ tone: 'success', text: message });
    void refetchIntegrations();
  };

  const finishSetup = (integration: Integration) => {
    setDialog({
      client: clients.find((client) => client.id === integration.clientId),
      shop: integration.sourceAccountId,
    });
  };

  return (
    <>
      {dialog && (
        <ConnectPlatformDialog
          client={dialog.client}
          clients={clients}
          prefillShop={dialog.shop}
          integrations={integrations}
          onClose={() => {
            setDialog(null);
            void refetchIntegrations();
          }}
          onSaved={handleSaved}
        />
      )}

      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight lg:text-[1.75rem] lg:leading-9">Connections</h1>
          <p className="text-xs text-muted-foreground sm:text-sm">
            Agency accounts and each client&apos;s Shopify store, Meta ad account, and Klaviyo or
            Omnisend account. Data appears on the client detail page.
          </p>
        </div>
        {(isAdmin || manages) && (
          <Button size="sm" onClick={() => setDialog({})}>
            <Plus className="size-4" />
            Add connection
          </Button>
        )}
      </div>

      {banner && (
        <div
          role={banner.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'rounded-md border p-3 text-sm',
            banner.tone === 'error'
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : 'border-success/40 bg-success/10 text-success',
          )}
        >
          {banner.text}
        </div>
      )}

      {clientsError && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive [overflow-wrap:anywhere]">Could not load clients: {clientsError.message}</p>
      )}

      <IntegrationConnectionsTable
        integrations={integrations}
        clients={clients}
        loading={integrationsLoading}
        error={integrationsError?.message ?? null}
        isAdmin={isAdmin}
        onAdd={() => setDialog({})}
        onViewData={(integration) => navigate(ROUTES.clientDetail(integration.clientId))}
        onFinishSetup={finishSetup}
        onChanged={() => refetchIntegrations()}
        canRemove={canRemove}
      />

      <details open={!allConnected || metaExpiring} className="group rounded-xl border bg-card">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span className="block text-sm font-medium">Agency setup</span>
            <span className="block text-xs text-muted-foreground">
              {integrationsLoading && !integrationsData
                ? 'Checking agency connections…'
                : integrationsLoading || clientsLoading
                  ? 'Loading connections…'
                  : metaExpiring
                    ? 'The Meta token needs reconnecting.'
                    : allConnected
                      ? 'All connections are ready.'
                    : integrations.length === 0
                      ? 'Connect the agency accounts used for every client.'
                      : `${needsAction} connection${needsAction === 1 ? '' : 's'} need action.`}
            </span>
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>

        <div className="grid gap-5 border-t px-4 py-4 lg:grid-cols-2">
          <div className="min-w-0">
            {manages ? (
              <MetaConnectionSection title={`Meta connection for ${organization?.name ?? 'this organization'}`} />
            ) : (
              <div>
                <h3 className="text-[0.9375rem] font-semibold">Meta connection</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  Only owners and admins of this organization can connect Meta and link client ad accounts.
                </p>
              </div>
            )}
          </div>

          <div className="min-w-0 border-t pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
            <h3 className="text-[0.9375rem] font-semibold">Shopify app</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {isAdmin
                ? 'Platform app status and the URLs for the Shopify Dev Dashboard.'
                : 'Only admins can configure the Shopify app.'}
            </p>
            <div className="mt-3">
              {isAdmin && <ShopifyAppPanel />}
            </div>
          </div>
        </div>
      </details>
    </>
  );
}
