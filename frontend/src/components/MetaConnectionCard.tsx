import { useEffect, useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import {
  GET_META_CONNECTION, CONNECT_META, GET_META_AD_ACCOUNTS, START_META_OAUTH,
} from '../lib/graphql';
import type { MetaAdAccount, MetaConnection } from '../types';

const DAY_MS = 86_400_000;
// Facebook tokens last about 60 days. Ask for a reconnect while there is still time to do it calmly.
const RECONNECT_WITHIN_DAYS = 7;

const OAUTH_ERRORS: Record<string, string> = {
  state: 'The sign-in link was invalid or expired. Click Connect with Facebook to try again.',
  denied: 'Facebook sign-in was cancelled.',
  exchange: 'Meta rejected the sign-in. Check the App ID and App Secret, and that the redirect URI is listed in your Meta app, then try again.',
};

// /meta/callback sends the browser back to /settings?meta=connected or ?meta=error&reason=...
function readOAuthFlag(): { ok: boolean; message: string } | null {
  const params = new URLSearchParams(window.location.search);
  const flag = params.get('meta');
  if (flag === 'connected') return { ok: true, message: 'Meta connected.' };
  if (flag === 'error') return { ok: false, message: OAUTH_ERRORS[params.get('reason') ?? ''] ?? OAUTH_ERRORS.exchange };
  return null;
}

// Admin-only. Connects the agency's Meta access: Facebook login, or a pasted system user token.
// Tokens are write-only: the server stores them encrypted and never returns them.
export function MetaConnectionCard({ canConnect }: { canConnect: boolean }) {
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [flag] = useState(readOAuthFlag);
  const [now] = useState(() => Date.now());

  // Leave the flag out of the address bar so a refresh does not repeat the message.
  useEffect(() => {
    if (flag) window.history.replaceState(null, '', window.location.pathname);
  }, [flag]);

  const { data, refetch } = useQuery<{ metaConnection: MetaConnection }>(GET_META_CONNECTION);
  const connection = data?.metaConnection;
  const { data: accountsData, error: accountsError } = useQuery<{ metaAdAccounts: MetaAdAccount[] }>(
    GET_META_AD_ACCOUNTS,
    { skip: !connection?.connected },
  );
  const [startOAuth, { loading: starting }] = useMutation<{ startMetaOAuth: string }>(START_META_OAUTH);
  const [connectMeta, { loading: pasting }] = useMutation(CONNECT_META, { refetchQueries: [GET_META_AD_ACCOUNTS] });

  const daysLeft = connection?.expiresAt ? Math.floor((Date.parse(connection.expiresAt) - now) / DAY_MS) : null;
  const expired = daysLeft !== null && daysLeft < 0;
  const expiringSoon = daysLeft !== null && daysLeft < RECONNECT_WITHIN_DAYS;

  const handleFacebook = async () => {
    try {
      setStatus(null);
      const result = await startOAuth();
      if (result.data) window.location.assign(result.data.startMetaOAuth);
    } catch (err: any) {
      setStatus(`Error: ${err.message}`);
    }
  };

  const handlePaste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    try {
      setStatus('Checking the token with Meta...');
      await connectMeta({ variables: { accessToken: token.trim() } });
      setToken('');
      setStatus(null);
      await refetch();
    } catch (err: any) {
      setToken('');
      setStatus(`Error: ${err.message}`);
    }
  };

  return (
    <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
      <h3 className="text-sm font-semibold text-white">Meta Business connection</h3>
      {connection?.connected ? (
        <p className="mt-1 text-xs text-[#8b9cba]">
          Connected as <span className="text-[#cfe0ff]">{connection.name}</span>
          {accountsData && ` · ${accountsData.metaAdAccounts.length} ad accounts available`}
          {daysLeft === null
            ? ' · token does not expire'
            : expired ? ' · token expired' : ` · token expires in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}
        </p>
      ) : (
        <p className="mt-1 text-xs text-[#8b9cba]">Not connected. Sign in with Facebook to read client ad accounts.</p>
      )}
      {accountsError && <p className="mt-1 text-xs text-[#ff9aa4]">{accountsError.message}</p>}

      {connection?.connected && expiringSoon && (
        <div className="mt-3 rounded-lg border border-[#ffb84d]/40 bg-[#ffb84d]/10 p-3 text-xs text-[#ffd699]">
          {expired ? 'The Meta token has expired.' : 'The Meta token expires soon.'} Reconnect with Facebook to keep syncing.
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleFacebook}
          disabled={!canConnect || starting}
          className="rounded-lg bg-[#1877f2] px-4 py-2 text-xs font-semibold text-white hover:bg-[#166fe0] disabled:opacity-50"
        >
          {starting ? 'Opening Facebook...' : connection?.connected ? 'Reconnect with Facebook' : 'Connect with Facebook'}
        </button>
        {!canConnect && (
          <span className="text-xs text-[#8b9cba]">Save the App ID, App Secret and a public API URL first.</span>
        )}
      </div>

      {flag && (
        <div className={`mt-3 rounded-lg border p-3 text-xs ${flag.ok
          ? 'border-[#2fd48a]/40 bg-[#2fd48a]/10 text-[#7ff0bd]'
          : 'border-[#ff5d6c]/40 bg-[#ff5d6c]/10 text-[#ff9aa4]'}`}>
          {flag.message}
        </div>
      )}

      <details className="mt-4">
        <summary className="cursor-pointer text-xs font-semibold text-[#8b9cba] hover:text-white">
          Advanced: paste a system user token
        </summary>
        <p className="mt-2 text-xs text-[#8b9cba]">
          For a Business system user (ads_read). These tokens do not expire. Replaces any current connection.
        </p>
        <form onSubmit={handlePaste} className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="password"
            autoComplete="off"
            placeholder="System user access token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className="min-w-[260px] flex-1 rounded-lg border border-[#23304a] bg-[#0c1120] p-2.5 text-xs text-white focus:border-[#4f8cff] focus:outline-none"
            required
          />
          <button
            type="submit"
            disabled={pasting}
            className="rounded-lg border border-[#23304a] bg-[#111827] px-4 py-2 text-xs font-semibold text-[#cfe0ff] hover:text-white disabled:opacity-50"
          >
            {pasting ? 'Connecting...' : 'Use token'}
          </button>
        </form>
      </details>

      {status && (
        <div className="mt-3 rounded-lg border border-[#4f8cff]/40 bg-[#4f8cff]/10 p-3 text-xs text-[#cfe0ff]">{status}</div>
      )}
    </div>
  );
}
