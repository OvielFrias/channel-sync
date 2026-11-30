import { Fragment, useId, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { ChevronDown, X } from 'lucide-react';
import { GET_CLIENT_EMAIL_INSIGHTS, GET_CLIENT_EMAIL_PERFORMANCE, GET_EMAIL_ACTIVITY_CONTENT, TAG_EMAIL_ACTIVITY } from '@/lib/graphql';
import { formatConversions } from '@/lib/utils';
import type { EmailActivityStats, ShopifyProduct } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select } from '@/components/ui/select';
import { formatMoney } from './channel-utils';
import { EMAIL_FORMATS, EMAIL_INTENTS } from './email-insights';
import {
  clickRate, conversionRate, currentTags, formatPerRecipient, formatRate, openRate, revenuePerRecipient, shortDate,
} from './email-table';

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
  return <iframe title={`Email: ${name}`} sandbox="" srcDoc={data.emailActivityContent} className="block h-full w-full rounded-lg border bg-white" />;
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

/** The client's Shopify products as a checkbox list in a dropdown, with a search box. */
function ProductPicker({ products, selected, onChange }: {
  products: ShopifyProduct[]; selected: string[]; onChange: (productIds: string[]) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  const shown = products.filter((product) => product.title.toLowerCase().includes(search.trim().toLowerCase()));
  const count = selected.length;
  return (
    <div className="flex flex-col gap-1.5">
      <Label id={`${id}-label`}>Products</Label>
      {products.length === 0 ? (
        <p className="text-xs text-muted-foreground">No Shopify products to pick from. Connect the client's store to tag products.</p>
      ) : (
        // Modal, so the list scrolls while the dialog underneath locks scrolling.
        <Popover modal onOpenChange={(open) => { if (!open) setSearch(''); }}>
          <PopoverTrigger asChild>
            <Button id={`${id}-button`} variant="outline" aria-labelledby={`${id}-label ${id}-button`} className="justify-between font-normal">
              {count === 0 ? 'Choose products' : `${count} product${count === 1 ? '' : 's'} selected`}
              <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="flex max-h-[min(20rem,var(--radix-popover-content-available-height))] max-w-[calc(100vw-2rem)] flex-col gap-2">
            <Input aria-label="Search products" placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} />
            {shown.length === 0 ? (
              <p className="text-xs text-muted-foreground">No products match.</p>
            ) : (
              <ul className="min-h-0 flex-1 overflow-auto text-sm">
                {shown.map((product) => (
                  <li key={product.id}>
                    <label className="flex items-center gap-2 py-1">
                      <input type="checkbox" checked={selected.includes(product.id)}
                        onChange={(e) => onChange(e.target.checked
                          ? [...selected, product.id] : selected.filter((productId) => productId !== product.id))} />
                      <span className="truncate">{product.title}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

/** The tags as they will be saved, including edits not saved yet. Products can be removed from here. */
function TagPreview({ format, intent, productIds, products, status, onRemove }: {
  format: string; intent: string; productIds: string[]; products: ShopifyProduct[]; status: string | null;
  onRemove: (productId: string) => void;
}) {
  const titles = new Map(products.map((product) => [product.id, product.title]));
  const empty = !format && !intent && productIds.length === 0;
  return (
    <section aria-label="Current tags" className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium">Current tags</h3>
        {status && <Badge variant="outline" className="border-dashed">{status}</Badge>}
      </div>
      {empty ? (
        <p className="text-xs text-muted-foreground">No tags yet.</p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {format && <Badge>{EMAIL_FORMATS[format] ?? format}</Badge>}
          {intent && <Badge>{EMAIL_INTENTS[intent] ?? intent}</Badge>}
          {productIds.map((productId) => {
            const title = titles.get(productId) ?? 'Unknown product';
            return (
              <Badge key={productId} variant="secondary" className="gap-1 pr-1">
                {title}
                <button type="button" aria-label={`Remove ${title}`} onClick={() => onRemove(productId)}
                  className="rounded-sm text-muted-foreground hover:text-foreground">
                  <X className="size-3" aria-hidden />
                </button>
              </Badge>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** The email's own numbers. Anything the provider did not report is left out rather than shown as zero. */
function EmailStats({ row, currency }: { row: EmailActivityStats; currency: string }) {
  const count = (value: string | null) => (value == null ? null : formatConversions(Number(value)));
  const withRate = (value: string | null, rate: number | null) =>
    value == null ? null : `${count(value)}${rate == null ? '' : ` (${formatRate(rate)})`}`;
  const perRecipient = revenuePerRecipient(row);
  const converted = conversionRate(row);
  const stats: [string, string | null][] = [
    ['Sent', row.sentAt ? shortDate(row.sentAt.slice(0, 10)) : null],
    ['Segments', row.audiences.length ? row.audiences.join(', ') : null],
    ['Recipients', count(row.recipients)],
    ['Opens', withRate(row.opens, openRate(row))],
    ['Clicks', withRate(row.clicks, clickRate(row))],
    ['Revenue', formatMoney(row.revenue, currency)],
    ['Orders', count(row.orders)],
    ['Revenue per recipient', perRecipient == null ? null : formatPerRecipient(perRecipient, currency)],
    ['Conversion rate', converted == null ? null : formatRate(converted)],
  ];
  return (
    <section aria-label="Email stats" className="flex flex-col gap-2">
      <h3 className="text-xs font-medium">Stats</h3>
      <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        {stats.filter(([, value]) => value != null).map(([label, value]) => (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right tabular-nums wrap-anywhere">{value}</dd>
          </Fragment>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        Totals for the synced window. Rates are unique opens, unique clicks and orders over recipients.
      </p>
    </section>
  );
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/** The email's name, which opens the email in a modal next to an editor for its products and style. */
export function EmailTagEditor({ row, products, currency }: { row: EmailActivityStats; products: ShopifyProduct[]; currency: string }) {
  const id = useId();
  const tags = currentTags(row, products);
  const approval = approvedBy(row);
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState(tags.format ?? '');
  const [intent, setIntent] = useState(tags.intent ?? '');
  const [productIds, setProductIds] = useState(tags.productIds);
  const [error, setError] = useState<string | null>(null);
  const [tagEmail, { loading: saving }] = useMutation(TAG_EMAIL_ACTIVITY, { refetchQueries: [GET_CLIENT_EMAIL_PERFORMANCE, GET_CLIENT_EMAIL_INSIGHTS] });

  const edited = format !== (tags.format ?? '') || intent !== (tags.intent ?? '') || !sameIds(productIds, tags.productIds);
  const status = edited ? 'Not saved' : tags.suggested ? (tags.byClaude ? 'Suggested by Claude' : 'Suggested') : null;

  const reset = (next: boolean) => {
    if (next) {
      setFormat(tags.format ?? '');
      setIntent(tags.intent ?? '');
      setProductIds(tags.productIds);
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
        <DialogContent className="flex h-[88dvh] max-w-5xl flex-col gap-3 p-4 sm:h-[85dvh] sm:gap-4 sm:p-6">
          <DialogHeader className="pr-6 text-left">
            <DialogTitle className="wrap-anywhere">{name}</DialogTitle>
            <DialogDescription>
              {tags.byClaude && 'Suggested by Claude. '}
              {approval && `${approval}. `}
              {tags.suggested ? 'Check the suggested tags against the email, then approve or change them.' : 'Change this email\'s tags.'}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 flex-1 grid-rows-[minmax(5.5rem,2fr)_minmax(0,3fr)] gap-3 md:grid-cols-[minmax(0,1fr)_minmax(14rem,20rem)] md:grid-rows-1 md:gap-4">
            <div className="min-h-0 overflow-auto">{open && <EmailPreview activityId={row.activityId} name={name} />}</div>
            <div className="flex min-h-0 flex-col gap-3 text-sm">
              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${id}-format`}>Format</Label>
                  <Select id={`${id}-format`} value={format} onChange={(e) => setFormat(e.target.value)}>
                    <option value="">None</option>
                    {Object.entries(EMAIL_FORMATS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${id}-intent`}>Intent</Label>
                  <Select id={`${id}-intent`} value={intent} onChange={(e) => setIntent(e.target.value)}>
                    <option value="">None</option>
                    {Object.entries(EMAIL_INTENTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                </div>
                <ProductPicker products={products} selected={productIds} onChange={setProductIds} />
                <TagPreview format={format} intent={intent} productIds={productIds} products={products} status={status}
                  onRemove={(productId) => setProductIds(productIds.filter((selected) => selected !== productId))} />
                <EmailStats row={row} currency={currency} />
              </div>
              {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
              <Button size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : tags.suggested ? 'Approve' : 'Save'}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
