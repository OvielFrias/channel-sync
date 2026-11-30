import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import {
  CONNECT_EMAIL_PLATFORM,
  CONNECT_SHOPIFY_STORE,
  GET_CLIENTS,
  GET_META_AD_ACCOUNTS,
  GET_SHOPIFY_SETUP,
  LINK_META_AD_ACCOUNT,
} from '@/lib/graphql';
import { useAuth } from '@/context/AuthContext';
import { useOrganization } from '@/context/OrganizationContext';
import { shortId } from '@/lib/connection-label';
import type { Client, Integration, MetaAdAccount, ShopifySetup } from '@/types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { connectablePlatforms, platformLabel, type ConnectablePlatform } from '@/components/views/clients/channels';

const TIMEZONES = [
  { value: 'UTC', label: 'UTC' },
  { value: 'America/Denver', label: 'America/Denver (Mountain)' },
  { value: 'America/New_York', label: 'America/New_York (Eastern)' },
  { value: 'America/Chicago', label: 'America/Chicago (Central)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (Pacific)' },
];

type Platform = ConnectablePlatform;

const PLATFORM_OPTIONS: Record<Platform, string> = {
  shopify: 'Shopify store',
  meta_ads: 'Meta Ads (Facebook / Instagram)',
  klaviyo: 'Klaviyo',
  omnisend: 'Omnisend',
};

const EMAIL_HELP: Record<'klaviyo' | 'omnisend', { label: string; keyHelp: string; placeholder: string }> = {
  klaviyo: {
    label: 'Klaviyo',
    placeholder: 'pk_…',
    keyHelp:
      'In Klaviyo, open Settings → API keys → Create private API key and choose Custom. Give Read access to Accounts, Campaigns, Flows, Lists, Metrics, Segments and Templates, and leave Profiles off.',
  },
  omnisend: {
    label: 'Omnisend',
    placeholder: 'API key',
    keyHelp:
      'In Omnisend, open Store settings → API keys → Create API key. Give read access to brand details, campaigns, automations, segments, email templates and analytics, and leave contacts off.',
  },
};

interface CreatedConnection {
  clientName: string;
  installUrl: string | null;
}

export interface ConnectPlatformDialogProps {
  /** Preselected client; omit to render a client picker. */
  client?: Client;
  /** Client picker options when `client` is omitted. */
  clients?: Client[];
  /** Prefill the Shopify store domain (used by "Finish setup" on a pending row). */
  prefillShop?: string;
  /** Preselect the platform tab; defaults to Shopify. */
  initialPlatform?: Platform;
  /** Existing connections. Platforms the chosen client already has are left out of the menu. */
  integrations?: Integration[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

/**
 * Connects one Shopify store, Meta ad account, or Klaviyo/Omnisend account. Kept compatible with the
 * Client detail page (`client` + `onClose` + `onSaved`) while Settings adds a
 * client picker and can prefill a pending Shopify store.
 */
export function ConnectPlatformDialog({
  client,
  clients,
  prefillShop,
  initialPlatform = 'shopify',
  integrations = [],
  onClose,
  onSaved,
}: ConnectPlatformDialogProps) {
  const { isAdmin } = useAuth();
  // Shopify stores are registered by platform admins; organization managers link Meta ad accounts.
  const [chosenPlatform, setPlatform] = useState<Platform>(isAdmin ? initialPlatform : 'meta_ads');
  const [selectedClientId, setSelectedClientId] = useState('');
  const [store, setStore] = useState(prefillShop ?? '');
  const [timezone, setTimezone] = useState('UTC');
  const [appClientId, setAppClientId] = useState('');
  const [appClientSecret, setAppClientSecret] = useState('');
  const [showCustomApp, setShowCustomApp] = useState(false);
  const [metaAccountId, setMetaAccountId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedConnection | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const needsClientList = !client && !clients;
  const { organizationId, loading: organizationLoading } = useOrganization();
  const { data: clientsData, loading: clientsLoading } = useQuery<{ clients: Client[] }>(GET_CLIENTS, {
    skip: !needsClientList || organizationLoading,
    variables: { organizationId, limit: 500 },
  });
  const clientOptions = client ? [] : (clients ?? clientsData?.clients ?? []);
  const selectedClient = client ?? clientOptions.find((entry) => entry.id === selectedClientId);

  // One of each per client, and one email platform. "Finish setup" reopens a pending Shopify store, so it stays.
  const clientConnections = selectedClient
    ? integrations.filter((integration) => integration.clientId === selectedClient.id)
    : [];
  const open = connectablePlatforms(clientConnections);
  const availablePlatforms = (Object.keys(PLATFORM_OPTIONS) as Platform[]).filter(
    (option) =>
      (option !== 'shopify' || isAdmin) && (open.includes(option) || (option === 'shopify' && !!prefillShop)),
  );
  const connectedNames = [...new Set(clientConnections.map((integration) => platformLabel(integration.platform)))];
  const platform: Platform | null = availablePlatforms.includes(chosenPlatform)
    ? chosenPlatform
    : (availablePlatforms[0] ?? null);

  const isMeta = platform === 'meta_ads';
  const emailPlatform = platform === 'klaviyo' || platform === 'omnisend' ? platform : null;

  const {
    data: setupData,
    loading: setupLoading,
    error: setupError,
  } = useQuery<{ shopifySetup: ShopifySetup }>(GET_SHOPIFY_SETUP, {
    skip: platform !== 'shopify' || !isAdmin,
  });
  const setup = setupData?.shopifySetup;
  const platformAppConfigured = setup?.platformAppConfigured ?? false;
  /** False only while the first setup query is still in flight. */
  const platformStatusKnown = !setupLoading || !!setupData || !!setupError;

  // Meta ad accounts come from the organization's token, so the user picks one instead of typing IDs.
  const { data: metaData, error: metaError } = useQuery<{ metaAdAccounts: MetaAdAccount[] }>(
    GET_META_AD_ACCOUNTS,
    { variables: { organizationId }, skip: !isMeta || organizationLoading, fetchPolicy: 'network-only' },
  );
  const metaAccounts = metaData?.metaAdAccounts ?? [];

  const [connectShopifyStore, { loading: connectingShopify }] = useMutation<{
    connectShopifyStore: Integration;
  }>(CONNECT_SHOPIFY_STORE);
  const [linkMetaAdAccount, { loading: linking }] = useMutation(LINK_META_AD_ACCOUNT);
  const [connectEmailPlatform, { loading: connectingEmail }] = useMutation<{
    connectEmailPlatform: Integration;
  }>(CONNECT_EMAIL_PLATFORM);
  const saving = connectingShopify || linking || connectingEmail;

  const clearSecret = () => setAppClientSecret('');

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    const target = selectedClient;
    if (!target) {
      setError('Choose a client first.');
      return;
    }
    if (!platform) return;

    if (emailPlatform) {
      const { label } = EMAIL_HELP[emailPlatform];
      if (!apiKey.trim()) {
        setError(`Enter the ${label} API key.`);
        return;
      }
      try {
        const { data } = await connectEmailPlatform({
          variables: { clientId: target.id, platform: emailPlatform, apiKey: apiKey.trim() },
        });
        setApiKey('');
        onSaved(`${label} connected: ${data?.connectEmailPlatform.accountName ?? target.name}.`);
      } catch (err) {
        setApiKey('');
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (isMeta) {
      if (!metaAccountId) {
        setError('Choose a Meta ad account.');
        return;
      }
      try {
        await linkMetaAdAccount({ variables: { clientId: target.id, adAccountId: metaAccountId } });
        onSaved('Meta ad account linked. Use "Sync last 7 days" to pull data.');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (!store.trim()) {
      setError('Enter the Shopify store domain.');
      return;
    }

    const hasAnyCredential = appClientId.trim() !== '' || appClientSecret !== '';
    const useCustomApp = !platformAppConfigured || (showCustomApp && hasAnyCredential);

    if (useCustomApp && (!appClientId.trim() || !appClientSecret.trim())) {
      setError(
        platformAppConfigured
          ? 'Enter both the app client ID and secret, or clear them to use the platform app.'
          : 'Enter the store’s custom app client ID and secret.',
      );
      return;
    }

    try {
      const { data } = await connectShopifyStore({
        variables: {
          clientId: target.id,
          shop: store.trim(),
          sourceTimezone: timezone,
          ...(useCustomApp
            ? { appClientId: appClientId.trim(), appClientSecret: appClientSecret.trim() }
            : {}),
        },
      });
      clearSecret();
      setCreated({
        clientName: target.name,
        installUrl: data?.connectShopifyStore?.installUrl ?? null,
      });
    } catch (err) {
      clearSecret();
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const copyInstallLink = async () => {
    if (!created?.installUrl) return;
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(created.installUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError('Could not copy. Open the link and copy the address from your browser.');
    }
  };

  const finish = () => {
    onSaved(
      created?.installUrl
        ? 'Shopify store connected. Send the install link to the merchant.'
        : 'Shopify store saved. Set SHOPIFY_OAUTH_PUBLIC_URL on the server to generate its install link.',
    );
  };

  if (created) {
    return (
      <Dialog open onOpenChange={(next) => !next && onClose()}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Send this link to the merchant</DialogTitle>
            <DialogDescription>
              {created.clientName} still needs to authorize the app. Share this link with the store
              owner; the connection stays pending until they finish the install.
            </DialogDescription>
          </DialogHeader>

          {created.installUrl ? (
            <div className="space-y-2">
              <p className="max-h-28 overflow-y-auto rounded-md border bg-muted/25 p-3 font-mono text-xs wrap-anywhere">
                {created.installUrl}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => void copyInstallLink()}>
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {copied ? 'Copied' : 'Copy link'}
                </Button>
                <Button type="button" variant="ghost" size="sm" asChild>
                  <a href={created.installUrl} target="_blank" rel="noreferrer">
                    Open
                    <ExternalLink className="size-3.5" />
                  </a>
                </Button>
              </div>
              {copyError && <p role="alert" className="text-sm text-destructive">{copyError}</p>}
            </div>
          ) : (
            <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
              No install link was generated. Set{' '}
              <code className="font-mono text-xs">SHOPIFY_OAUTH_PUBLIC_URL</code> on the server, then
              reopen this connection to copy the link.
            </p>
          )}

          <DialogFooter>
            <Button type="button" onClick={finish}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Connect platform</DialogTitle>
          <DialogDescription>
            {selectedClient
              ? `Connect a data source for ${selectedClient.name}.`
              : 'Choose a client, then connect its Shopify store, Meta ad account, or email platform.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <p className="text-sm text-destructive">Error: {error}</p>}

          {!client && (
            <div className="space-y-1.5">
              <Label htmlFor="int-client">Client</Label>
              <Select
                id="int-client"
                value={selectedClientId}
                onChange={(event) => setSelectedClientId(event.target.value)}
                required
              >
                <option value="">
                  {clientsLoading
                    ? 'Loading clients…'
                    : clientOptions.length === 0
                      ? 'No clients yet'
                      : 'Choose a client'}
                </option>
                {clientOptions.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </Select>
              {!clientsLoading && clientOptions.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Create a client first, then connect its accounts here.
                </p>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="int-platform">Platform</Label>
            <Select
              id="int-platform"
              value={platform ?? ''}
              disabled={!platform}
              onChange={(event) => {
                setPlatform(event.target.value as Platform);
                setError(null);
              }}
            >
              {availablePlatforms.map((option) => (
                <option key={option} value={option}>
                  {PLATFORM_OPTIONS[option]}
                </option>
              ))}
            </Select>
            {connectedNames.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Already connected: {connectedNames.join(', ')}. A client can have one of each, and one email
                platform. To replace one, remove it under Settings → Connections first.
              </p>
            )}
          </div>

          {!platform ? (
            <p className="text-sm text-muted-foreground">
              {selectedClient?.name ?? 'This client'} has every platform connected.
            </p>
          ) : emailPlatform ? (
            <div className="space-y-1.5">
              <Label htmlFor="int-api-key">{EMAIL_HELP[emailPlatform].label} API key</Label>
              <Input
                id="int-api-key"
                type="password"
                autoComplete="off"
                placeholder={EMAIL_HELP[emailPlatform].placeholder}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                required
              />
              <p className="text-xs text-muted-foreground">{EMAIL_HELP[emailPlatform].keyHelp}</p>
              <p className="text-xs text-muted-foreground">
                ChannelSync checks the key with {EMAIL_HELP[emailPlatform].label}, stores it encrypted, and never
                shows it again. The account name, timezone and currency come from {EMAIL_HELP[emailPlatform].label}.
              </p>
            </div>
          ) : isMeta ? (
            <div className="space-y-1.5">
              <Label htmlFor="int-meta">Meta ad account</Label>
              {metaError ? (
                <p className="text-sm text-destructive">
                  {metaError.message.includes('not connected')
                    ? 'Meta is not connected for this organization yet. Connect it on the Connections page first.'
                    : metaError.message}
                </p>
              ) : (
                <Select
                  id="int-meta"
                  value={metaAccountId}
                  onChange={(event) => setMetaAccountId(event.target.value)}
                  required
                >
                  <option value="">{metaData ? 'Choose an ad account' : 'Loading ad accounts…'}</option>
                  {metaAccounts.map((account) => {
                    const takenElsewhere =
                      !!account.linkedClientId && account.linkedClientId !== selectedClient?.id;
                    return (
                      <option key={account.id} value={account.id} disabled={takenElsewhere}>
                        {account.name} ({shortId(account.id)}) · {account.currency}
                        {takenElsewhere
                          ? ' · linked to another client'
                          : account.linkedClientId
                            ? ' · already linked'
                            : ''}
                      </option>
                    );
                  })}
                </Select>
              )}
              <p className="text-xs text-muted-foreground">
                Timezone and currency come from Meta. Missing an account? The client has to share it
                with the agency&apos;s Business portfolio.
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="int-store">Store domain</Label>
                <Input
                  id="int-store"
                  placeholder="my-brand.myshopify.com"
                  value={store}
                  onChange={(event) => setStore(event.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="int-tz">Source timezone</Label>
                <Select id="int-tz" value={timezone} onChange={(event) => setTimezone(event.target.value)}>
                  {TIMEZONES.map((zone) => (
                    <option key={zone.value} value={zone.value}>
                      {zone.label}
                    </option>
                  ))}
                </Select>
              </div>

              {setupLoading && !setupError ? (
                <p className="text-xs text-muted-foreground">Checking the platform Shopify app…</p>
              ) : platformAppConfigured && !showCustomApp ? (
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">
                    The agency platform app handles this install.
                  </p>
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto p-0"
                    aria-expanded={false}
                    onClick={() => setShowCustomApp(true)}
                  >
                    Use this store&apos;s own custom app instead
                  </Button>
                </div>
              ) : null}

              {platformStatusKnown && (!platformAppConfigured || showCustomApp) && (
                <div className="space-y-3 rounded-md border p-3">
                  {platformAppConfigured && (
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-medium">Store custom app</p>
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto p-0"
                        aria-expanded
                        onClick={() => {
                          setShowCustomApp(false);
                          setAppClientId('');
                          clearSecret();
                        }}
                      >
                        Use the platform app instead
                      </Button>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label htmlFor="int-app-client-id">App client ID</Label>
                    <Input
                      id="int-app-client-id"
                      autoComplete="off"
                      value={appClientId}
                      onChange={(event) => setAppClientId(event.target.value)}
                      required={!platformAppConfigured}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="int-app-secret">App client secret</Label>
                    <Input
                      id="int-app-secret"
                      type="password"
                      autoComplete="off"
                      value={appClientSecret}
                      onChange={(event) => setAppClientSecret(event.target.value)}
                      required={!platformAppConfigured}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Find these in the Shopify Dev Dashboard → the store&apos;s custom-distribution app
                    → Settings.
                  </p>
                  {setupError && (
                    <p className="text-xs text-muted-foreground">
                      Could not check the platform app status, so the store&apos;s own credentials are
                      required.
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!platform || saving || (platform === 'shopify' && !platformStatusKnown)}
            >
              {saving
                ? emailPlatform
                  ? 'Checking key…'
                  : isMeta
                    ? 'Saving…'
                    : 'Creating…'
                : emailPlatform || !platform
                  ? 'Connect'
                  : isMeta
                    ? 'Save integration'
                    : 'Create install link'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
