import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_APP_SETTINGS, UPDATE_META_APP_SETTINGS } from '../../lib/graphql';
import { useAuth } from '../../context/AuthContext';
import type { AppSettings } from '../../types';
import { IconMeta } from '../Icons';
import { MetaConnectionCard } from '../MetaConnectionCard';

const inputClass = 'w-full rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none';

// Admin-only. The Meta app credentials live in the database, not in env, so each install
// brings its own app. The secret is write-only: the server never sends it back.
export function SettingsView() {
  const { isAdmin } = useAuth();
  const [appId, setAppId] = useState<string | null>(null);
  const [appSecret, setAppSecret] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const { data, loading, error } = useQuery<{ appSettings: AppSettings }>(GET_APP_SETTINGS, { skip: !isAdmin });
  const [save, { loading: saving }] = useMutation(UPDATE_META_APP_SETTINGS);

  if (!isAdmin) return <p className="text-sm text-[#8b9cba]">Settings are available to administrators only.</p>;
  if (loading) return <p className="text-sm text-[#8b9cba]">Loading settings...</p>;
  if (error || !data) return <p className="text-sm text-[#ff9aa4]">{error?.message ?? 'Could not load settings'}</p>;

  const settings = data.appSettings;
  const shownAppId = appId ?? settings.metaAppId ?? '';

  const copyRedirectUri = async () => {
    await navigator.clipboard.writeText(settings.metaRedirectUri ?? '');
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setStatus('Saving...');
      await save({
        variables: { appId: shownAppId.trim(), appSecret: appSecret.trim() || null },
        refetchQueries: [GET_APP_SETTINGS],
      });
      setAppId(null);
      setAppSecret('');
      setStatus('Saved.');
    } catch (err: any) {
      setStatus(`Error: ${err.message}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#4f8cff]/20 text-[#4f8cff]">
            <IconMeta className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Integrations · Meta</h2>
            <p className="text-xs text-[#8b9cba]">The Meta app this install uses to read client ad accounts.</p>
          </div>
        </div>

        <div className="mt-5">
          <label className="text-xs font-semibold text-[#cfe0ff]">Redirect URI</label>
          {settings.metaRedirectUri ? (
            <div className="mt-1 flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-[#cfe0ff]">
                {settings.metaRedirectUri}
              </code>
              <button
                type="button"
                onClick={copyRedirectUri}
                className="rounded-lg border border-[#23304a] bg-[#111827] px-3 py-2 text-xs font-semibold text-[#8b9cba] hover:text-white"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          ) : (
            <p className="mt-1 text-xs text-[#ff9aa4]">
              Set <code>API_PUBLIC_URL</code> on the server to see the redirect URI.
            </p>
          )}
          <p className="mt-1 text-xs text-[#8b9cba]">
            Paste this into <strong>Valid OAuth Redirect URIs</strong> in your Meta app's Facebook Login settings.
          </p>
        </div>

        <form onSubmit={handleSave} className="mt-5 grid gap-3 md:grid-cols-2">
          <div>
            <label htmlFor="meta-app-id" className="text-xs font-semibold text-[#cfe0ff]">App ID</label>
            <input
              id="meta-app-id"
              inputMode="numeric"
              autoComplete="off"
              placeholder="123456789012345"
              value={shownAppId}
              onChange={(e) => setAppId(e.target.value)}
              className={`mt-1 ${inputClass}`}
              required
            />
          </div>
          <div>
            <label htmlFor="meta-app-secret" className="text-xs font-semibold text-[#cfe0ff]">
              App Secret {settings.hasMetaAppSecret && <span className="font-normal text-[#7ff0bd]">· saved</span>}
            </label>
            <input
              id="meta-app-secret"
              type="password"
              autoComplete="off"
              placeholder={settings.hasMetaAppSecret ? 'Leave blank to keep the saved secret' : 'App Secret'}
              value={appSecret}
              onChange={(e) => setAppSecret(e.target.value)}
              className={`mt-1 ${inputClass}`}
              required={!settings.hasMetaAppSecret}
            />
          </div>
          <div className="flex items-center gap-3 md:col-span-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee] disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
            {status && <span className="text-xs text-[#cfe0ff]">{status}</span>}
          </div>
        </form>
      </div>

      <MetaConnectionCard canConnect={!!settings.metaAppId && settings.hasMetaAppSecret && !!settings.metaRedirectUri} />
    </div>
  );
}
