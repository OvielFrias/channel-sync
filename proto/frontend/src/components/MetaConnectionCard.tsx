import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_META_CONNECTION, CONNECT_META, GET_META_AD_ACCOUNTS } from '../lib/graphql';
import type { MetaAdAccount, MetaConnection } from '../types';

// Admin-only: the agency's Meta system-user token, entered once. The token is
// write-only: the server checks it with Meta, stores it encrypted, and never returns it.
export function MetaConnectionCard() {
  const [token, setToken] = useState('');
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const { data, refetch } = useQuery<{ metaConnection: MetaConnection }>(GET_META_CONNECTION);
  const connection = data?.metaConnection;
  const { data: accountsData, error: accountsError } = useQuery<{ metaAdAccounts: MetaAdAccount[] }>(
    GET_META_AD_ACCOUNTS,
    { skip: !connection?.connected },
  );
  const [connectMeta, { loading }] = useMutation(CONNECT_META, { refetchQueries: [GET_META_AD_ACCOUNTS] });

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    try {
      setStatus('Checking the token with Meta...');
      await connectMeta({ variables: { accessToken: token.trim() } });
      setToken('');
      setEditing(false);
      setStatus(null);
      await refetch();
    } catch (err: any) {
      setToken('');
      setStatus(`Error: ${err.message}`);
    }
  };

  const showForm = !connection?.connected || editing;
  return (
    <div className="rounded-xl border border-[#1a2438] bg-gradient-to-br from-[#151d2e] to-[#0e1421] p-5 shadow-lg">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Meta Business connection</h3>
          {connection?.connected ? (
            <p className="mt-1 text-xs text-[#8b9cba]">
              Connected as <span className="text-[#cfe0ff]">{connection.name}</span>
              {accountsData && ` · ${accountsData.metaAdAccounts.length} ad accounts available`}
            </p>
          ) : (
            <p className="mt-1 text-xs text-[#8b9cba]">
              Not connected. Paste the agency's system user token (ads_read) to read client ad accounts.
            </p>
          )}
          {accountsError && <p className="mt-1 text-xs text-[#ff9aa4]">{accountsError.message}</p>}
        </div>
        {connection?.connected && !editing && (
          <button
            onClick={() => setEditing(true)}
            className="rounded-lg border border-[#23304a] bg-[#111827] px-3 py-1.5 text-xs font-semibold text-[#8b9cba] hover:text-white"
          >
            Replace token
          </button>
        )}
      </div>

      {showForm && (
        <form onSubmit={handleConnect} className="mt-4 flex flex-wrap items-center gap-2">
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
            disabled={loading}
            className="rounded-lg bg-[#4f8cff] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3b79ee] disabled:opacity-50"
          >
            {loading ? 'Connecting...' : 'Connect'}
          </button>
          {editing && (
            <button
              type="button"
              onClick={() => { setEditing(false); setToken(''); setStatus(null); }}
              className="rounded-lg px-3 py-2 text-xs font-medium text-[#8b9cba] hover:text-white"
            >
              Cancel
            </button>
          )}
        </form>
      )}

      {status && (
        <div className="mt-3 rounded-lg border border-[#4f8cff]/40 bg-[#4f8cff]/10 p-3 text-xs text-[#cfe0ff]">{status}</div>
      )}
    </div>
  );
}
