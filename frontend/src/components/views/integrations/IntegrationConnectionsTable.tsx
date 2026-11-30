import { useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { ExternalLink, Plug } from 'lucide-react';
import { DELETE_INTEGRATION, SET_INTEGRATION_ENABLED } from '@/lib/graphql';
import { formatConnectionLabel, platformLabel } from '@/lib/connection-label';
import { integrationRemovalNotes } from '@/lib/removal';
import { ROUTES } from '@/lib/routes';
import { cn } from '@/lib/utils';
import type { Client, Integration, IntegrationConnectionStatus } from '@/types';
import { ConfirmRemoveDialog } from '@/components/ConfirmRemoveDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Link } from '@/components/ui/link';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

function StatusBadge({ status }: { status: IntegrationConnectionStatus }) {
  switch (status) {
    case 'connected':
      return <Badge variant="success">Connected</Badge>;
    case 'awaiting_install':
      return <Badge variant="warning">Awaiting merchant install</Badge>;
    case 'not_registered':
      return <Badge variant="warning">Not registered</Badge>;
    case 'disabled':
      return <Badge variant="outline">Disabled</Badge>;
  }
}

function platformName(integration: Integration) {
  return integration.platform === 'meta_ads' ? 'Meta Ads' : platformLabel(integration.platform);
}

/** Email accounts are connected but not synced yet, so there is no data page to open. */
function isEmail(integration: Integration) {
  return integration.platform === 'klaviyo' || integration.platform === 'omnisend';
}

function isShopify(integration: Integration) {
  return integration.platform === 'shopify';
}

/** Disabled is a deliberate state, so only a broken or half-finished install needs action. */
function needsActionStatus(status: IntegrationConnectionStatus) {
  return status === 'awaiting_install' || status === 'not_registered';
}

type ConnectionFilter = 'all' | 'needs_action';

/** Minimal segmented toggle, matching the date-range control on the Overview page. */
function FilterToggle({
  filter,
  needsAction,
  onChange,
}: {
  filter: ConnectionFilter;
  needsAction: number;
  onChange: (filter: ConnectionFilter) => void;
}) {
  const options: { value: ConnectionFilter; label: string; disabled?: boolean }[] = [
    {
      value: 'needs_action',
      label: `Needs action (${needsAction})`,
      disabled: needsAction === 0,
    },
    { value: 'all', label: 'All' },
  ];

  return (
    <div role="group" aria-label="Connection filter" className="inline-flex min-h-8 max-w-full flex-wrap items-center rounded-md border p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={filter === option.value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-7 rounded-sm px-2.5 text-xs transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
            filter === option.value ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The account cell: readable name first, with the raw provider id kept small for support. */
function AccountCell({ integration }: { integration: Integration }) {
  const label = formatConnectionLabel(integration);
  return (
    <TableCell className="max-w-[16rem] text-xs text-muted-foreground">
      <div className="truncate font-medium text-foreground" title={label}>{label}</div>
      {label !== integration.sourceAccountId && (
        <div className="truncate font-mono text-[11px]" title={integration.sourceAccountId}>
          {integration.sourceAccountId}
        </div>
      )}
    </TableCell>
  );
}

export interface IntegrationConnectionsTableProps {
  integrations: Integration[];
  clients: Client[];
  loading: boolean;
  error: string | null;
  isAdmin: boolean;
  onAdd: () => void;
  /** Navigate to the client's detail page, where the platform data now lives. */
  onViewData: (integration: Integration) => void;
  /** Reopen the connect dialog for a store that never finished registering. */
  onFinishSetup: (integration: Integration) => void;
  onChanged: () => void | Promise<unknown>;
  /** True when the user is an OWNER or ADMIN of the integration's organization. */
  canRemove?: (integration: Integration) => boolean;
}

/**
 * One row per integration across every client. Needs-action rows come first,
 * then rows are sorted by client name so an agency can scan a client's
 * connections together without grouping markup.
 */
export function IntegrationConnectionsTable({
  integrations,
  clients,
  loading,
  error,
  isAdmin,
  onAdd,
  onViewData,
  onFinishSetup,
  onChanged,
  canRemove = () => false,
}: IntegrationConnectionsTableProps) {
  const [filter, setFilter] = useState<ConnectionFilter>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [setEnabled] = useMutation<{ setIntegrationEnabled: Integration }>(SET_INTEGRATION_ENABLED);
  const [removing, setRemoving] = useState<Integration | null>(null);
  const [deleteIntegration] = useMutation(DELETE_INTEGRATION);

  const clientNames = new Map(clients.map((client) => [client.id, client.name]));
  const clientName = (integration: Integration) =>
    clientNames.get(integration.clientId) ?? `Client ${integration.clientId}`;

  const rows = [...integrations].sort((a, b) => {
    const byAction =
      Number(needsActionStatus(b.connectionStatus)) - Number(needsActionStatus(a.connectionStatus));
    if (byAction !== 0) return byAction;
    const byClient = clientName(a).localeCompare(clientName(b));
    if (byClient !== 0) return byClient;
    const byPlatform = platformName(a).localeCompare(platformName(b));
    if (byPlatform !== 0) return byPlatform;
    return a.sourceAccountId.localeCompare(b.sourceAccountId);
  });

  const needsAction = integrations.filter((integration) =>
    needsActionStatus(integration.connectionStatus),
  ).length;
  const visibleRows = filter === 'needs_action' ? rows.filter((row) => needsActionStatus(row.connectionStatus)) : rows;

  const copyInstallLink = async (integration: Integration) => {
    if (!integration.installUrl) return;
    setActionError(null);
    try {
      await navigator.clipboard.writeText(integration.installUrl);
      setCopiedId(integration.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === integration.id ? null : current));
      }, 2000);
    } catch {
      setActionError('Could not copy the install link. Open it and copy the address from your browser.');
    }
  };

  const toggleEnabled = async (integration: Integration) => {
    setActionError(null);
    setBusyId(integration.id);
    try {
      await setEnabled({ variables: { id: integration.id, enabled: !integration.enabled } });
      await onChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (integration: Integration) => {
    await deleteIntegration({
      variables: { id: integration.id },
      update: (cache) => {
        cache.evict({ id: cache.identify({ __typename: 'Integration', id: integration.id }) });
        cache.gc();
      },
    });
    setRemoving(null);
    await onChanged();
  };

  const actionsFor = (integration: Integration) => {
    const actions = [];

    if (integration.connectionStatus === 'connected' && !isEmail(integration)) {
      actions.push(
        <Button key="view" variant="ghost" size="sm" onClick={() => onViewData(integration)}>
          View data
        </Button>,
      );
    }

    if (integration.connectionStatus === 'not_registered' && isAdmin && isShopify(integration)) {
      actions.push(
        <Button key="finish" variant="outline" size="sm" onClick={() => onFinishSetup(integration)}>
          Finish setup
        </Button>,
      );
    }

    if (integration.connectionStatus === 'awaiting_install') {
      if (isAdmin && isShopify(integration) && integration.installUrl) {
        actions.push(
          <Button
            key="copy"
            variant="outline"
            size="sm"
            onClick={() => void copyInstallLink(integration)}
          >
            {copiedId === integration.id ? 'Copied' : 'Copy install link'}
          </Button>,
          <Button key="open" variant="ghost" size="sm" asChild>
            <a href={integration.installUrl} target="_blank" rel="noreferrer">
              Open
              <ExternalLink className="size-3.5" />
            </a>
          </Button>,
        );
      } else if (!isAdmin && isShopify(integration)) {
        actions.push(
          <span key="waiting" className="text-xs text-muted-foreground">
            Waiting for the merchant
          </span>,
        );
      }
    }

    if (isAdmin) {
      actions.push(
        <Button
          key="toggle"
          variant="ghost"
          size="sm"
          onClick={() => void toggleEnabled(integration)}
          disabled={busyId === integration.id}
        >
          {busyId === integration.id ? 'Saving…' : integration.enabled ? 'Disable' : 'Enable'}
        </Button>,
      );
    }

    if (canRemove(integration)) {
      actions.push(
        <Button
          key="remove"
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          onClick={() => setRemoving(integration)}
        >
          Remove
        </Button>,
      );
    }

    return actions;
  };

  return (
    <Section
      title="All connections"
      description={
        integrations.length === 0
          ? 'Client stores and ad accounts appear here once they are connected.'
          : `${integrations.length} connection${integrations.length === 1 ? '' : 's'} · ${
              needsAction === 0 ? 'none need action' : needsAction === 1 ? '1 needs action' : `${needsAction} need action`
            }`
      }
      action={
        integrations.length > 0 ? (
          <FilterToggle filter={filter} needsAction={needsAction} onChange={setFilter} />
        ) : undefined
      }
    >
      {removing && (
        <ConfirmRemoveDialog
          title={`Remove ${platformName(removing)} ${removing.sourceAccountId} from ${clientName(removing)}?`}
          notes={integrationRemovalNotes(
            removing.platform,
            removing.connectionStatus === 'connected' || removing.connectionStatus === 'disabled',
          )}
          confirmLabel="Remove connection"
          onConfirm={() => remove(removing)}
          onClose={() => setRemoving(null)}
        />
      )}

      {(error || actionError) && (
        <p role="alert" className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive [overflow-wrap:anywhere]">{actionError ?? error}</p>
      )}

      {loading && integrations.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : integrations.length === 0 ? (
        error ? null : (
          <EmptyState
            icon={<Plug />}
            title="No connections yet"
            description={
              isAdmin
                ? 'Connect a client Shopify store, Meta ad account, or Klaviyo or Omnisend account. Client data then appears on the client detail page.'
                : 'Ask an admin to connect a client Shopify store, Meta ad account, or Klaviyo or Omnisend account.'
            }
            action={
              isAdmin ? (
                <Button size="sm" onClick={onAdd}>
                  Add connection
                </Button>
              ) : undefined
            }
          />
        )
      ) : visibleRows.length === 0 ? (
        <EmptyState
          title="No connections need action"
          description="Every store and ad account is connected."
          action={
            <Button size="sm" variant="outline" onClick={() => setFilter('all')}>
              Show all
            </Button>
          }
        />
      ) : (
        <Table aria-label="Client connections" className="[&_td]:px-2 [&_td]:py-2 [&_th]:h-8 [&_th]:px-2">
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Platform</TableHead>
              <TableHead>Account</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleRows.map((integration) => (
              <TableRow key={integration.id}>
                <TableCell className="font-medium">
                  {clientNames.has(integration.clientId) ? (
                    <Link href={ROUTES.clientDetail(integration.clientId)} className="hover:underline">{clientName(integration)}</Link>
                  ) : (
                    clientName(integration)
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">{platformName(integration)}</TableCell>
                <AccountCell integration={integration} />
                <TableCell>
                  <div className="space-y-1">
                    <StatusBadge status={integration.connectionStatus} />
                    {integration.connectionStatus === 'not_registered' && (
                      <p className="max-w-xs text-xs text-muted-foreground">
                        {isShopify(integration) ? (
                          isAdmin ? (
                            'Create a new install link to finish setting up this store.'
                          ) : (
                            'Ask an admin to finish setting up this store.'
                          )
                        ) : canRemove(integration) ? (
                          'Connect Meta for this organization above.'
                        ) : (
                          'Ask an owner or admin of this organization to connect Meta.'
                        )}
                      </p>
                    )}
                    {integration.connectionStatus === 'awaiting_install' &&
                      isShopify(integration) &&
                      !integration.installUrl && (
                        <p className="max-w-xs text-xs text-muted-foreground">
                          Set <code className="font-mono">SHOPIFY_OAUTH_PUBLIC_URL</code> to generate the install
                          link.
                        </p>
                      )}
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {actionsFor(integration)}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
