import { useState, type FormEvent } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { GET_META_CONNECTION, CONNECT_META, GET_META_AD_ACCOUNTS } from '../lib/graphql';
import type { MetaAdAccount, MetaConnection } from '../types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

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
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CardTitle>Meta Business connection</CardTitle>
              <Badge variant={connection?.connected ? 'success' : 'secondary'}>
                {connection?.connected ? 'Connected' : 'Not connected'}
              </Badge>
            </div>
            {connection?.connected ? (
              <CardDescription>
                Connected as <span className="text-foreground">{connection.name}</span>
                {` · ${accounts.length} ad accounts available`}
              </CardDescription>
            ) : (
              <CardDescription>
                Not connected. Paste the agency&apos;s system user token (ads_read) to read client ad
                accounts.
              </CardDescription>
            )}
            {accountsError && <p className="text-sm text-destructive">{accountsError.message}</p>}
          </div>
          {connection?.connected && !editing && (
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              Replace token
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {showForm && (
          <form onSubmit={handleConnect} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1.5">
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
          <p
            className={cn(
              'rounded-lg border p-3 text-sm',
              isError
                ? 'border-destructive/40 bg-destructive/10 text-destructive'
                : 'border-border bg-muted text-muted-foreground',
            )}
          >
            {status}
          </p>
        )}

        {connection?.connected && accounts.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ad account</TableHead>
                <TableHead className="hidden sm:table-cell">ID</TableHead>
                <TableHead className="hidden md:table-cell">Currency</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map((account) => (
                <TableRow key={account.id}>
                  <TableCell className="font-medium">{account.name}</TableCell>
                  <TableCell className="hidden font-mono text-muted-foreground sm:table-cell">
                    {account.id}
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">
                    {account.currency}
                  </TableCell>
                  <TableCell>
                    <Badge variant={account.linkedClientId ? 'secondary' : 'outline'}>
                      {account.linkedClientId ? 'Linked' : 'Available'}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
