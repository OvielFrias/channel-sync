import { useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Copy } from 'lucide-react';
import { GET_CONNECTED_APPS, REVOKE_CONNECTED_APP } from '@/lib/graphql';
import { formatAgo } from '@/lib/relative-time';
import type { ConnectedApp } from '@/types';
import { ConfirmRemoveDialog } from '@/components/ConfirmRemoveDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';

/** Settings → Connected apps: the MCP connector URL for Claude, and the apps signed in as this user. */
export function ConnectedApps() {
  const { data, loading, error } = useQuery<{ connectedApps: ConnectedApp[]; mcpConnectorUrl: string | null }>(
    GET_CONNECTED_APPS, { fetchPolicy: 'cache-and-network' },
  );
  const [revoke] = useMutation(REVOKE_CONNECTED_APP, { refetchQueries: [GET_CONNECTED_APPS], awaitRefetchQueries: true });
  const [removing, setRemoving] = useState<ConnectedApp | null>(null);
  const [copied, setCopied] = useState(false);
  const url = data?.mcpConnectorUrl;
  const apps = data?.connectedApps ?? [];

  const copy = async (value: string) => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
  };

  let list;
  if (loading && !data) list = <Skeleton className="h-16 w-full" />;
  else if (error) list = <p role="alert" className="text-sm text-destructive">{error.message}</p>;
  else if (!apps.length) list = <p className="py-2 text-sm text-muted-foreground">No apps are connected.</p>;
  else {
    list = (
      <ul className="divide-y">
        {apps.map((app) => (
          <li key={app.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">
                {app.clientName} <span className="font-normal text-muted-foreground">(name not verified)</span>
              </p>
              <p className="text-xs text-muted-foreground">
                Returns to {app.redirectHost} · connected {new Date(app.createdAt).toLocaleDateString()} · last
                used {formatAgo(app.lastUsedAt) ?? 'never'}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setRemoving(app)}>Revoke</Button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold tracking-tight">Connected apps</h2>
        <p className="text-xs text-muted-foreground sm:text-sm">
          Apps such as Claude that you let use ChannelSync as you. They see and do only what you can.
        </p>
      </div>

      <Section title="Connect Claude">
        {url ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Input readOnly aria-label="MCP connector URL" value={url} onFocus={(event) => event.target.select()} />
              <Button type="button" variant="outline" size="sm" onClick={() => void copy(url)}>
                <Copy className="size-4" />
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              In Claude, add a custom connector with this URL, then sign in with your ChannelSync account.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
              <li>Claude.ai and Desktop: Settings, Connectors, Add custom connector, then paste the URL.</li>
              <li>
                Claude Code: <code className="rounded bg-muted px-1">claude mcp add --transport http channelsync {url}</code>
              </li>
              <li>Claude can read your clients and suggest email tags. Owners and admins can also have it approve tags.</li>
              <li>To stop access, revoke the app below.</li>
            </ul>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Connecting Claude is not set up on this server yet.</p>
        )}
      </Section>

      <Section title="Apps with access">{list}</Section>

      {removing && (
        <ConfirmRemoveDialog
          title={`Revoke ${removing.clientName}?`}
          notes={['It loses access right away.', 'To use it again, connect it again from Claude.']}
          confirmLabel="Revoke"
          onConfirm={async () => {
            await revoke({ variables: { id: removing.id } });
            setRemoving(null);
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}
