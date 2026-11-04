import { useState } from 'react';
import { Popover } from 'radix-ui';
import { useMutation } from '@apollo/client/react';
import { GET_CLIENT_EMAIL_PERFORMANCE, TAG_EMAIL_ACTIVITY } from '@/lib/graphql';
import type { EmailActivityStats, ShopifyProduct } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { EMAIL_FORMATS, EMAIL_INTENTS } from './email-insights';

/** Approved tags, or the guesses from the email content until someone has reviewed it. */
function currentTags(row: EmailActivityStats, products: ShopifyProduct[]) {
  if (row.reviewed) return { format: row.format, intent: row.intent, productIds: row.productIds, suggested: false };
  const linked = products.filter((product) => row.linkHandles.includes(product.handle.toLowerCase())).map((product) => product.id);
  return { format: row.suggestedFormat, intent: row.suggestedIntent, productIds: linked, suggested: true };
}

/** The Tags cell: badges that open an editor to approve or change the email's products and style. */
export function EmailTagEditor({ row, products }: { row: EmailActivityStats; products: ShopifyProduct[] }) {
  const tags = currentTags(row, products);
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState(tags.format ?? '');
  const [intent, setIntent] = useState(tags.intent ?? '');
  const [productIds, setProductIds] = useState(tags.productIds);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tagEmail, { loading: saving }] = useMutation(TAG_EMAIL_ACTIVITY, { refetchQueries: [GET_CLIENT_EMAIL_PERFORMANCE] });

  const titles = new Map(products.map((product) => [product.id, product.title]));
  const badges = [
    ...tags.productIds.map((id) => titles.get(id) ?? 'Unknown product'),
    ...(tags.format ? [EMAIL_FORMATS[tags.format] ?? tags.format] : []),
    ...(tags.intent ? [EMAIL_INTENTS[tags.intent] ?? tags.intent] : []),
  ];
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

  if (!row.activityId) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <Popover.Root open={open} onOpenChange={reset}>
      <Popover.Trigger asChild>
        <button type="button" className="flex max-w-[16rem] flex-wrap gap-1 text-left"
          title={tags.suggested ? 'Suggested from the email content. Click to review.' : 'Click to edit'}>
          {badges.length === 0 && <span className="text-xs text-muted-foreground underline">Add tags</span>}
          {badges.map((label, i) => (
            <Badge key={i} variant={tags.suggested ? 'outline' : 'default'} className={tags.suggested ? 'border-dashed' : undefined}>
              {label}
            </Badge>
          ))}
          {tags.suggested && badges.length > 0 && <span className="text-xs text-muted-foreground">suggested</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4}
          className="z-50 flex w-80 flex-col gap-3 rounded-md border bg-background p-3 text-sm shadow-md">
          <div className="grid grid-cols-2 gap-2">
            <Select aria-label="Format" value={format} onChange={(e) => setFormat(e.target.value)}>
              <option value="">Format…</option>
              {Object.entries(EMAIL_FORMATS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Select>
            <Select aria-label="Intent" value={intent} onChange={(e) => setIntent(e.target.value)}>
              <option value="">Intent…</option>
              {Object.entries(EMAIL_INTENTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Select>
          </div>
          {products.length === 0 ? (
            <p className="text-xs text-muted-foreground">No Shopify products to pick from. Connect the client's store to tag products.</p>
          ) : (
            <>
              <Input placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} />
              <ul className="max-h-56 overflow-auto">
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
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
