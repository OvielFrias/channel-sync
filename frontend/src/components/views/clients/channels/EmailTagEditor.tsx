import { useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { GET_CLIENT_EMAIL_INSIGHTS, GET_CLIENT_EMAIL_PERFORMANCE, GET_EMAIL_ACTIVITY_CONTENT, TAG_EMAIL_ACTIVITY } from '@/lib/graphql';
import type { EmailActivityStats, ShopifyProduct } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { EMAIL_FORMATS, EMAIL_INTENTS } from './email-insights';

/** Approved tags. Before someone reviews the email: Claude's suggestions, or the guesses from its content. */
function currentTags(row: EmailActivityStats, products: ShopifyProduct[]) {
  if (row.reviewed) return { format: row.format, intent: row.intent, productIds: row.productIds, suggested: false, byClaude: false };
  const byClaude = row.suggestedBy === 'claude';
  // Claude picks products; the content guess has only the product pages the email links to.
  const productIds = byClaude ? row.suggestedProductIds
    : products.filter((product) => row.linkHandles.includes(product.handle.toLowerCase())).map((product) => product.id);
  return { format: row.suggestedFormat, intent: row.suggestedIntent, productIds, suggested: true, byClaude };
}

/** Who approved a reviewed email's tags, and whether through Claude. Null when the email is unreviewed or it was not recorded. */
function approvedBy(row: EmailActivityStats) {
  if (!row.reviewed || !row.taggedVia) return null;
  const person = row.taggedBy ?? 'a removed user';
  return row.taggedVia === 'claude' ? `Approved by Claude (on behalf of ${person})` : `Approved by ${person}`;
}

/** The email as it was read during the sync. The frame is sandboxed, so nothing in the email can run. */
function EmailPreview({ activityId, name }: { activityId: string; name: string }) {
  const { data, loading, error } = useQuery<{ emailActivityContent: string | null }>(GET_EMAIL_ACTIVITY_CONTENT, {
    variables: { activityId },
  });
  if (loading) return <p className="text-sm text-muted-foreground">Loading the email…</p>;
  if (error) return <p className="text-sm text-destructive">Could not load the email: {error.message}</p>;
  if (!data?.emailActivityContent) {
    return <p className="text-sm text-muted-foreground">No content yet. It is read on the next nightly sync.</p>;
  }
  return <iframe title={`Email: ${name}`} sandbox="" srcDoc={data.emailActivityContent} className="h-full min-h-[24rem] w-full rounded-md border bg-white" />;
}

/** Approved tags as badges, or the guesses marked as suggested. */
export function EmailTags({ row, products }: { row: EmailActivityStats; products: ShopifyProduct[] }) {
  const tags = currentTags(row, products);
  const titles = new Map(products.map((product) => [product.id, product.title]));
  const badges = [
    ...tags.productIds.map((id) => titles.get(id) ?? 'Unknown product'),
    ...(tags.format ? [EMAIL_FORMATS[tags.format] ?? tags.format] : []),
    ...(tags.intent ? [EMAIL_INTENTS[tags.intent] ?? tags.intent] : []),
  ];
  return (
    <div className="flex max-w-[16rem] flex-wrap gap-1">
      {badges.map((label, i) => (
        <Badge key={i} variant={tags.suggested ? 'outline' : 'default'} className={tags.suggested ? 'border-dashed' : undefined}>
          {label}
        </Badge>
      ))}
      {tags.suggested && badges.length > 0 && (
        <span className="text-xs text-muted-foreground">{tags.byClaude ? 'Suggested by Claude' : 'suggested'}</span>
      )}
    </div>
  );
}

/** The email's name, which opens the email in a modal next to an editor for its products and style. */
export function EmailTagEditor({ row, products }: { row: EmailActivityStats; products: ShopifyProduct[] }) {
  const tags = currentTags(row, products);
  const approval = approvedBy(row);
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState(tags.format ?? '');
  const [intent, setIntent] = useState(tags.intent ?? '');
  const [productIds, setProductIds] = useState(tags.productIds);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tagEmail, { loading: saving }] = useMutation(TAG_EMAIL_ACTIVITY, { refetchQueries: [GET_CLIENT_EMAIL_PERFORMANCE, GET_CLIENT_EMAIL_INSIGHTS] });

  const shown = products.filter((product) => product.title.toLowerCase().includes(search.trim().toLowerCase()));

  const reset = (next: boolean) => {
    if (next) {
      setFormat(tags.format ?? '');
      setIntent(tags.intent ?? '');
      setProductIds(tags.productIds);
      setSearch('');
      setError(null);
    }
    setOpen(next);
  };
  const save = async () => {
    setError(null);
    try {
      await tagEmail({ variables: { activityId: row.activityId, input: { format: format || null, intent: intent || null, productIds } } });
      setOpen(false);
    } catch (err: any) {
      setError(err.message ?? 'Could not save the tags.');
    }
  };

  const name = row.name ?? row.id;
  const label = row.name ?? <span className="font-mono text-xs text-muted-foreground">{row.id}</span>;
  // Not stored yet, so there is nothing to open or tag.
  if (!row.activityId) return label;
  return (
    <>
      <button type="button" onClick={() => reset(true)} className="max-w-full truncate text-left hover:underline"
        title={tags.suggested ? 'Open the email and review its suggested tags' : 'Open the email and its tags'}>
        {label}
      </button>
      <Dialog open={open} onOpenChange={reset}>
        <DialogContent className="flex h-[85vh] max-w-5xl flex-col">
          <DialogHeader>
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription>
              {tags.byClaude && 'Suggested by Claude. '}
              {approval && `${approval}. `}
              {tags.suggested ? 'Check the suggested tags against the email, then approve or change them.' : 'Change this email\'s tags.'}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-[1fr_18rem]">
            <div className="min-h-0 overflow-auto">{open && <EmailPreview activityId={row.activityId} name={name} />}</div>
            <div className="flex min-h-0 flex-col gap-3 text-sm">
              <Select aria-label="Format" value={format} onChange={(e) => setFormat(e.target.value)}>
                <option value="">Format…</option>
                {Object.entries(EMAIL_FORMATS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
              <Select aria-label="Intent" value={intent} onChange={(e) => setIntent(e.target.value)}>
                <option value="">Intent…</option>
                {Object.entries(EMAIL_INTENTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
              {products.length === 0 ? (
                <p className="text-xs text-muted-foreground">No Shopify products to pick from. Connect the client's store to tag products.</p>
              ) : (
                <>
                  <Input placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} />
                  <ul className="min-h-0 flex-1 overflow-auto">
                    {shown.map((product) => (
                      <li key={product.id}>
                        <label className="flex items-center gap-2 py-1">
                          <input type="checkbox" checked={productIds.includes(product.id)}
                            onChange={(e) => setProductIds(e.target.checked
                              ? [...productIds, product.id] : productIds.filter((id) => id !== product.id))} />
                          <span className="truncate">{product.title}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {error && <p className="text-xs text-destructive">{error}</p>}
              <Button size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : tags.suggested ? 'Approve' : 'Save'}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
