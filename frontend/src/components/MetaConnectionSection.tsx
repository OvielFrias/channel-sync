import { useState, type FormEvent } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_META_CONNECTION, CONNECT_META, GET_META_AD_ACCOUNTS } from '../lib/graphql';
import type { MetaAdAccount, MetaConnection } from '../types';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Section } from '@/components/ui/section';
import { StatusDot } from '@/components/ui/status-dot';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

// Admin-only: the agency's Meta system-user token, entered once. The token is
// write-only: the server checks it with Meta, stores it encrypted, and never returns it.
export function MetaConnectionSection({ title = 'Connection' }: { title?: string }) {
  const [token, setToken] = useState('');
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const { data, refetch } = useQuery<{ metaConnection: MetaConnection }>(GET_META_CONNECTION);
  const connection = data?.metaConnection;
  const { data: accountsData, error: accountsError } = useQuery<{ metaAdAccounts: MetaAdAccount[] }>(
    GET_META_AD_ACCOUNTS,
    { skip: !connection?.connected },
  );
  const [connectMeta, { loading }] = useMutation(CONNECT_META, {
    refetchQueries: [GET_META_AD_ACCOUNTS],
  });
  const accounts = accountsData?.metaAdAccounts ?? [];

  const handleConnect = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    try {
      setStatus('Checking the token with Meta…');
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
  const isError = status?.startsWith('Error');

  return (
    <Section
      title={title}
      action={
        connection?.connected && !editing ? (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            Replace token
          </Button>
        ) : undefined
      }
    >
      <p className="mb-2 text-xs">
        <StatusDot
          status={connection?.connected ? 'stable' : 'bad'}
          label={connection?.connected ? 'Connected' : 'Not connected'}
        />
      </p>
      {connection?.connected ? (
        <p className="mb-3 text-sm text-muted-foreground">
          Connected as <span className="text-foreground">{connection.name}</span> ·{' '}
          {accounts.length} ad accounts available
        </p>
      ) : (
        <p className="mb-3 text-sm text-muted-foreground">
          Paste the agency&apos;s system user token (ads_read) to read client ad accounts.
        </p>
      )}

      {showForm && (
        <form onSubmit={handleConnect} className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="w-full space-y-1.5 sm:flex-1">
            <Label htmlFor="meta-token">System user access token</Label>
            <Input
              id="meta-token"
              type="password"
              autoComplete="off"
              placeholder="System user access token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              required
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={loading}>
              {loading ? 'Connecting…' : 'Connect'}
            </Button>
            {editing && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  setToken('');
                  setStatus(null);
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}

      {status && (
        <p className={cn('mb-3 rounded-md border p-2.5 text-sm', isError ? 'text-destructive' : 'text-muted-foreground')}>
          {status}
        </p>
      )}

      {accountsError && <p className="mb-3 text-sm text-destructive">{accountsError.message}</p>}

      {connection?.connected && accounts.length > 0 && (
        <div className="max-h-48 overflow-y-auto [scrollbar-width:thin]">
          <Table className="[&_td]:px-2 [&_td]:py-2 [&_th]:h-8 [&_th]:px-2">
            <TableHeader>
              <TableRow>
                <TableHead>Ad account</TableHead>
                <TableHead className="hidden font-mono sm:table-cell">ID</TableHead>
                <TableHead className="hidden md:table-cell">Currency</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map((account) => (
                <TableRow key={account.id}>
                  <TableCell className="font-medium">{account.name}</TableCell>
                  <TableCell className="hidden font-mono text-xs text-muted-foreground sm:table-cell">
                    {account.id}
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{account.currency}</TableCell>
                  <TableCell>
                    {account.linkedClientId ? (
                      <StatusDot status="stable" label="Linked" />
                    ) : (
                      <span className="text-xs text-muted-foreground">Available</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Section>
  );
}
