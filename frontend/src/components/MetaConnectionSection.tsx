import { useState, type FormEvent } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import {
  CONNECT_META,
  DISCONNECT_META,
  GET_ALL_INTEGRATIONS,
  GET_INTEGRATIONS,
  GET_META_AD_ACCOUNTS,
  GET_META_CONNECTION,
  START_META_OAUTH,
} from '../lib/graphql';
import type { MetaAdAccount, MetaConnection } from '../types';
import { useOrganization } from '@/context/OrganizationContext';
import { ConfirmRemoveDialog } from '@/components/ConfirmRemoveDialog';
import { metaTokenExpiry } from '@/lib/meta-connection';
import { ROUTES } from '@/lib/routes';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Link } from '@/components/ui/link';
import { Section } from '@/components/ui/section';
import { StatusDot } from '@/components/ui/status-dot';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

// For OWNERs and ADMINs of the selected organization: its own Meta connection. Connect with
// Facebook is the usual path; a pasted system-user token is the advanced option. Tokens are
// write-only: the server checks them with Meta, stores them encrypted, and never returns them.
export function MetaConnectionSection({ title = 'Connection' }: { title?: string }) {
  const [token, setToken] = useState('');
  const [tokenOpen, setTokenOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const { organizationId } = useOrganization();
  const variables = { organizationId };

  const { data, refetch } = useQuery<{ metaConnection: MetaConnection }>(GET_META_CONNECTION, { variables });
  const connection = data?.metaConnection;
  const { data: accountsData, error: accountsError, loading: accountsLoading } = useQuery<{ metaAdAccounts: MetaAdAccount[] }>(
    GET_META_AD_ACCOUNTS,
    { variables, skip: !connection?.connected },
  );
  // Every Meta integration's status follows the connection, so the connection lists refresh too.
  const [connectMeta, { loading }] = useMutation(CONNECT_META, {
    refetchQueries: [GET_META_AD_ACCOUNTS, GET_ALL_INTEGRATIONS, GET_INTEGRATIONS],
  });
  const [disconnectMeta] = useMutation(DISCONNECT_META, {
    refetchQueries: [GET_META_CONNECTION, GET_ALL_INTEGRATIONS, GET_INTEGRATIONS],
  });
  const [startOAuth, { loading: starting }] = useMutation<{ startMetaOAuth: string }>(START_META_OAUTH);
  const accounts = accountsData?.metaAdAccounts ?? [];

  const connectWithFacebook = async () => {
    setStatus(null);
    try {
      const res = await startOAuth({ variables });
      if (res.data?.startMetaOAuth) window.location.assign(res.data.startMetaOAuth);
    } catch (err) {
      setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleConnect = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    try {
      setStatus('Checking the token with Meta…');
      await connectMeta({ variables: { accessToken: token.trim(), organizationId } });
      setToken('');
      setTokenOpen(false);
      setStatus(null);
      await refetch();
    } catch (err: any) {
      setToken('');
      setStatus(`Error: ${err.message}`);
    }
  };

  const isError = status?.startsWith('Error');
  const expiry = metaTokenExpiry(connection);
  const facebookLabel = connection?.connected ? 'Reconnect with Facebook' : 'Connect with Facebook';

  return (
    <Section
      title={title}
      action={
        connection?.connected ? (
          <div className="flex gap-2">
            {!expiry && (
              <Button variant="outline" size="sm" onClick={() => void connectWithFacebook()} disabled={starting}>
                {facebookLabel}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => setConfirmDisconnect(true)}>
              Disconnect
            </Button>
          </div>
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
          {accountsLoading ? 'loading ad accounts…' : `${accounts.length} ad accounts available`}
        </p>
      ) : (
        <p className="mb-3 text-sm text-muted-foreground">
          Sign in with the Facebook account that manages this organization&apos;s ad accounts (ads_read).
          Connect with Facebook needs the App ID and App Secret in{' '}
          <Link href={ROUTES.metaApp} className="text-foreground underline-offset-4 hover:underline">
            Settings → Meta app
          </Link>
          .
        </p>
      )}

      {expiry && connection?.expiresAt && (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-sm text-warning"
        >
          <span>
            {expiry === 'expired' ? 'The Meta token expired on' : 'The Meta token expires on'}{' '}
            {new Date(connection.expiresAt).toLocaleDateString()}. Reconnect to keep ad data syncing.
          </span>
          <Button size="sm" onClick={() => void connectWithFacebook()} disabled={starting}>
            Reconnect with Facebook
          </Button>
        </div>
      )}

      {!connection?.connected && (
        <Button className="mb-3" onClick={() => void connectWithFacebook()} disabled={starting}>
          {starting ? 'Opening Facebook…' : facebookLabel}
        </Button>
      )}

      <details
        open={tokenOpen}
        onToggle={(e) => setTokenOpen(e.currentTarget.open)}
        className="mb-3 text-sm"
      >
        <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
          Advanced: {connection?.connected ? 'replace with' : 'use'} a system user token
        </summary>
        <form onSubmit={handleConnect} className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end">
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
          <Button type="submit" variant="outline" disabled={loading}>
            {loading ? 'Connecting…' : 'Save token'}
          </Button>
        </form>
      </details>

      {status && (
        <p className={cn('mb-3 rounded-md border p-2.5 text-sm', isError ? 'text-destructive' : 'text-muted-foreground')}>
          {status}
        </p>
      )}

      {accountsError && <p className="mb-3 text-sm text-destructive">{accountsError.message}</p>}

      {confirmDisconnect && (
        <ConfirmRemoveDialog
          title="Disconnect Meta?"
          notes={[
            'The stored token is deleted. Linked ad accounts stay linked, but nothing syncs until Meta is connected again.',
          ]}
          confirmLabel="Disconnect"
          onConfirm={async () => {
            await disconnectMeta({ variables });
            setConfirmDisconnect(false);
          }}
          onClose={() => setConfirmDisconnect(false)}
        />
      )}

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
