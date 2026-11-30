import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Section } from '@/components/ui/section';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ADD_CLIENT_EXPENSE, END_CLIENT_EXPENSE, GET_BUSINESS_SETTINGS, REPLACE_CLIENT_EXPENSE, SET_BUSINESS_DEFAULTS, SET_BUSINESS_HEALTH_ALERT_RULE, UPSERT_PRODUCT_SETTING } from '@/lib/graphql';
import { ExpenseLabels, missingUnitCost, variantName, type ClientBusinessHealth, type Expense, type StockRunway } from '@/lib/business-health';

const alertLabels = {
  STOCK_RUNWAY: 'Stock runs out before reorder',
  BREAK_EVEN_ROAS: 'Meta ROAS below break-even ROAS',
};
type BusinessRule = { type: keyof typeof alertLabels; enabled: boolean };

type Settings = {
  clientExpenses: Expense[];
  clientProductSettings: { productKey: string; fallbackUnitCost: string | null; leadTimeDays: number | null }[];
  clientBusinessHealthAlertRules: BusinessRule[];
  clientBusinessDefaults: { defaultLeadTimeDays: number | null } | null;
};

type Edit =
  | { kind: 'add' }
  | { kind: 'end' | 'replace'; expense: Expense }
  | { kind: 'product'; variant: StockRunway }
  | { kind: 'default'; days: number | null };

function EditSettingsDialog({ edit, today, onClose, save }: {
  edit: Edit;
  today: string;
  onClose: () => void;
  save: (edit: Edit, form: FormData) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const descriptionId = useId();
  const expense = 'expense' in edit ? edit.expense : null;
  const title = {
    add: 'Add expense', end: 'End expense', replace: 'Replace expense',
    product: 'Edit product settings', default: 'Edit default lead time',
  }[edit.kind];
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError(undefined);
    try {
      await save(edit, new FormData(event.currentTarget));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save settings.');
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent aria-describedby={descriptionId} showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription id={descriptionId}>
            {edit.kind === 'product' ? variantName(edit.variant)
              : edit.kind === 'default' ? 'Leave blank to use the 14-day default.'
              : edit.kind === 'replace' ? 'The current expense ends before the replacement starts. Any earlier end date stays in effect.'
              : edit.kind === 'end' ? 'The expense still applies on the end date.' : 'Choose when the expense starts applying.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          {(edit.kind === 'add' || edit.kind === 'replace') && <>
            <Field label="Expense name"><Input name="name" required maxLength={200} defaultValue={expense?.name} /></Field>
            <Field label="Type"><Select name="type" defaultValue={expense?.type ?? 'FIXED_MONTHLY'}>
              {Object.entries(ExpenseLabels).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
            </Select></Field>
            <Field label="Amount"><Input name="amount" inputMode="decimal" required defaultValue={expense?.amount} /></Field>
            <Field label="Start date"><Input type="date" name="startDate" required defaultValue={today} /></Field>
          </>}
          {edit.kind === 'end' && <Field label="End date">
            <Input type="date" name="endDate" required min={edit.expense.startDate} defaultValue={edit.expense.endDate ?? today} />
          </Field>}
          {edit.kind === 'product' && <Field label="Fallback unit cost">
            <Input name="fallbackUnitCost" inputMode="decimal" defaultValue={edit.variant.fallbackUnitCost ?? ''} />
          </Field>}
          {(edit.kind === 'product' || edit.kind === 'default') && <Field label="Lead time in days">
            <Input type="number" name="leadTimeDays" min="0" max="365" step="1"
              defaultValue={(edit.kind === 'product' ? edit.variant.variantLeadTimeDays : edit.days) ?? ''} />
          </Field>}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-1 text-sm font-medium"><span>{label}</span>{children}</label>;
}

export function BusinessSettingsTab({ clientId, today, canWrite, health, healthLoading, missingCost, setMissingCost, refreshHealth, focusVariant, openStock }: {
  clientId: string;
  today: string;
  canWrite: boolean;
  health: ClientBusinessHealth | undefined;
  healthLoading: boolean;
  missingCost: boolean;
  setMissingCost: (enabled: boolean) => void;
  refreshHealth: () => Promise<unknown>;
  /** Variant GID opened from the Inventory tab: its row scrolls into view and is highlighted. */
  focusVariant?: string | null;
  openStock?: (variantId: string) => void;
}) {
  const settings = useQuery<Settings>(GET_BUSINESS_SETTINGS, { variables: { clientId } });
  const [edit, setEdit] = useState<Edit | null>(null);
  const [add] = useMutation(ADD_CLIENT_EXPENSE);
  const [end] = useMutation(END_CLIENT_EXPENSE);
  const [replace] = useMutation(REPLACE_CLIENT_EXPENSE);
  const [upsertProduct] = useMutation(UPSERT_PRODUCT_SETTING);
  const [setDefaults] = useMutation(SET_BUSINESS_DEFAULTS);
  const [setRule, ruleMutation] = useMutation<{ setBusinessHealthAlertRule: BusinessRule }>(SET_BUSINESS_HEALTH_ALERT_RULE);
  const [refreshFailed, setRefreshFailed] = useState(false);

  function toggleRule(rule: BusinessRule, enabled: boolean) {
    void setRule({
      variables: { clientId, type: rule.type, enabled },
      update(cache, { data }) {
        if (!data) return;
        cache.updateQuery<Settings>({ query: GET_BUSINESS_SETTINGS, variables: { clientId } }, current => current && ({
          ...current,
          clientBusinessHealthAlertRules: current.clientBusinessHealthAlertRules.map(row =>
            row.type === rule.type ? data.setBusinessHealthAlertRule : row),
        }));
      },
    }).catch(() => {});
  }

  async function save(edit: Edit, form: FormData) {
    const field = (name: string) => String(form.get(name) ?? '').trim();
    if (edit.kind === 'add' || edit.kind === 'replace') {
      const input = { name: field('name'), type: field('type'), amount: field('amount'), startDate: field('startDate') };
      if (edit.kind === 'add') await add({ variables: { clientId, input } });
      else await replace({ variables: { id: edit.expense.id, input } });
    }
    if (edit.kind === 'end') await end({ variables: { id: edit.expense.id, endDate: field('endDate') } });
    if (edit.kind === 'product' || edit.kind === 'default') {
      const leadTime = field('leadTimeDays');
      const days = leadTime ? Number(leadTime) : null;
      if (edit.kind === 'product') {
        const fallbackUnitCost = field('fallbackUnitCost') || null;
        const costChanged = fallbackUnitCost !== edit.variant.fallbackUnitCost;
        const leadTimeChanged = days !== edit.variant.variantLeadTimeDays;
        if (!costChanged && !leadTimeChanged) return;
        await upsertProduct({ variables: { clientId, input: {
          productKey: edit.variant.variantId,
          ...(costChanged && { fallbackUnitCost }),
          ...(leadTimeChanged && { leadTimeDays: days }),
        } } });
      } else {
        if (days === edit.days) return;
        await setDefaults({ variables: { clientId, input: { defaultLeadTimeDays: days } } });
      }
    }
    // A refresh failure must not make a successful expense mutation look safe to retry.
    setRefreshFailed(false);
    void Promise.all([settings.refetch(), refreshHealth()]).catch(() => setRefreshFailed(true));
  }

  const defaults = settings.data?.clientBusinessDefaults?.defaultLeadTimeDays ?? null;
  const expenses = settings.data?.clientExpenses ?? [];
  const currentSettings = new Map(settings.data?.clientProductSettings.map(row => [row.productKey, row]));
  const variants = health?.stockRunway.map(row => {
    if (!settings.data) return row;
    const saved = currentSettings.get(row.variantId);
    return {
      ...row,
      fallbackUnitCost: saved?.fallbackUnitCost ?? null,
      variantLeadTimeDays: saved?.leadTimeDays ?? null,
      leadTimeDays: saved?.leadTimeDays ?? defaults ?? 14,
    };
  }).filter(row => !missingCost || missingUnitCost(row)) ?? [];
  const focusShown = !!focusVariant && variants.some(row => row.variantId === focusVariant);
  const focusRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (focusShown) focusRow.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [focusShown, focusVariant]);
  return (
    <div className="space-y-4">
      {refreshFailed && <p role="status" className="text-sm text-warning">Saved. Reload the page to see updated settings.</p>}
      <Section title="Expenses" description={health?.fixedExpenses != null
        ? `${health.currency ?? ''} ${health.fixedExpenses} in fixed expenses for the selected period.`.trim()
        : 'Set recurring costs and costs that apply to each order.'}
        action={canWrite && <Button size="sm" onClick={() => setEdit({ kind: 'add' })}>Add expense</Button>}>
        {settings.error ? <p role="alert" className="text-sm text-destructive">Could not load expenses.</p>
          : !settings.data && settings.loading ? <Skeleton className="h-16" />
          : expenses.length === 0 ? <p className="text-sm text-muted-foreground">No expenses added.</p>
          : <Table>
            <TableHeader className="bg-muted/35"><TableRow>
              <TableHead>Name</TableHead><TableHead>Type</TableHead><TableHead className="text-right">Amount</TableHead>
              <TableHead>Starts</TableHead><TableHead>Ends (inclusive)</TableHead>{canWrite && <TableHead className="text-right">Actions</TableHead>}
            </TableRow></TableHeader>
            <TableBody>
              {expenses.map(expense => (
                <TableRow key={expense.id}>
                  <TableCell className="font-medium">{expense.name}{expense.endDate && expense.endDate < today
                    && <Badge variant="outline" className="ml-2">Ended</Badge>}</TableCell>
                  <TableCell>{ExpenseLabels[expense.type]}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{expense.amount}{expense.type === 'PER_ORDER_PERCENT' ? '%' : health?.currency ? ` ${health.currency}` : ''}</TableCell>
                  <TableCell className="whitespace-nowrap">{expense.startDate}</TableCell><TableCell className="whitespace-nowrap">{expense.endDate ?? '—'}</TableCell>
                  {canWrite && <TableCell className="text-right whitespace-nowrap">
                    {(!expense.endDate || expense.endDate >= today) && <>
                      <Button size="sm" variant="ghost" aria-label={`End ${expense.name}`} onClick={() => setEdit({ kind: 'end', expense })}>End</Button>
                      <Button size="sm" variant="ghost" aria-label={`Replace ${expense.name}`} onClick={() => setEdit({ kind: 'replace', expense })}>Replace</Button>
                    </>}
                  </TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>}
      </Section>
      <Section title="Product settings" description="Shopify cost takes priority when it is available.">
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border bg-muted/25 px-3 py-2.5 text-sm">
          <span>Default lead time {defaults ?? 14} days</span>
          {canWrite && settings.data && <Button variant="outline" size="sm" onClick={() => setEdit({ kind: 'default', days: defaults })}>Edit default</Button>}
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={missingCost} onChange={(event) => setMissingCost(event.target.checked)} />
            Products missing a cost
          </label>
        </div>
        {!health ? healthLoading && <Skeleton className="h-16" />
          : !health.hasShopify ? <p className="text-sm text-muted-foreground">Connect Shopify to manage variants.</p>
          : !health.inventoryAvailable ? <p role="status" className="text-sm">Shopify products could not be loaded.</p>
          : <>
            {focusVariant && !focusShown && <p role="status" className="mb-3 text-sm text-muted-foreground">
              {health.stockRunway.some(row => row.variantId === focusVariant)
                ? 'That variant has a cost, so “Products missing a cost” hides it.'
                : 'That variant is not in this list. Product settings list the variants Business Health reads from Shopify.'}
            </p>}
            {variants.length === 0 ? <p className="text-sm text-muted-foreground">{missingCost ? 'All listed variants have a cost.' : 'No product variants found.'}</p>
            : <Table>
              <TableHeader className="bg-muted/35"><TableRow>
                <TableHead>Variant</TableHead><TableHead className="text-right">Shopify cost</TableHead><TableHead className="text-right">Fallback cost</TableHead>
                <TableHead className="text-right">Lead time</TableHead>{(canWrite || openStock) && <TableHead className="text-right">Actions</TableHead>}
              </TableRow></TableHeader>
              <TableBody>
                {variants.map(row => (
                  <TableRow key={row.variantId} ref={row.variantId === focusVariant ? focusRow : undefined}
                    aria-current={row.variantId === focusVariant || undefined} className={row.variantId === focusVariant ? 'row-flash' : undefined}>
                    <TableCell className="font-medium">{variantName(row)}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.unitCost ?? '—'}</TableCell><TableCell className="text-right tabular-nums">{row.fallbackUnitCost ?? '—'}</TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{row.leadTimeDays} days{row.variantLeadTimeDays == null ? ' (default)' : ''}</TableCell>
                    {(canWrite || openStock) && <TableCell className="text-right whitespace-nowrap">
                      {openStock && <Button size="sm" variant="ghost" aria-label={`Stock for ${variantName(row)}`}
                        onClick={() => openStock(row.variantId)}>Stock</Button>}
                      {canWrite && <Button size="sm" variant="ghost" aria-label={`Edit ${variantName(row)}`}
                        disabled={!settings.data || settings.loading || !!settings.error}
                        onClick={() => setEdit({ kind: 'product', variant: row })}>Edit</Button>}
                    </TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>}
          </>}
      </Section>
      <Section title="Business Health alerts" description="Break-even checks use the latest 30 complete reporting days that have also closed in every Meta account.">
        {!settings.data && settings.loading ? <Skeleton className="h-12" />
          : settings.error ? <p role="alert" className="text-sm text-destructive">Could not load alert rules.</p>
          : <div className="space-y-2">
            {settings.data?.clientBusinessHealthAlertRules.map(rule => (
              <label key={rule.type} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={rule.enabled} disabled={!canWrite || ruleMutation.loading}
                  onChange={event => toggleRule(rule, event.target.checked)} />
                {alertLabels[rule.type]}
              </label>
            ))}
            {ruleMutation.error && <p role="alert" className="text-sm text-destructive">{ruleMutation.error.message}</p>}
          </div>}
      </Section>
      {edit && <EditSettingsDialog edit={edit} today={today} save={save} onClose={() => setEdit(null)} />}
    </div>
  );
}
