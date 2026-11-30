import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { Plus, X } from 'lucide-react';
import {
  DELETE_STOCK_ALERT_RULE,
  GET_STOCK_ALERT_RULES,
  RUN_STOCK_ALERT_CHECK,
  UPSERT_STOCK_ALERT_RULE,
} from '@/lib/graphql';
import { ROUTES } from '@/lib/routes';
import { stockKeyLabel, thresholdProblem } from '@/lib/stock-alerts';
import type { Client, StockAlertCheckResult, StockAlertRule } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Link } from '@/components/ui/link';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Low-stock thresholds for one client: a default every variant falls back to, plus optional
 * per-product or per-variant overrides. The scheduled check reads these; this card only edits
 * them. Keyed by client id so switching clients starts from a clean form.
 */
function ClientStockRules({ client, canEdit }: { client: Client; canEdit: boolean }) {
  const { data, loading, error: loadError, refetch } = useQuery<{ stockAlertRules: StockAlertRule[] }>(
    GET_STOCK_ALERT_RULES,
    { variables: { clientId: client.id } },
  );
  const [upsertRule] = useMutation(UPSERT_STOCK_ALERT_RULE);
  const [deleteRule] = useMutation(DELETE_STOCK_ALERT_RULE);
  const [runStockAlertCheck] = useMutation<{ runStockAlertCheck: StockAlertCheckResult }>(RUN_STOCK_ALERT_CHECK);
  // Null means "show the saved value"; typing fills it, and a save clears it again.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkMessage, setCheckMessage] = useState<string | null>(null);

  const rules = useMemo(() => data?.stockAlertRules ?? [], [data?.stockAlertRules]);
  const fallback = rules.find((rule) => rule.productKey === '');
  const overrides = rules.filter((rule) => rule.productKey !== '');
  const threshold = draft ?? (fallback ? String(fallback.thresholdUnits) : '');

  const save = async (input: { thresholdUnits: number; productKey?: string; enabled?: boolean }) => {
    await upsertRule({ variables: { clientId: client.id, input } });
    setDraft(null);
    await refetch();
  };

  const saveDefault = async (enabled?: boolean) => {
    const problem = thresholdProblem(threshold);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    try {
      await save({ thresholdUnits: Number(threshold), ...(enabled === undefined ? {} : { enabled }) });
    } catch {
      setError('Could not save the default threshold. Try again.');
    }
  };

  const addOverride = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // React clears currentTarget once the handler yields, so keep the form for the reset after saving.
    const form = event.currentTarget;
    const fields = new FormData(form);
    const productKey = String(fields.get('productKey') ?? '').trim();
    const units = String(fields.get('thresholdUnits') ?? '').trim();
    const problem = productKey === '' ? 'Enter a product or variant id.' : thresholdProblem(units);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    try {
      await save({ productKey, thresholdUnits: Number(units) });
      form.reset();
    } catch {
      setError('Could not save the stock override. Try again.');
    }
  };

  const runCheck = async () => {
    setChecking(true);
    setCheckMessage(null);
    try {
      const result = await runStockAlertCheck();
      const counts = result.data?.runStockAlertCheck;
      setCheckMessage(
        counts
          ? `${counts.opened} opened, ${counts.resolved} resolved, ${counts.clientsChecked} checked.`
          : 'Check finished.',
      );
      await refetch();
    } catch {
      setCheckMessage("Couldn't check stock — try again.");
    } finally {
      setChecking(false);
    }
  };

  if (loading && rules.length === 0) return <Skeleton className="h-16 w-full" />;
  if (loadError && !data) return (
    <div role="alert" className="space-y-2 text-sm text-destructive">
      <p>Could not load stock thresholds.</p>
      <Button variant="outline" size="sm" onClick={() => void refetch().catch(() => {})}>Try again</Button>
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="py-2 first:pt-0">
        <Label htmlFor="stock-rule-default">Default threshold</Label>
        <p className="mt-0.5 text-xs text-muted-foreground">
          A variant below this many units opens one alert on the next check.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Input
            id="stock-rule-default"
            type="number"
            inputMode="numeric"
            min={0}
            max={1_000_000}
            step={1}
            aria-label="Default low-stock threshold in units"
            value={threshold}
            disabled={!canEdit}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (canEdit && Number(threshold) !== fallback?.thresholdUnits) void saveDefault();
            }}
            className="h-8 w-24 text-xs"
          />
          <span className="text-xs text-muted-foreground">units</span>
          {fallback && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              disabled={!canEdit}
              onClick={() => void saveDefault(!fallback.enabled)}
            >
              {fallback.enabled ? 'Disable' : 'Enable'}
            </Button>
          )}
        </div>
      </div>

      <div className="border-t pt-3">
        <p className="text-xs font-medium">Overrides</p>
        {overrides.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">Every variant uses the default.</p>
        ) : (
          <ul className="mt-1 divide-y">
            {overrides.map((rule) => (
              <li key={rule.id} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0">
                  <span className="block truncate text-xs" title={rule.productKey}>
                    {stockKeyLabel(rule.productKey)}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {rule.thresholdUnits} units
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove override for ${stockKeyLabel(rule.productKey)}`}
                  disabled={!canEdit}
                  onClick={async () => {
                    setError(null);
                    try {
                      await deleteRule({ variables: { id: rule.id } });
                      await refetch();
                    } catch {
                      setError('Could not remove the stock override. Try again.');
                    }
                  }}
                  className="text-muted-foreground hover:text-destructive"
                >
                  <X aria-hidden className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        {canEdit ? (
          <form className="mt-2 space-y-1.5" onSubmit={addOverride}>
            <Input
              name="productKey"
              aria-label="Product or variant id"
              placeholder="gid://shopify/Product/123…"
              className="h-8 text-xs"
              required
            />
            <div className="flex flex-wrap items-center gap-2">
              <Input
                name="thresholdUnits"
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                aria-label="Override threshold in units"
                placeholder="Units"
                className="h-8 w-24 text-xs"
                required
              />
              <Button type="submit" size="sm" variant="outline" className="h-8 text-xs">
                <Plus aria-hidden className="size-3.5" />
                Add override
              </Button>
            </div>
          </form>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">
            Only owners and admins of this client&apos;s organization can change stock thresholds.
          </p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {canEdit && (
        <div className="border-t pt-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            disabled={checking}
            onClick={runCheck}
          >
            {checking ? 'Checking stock…' : 'Check stock now'}
          </Button>
          {checkMessage && (
            <p role="status" className="mt-1 text-xs text-muted-foreground">
              {checkMessage}
            </p>
          )}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Stock is read live from Shopify and never stored. Open a{' '}
        <Link
          href={`${ROUTES.clientDetail(client.id)}?tab=inventory`}
          className="underline underline-offset-4 hover:text-foreground"
        >
          client&apos;s inventory
        </Link>{' '}
        to see current levels.
      </p>
    </div>
  );
}

/** Client selector plus its low-stock thresholds. */
export function StockRulesCard({ clients, canEdit }: { clients: Client[]; canEdit: boolean }) {
  const [clientId, setClientId] = useState(clients[0]?.id ?? '');
  if (clients.length === 0) {
    return <p className="py-2 text-sm text-muted-foreground">Add a client before setting stock thresholds.</p>;
  }
  const selected = clients.find((client) => client.id === clientId) ?? clients[0]!;

  return (
    <div className="space-y-3">
      {clients.length > 1 && (
        <div className="space-y-1.5">
          <Label htmlFor="stock-rule-client">Client</Label>
          <Select
            id="stock-rule-client"
            value={selected.id}
            onChange={(event) => setClientId(event.target.value)}
          >
            {clients.map((client) => (
              <option key={client.id} value={client.id}>
                {client.name}
              </option>
            ))}
          </Select>
        </div>
      )}
      <ClientStockRules key={selected.id} client={selected} canEdit={canEdit} />
    </div>
  );
}
