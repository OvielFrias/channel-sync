import { useEffect, useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import {
  GET_CLIENTS,
  GET_INTEGRATIONS,
  CREATE_CLIENT,
  UPDATE_CLIENT,
  SET_INTEGRATION_ENABLED,
  GET_SHOPIFY_STORE_SETUP,
  GET_META_AD_ACCOUNTS,
  LINK_META_AD_ACCOUNT,
  SYNC_META_INSIGHTS,
  GET_MY_ORGANIZATIONS,
  DELETE_INTEGRATION,
  DELETE_CLIENT,
} from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { Client, Integration, MetaAdAccount, ShopifyStoreSetup } from '../../types';
import { IconShopify, IconMeta } from '../Icons';
import { ShopifySetupWizard } from '../ShopifySetupWizard';
import { STATUS_LABELS, readShopifyFlag } from '../../lib/shopifySetup';
import { clientRemovalNotes, integrationRemovalNotes, managesOrganization, type OrganizationRole } from '../../lib/removal';
import { ConfirmRemoveDialog } from '../ConfirmRemoveDialog';

type Removal =
  | { kind: 'integration'; id: string; platform: string; sourceAccountId: string; setupFinished: boolean }
  | { kind: 'client' };

export function ClientAccountsView() {
  const { isAdmin } = useAuth();
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);

  // Form states for creating/editing
  const [showAddClient, setShowAddClient] = useState(false);
  const [clientName, setClientName] = useState('');
  const [clientTz, setClientTz] = useState('America/Denver');

  const [showAddIntegration, setShowAddIntegration] = useState(false);
  const [intPlatform, setIntPlatform] = useState('shopify');
  // Open Shopify setup guide: null shop starts a new store, a shop resumes that one.
  const [shopifyWizard, setShopifyWizard] = useState<{ shop: string | null } | null>(null);
  // /shopify/callback sends the browser back with ?shopify=connected or ?shopify=error&reason=...
  const [shopifyFlag] = useState(() => readShopifyFlag(window.location.search));
  const [metaAccountId, setMetaAccountId] = useState('');
  const [editTz, setEditTz] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);

  // Queries
  const { data: clientsData, refetch: refetchClients } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    variables: { limit: 100 },
  });

  const clients = clientsData?.clients ?? [];
  const activeClientId = selectedClientId || (clients.length > 0 ? clients[0].id : null);
  const activeClient = clients.find((c) => c.id === activeClientId) ?? null;

  // Deleting follows the server rule (organization OWNER or ADMIN), not the platform admin flag.
  const { data: orgData } = useQuery<{ organizations: { id: string; myRole: OrganizationRole | null }[] }>(GET_MY_ORGANIZATIONS);
  const canManage = managesOrganization(orgData?.organizations, activeClient?.organizationId);

  const { data: intData, refetch: refetchInts } = useQuery<{ integrations: Integration[] }>(
    GET_INTEGRATIONS,
    {
      variables: { clientId: activeClientId },
      skip: !activeClientId,
    },
  );

  const integrations = intData?.integrations ?? [];

  const { data: setupData, refetch: refetchSetup } = useQuery<{ shopifyStoreSetup: ShopifyStoreSetup[] }>(
    GET_SHOPIFY_STORE_SETUP,
    { variables: { clientId: activeClientId }, skip: !canManage || !activeClientId },
  );
  const shopifySetups = new Map((setupData?.shopifyStoreSetup ?? []).map((row) => [row.integrationId, row]));

  // Leave the flag out of the address bar so a refresh does not repeat the message.
  useEffect(() => {
    if (shopifyFlag) window.history.replaceState(null, '', window.location.pathname);
  }, [shopifyFlag]);

  const closeShopifyWizard = async () => {
    setShopifyWizard(null);
    await Promise.all([refetchInts(), refetchSetup()]);
  };

  // Meta ad accounts come from the agency token, so the admin picks one instead of typing IDs.
  const isMetaForm = showAddIntegration && intPlatform === 'meta_ads';
  const { data: metaData, error: metaError } = useQuery<{ metaAdAccounts: MetaAdAccount[] }>(
    GET_META_AD_ACCOUNTS,
    { skip: !isAdmin || !isMetaForm, fetchPolicy: 'network-only' },
  );
  const metaAccounts = metaData?.metaAdAccounts ?? [];

  // Mutations
  const [createClient] = useMutation(CREATE_CLIENT);
  const [updateClient] = useMutation(UPDATE_CLIENT);
  const [setIntegrationEnabled] = useMutation(SET_INTEGRATION_ENABLED);
  const [linkMetaAdAccount] = useMutation(LINK_META_AD_ACCOUNT);
  const [syncMeta] = useMutation<{ syncMetaInsights: number }>(SYNC_META_INSIGHTS);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  // Evict deleted rows so every view's cached client and integration lists drop them too.
  const [deleteIntegration] = useMutation(DELETE_INTEGRATION, {
    update: (cache, _, { variables }) => { cache.evict({ id: cache.identify({ __typename: 'Integration', id: variables?.id }) }); cache.gc(); },
  });
  const [deleteClient] = useMutation(DELETE_CLIENT, {
    update: (cache, _, { variables }) => { cache.evict({ id: cache.identify({ __typename: 'Client', id: variables?.id }) }); cache.gc(); },
  });

  const handleRemoval = async () => {
    if (!removal || !activeClient) return;
    if (removal.kind === 'integration') {
      await deleteIntegration({ variables: { id: removal.id } });
      setShopifyWizard(null);
      setStatusMsg(`Removed ${removal.sourceAccountId} from ${activeClient.name}.`);
      setRemoval(null);
      await Promise.all([refetchInts(), canManage ? refetchSetup() : null]);
    } else {
      await deleteClient({ variables: { id: activeClient.id, confirmName: activeClient.name } });
      setSelectedClientId(null);
      setEditTz('');
      setStatusMsg(`Deleted client ${activeClient.name}.`);
      setRemoval(null);
      await refetchClients();
    }
  };

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientName.trim()) return;
    try {
      await createClient({ variables: { name: clientName, reportingTimezone: clientTz } });
      setClientName('');
      setShowAddClient(false);
      setStatusMsg('Client created successfully');
      await refetchClients();
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (err: any) {
      setStatusMsg(`Error: ${err.message}`);
    }
  };

  const handleUpdateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClient) return;
    try {
      await updateClient({
        variables: { id: activeClient.id, name: activeClient.name, reportingTimezone: editTz || activeClient.reportingTimezone },
      });
      setStatusMsg('Client updated successfully');
      setEditTz('');
      await refetchClients();
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (err: any) {
      setStatusMsg(`Error: ${err.message}`);
    }
  };

  const handleCreateIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClientId) return;
    if (intPlatform === 'meta_ads') {
      if (!metaAccountId) return;
      try {
        await linkMetaAdAccount({ variables: { clientId: activeClientId, adAccountId: metaAccountId } });
        setMetaAccountId('');
        setShowAddIntegration(false);
        setStatusMsg('Meta ad account linked. Use "Sync last 30 days" on its card to pull data.');
        await refetchInts();
      } catch (err: any) {
        setStatusMsg(`Error: ${err.message}`);
      }
      return;
    }
    // Shopify stores connect through their own app, so they go through the setup guide.
    setShowAddIntegration(false);
    setShopifyWizard({ shop: null });
  };

  const handleSyncMeta = async (id: string) => {
    try {
      setSyncingId(id);
      setStatusMsg('Pulling the last 30 days from Meta...');
      const res = await syncMeta({ variables: { integrationId: id, isMock: false } });
      setStatusMsg(`Stored ${res.data?.syncMetaInsights ?? 0} daily Meta metrics.`);
    } catch (err: any) {
      setStatusMsg(`Error: ${err.message}`);
    } finally {
      setSyncingId(null);
    }
  };

  const handleToggleIntegration = async (id: string, currentEnabled: boolean) => {
    try {
      await setIntegrationEnabled({ variables: { id, enabled: !currentEnabled } });
      await refetchInts();
    } catch (err: any) {
      setStatusMsg(`Error: ${err.message}`);
    }
  };

  return (
    <div className="space-y-6">
      {shopifyFlag && (
        <div className={`rounded-lg border p-3 text-xs ${shopifyFlag.ok
          ? 'border-[#2fd48a]/40 bg-[#2fd48a]/10 text-[#7ff0bd]'
          : 'border-[#ff5d6c]/40 bg-[#ff5d6c]/10 text-[#ff9aa4]'}`}>
          {shopifyFlag.message}
        </div>
      )}

      {statusMsg && (
        <div className="rounded-lg border border-[#4f8cff]/40 bg-[#4f8cff]/10 p-3 text-xs text-[#cfe0ff]">
          {statusMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Client List (4 cols) */}
        <div className="space-y-4 lg:col-span-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider text-[#8b9cba]">
              Clients ({clients.length})
            </h2>
            {isAdmin && (
              <button
                onClick={() => setShowAddClient(true)}
                className="rounded-md bg-[#4f8cff]/20 px-2.5 py-1 text-xs font-semibold text-[#cfe0ff] hover:bg-[#4f8cff]/30"
              >
                + New Client
              </button>
            )}
          </div>

          <div className="flex flex-col gap-2">
            {clients.map((c) => {
              const isSelected = c.id === activeClientId;
              return (
                <div
                  key={c.id}
                  onClick={() => setSelectedClientId(c.id)}
                  className={`cursor-pointer rounded-xl border p-3.5 transition-all ${
                    isSelected
                      ? 'border-[#4f8cff] bg-[#151d2e] shadow-md shadow-[#4f8cff]/10'
                      : 'border-[#1a2438] bg-[#111827] hover:border-[#23304a]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">{c.name}</span>
                    <span className="text-[10px] text-[#5d6d8a]">{c.id.slice(-6)}</span>
                  </div>
                  <div className="mt-1 text-xs text-[#8b9cba]">
                    Timezone: {c.reportingTimezone}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Column: Selected Client Drilldown (8 cols) */}
        <div className="space-y-6 lg:col-span-8">
          {activeClient ? (
            <>
              {/* Client Info Header */}
              <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1a2438] pb-4">
                  <div>
                    <h2 className="text-xl font-bold text-white">{activeClient.name}</h2>
                    <p className="text-xs text-[#8b9cba]">
                      Client ID: <code className="text-[#cfe0ff]">{activeClient.id}</code> · Timezone: {activeClient.reportingTimezone}
                    </p>
                  </div>
                  {isAdmin && (
                    <span className="rounded bg-[#a56bff]/15 px-2.5 py-1 text-xs font-semibold text-[#caa0ff]">
                      Admin Managed
                    </span>
                  )}
                </div>

                {canManage && (
                  <div className="mt-4 flex justify-end">
                    <button
                      onClick={() => setRemoval({ kind: 'client' })}
                      className="rounded-lg border border-[#ff5d6c]/40 px-3 py-1.5 text-xs font-semibold text-[#ff9aa4] hover:bg-[#ff5d6c]/10"
                    >
                      Delete client
                    </button>
                  </div>
                )}

                {/* Edit Form for Admin */}
                {isAdmin && (
                  <form onSubmit={handleUpdateClient} className="mt-4 flex flex-wrap items-center gap-3">
                    <div className="flex-1 min-w-[200px]">
                      <label className="block text-[11px] uppercase tracking-wider text-[#8b9cba]">
                        Reporting Timezone
                      </label>
                      <input
                        type="text"
                        value={editTz !== '' ? editTz : activeClient.reportingTimezone}
                        onChange={(e) => setEditTz(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] px-3 py-1.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
                      />
                    </div>
                    <div className="mt-5">
                      <button
                        type="submit"
                        className="rounded-lg bg-[#23304a] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2c3d5e]"
                      >
                        Save Settings
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Integrations Section */}
              <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
                <div className="mb-4 flex items-center justify-between border-b border-[#1a2438] pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-white">Connected Platforms &amp; APIs</h3>
                    <p className="text-xs text-[#8b9cba]">Shopify stores and Meta Ads accounts scoped to this client</p>
                  </div>
                  {isAdmin && (
                    <button
                      onClick={() => setShowAddIntegration(true)}
                      className="rounded-lg bg-[#4f8cff]/20 px-3 py-1.5 text-xs font-semibold text-[#cfe0ff] hover:bg-[#4f8cff]/30"
                    >
                      + Add Integration
                    </button>
                  )}
                </div>

                {integrations.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[#5d6d8a]">
                    No integrations connected yet. Click &ldquo;+ Add Integration&rdquo; to connect Shopify or Meta Ads.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {integrations.map((intg) => {
                      const isShopify = intg.platform === 'shopify';
                      const setup = shopifySetups.get(intg.id);
                      return (
                        <div
                          key={intg.id}
                          className="rounded-xl border border-[#1a2438] bg-[#101725] p-4 transition-all"
                        >
                          <div className="flex items-start justify-between">
                            <div className="flex items-center gap-2">
                              {isShopify ? (
                                <IconShopify className="h-5 w-5 text-[#2fd48a]" />
                              ) : (
                                <IconMeta className="h-5 w-5 text-[#4f8cff]" />
                              )}
                              <div>
                                <span className="font-semibold text-white capitalize">
                                  {intg.platform.replace('_', ' ')}
                                </span>
                                <div className="text-[11px] text-[#8b9cba] truncate max-w-[200px]" title={intg.sourceAccountId}>
                                  {intg.sourceAccountId}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${
                                intg.enabled
                                  ? 'bg-[#2fd48a]/15 text-[#7ff0bd]'
                                  : 'bg-[#ff5d6c]/15 text-[#ff9aa4]'
                              }`}
                            >
                              {intg.enabled ? 'Active' : 'Disabled'}
                            </span>
                          </div>

                          {setup && (
                            <div className="mt-3 flex items-center justify-between text-xs">
                              <span className={`rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${
                                setup.status === 'connected' ? 'bg-[#2fd48a]/15 text-[#7ff0bd]' : 'bg-[#ffb547]/15 text-[#ffd59a]'
                              }`}>
                                {STATUS_LABELS[setup.status]}
                              </span>
                              <button
                                onClick={() => setShopifyWizard({ shop: setup.shopDomain })}
                                className="font-medium text-[#4f8cff] hover:underline"
                              >
                                {setup.status === 'connected' ? 'Setup & sync' : 'Resume setup'}
                              </button>
                            </div>
                          )}

                          <div className="mt-3 flex items-center justify-between border-t border-[#1a2438] pt-3 text-xs">
                            <span className="text-[#5d6d8a]">TZ: {intg.sourceTimezone}</span>
                            {isAdmin && intg.platform === 'meta_ads' && intg.enabled && (
                              <button
                                onClick={() => handleSyncMeta(intg.id)}
                                disabled={syncingId === intg.id}
                                className="font-medium text-[#4f8cff] hover:underline disabled:opacity-50"
                              >
                                {syncingId === intg.id ? 'Syncing...' : 'Sync last 30 days'}
                              </button>
                            )}
                            {isAdmin && (
                              <button
                                onClick={() => handleToggleIntegration(intg.id, intg.enabled)}
                                className="font-medium text-[#4f8cff] hover:underline"
                              >
                                {intg.enabled ? 'Disable' : 'Enable'}
                              </button>
                            )}
                            {canManage && (
                              <button
                                onClick={() => setRemoval({
                                  kind: 'integration', id: intg.id, platform: intg.platform, sourceAccountId: intg.sourceAccountId,
                                  setupFinished: !setup || setup.status === 'connected' || setup.status === 'missing_scopes',
                                })}
                                className="font-medium text-[#ff9aa4] hover:underline"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex h-64 items-center justify-center rounded-xl border border-[#1a2438] text-sm text-[#8b9cba]">
              Select a client account to view details
            </div>
          )}
        </div>
      </div>

      {shopifyWizard && activeClient && (
        <ShopifySetupWizard
          client={activeClient}
          resumeShop={shopifyWizard.shop}
          onClose={closeShopifyWizard}
          onRemove={(setup) => setRemoval({
            kind: 'integration', id: setup.integrationId, platform: 'shopify', sourceAccountId: setup.shopDomain, setupFinished: false,
          })}
        />
      )}

      {removal && activeClient && (
        <ConfirmRemoveDialog
          title={removal.kind === 'client' ? `Delete ${activeClient.name}?` : `Remove ${removal.sourceAccountId}?`}
          notes={removal.kind === 'client'
            ? clientRemovalNotes(integrations.length, integrations.some((intg) => intg.platform === 'shopify'))
            : integrationRemovalNotes(removal.platform, removal.setupFinished)}
          confirmLabel={removal.kind === 'client' ? 'Delete client' : 'Remove'}
          typeToConfirm={removal.kind === 'client' ? activeClient.name : undefined}
          onConfirm={handleRemoval}
          onClose={() => setRemoval(null)}
        />
      )}

      {/* Modal: Add Client */}
      {showAddClient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-[#23304a] bg-[#111827] p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-white">Create New Client Account</h3>
            <p className="mt-1 text-xs text-[#8b9cba]">
              Add a brand to ChannelSync to track cross-platform marketing metrics.
            </p>

            <form onSubmit={handleCreateClient} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#cfe0ff]">Client Name</label>
                <input
                  type="text"
                  placeholder="e.g. Acme Apparel Co"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#cfe0ff]">Reporting Timezone</label>
                <select
                  value={clientTz}
                  onChange={(e) => setClientTz(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
                >
                  <option value="America/Denver">America/Denver (Mountain)</option>
                  <option value="America/New_York">America/New_York (Eastern)</option>
                  <option value="America/Chicago">America/Chicago (Central)</option>
                  <option value="America/Los_Angeles">America/Los_Angeles (Pacific)</option>
                  <option value="UTC">UTC</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddClient(false)}
                  className="rounded-lg px-4 py-2 text-xs font-medium text-[#8b9cba] hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee]"
                >
                  Create Client
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add Integration */}
      {showAddIntegration && activeClientId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-[#23304a] bg-[#111827] p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-white">Connect Platform Integration</h3>
            <p className="mt-1 text-xs text-[#8b9cba]">
              Register an external data source for {activeClient?.name}.
            </p>

            <form onSubmit={handleCreateIntegration} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#cfe0ff]">Platform</label>
                <select
                  value={intPlatform}
                  onChange={(e) => setIntPlatform(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
                >
                  <option value="shopify">Shopify Store</option>
                  <option value="meta_ads">Meta Ads (Facebook / Instagram)</option>
                </select>
              </div>

              {intPlatform === 'meta_ads' ? (
                <div>
                  <label className="block text-xs font-semibold text-[#cfe0ff]">Meta Ad Account</label>
                  {metaError ? (
                    <p className="mt-1 text-xs text-[#ff9aa4]">
                      {metaError.message.includes('not connected')
                        ? 'Meta is not connected yet. Add the agency token on the Meta Ads page first.'
                        : metaError.message}
                    </p>
                  ) : (
                    <select
                      value={metaAccountId}
                      onChange={(e) => setMetaAccountId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
                      required
                    >
                      <option value="">{metaData ? 'Choose an ad account' : 'Loading ad accounts...'}</option>
                      {metaAccounts.map((account) => {
                        const takenElsewhere = !!account.linkedClientId && account.linkedClientId !== activeClientId;
                        return (
                          <option key={account.id} value={account.id} disabled={takenElsewhere}>
                            {account.name} ({account.id}) · {account.currency}
                            {takenElsewhere ? ' · linked to another client' : account.linkedClientId ? ' · already linked' : ''}
                          </option>
                        );
                      })}
                    </select>
                  )}
                  <p className="mt-1 text-[11px] text-[#5d6d8a]">
                    Timezone and currency come from Meta. Missing an account? The client has to share it with the agency's Business portfolio.
                  </p>
                </div>
              ) : (
                <p className="text-xs leading-relaxed text-[#8b9cba]">
                  Each Shopify store connects through its own app in the Shopify Dev Dashboard. The guided setup walks
                  you through creating it, entering its credentials, and installing it on the store.
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddIntegration(false)}
                  className="rounded-lg px-4 py-2 text-xs font-medium text-[#8b9cba] hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee]"
                >
                  {intPlatform === 'shopify' ? 'Start guided setup' : 'Save Integration'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
