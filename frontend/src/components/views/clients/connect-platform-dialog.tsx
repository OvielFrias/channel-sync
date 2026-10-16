import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import {
  CREATE_INTEGRATION,
  GET_META_AD_ACCOUNTS,
  LINK_META_AD_ACCOUNT,
} from '@/lib/graphql';
import type { Client, MetaAdAccount } from '@/types';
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

const TIMEZONES = [
  { value: 'UTC', label: 'UTC' },
  { value: 'America/Denver', label: 'America/Denver (Mountain)' },
  { value: 'America/New_York', label: 'America/New_York (Eastern)' },
  { value: 'America/Chicago', label: 'America/Chicago (Central)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (Pacific)' },
];

export function ConnectPlatformDialog({
  client,
  onClose,
  onSaved,
}: {
  client: Client;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [platform, setPlatform] = useState('shopify');
  const [account, setAccount] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [metaAccountId, setMetaAccountId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const isMeta = platform === 'meta_ads';
  // Meta ad accounts come from the agency token, so the admin picks one instead of typing IDs.
  const { data: metaData, error: metaError } = useQuery<{ metaAdAccounts: MetaAdAccount[] }>(
    GET_META_AD_ACCOUNTS,
    { skip: !isMeta, fetchPolicy: 'network-only' },
  );
  const metaAccounts = metaData?.metaAdAccounts ?? [];

  const [createIntegration, { loading: creating }] = useMutation(CREATE_INTEGRATION);
  const [linkMetaAdAccount, { loading: linking }] = useMutation(LINK_META_AD_ACCOUNT);
  const saving = creating || linking;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (isMeta) {
        if (!metaAccountId) return;
        await linkMetaAdAccount({ variables: { clientId: client.id, adAccountId: metaAccountId } });
        onSaved('Meta ad account linked. Use "Sync last 7 days" to pull data.');
      } else {
        if (!account.trim()) return;
        await createIntegration({
          variables: {
            clientId: client.id,
            platform,
            sourceAccountId: account.trim(),
            sourceTimezone: timezone,
          },
        });
        onSaved('Integration created.');
      }
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Connect platform</DialogTitle>
          <DialogDescription>
            Register an external data source for {client.name}.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <p className="text-sm text-destructive">Error: {error}</p>}
          <div className="space-y-1.5">
            <Label htmlFor="int-platform">Platform</Label>
            <Select id="int-platform" value={platform} onChange={(e) => setPlatform(e.target.value)}>
              <option value="shopify">Shopify store</option>
              <option value="meta_ads">Meta Ads (Facebook / Instagram)</option>
            </Select>
          </div>

          {isMeta ? (
            <div className="space-y-1.5">
              <Label htmlFor="int-meta">Meta ad account</Label>
              {metaError ? (
                <p className="text-sm text-destructive">
                  {metaError.message.includes('not connected')
                    ? 'Meta is not connected yet. Add the agency token on the Meta Ads page first.'
                    : metaError.message}
                </p>
              ) : (
                <Select
                  id="int-meta"
                  value={metaAccountId}
                  onChange={(e) => setMetaAccountId(e.target.value)}
                  required
                >
                  <option value="">{metaData ? 'Choose an ad account' : 'Loading ad accounts…'}</option>
                  {metaAccounts.map((acct) => {
                    const takenElsewhere =
                      !!acct.linkedClientId && acct.linkedClientId !== client.id;
                    return (
                      <option key={acct.id} value={acct.id} disabled={takenElsewhere}>
                        {acct.name} ({acct.id}) · {acct.currency}
                        {takenElsewhere ? ' · linked to another client' : acct.linkedClientId ? ' · already linked' : ''}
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
                <Label htmlFor="int-store">Store domain (.myshopify.com)</Label>
                <Input
                  id="int-store"
                  placeholder="my-brand.myshopify.com"
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="int-tz">Source timezone</Label>
                <Select id="int-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                  {TIMEZONES.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </Select>
              </div>
            </>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save integration'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
