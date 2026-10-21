import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { GET_APP_SETTINGS, UPDATE_META_APP_SETTINGS } from '@/lib/graphql';
import type { AppSettings } from '@/types';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';
import { CopyButton } from '@/components/views/integrations/ShopifyAppPanel';

/**
 * Settings → Meta app (platform admins): the Facebook app that "Connect with
 * Facebook" signs in through. The App Secret is write-only: leaving it empty
 * keeps the saved one.
 */
export function MetaAppView() {
  const { data, loading, error } = useQuery<{ appSettings: AppSettings }>(GET_APP_SETTINGS);
  const [save, { loading: saving }] = useMutation<{ updateMetaAppSettings: AppSettings }>(
    UPDATE_META_APP_SETTINGS,
  );
  const settings = data?.appSettings;
  // null until edited, so the field shows the saved App ID once it loads.
  const [appIdDraft, setAppId] = useState<string | null>(null);
  const appId = appIdDraft ?? settings?.metaAppId ?? '';
  const [appSecret, setAppSecret] = useState('');
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!appId.trim()) return;
    setStatus(null);
    try {
      await save({
        variables: { appId: appId.trim(), appSecret: appSecret.trim() || null },
        refetchQueries: [GET_APP_SETTINGS],
      });
      setAppSecret('');
      setAppId(null);
      setStatus({ tone: 'success', text: 'Meta app saved.' });
    } catch (err) {
      setStatus({ tone: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold tracking-tight">Meta app</h2>
        <p className="text-xs text-muted-foreground sm:text-sm">
          The Facebook app used by Connect with Facebook on the Connections page. Find these values
          in the Meta for Developers dashboard under App settings → Basic.
        </p>
      </div>

      {error && <p className="text-sm text-destructive">Could not load the Meta app: {error.message}</p>}

      <Section title="App credentials">
        {loading && !settings ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="max-w-xl space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="meta-app-id">App ID</Label>
              <Input
                id="meta-app-id"
                autoComplete="off"
                value={appId}
                onChange={(e) => setAppId(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="meta-app-secret">App Secret</Label>
              <Input
                id="meta-app-secret"
                type="password"
                autoComplete="off"
                placeholder={
                  settings?.hasMetaAppSecret ? 'Saved. Leave empty to keep it.' : 'Not saved yet'
                }
                value={appSecret}
                onChange={(e) => setAppSecret(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Stored encrypted and never shown again.
              </p>
            </div>
            <Button type="submit" size="sm" disabled={saving || !appId.trim()}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
            {status && (
              <p
                role={status.tone === 'error' ? 'alert' : 'status'}
                className={cn('text-sm', status.tone === 'error' ? 'text-destructive' : 'text-success')}
              >
                {status.text}
              </p>
            )}
          </form>
        )}
      </Section>

      <Section
        title="Valid OAuth redirect URI"
        description="Add this under Facebook Login → Settings in the Meta app."
      >
        {settings?.metaRedirectUri ? (
          <div className="flex max-w-xl flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
            <p className="min-w-0 truncate font-mono text-xs text-muted-foreground">
              {settings.metaRedirectUri}
            </p>
            <CopyButton value={settings.metaRedirectUri} label="redirect URI" />
          </div>
        ) : (
          !loading && (
            <p className="text-sm text-muted-foreground">
              Set <code className="font-mono text-xs">API_PUBLIC_URL</code> on the server.
            </p>
          )
        )}
      </Section>
    </>
  );
}
