import { useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import {
  GET_SHOPIFY_SETUP_VALUES, GET_SHOPIFY_STORE_SETUP, REGISTER_SHOPIFY_STORE, SYNC_SHOPIFY_DAILY_METRICS, SYNC_SHOPIFY_ORDERS,
} from '../lib/graphql';
import { WIZARD_STEPS, missingScopes, normalizeShopDomain, stepForStatus, suggestedAppName } from '../lib/shopifySetup';
import type { Client, ShopifyDailySync, ShopifyOrderSync, ShopifySetupValues, ShopifyStoreSetup } from '../types';
import { IconCheck, IconShopify } from './Icons';

const inputClass = 'mt-1 w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none';
const linkClass = 'font-medium text-[#4f8cff] hover:underline';
const POLL_MS = 4000;
const SYNC_DAYS = 30;

function CopyField({ label, value }: { label: string; value: string | null }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!value) return;
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="mt-1.5">
      <div className="text-[11px] text-[#8b9cba]">{label}</div>
      <div className="mt-0.5 flex items-center gap-2">
        <code className="flex-1 truncate rounded-md border border-[#23304a] bg-[#0c1120] px-2 py-1.5 text-[11px] text-[#cfe0ff]" title={value ?? ''}>
          {value ?? 'Not available'}
        </code>
        <button type="button" onClick={copy} disabled={!value}
          className="rounded-md bg-[#23304a] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#2c3d5e] disabled:opacity-40">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

function Item({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#4f8cff]/20 text-[10px] font-bold text-[#cfe0ff]">{n}</span>
      <div className="min-w-0 flex-1 text-xs leading-relaxed text-[#cfe0ff]">{children}</div>
    </li>
  );
}

function Note({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'ok'; children: ReactNode }) {
  const tones = {
    info: 'border-[#23304a] bg-[#0c1120] text-[#8b9cba]',
    warn: 'border-[#ffb547]/40 bg-[#ffb547]/10 text-[#ffd59a]',
    ok: 'border-[#2fd48a]/40 bg-[#2fd48a]/10 text-[#7ff0bd]',
  };
  return <div className={`rounded-lg border p-3 text-[11px] leading-relaxed ${tones[tone]}`}>{children}</div>;
}

interface Props {
  client: Client;
  /** Reopen the guide for a store that is already registered. */
  resumeShop?: string | null;
  onClose: () => void;
  /** Offered while a registered store is stuck before install, so the user can start over. */
  onRemove?: (setup: ShopifyStoreSetup) => void;
}

/**
 * Step-by-step guide for connecting a client's Shopify store through its own Dev Dashboard app
 * (custom distribution). The client secret is write-only: it is sent once to registerShopifyStore
 * and never read back.
 */
export function ShopifySetupWizard({ client, resumeShop, onClose, onRemove }: Props) {
  const [shopInput, setShopInput] = useState(resumeShop ?? '');
  // Null until the store's status is known, then the guide opens at the matching step.
  const [chosenStep, setChosenStep] = useState<number | null>(resumeShop ? null : 1);
  const [appClientId, setAppClientId] = useState('');
  const [appClientSecret, setAppClientSecret] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const shop = normalizeShopDomain(shopInput);

  const { data: valuesData } = useQuery<{ shopifySetupValues: ShopifySetupValues }>(GET_SHOPIFY_SETUP_VALUES);
  const waiting = chosenStep === null || chosenStep >= 4;
  const { data: setupData, refetch } = useQuery<{ shopifyStoreSetup: ShopifyStoreSetup[] }>(GET_SHOPIFY_STORE_SETUP, {
    variables: { clientId: client.id }, fetchPolicy: 'network-only', pollInterval: waiting ? POLL_MS : 0,
  });
  const [register, { loading: registering }] = useMutation<{ registerShopifyStore: ShopifyStoreSetup }>(REGISTER_SHOPIFY_STORE);
  const [syncDaily] = useMutation<{ syncShopifyDailyMetrics: ShopifyDailySync }>(SYNC_SHOPIFY_DAILY_METRICS);
  const [syncOrders] = useMutation<{ syncShopifyOrders: ShopifyOrderSync }>(SYNC_SHOPIFY_ORDERS);
  const [syncing, setSyncing] = useState(false);

  const values = valuesData?.shopifySetupValues ?? null;
  const setup = setupData?.shopifyStoreSetup.find(row => row.shopDomain === shop) ?? null;
  const installed = setup?.status === 'connected' || setup?.status === 'missing_scopes';
  const resumedStep = chosenStep ?? (setupData ? stepForStatus(setup?.status) : null);
  // While waiting on step 4, move on by itself once the store has installed the app.
  const step = resumedStep === 4 && installed ? 5 : resumedStep;
  const missing = setup ? missingScopes(setup.grantedScopes, setup.scopes) : [];
  const stuck = setup?.status === 'awaiting_credentials' || setup?.status === 'awaiting_install';

  const go = (next: number) => { setMessage(null); setChosenStep(next); };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop) return;
    try {
      setMessage(null);
      await register({ variables: { clientId: client.id, shopDomain: shop, appClientId: appClientId.trim(), appClientSecret: appClientSecret.trim() } });
      setAppClientSecret('');
      await refetch();
      go(4);
    } catch (err: any) {
      setMessage(`Error: ${err.message}`);
    }
  };

  const handleSync = async () => {
    if (!setup) return;
    try {
      setSyncing(true);
      setMessage(`Pulling the last ${SYNC_DAYS} days from Shopify...`);
      const daily = await syncDaily({ variables: { integrationId: setup.integrationId, days: SYNC_DAYS } });
      const orders = await syncOrders({ variables: { integrationId: setup.integrationId, days: SYNC_DAYS } });
      setMessage(`Stored ${daily.data?.syncShopifyDailyMetrics.daysSynced ?? 0} closed days and `
        + `${orders.data?.syncShopifyOrders.ordersSynced ?? 0} orders.`);
    } catch (err: any) {
      setMessage(`Error: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  };

  const noPublicUrl = values && !values.appUrl && (
    <Note tone="warn">
      The server has no public API address (API_PUBLIC_URL), so Shopify cannot reach ChannelSync yet.
      Ask whoever runs ChannelSync to set it before you continue.
    </Note>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-[#23304a] bg-[#111827] shadow-2xl">
        <div className="border-b border-[#1a2438] p-5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#2fd48a]/15 text-[#2fd48a]">
              <IconShopify className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-lg font-bold text-white">Connect a Shopify store</h3>
              <p className="text-xs text-[#8b9cba]">For {client.name}{shop ? ` · ${shop}` : ''}</p>
            </div>
            <button type="button" onClick={onClose} className="text-xs font-medium text-[#8b9cba] hover:text-white">Close</button>
          </div>
          <ol className="mt-4 grid grid-cols-5 gap-1.5">
            {WIZARD_STEPS.map((label, index) => {
              const n = index + 1;
              const state = step === n ? 'border-[#4f8cff] text-white' : step && n < step ? 'border-[#2fd48a]/60 text-[#7ff0bd]' : 'border-[#23304a] text-[#5d6d8a]';
              return (
                <li key={label} className={`border-t-2 pt-1.5 text-[10.5px] font-semibold ${state}`}>
                  {n}. {label}
                </li>
              );
            })}
          </ol>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {step === null && <p className="text-xs text-[#8b9cba]">Loading setup...</p>}

          {step === 1 && (
            <>
              <div>
                <label className="block text-xs font-semibold text-[#cfe0ff]">Store address</label>
                <input type="text" autoFocus value={shopInput} onChange={(e) => setShopInput(e.target.value)}
                  placeholder="my-store, my-store.myshopify.com, or admin.shopify.com/store/my-store" className={inputClass} />
                <p className={`mt-1.5 text-[11px] ${shop ? 'text-[#7ff0bd]' : 'text-[#5d6d8a]'}`}>
                  {shop ? `Will connect ${shop}` : shopInput.trim()
                    ? 'That does not look like a store address. Use the .myshopify.com address, not a custom domain.'
                    : "Paste the store's .myshopify.com address (Shopify admin > Settings > Domains). An admin URL also works; if its name differs from the .myshopify.com address, ChannelSync corrects it when the app is installed."}
                </p>
              </div>
              {setup && <Note>This store is already set up for {client.name}. Continuing picks up where it left off.</Note>}
            </>
          )}

          {step === 2 && (
            <>
              <p className="text-xs text-[#8b9cba]">
                Each store gets its own app in the Shopify Dev Dashboard. You do this once per store.
              </p>
              {noPublicUrl}
              <ol className="space-y-4">
                <Item n={1}>
                  Open the <a href="https://dev.shopify.com/dashboard" target="_blank" rel="noreferrer" className={linkClass}>Shopify Dev Dashboard</a>,
                  go to <b>Apps</b> and click <b>Create app</b>. Name it:
                  <CopyField label="Suggested app name" value={suggestedAppName(client.name)} />
                </Item>
                <Item n={2}>
                  Open the app's <b>Versions</b> page and create a version with these values:
                  <CopyField label="App URL" value={values?.appUrl ?? null} />
                  <p className="mt-1.5 text-[11px] text-[#8b9cba]"><b>Embed in Shopify admin</b>: leave this off. ChannelSync is not an embedded app.</p>
                  <p className="mt-1 text-[11px] text-[#8b9cba]"><b>Webhooks API version</b>: pick the newest one listed.</p>
                  <CopyField label="Scopes" value={values?.scopes ?? null} />
                  <CopyField label="Redirect URLs" value={values?.redirectUrl ?? null} />
                </Item>
                <Item n={3}>
                  Click <b>Release</b>. The store cannot install the app until it has a released version.
                </Item>
              </ol>
            </>
          )}

          {step === 3 && (
            <form id="shopify-credentials" onSubmit={handleRegister} className="space-y-4">
              <p className="text-xs text-[#8b9cba]">
                In the Dev Dashboard, open the app's <b>Settings</b> page and copy the <b>Client ID</b> and <b>Client secret</b>.
              </p>
              <div>
                <label className="block text-xs font-semibold text-[#cfe0ff]">Client ID</label>
                <input type="text" value={appClientId} onChange={(e) => setAppClientId(e.target.value)} autoComplete="off"
                  className={inputClass} required />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#cfe0ff]">Client secret</label>
                <input type="password" value={appClientSecret} onChange={(e) => setAppClientSecret(e.target.value)} autoComplete="new-password"
                  className={inputClass} required />
              </div>
              <Note>
                The secret is stored encrypted and is never shown again.
                {setup && setup.status !== 'awaiting_credentials' && ' Saving new credentials replaces the old ones, and the store has to install the app again.'}
              </Note>
            </form>
          )}

          {step === 4 && (
            <>
              <ol className="space-y-4">
                <Item n={1}>
                  In the Dev Dashboard, open the app's <b>Home</b> page. On the <b>Distribution</b> card, click
                  <b> Select distribution method</b> and choose <b>Custom distribution</b>. This choice is permanent.
                </Item>
                <Item n={2}>
                  Enter the store's domain and click <b>Generate link</b>.
                  <CopyField label="Store domain" value={shop} />
                </Item>
                <Item n={3}>
                  Open the install link. If you have staff access to the store, open it yourself while logged in to the store.
                  Otherwise send it to the store owner. They approve the permissions and Shopify sends them back to ChannelSync.
                </Item>
              </ol>
              <Note>
                No Distribution card? The app was created in the store's own organization instead of a Partner organization.
                Install it from the app's <b>Installs</b> card instead.
              </Note>
              <div className="rounded-lg border border-[#23304a] bg-[#0c1120] p-3">
                <div className="text-[11px] text-[#8b9cba]">
                  Alternative: once the app is distributed to this store, the ChannelSync install link starts the same install.
                </div>
                <CopyField label="ChannelSync install link" value={setup?.installUrl ?? null} />
              </div>
              <div className="flex items-center gap-2 text-xs text-[#8b9cba]">
                <span className="h-2 w-2 animate-pulse rounded-full bg-[#4f8cff]" />
                Waiting for the store to install the app. This page checks every few seconds.
              </div>
            </>
          )}

          {step === 5 && setup?.status === 'connected' && (
            <>
              <Note tone="ok">
                <span className="flex items-center gap-2 font-semibold"><IconCheck className="h-4 w-4" /> {shop} is connected.</span>
                <span className="mt-1 block">Granted: {setup.grantedScopes}</span>
                <span className="mt-1 block">Store timezone: {setup.sourceTimezone}</span>
              </Note>
              <button type="button" onClick={handleSync} disabled={syncing}
                className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee] disabled:opacity-50">
                {syncing ? 'Syncing...' : `Sync last ${SYNC_DAYS} days`}
              </button>
            </>
          )}

          {step === 5 && setup?.status === 'missing_scopes' && (
            <>
              <Note tone="warn">
                {shop} installed the app without: <b>{missing.join(', ')}</b>. Syncs that need them will fail.
              </Note>
              <ol className="space-y-4">
                <Item n={1}>
                  In the Dev Dashboard, open the app's <b>Versions</b> page and create a new version with every scope:
                  <CopyField label="Scopes" value={setup.scopes} />
                </Item>
                <Item n={2}>Click <b>Release</b>.</Item>
                <Item n={3}>
                  The store owner opens the install link again and approves the new permissions.
                  <CopyField label="ChannelSync install link" value={setup.installUrl} />
                </Item>
              </ol>
            </>
          )}

          {step === 5 && !installed && (
            <div className="flex items-center gap-2 text-xs text-[#8b9cba]">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#4f8cff]" />
              Waiting for the store to install the app.
            </div>
          )}

          {message && (
            <div className="rounded-lg border border-[#4f8cff]/40 bg-[#4f8cff]/10 p-3 text-xs text-[#cfe0ff]">{message}</div>
          )}

          {stuck && onRemove && setup && (
            <p className="text-[11px] text-[#8b9cba]">
              Stuck or used the wrong app?{' '}
              <button type="button" onClick={() => onRemove(setup)} className="font-medium text-[#ff9aa4] hover:underline">
                Remove {setup.shopDomain} and start over
              </button>
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[#1a2438] p-4">
          <button type="button" onClick={() => step && go(step - 1)} disabled={!step || step === 1 || (step === 5 && installed)}
            className="rounded-lg px-4 py-2 text-xs font-medium text-[#8b9cba] hover:text-white disabled:invisible">
            Back
          </button>
          {step === 1 && (
            <button type="button" onClick={() => go(2)} disabled={!shop}
              className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee] disabled:opacity-50">
              Next
            </button>
          )}
          {step === 2 && (
            <button type="button" onClick={() => go(3)}
              className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee]">
              I released a version
            </button>
          )}
          {step === 3 && (
            <button type="submit" form="shopify-credentials" disabled={registering}
              className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee] disabled:opacity-50">
              {registering ? 'Saving...' : 'Save credentials'}
            </button>
          )}
          {(step === 4 || step === 5) && (
            <button type="button" onClick={onClose}
              className="rounded-lg bg-[#23304a] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2c3d5e]">
              {installed ? 'Done' : 'Close and check later'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
